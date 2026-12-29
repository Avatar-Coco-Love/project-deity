/**
 * Ambient occlusion of the ground (M3-32): how much of the sky the land around a point takes from it,
 * baked per vertex by the chunk workers. Pure, worker-safe.
 *
 * It is worked out on one lattice for the whole planet, the grid of {@link NODES} cells per cube-face
 * side (~39 m), from the height of the ground at the nodes one and two steps away, and read between
 * the nodes by a quadratic B-spline. So the value depends on the place alone, not on the chunk or its
 * lod, and is the same on both sides of every border. Slopes to opposite sides are taken together: a
 * plain hillside, a ridge and flat ground get nothing, a valley, a gully or the foot of a cliff do.
 * What is narrower than this is left to the curvature shading (M3-10), which reads the neighbour
 * vertices, 5 to 20 m away where this is seen.
 */

import { cubeToSphere, faceBasis } from '../shared/cubeSphere';
import type { HeightFn, OcclusionFn } from './faceMesh';

/** Lattice cells per side of a cube face: the vertices of lod 3 at 33 x 33. */
const NODES = 256;
const HALF = NODES / 2;

/**
 * The coarsest lod that carries it. Coarser chunks are only drawn where the shader has faded it out
 * (`OCCLUSION_FAR_M` in render/planetMaterials, tested over sampled views): there a vertex step is as
 * wide as this lattice's reach, and the curvature shading does the same.
 */
export const OCCLUSION_MIN_LOD = 3;

/**
 * How far (metres) a change of the ground reaches in it: 1.5 nodes of the spline and 2 of the
 * neighbours along one axis, 1.5 along the other, at the widest spacing of the lattice (50 m).
 */
export const OCCLUSION_REACH_M = 190;

/** Occlusion per unit of (sine of the) mean slope up to both sides, at most 1. */
const GAIN = 2.6;

/** Pairs of opposite neighbours: steps along the two axes of the lattice, and how many of them. */
const PAIRS: readonly (readonly [number, number, number])[] = [
  [1, 0, 2],
  [0, 1, 2],
  [1, 1, 1],
  [1, -1, 1],
];

/**
 * Occlusion (0 = open) from the mean slopes up to both sides (rise over distance) of the pairs that
 * are there.
 */
export function occlusionOf(slopes: readonly number[]): number {
  let sum = 0;
  for (const s of slopes) sum += s > 0 ? s / Math.sqrt(1 + s * s) : 0;
  return slopes.length > 0 ? Math.min(1, (GAIN * sum) / slopes.length) : 0;
}

/** One node: a point of the cube's surface in whole steps, its largest coordinate {@link HALF}. */
type Node = readonly [number, number, number];

/**
 * A point of the face with normal axis `n` that may lie beyond its edge, folded over it onto the
 * lattice of the next face; null beyond a corner, where there is nothing.
 */
function fold(p: [number, number, number], n: number): Node | null {
  let isFolded = false;
  for (let k = 0; k < 3; k++) {
    const over = Math.abs(p[k] as number) - HALF;
    if (k === n || over <= 0) continue;
    if (isFolded) return null;
    isFolded = true;
    p[k] = (p[k] as number) > 0 ? HALF : -HALF;
    p[n] = (p[n] as number) - Math.sign(p[n] as number) * over;
  }
  return p;
}

/** The node `du`, `dv` steps from `p` along the two axes in the face with normal axis `n`, or null. */
function step(p: Node, n: number, du: number, dv: number): Node | null {
  const out: [number, number, number] = [p[0], p[1], p[2]];
  const a = n === 0 ? 1 : 0;
  const b = n === 2 ? 1 : 2;
  out[a] = (out[a] as number) + du;
  out[b] = (out[b] as number) + dv;
  return fold(out, n);
}

/** Steps from a chunk's own nodes to the farthest that count: one for the spline, two for a slope. */
const RIM = 3;

/**
 * The occlusion of the chunks of a planet, by the height of its ground (planet radii): per vertex of
 * the grid in 0..1, for lods from {@link OCCLUSION_MIN_LOD} on. Heights below the sea count as sea
 * level. Nothing is kept from chunk to chunk, as the ground may be edited in between.
 */
export function createOcclusion(landAt: HeightFn): OcclusionFn {
  const most = NODES / 2 ** OCCLUSION_MIN_LOD + 2 * RIM + 1;
  /** Direction and height of the nodes in and around the chunk, row by row; NaN = not there. */
  const ground = new Float64Array(4 * most * most);
  const lattice = new Float64Array(most * most);
  const slopes: number[] = [];

  const rise = (from: ArrayLike<number>, f: number, to: ArrayLike<number>, t: number): number => {
    const dx = (to[t] as number) - (from[f] as number);
    const dy = (to[t + 1] as number) - (from[f + 1] as number);
    const dz = (to[t + 2] as number) - (from[f + 2] as number);
    const up = (to[t + 3] as number) - (from[f + 3] as number);
    return up / Math.sqrt(dx * dx + dy * dy + dz * dz);
  };
  const lookUp = (p: Node, out: Float64Array, o: number, known?: number): void => {
    const { x, y, z } = cubeToSphere({ x: p[0] / HALF, y: p[1] / HALF, z: p[2] / HALF });
    out[o] = x;
    out[o + 1] = y;
    out[o + 2] = z;
    out[o + 3] = Math.max(0, known ?? landAt(x, y, z));
  };

  /** Value of the node at `o` of `ground`; NaN where a neighbour is beyond a corner of the cube. */
  const valueInside = (o: number, row: number): number => {
    slopes.length = 0;
    for (const [du, dv, steps] of PAIRS) {
      const by = 4 * (dv * row + du);
      let there = rise(ground, o, ground, o + by);
      let back = rise(ground, o, ground, o - by);
      if (steps > 1) {
        there = Math.max(there, rise(ground, o, ground, o + 2 * by));
        back = Math.max(back, rise(ground, o, ground, o - 2 * by));
      }
      const mean = (there + back) / 2;
      if (mean !== mean) return NaN;
      slopes.push(mean);
    }
    return occlusionOf(slopes);
  };

  /**
   * The same beside a corner of the cube: from the first of the node's faces, whichever chunk asks,
   * without the pairs that are not there.
   */
  const FROM = new Float64Array(4);
  const TO = new Float64Array(4);
  const valueAtCorner = (p: Node): number => {
    const n = Math.abs(p[0]) === HALF ? 0 : Math.abs(p[1]) === HALF ? 1 : 2;
    lookUp(p, FROM, 0);
    slopes.length = 0;
    for (const [du, dv, steps] of PAIRS) {
      const best = [1, -1].map((side) => {
        let up = -Infinity;
        for (let s = side; Math.abs(s) <= steps; s += side) {
          const q = step(p, n, s * du, s * dv);
          if (!q) return NaN;
          lookUp(q, TO, 0);
          up = Math.max(up, rise(FROM, 0, TO, 0));
        }
        return up;
      }) as [number, number];
      const mean = (best[0] + best[1]) / 2;
      if (mean === mean) slopes.push(mean);
    }
    return occlusionOf(slopes);
  };

  return ({ face, lod, x: cx, y: cy }, resolution, heightAt) => {
    const last = resolution - 1;
    const cells = NODES / 2 ** lod;
    const { normal, uAxis, vAxis } = faceBasis(face);
    const n = normal.x !== 0 ? 0 : normal.y !== 0 ? 1 : 2;
    const u0 = cx * cells - HALF;
    const v0 = cy * cells - HALF;
    const corner = [
      HALF * normal.x + u0 * uAxis.x + v0 * vAxis.x,
      HALF * normal.y + u0 * uAxis.y + v0 * vAxis.y,
      HALF * normal.z + u0 * uAxis.z + v0 * vAxis.z,
    ] as const;
    /** The node `a`, `b` steps along the face's axes from the chunk's first, or null. */
    const node = (a: number, b: number): Node | null =>
      fold(
        [
          corner[0] + a * uAxis.x + b * vAxis.x,
          corner[1] + a * uAxis.y + b * vAxis.y,
          corner[2] + a * uAxis.z + b * vAxis.z,
        ],
        n,
      );
    const row = cells + 2 * RIM + 1;
    const every = last % cells === 0 ? last / cells : 0;
    /** How far outside the nodes whose value the spline reads. */
    const outside = (k: number): number => Math.max(0, -1 - k, k - cells - 1);
    for (let b = -RIM; b <= cells + RIM; b++) {
      for (let a = -RIM; a <= cells + RIM; a++) {
        const o = 4 * ((b + RIM) * row + a + RIM);
        const beyond = [outside(a), outside(b)] as const;
        if (Math.min(...beyond) > 0 && Math.max(...beyond) > 1) continue;
        const p = node(a, b);
        if (!p) ground[o + 3] = NaN;
        else {
          const isOwn = every > 0 && a >= 0 && b >= 0 && a <= cells && b <= cells;
          lookUp(p, ground, o, isOwn ? heightAt(a * every, b * every) : undefined);
        }
      }
    }
    for (let b = -1; b <= cells + 1; b++) {
      for (let a = -1; a <= cells + 1; a++) {
        const k = (b + RIM) * row + a + RIM;
        let value = valueInside(4 * k, row);
        if (value !== value) {
          const p = node(a, b);
          if (p) value = valueAtCorner(p);
        }
        lattice[k] = value;
      }
    }
    const out = new Float32Array(resolution * resolution);
    for (let j = 0; j < resolution; j++) {
      const tv = (j * cells) / last;
      const b = Math.round(tv);
      const awayV = HALF - Math.abs(v0 + tv);
      for (let i = 0; i < resolution; i++) {
        const tu = (i * cells) / last;
        const a = Math.round(tu);
        const awayU = HALF - Math.abs(u0 + tu);
        // Around a corner of the cube a row and a column of nodes meet beyond it. What lies over the
        // farther edge is left out, so that a vertex on an edge sees the same nodes from both faces.
        const isCorner = Math.abs(u0 + a) === HALF && Math.abs(v0 + b) === HALF;
        let sum = 0;
        let weight = 0;
        for (let q = -1; q <= 1; q++) {
          if (isCorner && awayU <= awayV && Math.abs(v0 + b + q) > HALF) continue;
          for (let p = -1; p <= 1; p++) {
            if (isCorner && awayV <= awayU && Math.abs(u0 + a + p) > HALF) continue;
            if (awayU === 0 && awayV === 0 && (p !== 0 || q !== 0)) continue;
            const w = splineWeight(tu - a, p) * splineWeight(tv - b, q);
            if (w === 0) continue;
            sum += w * (lattice[(b + q + RIM) * row + a + p + RIM] as number);
            weight += w;
          }
        }
        out[j * resolution + i] = sum / weight;
      }
    }
    return out;
  };
}

/** Quadratic B-spline: weight of the node `k` (-1, 0, 1) steps from the nearest one, `f` away. */
function splineWeight(f: number, k: number): number {
  if (k === 0) return 0.75 - f * f;
  const t = k < 0 ? 0.5 - f : 0.5 + f;
  return 0.5 * t * t;
}
