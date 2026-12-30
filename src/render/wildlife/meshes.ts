/**
 * Low-poly animal meshes (M3-08), built from the shapes of `looks.ts`. Pure: plain arrays, no
 * three.js. Every species of a body plan gets the same number of vertices (shorter ones are padded
 * with empty triangles), so one instanced draw call can draw all of them: the vertex shader reads
 * the vertex of its species from a table. See docs/ARCHITECTURE.md, "Wildlife rendering".
 *
 * Model space: x forward, y up, z right, in body lengths; land animals stand on y = 0, birds and
 * fish are centred on the origin.
 */

import { hexToLinearRgb } from '../../world/biomes';
import type { HullOf } from '../shadowShapes';
import type {
  AnimalLook,
  AnimalShape,
  BirdShape,
  BodyPlan,
  FishShape,
  QuadrupedShape,
} from './looks';

/** What a vertex belongs to: how the shader moves it. */
export const PART = {
  Body: 0,
  LegFrontLeft: 1,
  LegFrontRight: 2,
  LegBackLeft: 3,
  LegBackRight: 4,
  Head: 5,
  Tail: 6,
  Wing: 7,
} as const;

/** Floats per vertex: x, y, z, part (+ {@link COAT}), r, g, b (linear), weight. */
export const MESH_STRIDE = 8;

export interface AnimalMesh {
  /** {@link MESH_STRIDE} floats per vertex, three vertices per triangle. */
  readonly vertices: readonly number[];
  /** Quadrupeds: where the neck joins the body (x, y) and how far it turns down to feed (rad). */
  readonly pivot: readonly [number, number, number];
}

type P3 = readonly [number, number, number];
/** The part, the colour and the movement weight of a vertex at `p`. */
interface Paint {
  readonly part: number;
  readonly color: number;
  readonly weight?: number | ((p: P3) => number);
}

/** Added to the part of a vertex in the coat colour: members of a group vary in it. */
const COAT = 0.5;

class Builder {
  readonly out: number[] = [];
  readonly #coat: number;

  constructor(coat: number) {
    this.#coat = coat;
  }

  tri(a: P3, b: P3, c: P3, paint: Paint): void {
    const rgb = hexToLinearRgb(paint.color);
    const part = paint.part + (paint.color === this.#coat ? COAT : 0);
    for (const p of [a, b, c]) {
      const w = typeof paint.weight === 'function' ? paint.weight(p) : (paint.weight ?? 0);
      this.out.push(p[0], p[1], p[2], part, rgb[0], rgb[1], rgb[2], w);
    }
  }

  quad(a: P3, b: P3, c: P3, d: P3, paint: Paint): void {
    this.tri(a, b, c, paint);
    this.tri(a, c, d, paint);
  }

  /** Sides between two rings of equally many points; side `k` runs from point k to k + 1. */
  loft(a: readonly P3[], b: readonly P3[], paint: (side: number) => Paint): void {
    for (let k = 0; k < a.length; k++) {
      const m = (k + 1) % a.length;
      this.quad(a[k] as P3, a[m] as P3, b[m] as P3, b[k] as P3, paint(k));
    }
  }

  fan(ring: readonly P3[], apex: P3, paint: (side: number) => Paint): void {
    for (let k = 0; k < ring.length; k++) {
      this.tri(ring[k] as P3, ring[(k + 1) % ring.length] as P3, apex, paint(k));
    }
  }
}

function quadruped(s: QuadrupedShape, look: AnimalLook): AnimalMesh {
  const b = new Builder(look.colors.coat);
  const c = look.colors;
  const [legL, legT] = s.leg;
  const [rump, middle, shoulder] = s.depth;
  const back = legL + shoulder;
  // Body: three box rings from the belly line up; top, right, belly, left.
  const ring = (x: number, depth: number, width: number, top: number): P3[] => [
    [x, top, -0.32 * width],
    [x, top, 0.32 * width],
    [x, top - depth * 0.55, 0.5 * width],
    [x, top - depth, 0.28 * width],
    [x, top - depth, -0.28 * width],
    [x, top - depth * 0.55, -0.5 * width],
  ];
  const r0 = ring(-0.5, rump * 0.86, s.width * 0.82, legL + rump);
  const r1 = ring(-0.02, middle, s.width, legL + middle + s.hump * 0.35);
  const r2 = ring(0.48, shoulder * 0.92, s.width * 0.95, back + s.hump);
  const body = (k: number): Paint => ({
    part: PART.Body,
    color: k === 3 ? c.belly : c.coat,
  });
  // The front half of a dark-fronted animal (tapir, bison) takes the accent of its neck.
  const front = (k: number): Paint => ({
    part: PART.Body,
    color: s.neck[2] > 0.25 && s.grazes ? c.accent : body(k).color,
  });
  b.loft(r0, r1, body);
  b.loft(r1, r2, front);
  b.fan(r0, [-0.54, legL + rump * 0.55, 0], () => ({ part: PART.Body, color: c.belly }));

  // Legs: three-sided, tapering to the hoof.
  const leg = (part: number, x: number, z: number, color: number): void => {
    const top: P3[] = [];
    const foot: P3[] = [];
    for (let k = 0; k < 3; k++) {
      const a = (2 * Math.PI * k) / 3 + Math.PI / 3;
      top.push([x + 1.5 * legT * Math.cos(a), legL + 0.12, z + legT * Math.sin(a)]);
      foot.push([x + 0.75 * legT * Math.cos(a), 0, z + 0.6 * legT * Math.sin(a)]);
    }
    const weight = (p: P3): number => 1 - Math.min(1, p[1] / legL);
    b.loft(top, foot, () => ({ part, color, weight }));
  };
  const zl = 0.3 * s.width;
  leg(PART.LegFrontLeft, 0.38, -zl, c.legs);
  leg(PART.LegFrontRight, 0.38, zl, c.legs);
  leg(PART.LegBackLeft, -0.4, -zl * 0.9, c.legs);
  leg(PART.LegBackRight, -0.4, zl * 0.9, c.legs);

  // Neck and head, turning together about the pivot when the animal feeds.
  const [neckL, neckA, neckT] = s.neck;
  const px = 0.42;
  const py = back + s.hump * 0.5 - shoulder * 0.38;
  const nx = Math.cos(neckA);
  const ny = Math.sin(neckA);
  const across = (x: number, y: number, h: number, w: number): P3[] => [
    [x - ny * h, y + nx * h, 0],
    [x, y, w],
    [x + ny * h, y - nx * h, 0],
    [x, y, -w],
  ];
  const hx = px + nx * neckL;
  const hy = py + ny * neckL;
  const head: Paint = { part: PART.Head, color: c.head };
  const neck: Paint = { part: PART.Head, color: c.accent };
  b.loft(
    across(px, py, neckT * 0.62, neckT * 0.5),
    across(hx, hy, neckT * 0.42, neckT * 0.36),
    () => neck,
  );
  // The head points a little below the horizontal.
  const [headL, headH] = s.head;
  const tilt = -0.35;
  const tx = Math.cos(tilt);
  const ty = Math.sin(tilt);
  const box = (d: number, h: number, w: number): P3[] => {
    const x = hx - 0.25 * headL * tx + d * tx;
    const y = hy + 0.15 * headH - 0.25 * headL * ty + d * ty;
    return [
      [x - ty * h * 0.5, y + tx * h * 0.5, 0],
      [x, y, w],
      [x + ty * h * 0.5, y - tx * h * 0.5, 0],
      [x, y, -w],
    ];
  };
  const skull = box(0, headH * 1.1, headH * 0.42);
  const nose = box(headL, headH * 0.55, headH * 0.24);
  b.loft(skull, nose, () => head);
  b.quad(nose[0] as P3, nose[1] as P3, nose[2] as P3, nose[3] as P3, head);
  const crown = skull[0] as P3;
  const dark: Paint = { part: PART.Head, color: c.extra };
  for (const side of [-1, 1]) {
    const e = s.ears;
    const w = headH * 0.3 * side;
    if (e > 0) {
      b.tri(
        [crown[0] - 0.02, crown[1] - 0.01, w],
        [crown[0] - 0.02 - e * 0.35, crown[1] - 0.02, w * 1.2],
        [crown[0] - 0.02 - e * 0.35, crown[1] + e * 0.75, w * 1.2 + side * e * 0.7],
        head,
      );
    }
    const h = s.hornSize;
    const t = Math.max(0.02, h * 0.07);
    const from: P3 = [crown[0], crown[1] - 0.02, w * 0.6];
    /** A horn or tine: a flat blade from `a` to `z`, `t` wide at its root. */
    const spike = (a: P3, z: P3, wide: number): void =>
      b.tri([a[0] - wide, a[1], a[2]], [a[0] + wide, a[1], a[2]], z, dark);
    if (s.horns === 'antlers') {
      const mid: P3 = [from[0] - 0.4 * h, from[1] + 0.6 * h, side * 0.5 * h];
      const tip: P3 = [from[0] + 0.05 * h, from[1] + 1.15 * h, side * 0.55 * h];
      b.quad(
        [from[0] - t, from[1], from[2]],
        [from[0] + t, from[1], from[2]],
        [mid[0] + t, mid[1], mid[2]],
        [mid[0] - t, mid[1], mid[2]],
        dark,
      );
      spike(mid, tip, t);
      spike(
        [from[0] - 0.2 * h, from[1] + 0.3 * h, side * 0.27 * h],
        [from[0] + 0.35 * h, from[1] + 0.55 * h, side * 0.32 * h],
        t,
      );
    } else if (s.horns === 'curved') {
      const mid: P3 = [from[0], from[1] + 0.1 * h, side * (headH * 0.42 + 0.75 * h)];
      b.tri(
        [from[0] - 1.6 * t, from[1], from[2]],
        [from[0] + 1.6 * t, from[1], from[2]],
        mid,
        dark,
      );
      b.tri(
        [mid[0] - t, mid[1], mid[2] - side * 0.35 * h],
        mid,
        [mid[0], mid[1] + 0.85 * h, mid[2] + side * 0.05 * h],
        dark,
      );
    } else if (s.horns === 'straight') {
      spike(from, [from[0] - 0.35 * h, from[1] + h, from[2] + side * 0.16 * h], t * 1.1);
    } else if (s.horns === 'swept') {
      spike(from, [from[0] - 0.75 * h, from[1] + 0.75 * h, from[2] + side * 0.12 * h], t * 1.8);
    }
  }

  // Tail: a hanging blade.
  const [tailL, tailW] = s.tail;
  const ty0 = legL + rump - 0.06;
  const hang = (p: P3): number => Math.min(1, Math.max(0, (ty0 - p[1]) / Math.max(tailL, 1e-3)));
  const tail: Paint = { part: PART.Tail, color: s.grazes ? c.belly : c.coat, weight: hang };
  const end: Paint = { ...tail, color: s.grazes ? c.belly : c.accent };
  const tm: P3 = [-0.53 - tailL * 0.3, ty0 - tailL * 0.6, 0];
  b.tri([-0.5, ty0 + 0.02, 0], [-0.5, ty0 - 0.06, 0], tm, tail);
  b.tri(tm, [tm[0] - 0.03, ty0 - tailL, -tailW], [tm[0] - 0.03, ty0 - tailL, tailW], end);

  // How far the neck turns until the nose reaches the ground.
  const m = nose[2] as P3;
  const reach = Math.hypot(m[0] - px, m[1] - py);
  const rest = Math.atan2(m[1] - py, m[0] - px);
  const down = Math.asin(Math.max(-0.97, Math.min(1, (0.04 - py) / reach)));
  return { vertices: b.out, pivot: [px, py, s.grazes ? rest - down : 0.25] };
}

function bird(s: BirdShape, look: AnimalLook): AnimalMesh {
  const b = new Builder(look.colors.coat);
  const c = look.colors;
  const g = s.girth;
  const ring: P3[] = [
    [0.12, 0.5 * g, 0],
    [0.12, 0, 0.45 * g],
    [0.12, -0.5 * g, 0],
    [0.12, 0, -0.45 * g],
  ];
  const side = (k: number): Paint => ({
    part: PART.Body,
    color: k === 0 || k === 3 ? c.coat : c.belly,
  });
  b.fan(ring, [-0.5, 0.05 * g, 0], side);
  const nx = 0.36 + s.neck;
  const nose: P3 = [nx, 0.1 * g, 0];
  b.fan(ring, nose, (k) => (s.neck > 0.3 ? { part: PART.Body, color: c.head } : side(k)));
  // Head and beak.
  const h = 0.1 + 0.12 * g;
  b.tri([nx - h, 0.1 * g + h * 0.6, 0], [nx - h, 0.1 * g, -h * 0.5], [nx + h * 0.4, 0.1 * g, 0], {
    part: PART.Body,
    color: c.head,
  });
  b.tri([nx - h, 0.1 * g + h * 0.6, 0], [nx - h, 0.1 * g, h * 0.5], [nx + h * 0.4, 0.1 * g, 0], {
    part: PART.Body,
    color: c.head,
  });
  b.tri([nx, 0.1 * g, -h * 0.25], [nx, 0.1 * g, h * 0.25], [nx + h * 1.1, 0.06 * g, 0], {
    part: PART.Body,
    color: c.extra,
  });
  const [tailL, tailW] = s.tail;
  b.tri([-0.38, 0.04 * g, 0], [-0.44 - tailL, 0, -tailW], [-0.44 - tailL, 0, tailW], {
    part: PART.Body,
    color: s.tail[0] > 0.5 ? c.accent : c.belly,
  });
  const [span, chord, sweep] = s.wing;
  for (const z of [-1, 1]) {
    // Weight = distance along the wing (0 root, 1 tip).
    const weight = (p: P3): number => Math.min(1, Math.abs(p[2]) / (span + 0.2 * g));
    const at = (t: number, x: number): P3 => [x, 0.18 * g, z * (0.2 * g + span * t)];
    const f0 = 0.14 + 0.5 * chord;
    const root0 = at(0, f0);
    const root1 = at(0, f0 - chord);
    const mid0 = at(0.5, f0 + 0.05);
    const mid1 = at(0.5, f0 - chord * 0.85);
    const tip0 = at(0.92, f0 - sweep * 0.75);
    const tip1 = at(1, f0 - sweep - chord * 0.3);
    b.quad(root0, mid0, mid1, root1, { part: PART.Wing, color: c.coat, weight });
    b.quad(mid0, tip0, tip1, mid1, { part: PART.Wing, color: c.accent, weight });
  }
  return { vertices: b.out, pivot: [0, 0, 0] };
}

function fish(s: FishShape, look: AnimalLook): AnimalMesh {
  const b = new Builder(look.colors.coat);
  const c = look.colors;
  const [h, w] = s.girth;
  // The wave of the body grows toward the tail.
  const weight = (p: P3): number => Math.min(1, Math.max(0, (0.35 - p[0]) / 0.95)) ** 1.5;
  const at = (x: number, k: number): P3[] => [
    [x, 0.5 * h * k, 0],
    [x, 0, 0.5 * w * k],
    [x, -0.5 * h * k, 0],
    [x, 0, -0.5 * w * k],
  ];
  const side = (k: number): Paint => ({
    part: PART.Tail,
    color: k === 0 || k === 3 ? c.coat : c.belly,
    weight,
  });
  const middle = at(0.12, 1);
  const root = at(-0.4, 0.26);
  b.fan(middle, [0.5, 0, 0], (k) => ({ ...side(k), color: k === 0 || k === 3 ? c.head : c.belly }));
  b.loft(middle, root, side);
  const fin: Paint = { part: PART.Tail, color: c.accent, weight };
  b.tri([-0.38, 0, 0], [-0.64, 0.5 * s.tail, 0], [-0.52, 0, 0], fin);
  b.tri([-0.38, 0, 0], [-0.52, 0, 0], [-0.64, -0.5 * s.tail, 0], fin);
  b.tri([0.14, 0.46 * h, 0], [-0.2, 0.32 * h, 0], [-0.14, 0.46 * h + s.dorsal, 0], fin);
  for (const z of [-1, 1]) {
    b.tri(
      [0.16, -0.05 * h, z * 0.42 * w],
      [0, -0.1 * h, z * 0.42 * w],
      [-0.08, -0.16 * h, z * (0.5 * w + 0.16)],
      fin,
    );
  }
  return { vertices: b.out, pivot: [0, 0, 0] };
}

/** The mesh of one species. */
export function buildAnimalMesh(look: AnimalLook): AnimalMesh {
  const s: AnimalShape = look.shape;
  if (s.plan === 'quadruped') return quadruped(s, look);
  return s.plan === 'bird' ? bird(s, look) : fish(s, look);
}

/** The meshes of every species of one body plan, as one table. */
export interface MeshTable {
  readonly plan: BodyPlan;
  /** Vertices per species. */
  readonly vertexCount: number;
  readonly triangles: number;
  /** Row of each species id in the table, -1 for species of other plans. */
  readonly rowOf: Int16Array;
  readonly rows: number;
  /**
   * RGBA texels, `vertexCount` wide and two lines per row: (x, y, z, part) and (r, g, b, weight).
   */
  readonly texels: Float32Array;
  /** `AnimalMesh.pivot` per row. */
  readonly pivots: readonly (readonly [number, number, number])[];
}

export function buildMeshTable(plan: BodyPlan, looks: readonly AnimalLook[]): MeshTable {
  const rowOf = new Int16Array(looks.length).fill(-1);
  const meshes: AnimalMesh[] = [];
  looks.forEach((look, id) => {
    if (look.shape.plan !== plan) return;
    rowOf[id] = meshes.length;
    meshes.push(buildAnimalMesh(look));
  });
  const vertexCount = Math.max(3, ...meshes.map((m) => m.vertices.length / MESH_STRIDE));
  const rows = Math.max(1, meshes.length);
  const texels = new Float32Array(vertexCount * 2 * rows * 4);
  meshes.forEach((m, row) => {
    for (let v = 0; v < m.vertices.length / MESH_STRIDE; v++) {
      const from = v * MESH_STRIDE;
      for (let k = 0; k < 4; k++) {
        texels[(2 * row * vertexCount + v) * 4 + k] = m.vertices[from + k] as number;
        texels[((2 * row + 1) * vertexCount + v) * 4 + k] = m.vertices[from + 4 + k] as number;
      }
    }
  });
  return {
    plan,
    vertexCount,
    triangles: vertexCount / 3,
    rowOf,
    rows,
    texels,
    pivots: meshes.map((m) => m.pivot),
  };
}

/** What an animal is in the shadow map (M3-32): its body with the tail, its head, legs or wings. */
export function animalHull(plan: BodyPlan): HullOf {
  return (place) => {
    const part = Math.floor((place[3] as number) + 0.1);
    if (plan === 'bird') {
      return part === PART.Wing
        ? { hull: (place[2] as number) > 0 ? 'left' : 'right', corners: 3 }
        : { hull: 'body', corners: 5 };
    }
    if (part === PART.Body || part === PART.Tail) return { hull: 'body', corners: 6 };
    return { hull: String(part), corners: part === PART.Head ? 4 : 3 };
  };
}

/** Largest extent of a species' mesh in body lengths (wing span, or nose to tail). */
export function meshExtent(look: AnimalLook): number {
  const { vertices } = buildAnimalMesh(look);
  let extent = 0;
  for (const axis of [0, 1, 2]) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let v = axis; v < vertices.length; v += MESH_STRIDE) {
      lo = Math.min(lo, vertices[v] as number);
      hi = Math.max(hi, vertices[v] as number);
    }
    extent = Math.max(extent, hi - lo);
  }
  return extent;
}
