import { describe, expect, it } from 'vitest';
import { type ChunkId, chunkUvBounds } from '../../src/shared/chunk';
import { faceUvToSphere } from '../../src/shared/cubeSphere';
import type { Vec3 } from '../../src/shared/math';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import type { ChunkMeshData } from '../../src/world/faceMesh';
import {
  OCCLUSION_MIN_LOD,
  OCCLUSION_REACH_M,
  createOcclusion,
  occlusionOf,
} from '../../src/world/occlusion';
import { createPlanetGrid } from '../../src/world/planetGrid';
import { planetDetailFor } from '../../src/world/planetTerrain';
import { createTerrain } from '../../src/world/terrain';
import {
  chunkTouchesEdits,
  createTerrainChunkBuild,
  type TerrainChunkExtras,
} from '../../src/world/terrainChunk';
import { type TerrainEdit, createTerrainEditField } from '../../src/world/terrainEdits';
import { sharedPlanet } from '../support/sharedPlanet';

const SEED = 'deity';
const N = 33;
const base = createTerrain(SEED);
const grid = createPlanetGrid(128);
const planet = sharedPlanet(SEED, 128);
const detail = planetDetailFor(grid, planet.fields as never, base, SEED);
const builder = (extra: Partial<TerrainChunkExtras> = {}) =>
  createTerrainChunkBuild({ seed: SEED, radius: 1, resolution: N }, base, {
    ...{ grid, detail, fields: planet.fields as never },
    ...extra,
  } as TerrainChunkExtras);
const build = builder();

/** Occlusion by vertex of the surface (no skirt), keyed by its direction. */
function byPlace(mesh: ChunkMeshData): Map<string, number> {
  const out = new Map<string, number>();
  const { positions: p, occlusion } = mesh;
  for (let i = 0; i < N * N; i++) {
    const at = [p[3 * i], p[3 * i + 1], p[3 * i + 2]] as [number, number, number];
    const l = Math.hypot(...at);
    out.set(at.map((x) => (x / l).toFixed(5)).join(), (occlusion as Uint8Array)[i] as number);
  }
  return out;
}

/** Largest step between the chunks at the places they share, and how many of those there are. */
function seams(meshes: readonly ChunkMeshData[]): { shared: number; step: number; most: number } {
  const seen = new Map<string, number>();
  let [shared, step, most] = [0, 0, 0];
  for (const mesh of meshes) {
    for (const [key, o] of byPlace(mesh)) {
      const there = seen.get(key);
      most = Math.max(most, o);
      if (there === undefined) seen.set(key, o);
      else {
        shared++;
        step = Math.max(step, Math.abs(there - o));
      }
    }
  }
  return { shared, step, most };
}

const chunk = (face: number, lod: number, x: number, y: number): ChunkId =>
  ({ face, lod, x, y }) as ChunkId;

describe('occlusion of a place', () => {
  it('counts only the ground that rises on both sides, by how steeply', () => {
    expect(occlusionOf([])).toBe(0);
    expect(occlusionOf([-0.5, -0.1, 0, -2])).toBe(0);
    const at = [0.05, 0.1, 0.2, 0.4].map((s) => occlusionOf([s, s, s, s]));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(0);
    expect(occlusionOf([9, 9, 9, 9])).toBe(1);
    // A gully open along one axis is darker than flat land, lighter than a pit.
    expect(occlusionOf([0.2, 0, 0.1, 0.1])).toBeLessThan(occlusionOf([0.2, 0.2, 0.2, 0.2]));
  });

  /** Largest occlusion (0..255) in a chunk in the middle of face 4, on land of the height `land`. */
  const on = (land: (east: number, north: number) => number): number => {
    const id = chunk(4, 4, 8, 8);
    const at = ({ x, y }: Vec3): number => land(x * PLANET_RADIUS_M, y * PLANET_RADIUS_M);
    const { uMin, uMax, vMin, vMax } = chunkUvBounds(id);
    const o = createOcclusion((x, y, z) => at({ x, y, z }) / PLANET_RADIUS_M)(id, N, (i, j) => {
      const [u, v] = [i / (N - 1), j / (N - 1)];
      return (
        at(faceUvToSphere(4, uMin + u * (uMax - uMin), vMin + v * (vMax - vMin))) / PLANET_RADIUS_M
      );
    });
    return 255 * Math.max(...o);
  };

  it('is 0 on flat land, on an even slope and on a ridge, and high in a valley', () => {
    const steep = 0.35;
    expect(on(() => 50)).toBe(0);
    expect(on((e) => 900 + steep * e)).toBeLessThan(6);
    const ridge = on((e) => 900 - steep * Math.abs(e - 200));
    const valley = on((e) => 100 + steep * Math.abs(e - 200));
    expect(ridge).toBeLessThan(6);
    expect(valley).toBeGreaterThan(60);
  });

  it('is smooth between the nodes of its lattice: no kink and no grid to see', () => {
    // One pit, seen by a chunk with 8 vertices between two nodes (lod 6: 4 cells, 33 vertices).
    const id = chunk(4, 6, 32, 32);
    const { uMin, uMax, vMin, vMax } = chunkUvBounds(id);
    const at = (i: number, j: number): Vec3 =>
      faceUvToSphere(4, uMin + (i / 32) * (uMax - uMin), vMin + (j / 32) * (vMax - vMin));
    const middle = at(16, 16);
    const land = ({ x, y, z }: Vec3): number =>
      0.01 + 0.4 * Math.hypot(x - middle.x, y - middle.y, z - middle.z);
    const o = createOcclusion((x, y, z) => land({ x, y, z }))(id, N, (i, j) => land(at(i, j)));
    const line = Array.from({ length: N }, (_, i) => o[16 * N + i] as number);
    const steps = line.slice(1).map((v, i) => v - (line[i] as number));
    const bends = steps.slice(1).map((v, i) => Math.abs(v - (steps[i] as number)));
    const rise = Math.max(...line) - Math.min(...line);
    expect(rise).toBeGreaterThan(0.1);
    expect(Math.max(...steps.map(Math.abs))).toBeLessThan(0.1 * rise);
    expect(Math.max(...bends)).toBeLessThan(0.025 * rise);
  });

  it('takes the sea for level: the bed under it is no valley', () => {
    expect(on((e) => -200 + 0.3 * Math.abs(e - 200))).toBe(0);
  });
});

describe('occlusion of the chunks (M3-32)', () => {
  it('is there from the lods near enough to show it, and the same every time', () => {
    for (let lod = 0; lod < OCCLUSION_MIN_LOD; lod++) {
      expect(build(chunk(1, lod, 0, 0)).occlusion).toBeUndefined();
    }
    const id = chunk(1, 5, 11, 20);
    const once = build(id).occlusion as Uint8Array;
    build(chunk(3, 4, 2, 2));
    expect(build(id).occlusion).toEqual(once);
    // The skirt hangs from the edge in its light.
    expect(once.length * 3).toBe(build(id).positions.length);
    expect(builder({ overlay: { id: 'height' } } as never)(id).occlusion).toBeUndefined();
  });

  it.each([3, 4, 5, 6])('has no seams between chunks of lod %i', (lod) => {
    const at = Math.floor(0.4 * 2 ** lod);
    const meshes = [0, 1, 2, 3, 4, 5].flatMap((face) =>
      [0, 1].flatMap((dx) => [0, 1].map((dy) => build(chunk(face, lod, at + dx, at + dy)))),
    );
    const { shared, step, most } = seams(meshes);
    expect(shared).toBeGreaterThan(6 * 4 * (N - 2));
    expect(step).toBeLessThanOrEqual(1);
    expect(most).toBeGreaterThan(20);
  });

  it.each([3, 5])('has none at the edges and corners of the cube either, lod %i', (lod) => {
    const last = 2 ** lod - 1;
    const half = last >> 1;
    const meshes = [0, 1, 2, 3, 4, 5].flatMap((face) =>
      [0, half, last].flatMap((x) => [0, half, last].map((y) => build(chunk(face, lod, x, y)))),
    );
    const { shared, step } = seams(meshes);
    // 12 edges with 3 chunks on either side.
    expect(shared).toBeGreaterThan(1000);
    // Two of 255 within a few nodes of a corner, where three faces lay out the neighbours differently.
    expect(step).toBeLessThanOrEqual(2);
  });

  it('is the same at the shared vertices of all lods', () => {
    for (const face of [0, 2, 5]) {
      const meshes = [3, 4, 5, 6].map((lod) => {
        const at = Math.floor(0.3 * 2 ** lod);
        return build(chunk(face, lod, at, at));
      });
      const { shared, step } = seams(meshes);
      expect(shared).toBeGreaterThan(2 * 100);
      expect(step).toBeLessThanOrEqual(1);
    }
  });

  it('follows an edit at once, also in chunks beside it, and nowhere else', () => {
    const lod = 6;
    // Land well above the sea, near the middle of a side of its chunk.
    const land = (x: number, y: number): Vec3 =>
      faceUvToSphere(1, (2 * x) / 64 - 1, (2 * (y + 0.5)) / 64 - 1);
    let spot: [number, number] | null = null;
    for (let x = 6; x < 58 && !spot; x++) {
      for (let y = 6; y < 58 && !spot; y++) {
        const d = land(x, y);
        const h = base.heightAt(d.x, d.y, d.z) * PLANET_RADIUS_M;
        const mesh = build(chunk(1, lod, x, y));
        const heights = Array.from({ length: N * N }, (_, i) =>
          Math.hypot(...([0, 1, 2].map((k) => mesh.positions[3 * i + k]) as [number])),
        );
        if (h > 0 && Math.min(...heights) > 1 + 30 / PLANET_RADIUS_M) spot = [x, y];
      }
    }
    const [x, y] = spot as unknown as [number, number];
    // A pit whose rim ends 20 m inside chunk `x`: the ground of `x - 1` is not touched by it.
    const inside = land(x + 0.5, y);
    const edge = land(x, y);
    const wide = Math.hypot(inside.x - edge.x, inside.y - edge.y, inside.z - edge.z);
    const pit: TerrainEdit = {
      center: inside,
      radius: wide - 20 / PLANET_RADIUS_M,
      metres: -28,
    };
    const field = createTerrainEditField();
    const edited = builder({ terrainEdits: field });
    const around = [-3, -2, -1, 0, 1, 2, 3].flatMap((dx) =>
      [-3, -2, -1, 0, 1, 2, 3].map((dy) => chunk(1, lod, x + dx, y + dy)),
    );
    const before = around.map((id) => edited(id));
    field.set([pit]);
    const after = around.map((id) => edited(id));
    let beside = 0;
    around.forEach((id, i) => {
      const now = after[i]?.occlusion as Uint8Array;
      const changed = !!before[i]?.occlusion?.some((o, k) => o !== now[k]);
      // The scene rebuilds exactly the chunks this names.
      if (changed) expect(chunkTouchesEdits(id, N, [pit])).toBe(true);
      const moved = before[i]?.positions.some((v, k) => v !== after[i]?.positions[k]);
      if (changed && !moved) beside++;
    });
    expect(beside).toBeGreaterThan(0);
    const { step, shared } = seams(after);
    expect(shared).toBeGreaterThan(1000);
    expect(step).toBeLessThanOrEqual(1);
    const darker = after[24]?.occlusion?.some((o, k) => o > (before[24]?.occlusion?.[k] ?? 0) + 20);
    expect(darker).toBe(true);
  });

  it('reads no ground farther off than it says', () => {
    for (const id of [chunk(1, 6, 30, 30), chunk(4, 4, 0, 15), chunk(2, 3, 0, 3)]) {
      const near = [...byPlace(build(id)).keys()].map((k) => k.split(',').map(Number) as number[]);
      let far = 0;
      createOcclusion((x, y, z) => {
        const d = Math.min(...near.map(([a = 0, b = 0, c = 0]) => Math.hypot(a - x, b - y, c - z)));
        far = Math.max(far, d * PLANET_RADIUS_M);
        return 0.01;
      })(id, N, () => 0.01);
      expect(far).toBeGreaterThan(0);
      expect(far).toBeLessThanOrEqual(OCCLUSION_REACH_M);
    }
  });
});
