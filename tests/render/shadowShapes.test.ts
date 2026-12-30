import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildingMeshes, buildingShape, createBuildingLayer } from '../../src/render/buildings';
import { STONE_HULL, STRAW_HULL, effigyGeometry, statueShape } from '../../src/render/effigies';
import { modelGeometry } from '../../src/render/models';
import { peopleMeshes, personShape } from '../../src/render/people/meshes';
import { type ShapeTable, coarseHull, coarseTable } from '../../src/render/shadowShapes';
import { SHADOW_PLACE_GLSL, shadowPush } from '../../src/render/shadowFormulas';
import { createPlanetUniforms } from '../../src/render/planetMaterials';
import { SHAPES, shapeGeometry, treeShadowGeometry } from '../../src/render/vegetation';
import { LAYOUT_PARAMS } from '../../src/sim/settlements';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import { PlantKind } from '../../src/world/vegetation/palette';
import { glslFunction } from './glslEval';
import { looksFor } from '../../src/render/wildlife/looks';
import { animalHull, buildMeshTable } from '../../src/render/wildlife/meshes';
import { SETTLEMENT_MODELS } from '../../src/shared/models/settlement';

type Point = readonly number[];
type Triangle = readonly Point[];

const dot = (a: Point, b: Point): number => a.reduce((sum, n, k) => sum + n * (b[k] as number), 0);

const minus = (a: Point, b: Point): number[] => a.map((n, k) => n - (b[k] as number));
const cross = (a: Point, b: Point): number[] => {
  const [[p, q, r], [x, y, z]] = [a, b] as unknown as [
    [number, number, number],
    [number, number, number],
  ];
  return [q * z - r * y, r * x - p * z, p * y - q * x];
};

/** Which cells of a grid of 48 x 48 the shadow of some triangles covers, seen along `sun`. */
function shadowOf(shape: readonly Triangle[], sun: Point, sideM: number): Uint8Array {
  const N = 48;
  const [x, y, z] = sun as [number, number, number];
  const l = Math.hypot(x, z);
  const across = [z / l, 0, -x / l];
  const along = [(y * -x) / l, (z * z + x * x) / l, (-y * z) / l];
  const covered = new Uint8Array(N * N);
  for (const t of shape) {
    const q = t.map((p) => [across, along].map((a) => (dot(p, a) / sideM + 0.5) * N));
    const edge = (i: number, u: number, v: number): number => {
      const [a, b] = [q[i], q[(i + 1) % 3]] as [number[], number[]];
      const [ax, ay, bx, by] = [...a, ...b] as [number, number, number, number];
      return (bx - ax) * (v - ay) - (by - ay) * (u - ax);
    };
    const cells = [0, 1].map((k) => {
      const at = q.map((p) => p[k] as number);
      return [Math.floor(Math.min(...at)), Math.ceil(Math.max(...at))];
    }) as [[number, number], [number, number]];
    for (let i = cells[1][0] * N; i < cells[1][1] * N; i++) {
      const [u, v] = [(i % N) + 0.5, Math.floor(i / N) + 0.5];
      if (u < cells[0][0] || u > cells[0][1]) continue;
      const s = [0, 1, 2].map((k) => edge(k, u, v));
      if (s.every((n) => n > 0) || s.every((n) => n < 0)) covered[i] = 1;
    }
  }
  return covered;
}

const SUNS = [0.35, 0.6, 0.95].flatMap((high) =>
  [0.4, 2, 3.5].map((turn) => {
    const flat = Math.sqrt(1 - high * high);
    return [flat * Math.cos(turn), high, flat * Math.sin(turn)];
  }),
);

/** How alike the shadows of two shapes are, over some places of the sun: 1 = the same. */
function alike(
  a: readonly Triangle[],
  b: readonly Triangle[],
  suns: readonly Point[] = SUNS,
): number {
  const sideM = 2.6 * Math.max(...a.flat(2).map(Math.abs));
  let sum = 0;
  for (const sun of suns) {
    const [p, q] = [shadowOf(a, sun, sideM), shadowOf(b, sun, sideM)];
    let [both, any] = [0, 0];
    p.forEach((n, i) => {
      both += n & (q[i] as number);
      any += n | (q[i] as number);
    });
    sum += both / any;
  }
  return sum / suns.length;
}

/** The triangles of a row; those that fill it up are left out. */
const row = ({ texels, vertexCount }: ShapeTable, r: number): Triangle[] =>
  Array.from({ length: vertexCount / 3 }, (_, t) =>
    [0, 1, 2].map((k) => {
      const at = 4 * (2 * r * vertexCount + 3 * t + k);
      return [...texels.subarray(at, at + 3)];
    }),
  ).filter((t) => t.flat().some((n) => n !== 0));

const triangles = (g: THREE.BufferGeometry): Triangle[] => {
  const p = g.getAttribute('position');
  return Array.from({ length: p.count / 3 }, (_, t) =>
    [0, 1, 2].map((k) => [p.getX(3 * t + k), p.getY(3 * t + k), p.getZ(3 * t + k)]),
  );
};

describe('shapes in the shadow map (M3-32)', () => {
  it('are hulls over the outermost points', () => {
    const box = [-1, 1].flatMap((x) => [-2, 2].flatMap((y) => [-3, 3].map((z) => [x, y, z])));
    const points = [[0, 0, 0], [0.5, 1, 1], ...box, ...box];
    const all = coarseHull(points, 20);
    // Every corner of the box, nothing from inside it, 12 triangles.
    expect(new Set(all).size).toBe(8);
    expect(all).toHaveLength(36);
    expect(Math.min(...all)).toBe(2);
    expect(coarseHull(points, 6)).toHaveLength(3 * 8);
    expect(coarseHull(points, 3)).toHaveLength(3);
    expect(
      coarseHull(
        [
          [0, 0, 0],
          [1, 0, 0],
          [2, 0, 0],
        ],
        8,
      ),
    ).toEqual([]);
    expect(
      coarseHull(
        [
          [0, 0, 0],
          [1, 0, 0],
        ],
        8,
      ),
    ).toEqual([]);
    expect(
      coarseHull(
        [
          [0, 0, 0],
          [1, 0, 0],
          [1, 1, 0],
          [0, 1, 0],
        ],
        3,
      ),
    ).toHaveLength(3);
  });

  it('keep to a few triangles and throw much the same shadow', () => {
    const buildings = buildingMeshes();
    const people = peopleMeshes(true);
    const shapes = { buildings: buildingShape(buildings), people: personShape(people) };
    expect(shapes.buildings.vertexCount / 3).toBeLessThanOrEqual(24);
    expect(shapes.people.vertexCount / 3).toBeLessThanOrEqual(12);
    const of = (t: ShapeTable, s: ShapeTable, r: number): number => alike(row(t, r), row(s, r));
    // Hut and store; the fire is a heap of logs without its flame.
    expect(of(buildings, shapes.buildings, 0)).toBeGreaterThan(0.93);
    expect(of(buildings, shapes.buildings, 1)).toBeGreaterThan(0.75);
    expect(row(shapes.buildings, 2).length).toBeGreaterThan(3);
    for (let r = 0; r < people.rows; r++) {
      expect(of(people, shapes.people, r), `person ${r}`).toBeGreaterThan(0.5);
    }
    for (const [plan, most] of [
      ['quadruped', 16],
      ['bird', 8],
    ] as const) {
      const table = buildMeshTable(plan, looksFor());
      const shape = coarseTable(table, animalHull(plan));
      expect(shape.vertexCount / 3).toBeLessThanOrEqual(most);
      expect(shape.rows).toBe(table.rows);
      for (let r = 0; r < table.rows; r++) {
        expect(of(table, shape, r), `${plan} ${r}`).toBeGreaterThan(0.45);
      }
    }
    const statues = [
      [effigyGeometry(), STONE_HULL, 0.88],
      [modelGeometry(SETTLEMENT_MODELS.effigy_straw), STRAW_HULL, 0.65],
    ] as const;
    for (const [model, hull, like] of statues) {
      const shape = triangles(statueShape(model, hull));
      expect(shape.length).toBeLessThanOrEqual(40);
      expect(alike(triangles(model), shape)).toBeGreaterThan(like);
    }
  });

  it('are made of vertices of the model, so they move as it does', () => {
    const table = peopleMeshes(true);
    const shape = personShape(table);
    const key = (t: ShapeTable, r: number, v: number): string =>
      [0, 1]
        .map((line) => {
          const at = 4 * ((2 * r + line) * t.vertexCount + v);
          return t.texels.subarray(at, at + 4).join();
        })
        .join();
    for (let r = 0; r < table.rows; r++) {
      const known = new Set(Array.from({ length: table.vertexCount }, (_, v) => key(table, r, v)));
      for (let v = 0; v < 3 * row(shape, r).length; v++) {
        expect(known.has(key(shape, r, v))).toBe(true);
      }
    }
  });

  it('have the outline of the drawn crown for every tree, from above and from the side', () => {
    const cast = treeShadowGeometry();
    expect(cast.getIndex()?.count).toBeLessThanOrEqual(3 * 10);
    const drawn = shapeGeometry(PlantKind.Tree);
    /** The triangles with the roles of the crown (0 to 2) or the trunk, placed as the shader does. */
    const placed = (g: THREE.BufferGeometry, shape: (typeof SHAPES)[number], crown: boolean) => {
      const roles = g.getAttribute('shape');
      const [bottom, ring, top, wide] = shape.crown;
      const [high, thick] = shape.trunk;
      const at = (v: number): Point => {
        const role = roles.getX(v);
        const r = [0, wide, 0, thick, 0][role] as number;
        const y = [bottom, ring, top, 0, high][role] as number;
        return [roles.getY(v) * r, y, roles.getZ(v) * r];
      };
      const index = Array.from(g.getIndex()?.array ?? []);
      return Array.from({ length: index.length / 3 }, (_, t) => index.slice(3 * t, 3 * t + 3))
        .filter(([v]) => roles.getX(v as number) < 3 === crown)
        .map((t) => t.map(at));
    };
    const trees = SHAPES.filter(({ trunk }) => trunk[0] > 0);
    expect(trees.length).toBeGreaterThan(5);
    const above = [[0.01, 0.9999, 0.005]];
    trees.forEach((shape, type) => {
      const [seen, shadow] = [placed(drawn, shape, true), placed(cast, shape, true)];
      expect(alike(seen, shadow, above), `tree ${type} from above`).toBeGreaterThan(0.97);
      expect(alike(seen, shadow), `tree ${type}`).toBeGreaterThan(0.97);
      expect(placed(cast, shape, false)).toHaveLength(2);
    });
  });

  it('leave the sunlit roof of a hut without specks', () => {
    const meshes = buildingMeshes();
    const [seen, shape] = [row(meshes, 0), row(buildingShape(meshes), 0)];
    const { scale } = LAYOUT_PARAMS;
    const uniforms = createPlanetUniforms(1, { x: 0, y: 1, z: 0 });
    const surface = { surfaceAt: () => false, surfaceHeight: () => 0 };
    const layer = createBuildingLayer({ radius: 1, uniforms, ...surface });
    const { vertexShader } = layer.casters[0]?.pool.mesh.material as THREE.ShaderMaterial;
    const moved = /vWorld = behindItself\(vWorld, ([\d.]+)\);\s+castShadow\(vWorld, /.exec(
      vertexShader,
    );
    layer.dispose();
    /** Metres along `sun` from `from` to the farthest of the triangles, -Infinity if none is met. */
    const cover = (tris: readonly Triangle[], from: Point, sun: Point): number => {
      let most = -Infinity;
      for (const [a, b, c] of tris as readonly [Point, Point, Point][]) {
        const [ab, ac, af] = [minus(b, a), minus(c, a), minus(from, a)];
        const p = cross(sun, ac);
        const det = dot(ab, p);
        if (Math.abs(det) < 1e-9) continue;
        const u = dot(af, p) / det;
        const q = cross(af, ab);
        const v = dot(sun, q) / det;
        if (u >= 0 && v >= 0 && u + v <= 1) most = Math.max(most, dot(ac, q) / det);
      }
      return most;
    };
    /** Share of the places on the sunlit roof on which its own shadow falls. */
    const specks = (behindM: number): number => {
      let [dark, all] = [0, 0];
      for (const high of [0.3, 0.6, 0.95]) {
        const flat = Math.sqrt(1 - high * high);
        const sun = [0.8 * flat, high, 0.6 * flat];
        for (const t of seen) {
          const [a, b, c] = t as [Point, Point, Point];
          const n = cross(minus(b, a), minus(c, a));
          const l = Math.hypot(...n);
          if (l < 1e-9) continue;
          const facing = dot(n, sun) / l;
          // Corners as well as the middle: the hull sticks out along the edges.
          for (const [i, j, k] of [
            [1 / 3, 1 / 3, 1 / 3],
            [0.9, 0.05, 0.05],
            [0.05, 0.9, 0.05],
            [0.05, 0.05, 0.9],
          ] as const) {
            const at = a.map((n, q) => i * n + j * (b[q] as number) + k * (c[q] as number));
            // The roof, where nothing of the hut itself is in the way.
            if ((at[1] as number) < 0.5 * roofM || cover(seen, at, sun) > 1e-3) continue;
            all++;
            // Looked up a little off the face, with the smallest texels there are.
            const push = shadowPush(0.125, Math.min(1, Math.abs(facing))) * Math.abs(facing);
            if (cover(shape, at, sun) * scale > behindM + push) dark++;
          }
        }
      }
      expect(all).toBeGreaterThan(100);
      return dark / all;
    };
    const roofM = Math.max(...seen.flat().map((p) => p[1] as number));
    expect(specks(0)).toBeGreaterThan(0.05);
    expect(specks(Number(moved?.[1] ?? 0))).toBeLessThan(0.01);
    // And it is down the light that it is moved, by metres.
    const world = glslFunction(SHADOW_PLACE_GLSL, 'behindItself', {
      ...{ uSunDir: [0.6, 0.8, 0], uPlanetRadius: PLANET_RADIUS_M },
    })([10, 20, 30], 2) as number[];
    [8.8, 18.4, 30].forEach((n, k) => expect(world[k]).toBeCloseTo(n, 9));
  });
});
