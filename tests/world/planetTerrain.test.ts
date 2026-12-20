import { beforeAll, describe, expect, it } from 'vitest';
import { chunkKey, type ChunkId } from '../../src/shared/chunk';
import { FACES, sphereToFaceUv } from '../../src/shared/cubeSphere';
import { createRng } from '../../src/shared/rng';
import { BIOME_COLORS_LINEAR, Biome } from '../../src/world/biomes';
import {
  createChunkWorkerHandler,
  mergeChunkShared,
  type ChunkWorkerResponse,
} from '../../src/world/chunkWorkerProtocol';
import { buildChunkMesh, type ChunkMeshData } from '../../src/world/faceMesh';
import { generatePlanet, type PlanetData } from '../../src/world/planet';
import { PlanetGrid } from '../../src/world/planetGrid';
import {
  LAKE_BED_MARGIN_M,
  LAKE_WEIGHT_FULL,
  PLANET_DETAIL_FIELDS,
  computePlanetDetailData,
  createPlanetDetail,
  createPlanetTerrain,
  planetDetailFields,
  planetDetailFor,
  planetDetailFromData,
  primePlanetDetail,
  type PlanetDetail,
} from '../../src/world/planetTerrain';
import { RIVER_SEGMENT_STRIDE } from '../../src/world/riverNetwork';
import { createTerrain, type Terrain } from '../../src/world/terrain';
import { createTerrainChunkBuild } from '../../src/world/terrainChunk';
import { createConfigurableSyncBuilder } from '../../src/workers/chunkWorkerClient';
import { metresToElevation } from '../../src/shared/scale';

const SEED = 'deity';
let data: PlanetData;
let grid: PlanetGrid;
let base: Terrain;
let detail: PlanetDetail;
let planet: Terrain;

beforeAll(() => {
  data = generatePlanet(SEED, { gridN: 128 });
  grid = PlanetGrid.fromBuffers(data.grid);
  base = createTerrain(SEED);
  detail = createPlanetDetail(grid, fieldsOf(data), base, SEED);
  planet = createPlanetTerrain(base, detail);
}, 30_000);

function fieldsOf(d: PlanetData): NonNullable<ReturnType<typeof planetDetailFields>> {
  const f = planetDetailFields(d.fields as never, d.cellCount);
  if (!f) throw new Error('missing fields');
  return f;
}

const center = (c: number): [number, number, number] => [
  grid.centers[3 * c] as number,
  grid.centers[3 * c + 1] as number,
  grid.centers[3 * c + 2] as number,
];

/** Cells within ~2 cells of any river segment (carving and river water may apply). */
function riverInfluenced(): Uint8Array {
  const out = new Uint8Array(grid.cellCount);
  const r = detail.rivers;
  for (let c = 0; c < grid.cellCount; c++) {
    if ((r.bucketStart[c + 1] as number) > (r.bucketStart[c] as number)) {
      out[c] = 1;
      for (let m = 0; m < 8; m++) {
        const nb = grid.neighbours[c * 8 + m] as number;
        if (nb >= 0) out[nb] = 1;
      }
    }
  }
  return out;
}

/** Cells that are lakes or next to one. */
function lakeInfluenced(): Uint8Array {
  const out = new Uint8Array(grid.cellCount);
  for (let c = 0; c < grid.cellCount; c++) {
    if ((data.fields.lakeId[c] as number) < 0) continue;
    out[c] = 1;
    for (let m = 0; m < 8; m++) {
      const nb = grid.neighbours[c * 8 + m] as number;
      if (nb >= 0) out[nb] = 1;
    }
  }
  return out;
}

describe('planet elevation = noise + interpolated correction', () => {
  it('noise and elevationBase agree at cell centres', () => {
    for (let c = 0; c < grid.cellCount; c += 7) {
      const [x, y, z] = center(c);
      expect(
        Math.abs(base.elevationAt(x, y, z) - (data.fields.elevationBase[c] as number)),
      ).toBeLessThan(1e-6);
    }
  });

  it('reproduces the eroded elevation at cell centres away from rivers and lakes', () => {
    const rivers = riverInfluenced();
    const lakes = lakeInfluenced();
    let checked = 0;
    for (let c = 0; c < grid.cellCount; c += 3) {
      if (rivers[c] || lakes[c]) continue;
      const [x, y, z] = center(c);
      expect(
        Math.abs(planet.elevationAt(x, y, z) - (data.fields.elevation[c] as number)),
      ).toBeLessThan(1e-6);
      checked++;
    }
    expect(checked).toBeGreaterThan(20_000);
  });

  it('is exactly the noise terrain when nothing was eroded (zero correction, no water)', () => {
    const f = fieldsOf(data);
    const flat: typeof f = {
      ...f,
      elevation: f.elevationBase.slice(),
      lakeId: new Int32Array(grid.cellCount).fill(-1),
      river: new Uint8Array(grid.cellCount),
    };
    const t = createPlanetTerrain(base, createPlanetDetail(grid, flat, base, SEED));
    const rng = createRng(1);
    for (let s = 0; s < 3000; s++) {
      const x = rng.next() * 2 - 1;
      const y = rng.next() * 2 - 1;
      const z = rng.next() * 2 - 1;
      const l = Math.hypot(x, y, z);
      expect(t.elevationAt(x / l, y / l, z / l)).toBe(base.elevationAt(x / l, y / l, z / l));
    }
  });

  it('keeps fine noise detail between cell centres', () => {
    // Away from water, planet - noise is the smooth correction: tiny steps change both alike.
    const rivers = riverInfluenced();
    const lakes = lakeInfluenced();
    const rng = createRng(2);
    let checked = 0;
    for (let s = 0; s < 2000 && checked < 500; s++) {
      const c = Math.floor(rng.next() * grid.cellCount);
      if (rivers[c] || lakes[c]) continue;
      const [x, y, z] = center(c);
      const d = 1e-4;
      const a = planet.elevationAt(x, y, z) - base.elevationAt(x, y, z);
      const bx = x + d;
      const l = Math.hypot(bx, y, z);
      const b = planet.elevationAt(bx / l, y / l, z / l) - base.elevationAt(bx / l, y / l, z / l);
      expect(Math.abs(a - b)).toBeLessThan(0.01);
      checked++;
    }
    expect(checked).toBe(500);
  });

  it('is continuous across every face edge', () => {
    // Points straddling the 12 cube edges.
    let pairs = 0;
    for (let a = 0; a < 3; a++) {
      for (let b = a + 1; b < 3; b++) {
        const along = 3 - a - b;
        for (const sa of [-1, 1]) {
          for (const sb of [-1, 1]) {
            for (let k = 1; k < 40; k++) {
              const t = -1 + (2 * k) / 40;
              const p = [0, 0, 0];
              p[a] = sa;
              p[b] = sb;
              p[along] = t;
              const across = [0, 0, 0];
              across[a] = sa;
              across[b] = -sb;
              const eps = 1e-9;
              const q = (s: number): [number, number, number] => {
                const v = [
                  (p[0] as number) + s * (across[0] as number),
                  (p[1] as number) + s * (across[1] as number),
                  (p[2] as number) + s * (across[2] as number),
                ];
                const l = Math.hypot(v[0] as number, v[1] as number, v[2] as number);
                return [(v[0] as number) / l, (v[1] as number) / l, (v[2] as number) / l];
              };
              const [x0, y0, z0] = q(-eps);
              const [x1, y1, z1] = q(eps);
              expect(sphereToFaceUv({ x: x0, y: y0, z: z0 }).face).not.toBe(
                sphereToFaceUv({ x: x1, y: y1, z: z1 }).face,
              );
              const e0 = planet.elevationAt(x0, y0, z0);
              const e1 = planet.elevationAt(x1, y1, z1);
              expect(Math.abs(e0 - e1)).toBeLessThan(1e-6);
              const c0 = new Float32Array(3);
              const c1 = new Float32Array(3);
              planet.colorAt(x0, y0, z0, c0, 0);
              planet.colorAt(x1, y1, z1, c1, 0);
              for (let i = 0; i < 3; i++)
                expect(Math.abs((c0[i] as number) - (c1[i] as number))).toBeLessThan(1e-5);
              pairs++;
            }
          }
        }
      }
    }
    expect(pairs).toBe(12 * 39);
  });

  it('stays within the camera/LOD height bounds [0, landRelief]', () => {
    const rng = createRng(4);
    for (let s = 0; s < 20_000; s++) {
      const x = rng.next() * 2 - 1;
      const y = rng.next() * 2 - 1;
      const z = rng.next() * 2 - 1;
      const l = Math.hypot(x, y, z);
      const h = planet.heightAt(x / l, y / l, z / l);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThanOrEqual(base.params.landRelief);
      const e = planet.elevationAt(x / l, y / l, z / l);
      expect(e).toBeGreaterThanOrEqual(-1);
      expect(e).toBeLessThanOrEqual(1);
    }
  });
});

describe('rivers in the chunk terrain', () => {
  /** Point on sub-segment `g` at parameter t, plus `side` chord units perpendicular. */
  function segmentPoint(g: number, t: number, side = 0): [number, number, number] {
    const s = detail.rivers.segments;
    const o = g * RIVER_SEGMENT_STRIDE;
    const ax = s[o] as number;
    const ay = s[o + 1] as number;
    const az = s[o + 2] as number;
    const dx = (s[o + 3] as number) - ax;
    const dy = (s[o + 4] as number) - ay;
    const dz = (s[o + 5] as number) - az;
    let x = ax + dx * t;
    let y = ay + dy * t;
    let z = az + dz * t;
    if (side !== 0) {
      // p x d is perpendicular to the segment and tangent to the sphere.
      const px = y * dz - z * dy;
      const py = z * dx - x * dz;
      const pz = x * dy - y * dx;
      const pl = Math.hypot(px, py, pz);
      x += (px / pl) * side;
      y += (py / pl) * side;
      z += (pz / pl) * side;
    }
    const l = Math.hypot(x, y, z);
    return [x / l, y / l, z / l];
  }
  const surface = (x: number, y: number, z: number): number =>
    base.elevationAt(x, y, z) + grid.sampleField(detail.correction, x, y, z);

  it('lowers heights on channel centrelines and leaves land far from rivers untouched', () => {
    const r = detail.rivers;
    let lowered = 0;
    let land = 0;
    for (let g = 0; g < r.segmentCount; g += 3) {
      const [x, y, z] = segmentPoint(g, 0.5);
      const before = surface(x, y, z);
      const w = grid.sampleField(detail.lakeWeight, x, y, z);
      if (before <= 0 || w > 0.25) continue;
      land++;
      const after = planet.elevationAt(x, y, z);
      expect(after).toBeLessThanOrEqual(before);
      if (after < before - 1e-6) lowered++;
      // Two cells to the side: no carving there (unless another river passes nearby).
      const far = segmentPoint(g, 0.5, 2.2 * (Math.PI / 2 / grid.n));
      const cell = grid.cellOf(far[0], far[1], far[2]);
      if ((r.bucketStart[cell + 1] as number) === (r.bucketStart[cell] as number)) {
        const fw = grid.sampleField(detail.lakeWeight, far[0], far[1], far[2]);
        if (fw <= 0.25) expect(planet.elevationAt(...far)).toBe(surface(...far));
      }
    }
    expect(land).toBeGreaterThan(500);
    // Most land centreline points are carved (the rest lie in terrain already below the bed).
    expect(lowered / land).toBeGreaterThan(0.9);
  });

  it('never carves the ocean', () => {
    const rng = createRng(8);
    let ocean = 0;
    for (let g = 0; g < detail.rivers.segmentCount && ocean < 2000; g++) {
      for (let k = 0; k < 4; k++) {
        const side = (rng.next() * 2 - 1) * 0.5 * (Math.PI / 2 / grid.n);
        const p = segmentPoint(g, rng.next(), side);
        const before = surface(...p);
        if (before > 0) continue;
        ocean++;
        if (grid.sampleField(detail.lakeWeight, ...p) > 0.25) continue;
        expect(planet.elevationAt(...p)).toBe(before);
        expect(planet.heightAt(...p)).toBe(0);
      }
    }
    expect(ocean).toBeGreaterThan(100);
  });

  it('paints river channels with water colour', () => {
    const out = new Float32Array(3);
    let wet = 0;
    let land = 0;
    for (let g = 0; g < detail.rivers.segmentCount; g += 5) {
      const p = segmentPoint(g, 0.5);
      if (planet.elevationAt(...p) <= 0) continue;
      land++;
      planet.colorAt(...p, out, 0);
      // Water is blue: blue channel dominates red (no land biome colour does).
      if ((out[2] as number) > (out[0] as number) * 2) wet++;
    }
    expect(land).toBeGreaterThan(300);
    expect(wet / land).toBeGreaterThan(0.95);
  });
});

describe('lakes in the chunk terrain', () => {
  it('puts lake beds below the lake level inside lakes', () => {
    const margin = metresToElevation(LAKE_BED_MARGIN_M, base.params.landRelief);
    const rng = createRng(6);
    let checked = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      if ((data.fields.lakeId[c] as number) < 0) continue;
      const level = data.fields.lakeLevel[c] as number;
      const [x, y, z] = center(c);
      expect(planet.elevationAt(x, y, z)).toBeLessThanOrEqual(level - margin + 1e-6);
      // Random points within half a cell where the lake weight is full.
      for (let k = 0; k < 4; k++) {
        const off = 0.5 * (Math.PI / 2 / grid.n);
        const px = x + (rng.next() * 2 - 1) * off;
        const py = y + (rng.next() * 2 - 1) * off;
        const pz = z + (rng.next() * 2 - 1) * off;
        const l = Math.hypot(px, py, pz);
        const w = grid.sampleField(detail.lakeWeight, px / l, py / l, pz / l);
        if (w < LAKE_WEIGHT_FULL) continue;
        const lvl = grid.sampleField(detail.lakeSurface, px / l, py / l, pz / l);
        expect(planet.elevationAt(px / l, py / l, pz / l)).toBeLessThanOrEqual(lvl - margin + 1e-6);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(500);
  });

  it('colours lake water', () => {
    const out = new Float32Array(3);
    let lakes = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      if ((data.fields.lakeId[c] as number) < 0) continue;
      planet.colorAt(...center(c), out, 0);
      expect(out[2] as number).toBeGreaterThan((out[0] as number) * 2);
      lakes++;
    }
    expect(lakes).toBeGreaterThan(100);
  });
});

/** True when every neighbour of `c` satisfies `pred` (the colour warp moves < 1 cell). */
function allNeighbours(c: number, pred: (nb: number) => boolean): boolean {
  for (let m = 0; m < 8; m++) {
    const nb = grid.neighbours[c * 8 + m] as number;
    if (nb >= 0 && !pred(nb)) return false;
  }
  return true;
}

describe('colours from the climate biome', () => {
  it('uses the cell biome colour inside uniform land areas (no rock, no water)', () => {
    const rivers = riverInfluenced();
    const lakes = lakeInfluenced();
    const out = new Float32Array(3);
    let checked = 0;
    for (let c = 0; c < grid.cellCount; c += 2) {
      const e = data.fields.elevation[c] as number;
      if (e <= 0.01 || e > 0.3 || rivers[c] || lakes[c]) continue;
      const b = data.fields.biome[c] as number;
      const same = (nb: number): boolean =>
        data.fields.biome[nb] === b && (data.fields.elevation[nb] as number) > 0;
      if (!allNeighbours(c, same)) continue;
      planet.colorAt(...center(c), out, 0);
      for (let i = 0; i < 3; i++)
        expect(out[i]).toBeCloseTo(BIOME_COLORS_LINEAR[3 * b + i] as number, 5);
      expect(planet.biomeAt(...center(c))).toBe(b);
      checked++;
    }
    expect(checked).toBeGreaterThan(1500);
  });

  it('blends smoothly between neighbouring cells of different biomes', () => {
    const rivers = riverInfluenced();
    const lakes = lakeInfluenced();
    const a = new Float32Array(3);
    const b = new Float32Array(3);
    let checked = 0;
    for (let c = 0; c < grid.cellCount && checked < 200; c++) {
      const e = data.fields.elevation[c] as number;
      if (e <= 0.01 || e > 0.3 || rivers[c] || lakes[c]) continue;
      const nb = grid.neighbours[c * 8] as number; // east, same face or across an edge
      if (nb < 0 || data.fields.biome[nb] === data.fields.biome[c]) continue;
      const en = data.fields.elevation[nb] as number;
      if (en <= 0.01 || en > 0.3 || rivers[nb] || lakes[nb]) continue;
      // Walk from c to its neighbour: colour changes in small steps (no blocky cell edge).
      const [x0, y0, z0] = center(c);
      const [x1, y1, z1] = center(nb);
      let maxStep = 0;
      const steps = 40;
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const x = x0 + (x1 - x0) * t;
        const y = y0 + (y1 - y0) * t;
        const z = z0 + (z1 - z0) * t;
        const l = Math.hypot(x, y, z);
        planet.colorAt(x / l, y / l, z / l, b, 0);
        if (k > 0) {
          for (let i = 0; i < 3; i++)
            maxStep = Math.max(maxStep, Math.abs((b[i] as number) - (a[i] as number)));
        }
        a.set(b);
      }
      const jump = Math.max(
        ...[0, 1, 2].map((i) =>
          Math.abs(
            (BIOME_COLORS_LINEAR[3 * (data.fields.biome[c] as number) + i] as number) -
              (BIOME_COLORS_LINEAR[3 * (data.fields.biome[nb] as number) + i] as number),
          ),
        ),
      );
      expect(maxStep).toBeLessThan(jump / 8 + 1e-3);
      checked++;
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('keeps the ocean depth gradient and sea ice', () => {
    const out = new Float32Array(3);
    let ice = 0;
    for (let c = 0; c < grid.cellCount; c += 5) {
      const e = data.fields.elevation[c] as number;
      if (e > -0.05) continue;
      planet.colorAt(...center(c), out, 0);
      const b = data.fields.biome[c] as number;
      if (b === Biome.SeaIce) {
        // Ice cells surrounded by ice: ice colour.
        if (allNeighbours(c, (nb) => data.fields.biome[nb] === Biome.SeaIce)) {
          expect(out[0]).toBeCloseTo(BIOME_COLORS_LINEAR[3 * Biome.SeaIce] as number, 5);
          ice++;
        }
      } else {
        const ref = new Float32Array(3);
        base.colorAt(...center(c), ref, 0);
        // Same depth gradient as M1-04 in open ocean (no sea ice nearby).
        if (allNeighbours(c, (nb) => data.fields.biome[nb] !== Biome.SeaIce)) {
          const t = Math.abs(base.elevationAt(...center(c)) - e) < 1e-6;
          if (t) for (let i = 0; i < 3; i++) expect(out[i]).toBeCloseTo(ref[i] as number, 5);
        }
      }
    }
    expect(ice).toBeGreaterThan(10);
  });
});

describe('determinism and purity', () => {
  it('rebuilding the detail gives identical results, independent of query order', () => {
    const again = createPlanetTerrain(
      createTerrain(SEED),
      createPlanetDetail(grid, fieldsOf(data), createTerrain(SEED), SEED),
    );
    const rng = createRng(9);
    const pts: [number, number, number][] = [];
    for (let s = 0; s < 500; s++) {
      const k = Math.floor(rng.next() * detail.rivers.nodeCount);
      const x = (detail.rivers.nodePos[3 * k] as number) + (rng.next() - 0.5) * 0.01;
      const y = (detail.rivers.nodePos[3 * k + 1] as number) + (rng.next() - 0.5) * 0.01;
      const z = (detail.rivers.nodePos[3 * k + 2] as number) + (rng.next() - 0.5) * 0.01;
      const l = Math.hypot(x, y, z);
      pts.push([x / l, y / l, z / l]);
    }
    const a = pts.map((p) => planet.elevationAt(...p));
    const b = [...pts]
      .reverse()
      .map((p) => again.elevationAt(...p))
      .reverse();
    expect(b).toEqual(a);
    const ca = new Float32Array(3);
    const cb = new Float32Array(3);
    for (const p of pts) {
      planet.colorAt(...p, ca, 0);
      again.heightAt(p[0] + 0, p[1], p[2]);
      again.colorAt(...p, cb, 0);
      expect(cb).toEqual(ca);
    }
  });

  it('uses a primed (worker-built) detail and validates detail data against the grid', () => {
    const fields = { ...data.fields } as never;
    const built = planetDetailFromData(
      grid,
      computePlanetDetailData(grid, fieldsOf(data), base, SEED),
      SEED,
    );
    expect(primePlanetDetail(grid, fields, base, SEED, built)).toBe(true);
    expect(planetDetailFor(grid, fields, base, SEED)).toBe(built);
    expect(primePlanetDetail(grid, {} as never, base, SEED, built)).toBe(false);
    const small = PlanetGrid.fromBuffers(generatePlanet(SEED, { gridN: 8 }).grid);
    expect(() => planetDetailFromData(small, built, SEED)).toThrow(RangeError);
  });

  it('memoizes the detail per grid and field arrays', () => {
    const fields = data.fields as never;
    const d1 = planetDetailFor(grid, fields, base, SEED);
    expect(d1).not.toBeNull();
    expect(planetDetailFor(grid, fields, base, SEED)).toBe(d1);
    expect(
      planetDetailFor(grid, { ...data.fields, river: undefined } as never, base, SEED),
    ).toBeNull();
  });
});

describe('planet-aware chunks', () => {
  const config = { seed: SEED, radius: 1, resolution: 17 };

  /** A lod-6 chunk on a river, and its east neighbour. */
  function riverChunks(): ChunkId[] {
    const r = detail.rivers;
    const k = Math.floor(r.nodeCount / 2);
    const fu = sphereToFaceUv({
      x: r.nodePos[3 * k] as number,
      y: r.nodePos[3 * k + 1] as number,
      z: r.nodePos[3 * k + 2] as number,
    });
    const n = 64;
    const x = Math.min(n - 2, Math.floor(((fu.u + 1) / 2) * n));
    const y = Math.floor(((fu.v + 1) / 2) * n);
    return [
      { face: fu.face, lod: 6, x, y },
      { face: fu.face, lod: 6, x: x + 1, y },
    ];
  }

  it('has no seams: shared vertices match in position, normal and colour (all faces, lod 1)', () => {
    const key = (a: Float32Array, i: number): string =>
      `${a[3 * i]},${a[3 * i + 1]},${a[3 * i + 2]}`;
    const res = 17;
    const byPos = new Map<string, string>();
    let shared = 0;
    for (const face of FACES) {
      for (let y = 0; y < 2; y++) {
        for (let x = 0; x < 2; x++) {
          const m = buildChunkMesh(
            { face, lod: 1, x, y },
            { resolution: res, heightFn: planet.heightAt, colorFn: planet.colorAt },
          );
          for (let i = 0; i < res * res; i++) {
            const k = key(m.positions, i);
            const attrs = `${key(m.normals, i)}|${key(m.colors as Float32Array, i)}`;
            const prev = byPos.get(k);
            if (prev !== undefined) {
              shared++;
              expect(attrs).toBe(prev);
            } else byPos.set(k, attrs);
          }
        }
      }
    }
    expect(shared).toBeGreaterThan((6 * 4 * 4 * (res - 2)) / 2);
  });

  it('has no seams between neighbouring chunks on a river (lod 6)', () => {
    const [a, b] = riverChunks() as [ChunkId, ChunkId];
    const build = createTerrainChunkBuild(config, base, { detail });
    const ma = build(a);
    const mb = build(b);
    const res = config.resolution;
    for (let k = 0; k < res; k++) {
      const ia = k * res + res - 1; // u = 1 edge of a
      const ib = k * res; // u = 0 edge of b
      for (let i = 0; i < 3; i++) {
        expect(ma.positions[3 * ia + i]).toBe(mb.positions[3 * ib + i]);
        expect(ma.normals[3 * ia + i]).toBe(mb.normals[3 * ib + i]);
        expect((ma.colors as Float32Array)[3 * ia + i]).toBe(
          (mb.colors as Float32Array)[3 * ib + i],
        );
      }
    }
  });

  it('the worker handler builds the same planet-aware chunks as the sync path', () => {
    const out: ChunkWorkerResponse[] = [];
    const handle = createChunkWorkerHandler((msg) => out.push(msg));
    handle({ type: 'init', config });
    const fields = Object.fromEntries(
      PLANET_DETAIL_FIELDS.map((name) => [name, data.fields[name]]),
    );
    handle({
      type: 'configure',
      epoch: 1,
      shared: { planetGridN: data.gridN, fields, planetDetail: true },
    });
    const ids = [...riverChunks(), { face: 2, lod: 1, x: 1, y: 0 } as ChunkId];
    for (const id of ids) handle({ type: 'build', key: chunkKey(id), id, epoch: 1 });
    const sync = createTerrainChunkBuild(config, base, { detail });
    const plain = createTerrainChunkBuild(config, base);
    const syncBuilder = createConfigurableSyncBuilder(config, {}, base, () => grid);
    syncBuilder.configure({ planetGridN: data.gridN, fields, planetDetail: true });
    syncBuilder.setWanted(ids);
    const polled: ChunkMeshData[] = [];
    for (let i = 0; i < 10 && polled.length < ids.length; i++) polled.push(...syncBuilder.poll());
    expect(out).toHaveLength(ids.length);
    out.forEach((msg, i) => {
      expect(msg.type).toBe('built');
      if (msg.type !== 'built') return;
      const ref = sync(ids[i] as ChunkId);
      expect(msg.mesh.positions).toEqual(ref.positions);
      expect(msg.mesh.normals).toEqual(ref.normals);
      expect(msg.mesh.colors).toEqual(ref.colors);
      expect((polled[i] as ChunkMeshData).positions).toEqual(ref.positions);
      expect((polled[i] as ChunkMeshData).colors).toEqual(ref.colors);
    });
    // The river chunk differs from the noise-only chunk (carving / correction / colours).
    const first = out[0];
    if (first?.type === 'built') {
      expect(first.mesh.positions).not.toEqual(plain(ids[0] as ChunkId).positions);
    }
  });

  it('planetDetail is merged like other shared keys', () => {
    expect(mergeChunkShared({}, { planetDetail: true }).planetDetail).toBe(true);
    expect(mergeChunkShared({ planetDetail: true }, { overlay: null }).planetDetail).toBe(true);
  });
});
