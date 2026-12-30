import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildingMeshes, buildingShape } from '../../src/render/buildings';
import { STONE_HULL, STRAW_HULL, effigyGeometry, statueShape } from '../../src/render/effigies';
import { modelGeometry } from '../../src/render/models';
import { peopleMeshes, personShape } from '../../src/render/people/meshes';
import { type ShapeTable, coarseHull, coarseTable } from '../../src/render/shadowShapes';
import { treeShadowGeometry } from '../../src/render/vegetation';
import { looksFor } from '../../src/render/wildlife/looks';
import { animalHull, buildMeshTable } from '../../src/render/wildlife/meshes';
import { SETTLEMENT_MODELS } from '../../src/shared/models/settlement';

type Point = readonly number[];
type Triangle = readonly Point[];

const dot = (a: Point, b: Point): number => a.reduce((sum, n, k) => sum + n * (b[k] as number), 0);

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

/** How alike the shadows of two shapes are, over some places of the sun: 1 = the same. */
function alike(a: readonly Triangle[], b: readonly Triangle[]): number {
  const sideM = 2.6 * Math.max(...a.flat(2).map(Math.abs));
  let sum = 0;
  const suns = [0.35, 0.6, 0.95].flatMap((high) =>
    [0.4, 2, 3.5].map((turn) => {
      const flat = Math.sqrt(1 - high * high);
      return [flat * Math.cos(turn), high, flat * Math.sin(turn)];
    }),
  );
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

  it('are 8 triangles for a tree, that look like a crown of four sides from everywhere', () => {
    const g = treeShadowGeometry();
    const index = Array.from(g.getIndex()?.array ?? []);
    expect(index).toHaveLength(24);
    const roles = g.getAttribute('shape');
    // Crown from 2 to 10 m, widest at 4 m.
    const heights = [2, 4, 10];
    const at = (v: number): Point => {
      const role = roles.getX(v);
      const wide = role === 1 ? 3 : 0;
      return [roles.getY(v) * wide, heights[role] ?? 0, roles.getZ(v) * wide];
    };
    const crown: Triangle[] = [];
    for (let t = 0; t < 18; t += 3) crown.push([0, 1, 2].map((k) => at(index[t + k] as number)));
    const ring = [2, 3, 4, 5];
    const faces = ring.flatMap((v, i) =>
      [0, 1].map((apex) => [at(v), at(ring[(i + 1) % 4] as number), at(apex)]),
    );
    expect(alike(faces, crown)).toBeGreaterThan(0.99);
  });
});
