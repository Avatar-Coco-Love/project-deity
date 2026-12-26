import { beforeAll, describe, expect, it } from 'vitest';
import { chunkKey, chunkUvBounds, type ChunkId } from '../../src/shared/chunk';
import { FACES, faceUvToSphere, sphereToFaceUv } from '../../src/shared/cubeSphere';
import { createRng } from '../../src/shared/rng';
import { BIOME_COLORS_LINEAR, Biome } from '../../src/world/biomes';
import {
  createChunkWorkerHandler,
  mergeChunkShared,
  type ChunkWorkerResponse,
} from '../../src/world/chunkWorkerProtocol';
import {
  TEMPERATURE_SCALE,
  buildChunkMesh,
  drawnLocalWaterAt,
  drawnWaterWithSkirtAt,
  skirtDrops,
  vertexWaterDepth,
  type ChunkMeshData,
} from '../../src/world/faceMesh';
import {
  forEachGridTriangle,
  interiorBarycentrics,
  isDryVertex,
  scanDryTriangles,
  sphereLakeTestAt,
  vertexRadius,
} from './drawnWaterHelpers';
import { type PlanetData } from '../../src/world/planet';
import { PlanetGrid } from '../../src/world/planetGrid';
import { fieldSlopes, sampleSmooth } from '../../src/world/planetGridSmooth';
import {
  COLOR_DETAIL_MIN_SPACINGS,
  COLOR_DETAIL_OCTAVES,
  COLOR_DETAIL_WAVELENGTH_M,
  COLOR_SMOOTH_PASSES,
  HEIGHT_SLOPE_FIELDS,
  LAKE_BANK_RISE_M,
  LAKE_BED_MARGIN_M,
  LAKE_SHELF_DEPTH_M,
  LAKE_SHORE_DIST_MAX_M,
  LAKE_SHORE_EXACT_M,
  LAKE_SHORE_SLOPE,
  LAKE_WEIGHT_SURE,
  PLANET_DETAIL_FIELDS,
  RIVER_EDGE_M,
  computePlanetDetailData,
  createPlanetDetail,
  createPlanetTerrain,
  planetDetailFields,
  planetDetailDataFor,
  planetDetailFor,
  planetDetailFromData,
  primePlanetDetail,
  smoothCellFields,
  chunkVertexSpacing,
  colorDetailWeights,
  coastSupportMask,
  computeLakeShoreDistance,
  lakeShelfDepth,
  lakeShoreProfile,
  lakeShoreSupportMask,
  ribbonOpacity,
  riverCover,
  shapedWaterDepth,
  riverDrawWeight,
  type PlanetDetail,
  type PlanetTerrain,
} from '../../src/world/planetTerrain';
import {
  FIRST_SEASON,
  createSurfaceSample,
  sampleChunkSurface,
  type SurfaceSample,
} from '../../src/world/chunkSurface';
import { RIVER_ICE_START_C, freshIceCover } from '../../src/render/seasons';
import { waterTransmittance } from '../../src/render/water';
import { RIVER_SEGMENT_STRIDE } from '../../src/world/riverNetwork';
import { createTerrain, type Terrain } from '../../src/world/terrain';
import { NO_CLIMATE_TEMPERATURE, createTerrainChunkBuild } from '../../src/world/terrainChunk';
import { FLOW_LAKE, FLOW_SEA, lakeShare, riverShare } from '../../src/world/waterFlow';
import { TERRAIN_ELEVATION_OVERLAY } from '../../src/world/overlay';
import { createConfigurableSyncBuilder } from '../../src/workers/chunkWorkerClient';
import { metresToElevation } from '../../src/shared/scale';
import { cliffOffset, cliffProfile } from '../../src/world/coastDetail';
import { CoastType } from '../../src/world/planet';
import { sharedPlanet } from '../support/sharedPlanet';
import { fastExpect } from '../support/fastExpect';

const SEED = 'deity';
let data: PlanetData;
let grid: PlanetGrid;
let base: Terrain;
let detail: PlanetDetail;
let planet: Terrain;

beforeAll(() => {
  data = sharedPlanet(SEED, 128);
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

const planetT = (): PlanetTerrain => planet as PlanetTerrain;

/** The per-vertex noise detail the chunk terrain adds to the correction (M3-01). */
// Height-shaping fields are sampled with the C1 interpolant (M3-17).
const smoothAt = (
  field: Float32Array,
  slopes: Float32Array,
  x: number,
  y: number,
  z: number,
): number => sampleSmooth(grid, field, slopes, x, y, z);
const noiseAt = (x: number, y: number, z: number): number =>
  detail.noiseDetail.at(x, y, z, smoothAt(detail.uplift, detail.upliftSlopes, x, y, z));

const center = (c: number): [number, number, number] => [
  grid.centers[3 * c] as number,
  grid.centers[3 * c + 1] as number,
  grid.centers[3 * c + 2] as number,
];

/** Noise detail + correction + the M3-02 cliff profile: the height before lakes and channels. */
const cliffed = (x: number, y: number, z: number): number => {
  const e = noiseAt(x, y, z) + smoothAt(detail.correction, detail.correctionSlopes, x, y, z);
  const w = smoothAt(detail.coastCliff, detail.coastCliffSlopes, x, y, z);
  return e + cliffOffset(e, w, cliffProfile(base.params.landRelief));
};

/** Cells whose centre a cliff profile (M3-02) may move. */
function cliffInfluenced(c: number): boolean {
  return (detail.coastCliff[c] as number) > 0;
}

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

describe('planet elevation = noise detail + interpolated correction', () => {
  it('the noise detail at cell centres is elevationBase - tectonicElevation (M3-01)', () => {
    const f = data.fields;
    let checked = 0;
    for (let c = 0; c < grid.cellCount; c += 7) {
      const e = f.elevationBase[c] as number;
      if (Math.abs(e) >= 0.999) continue; // clamped
      const [x, y, z] = center(c);
      fastExpect(
        Math.abs(noiseAt(x, y, z) - (e - (f.tectonicElevation[c] as number))),
      ).toBeLessThan(1e-6);
      checked++;
    }
    expect(checked).toBeGreaterThan(10_000);
  });

  it('keeps the tectonic relief in the correction (not washed out by the noise base)', () => {
    // Mountain belts: the correction carries most of their height, the noise only detail.
    let n = 0;
    let corr = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      if ((data.fields.uplift[c] as number) < 0.3) continue;
      corr += detail.correction[c] as number;
      n++;
    }
    expect(n).toBeGreaterThan(100);
    // 0.41 before M3-12; distances now start at the true (sub-cell) plate boundary instead of
    // counting the boundary row of both plates as d = 0, so belts are ~half a cell narrower.
    expect(corr / n).toBeGreaterThan(0.36);
  });

  it('reproduces the eroded elevation at cell centres away from rivers and lakes', () => {
    const rivers = riverInfluenced();
    const lakes = lakeInfluenced();
    let checked = 0;
    for (let c = 0; c < grid.cellCount; c += 3) {
      if (rivers[c] || lakes[c] || cliffInfluenced(c)) continue;
      const [x, y, z] = center(c);
      fastExpect(
        Math.abs(planet.elevationAt(x, y, z) - (data.fields.elevation[c] as number)),
      ).toBeLessThan(1e-6);
      checked++;
    }
    expect(checked).toBeGreaterThan(20_000);
  });

  it('is exactly the noise detail when the planet adds nothing (zero correction, no water)', () => {
    const f = fieldsOf(data);
    const flat: typeof f = {
      ...f,
      elevation: f.elevationBase.slice(),
      tectonicElevation: new Float32Array(grid.cellCount),
      lakeId: new Int32Array(grid.cellCount).fill(-1),
      river: new Uint8Array(grid.cellCount),
      coast: new Uint8Array(grid.cellCount),
    };
    const t = createPlanetTerrain(base, createPlanetDetail(grid, flat, base, SEED));
    const rng = createRng(1);
    for (let s = 0; s < 3000; s++) {
      const x = rng.next() * 2 - 1;
      const y = rng.next() * 2 - 1;
      const z = rng.next() * 2 - 1;
      const l = Math.hypot(x, y, z);
      expect(t.elevationAt(x / l, y / l, z / l)).toBe(noiseAt(x / l, y / l, z / l));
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
      const a = planet.elevationAt(x, y, z) - noiseAt(x, y, z);
      const bx = x + d;
      const l = Math.hypot(bx, y, z);
      const b = planet.elevationAt(bx / l, y / l, z / l) - noiseAt(bx / l, y / l, z / l);
      expect(Math.abs(a - b)).toBeLessThan(0.01);
      checked++;
    }
    expect(checked).toBe(500);
  });

  it('carries the slopes of the four height fields in HEIGHT_SLOPE_FIELDS order (M3-17)', () => {
    const n = grid.cellCount;
    expect(detail.heightSlopes.length).toBe(8 * n);
    for (const [k, name] of HEIGHT_SLOPE_FIELDS.entries()) {
      const want = fieldSlopes(grid, detail[name]);
      expect(detail.heightSlopes.subarray(2 * n * k, 2 * n * (k + 1))).toEqual(want);
    }
    expect(detail.correctionSlopes).toEqual(fieldSlopes(grid, detail.correction));
    expect(detail.coastCliffSlopes).toEqual(fieldSlopes(grid, detail.coastCliff));
  });

  it('has no slope crease along cell-centre lines (C1 correction, M3-17)', () => {
    // Jump of the slope (m per cell) across the cell-centre line through a land cell centre,
    // along a straight neighbour: bilinear sampling of the same fields creases there.
    const rivers = riverInfluenced();
    const lakes = lakeInfluenced();
    const h = 1e-3;
    const toM = (e: number): number => e * base.params.landRelief * 6371;
    const bilinear = (p: readonly [number, number, number]): number =>
      detail.noiseDetail.at(p[0], p[1], p[2], grid.sampleField(detail.uplift, ...p)) +
      grid.sampleField(detail.correction, ...p);
    const rng = createRng('crease');
    const smoothJumps: number[] = [];
    const bilinearJumps: number[] = [];
    for (let s = 0; s < 8000 && smoothJumps.length < 1000; s++) {
      const c = Math.floor(rng.next() * grid.cellCount);
      if (rivers[c] || lakes[c] || cliffInfluenced(c)) continue;
      if ((data.fields.elevation[c] as number) <= 0.02) continue;
      const o = grid.neighbours[c * 8 + 2 * Math.floor(rng.next() * 4)] as number;
      const p0 = center(c);
      const q = center(o);
      const at = (t: number): [number, number, number] => {
        const x = p0[0] + (q[0] - p0[0]) * t;
        const y = p0[1] + (q[1] - p0[1]) * t;
        const z = p0[2] + (q[2] - p0[2]) * t;
        const l = Math.hypot(x, y, z);
        return [x / l, y / l, z / l];
      };
      const jump = (f: (p: [number, number, number]) => number): number =>
        Math.abs(toM(f(at(h)) - 2 * f(at(0)) + f(at(-h)))) / h;
      smoothJumps.push(jump((p) => planet.elevationAt(...p)));
      bilinearJumps.push(jump(bilinear));
    }
    const p90 = (a: number[]): number =>
      [...a].sort((x, y) => x - y)[Math.floor(0.9 * a.length)] as number;
    expect(smoothJumps.length).toBe(1000);
    // Measured (deity, n = 128): bilinear p90 ~10 m per cell, smooth ~0.02 (noise curvature).
    expect(p90(bilinearJumps)).toBeGreaterThan(2);
    expect(p90(smoothJumps)).toBeLessThan(0.2);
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

  it('stays within the camera/LOD height bounds [-oceanRelief, landRelief]', () => {
    const rng = createRng(4);
    for (let s = 0; s < 20_000; s++) {
      const x = rng.next() * 2 - 1;
      const y = rng.next() * 2 - 1;
      const z = rng.next() * 2 - 1;
      const l = Math.hypot(x, y, z);
      const h = planet.heightAt(x / l, y / l, z / l);
      fastExpect(h).toBeGreaterThanOrEqual(-base.params.oceanRelief);
      fastExpect(h).toBeLessThanOrEqual(base.params.landRelief);
      const e = planet.elevationAt(x / l, y / l, z / l);
      fastExpect(e).toBeGreaterThanOrEqual(-1);
      fastExpect(e).toBeLessThanOrEqual(1);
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
  const surface = cliffed;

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
        if (fw === 0) expect(planet.elevationAt(...far)).toBe(surface(...far));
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
        // The sea floor (no ice shelf since M2-08), never a carved channel.
        expect(planet.heightAt(...p)).toBeLessThanOrEqual(0);
      }
    }
    expect(ocean).toBeGreaterThan(100);
  });

  it('stays continuous where a channel reaches the sea (no step at the coast, M1-09)', () => {
    // Walk across the channel near every river mouth in fine steps: carving fades in over the
    // first metres above sea level instead of switching on at e = 0.
    const rng = createRng('mouths');
    const toM = (e: number): number => e * base.params.landRelief * 6371;
    const step = 0.05 / 6371; // 5 cm
    let mouths = 0;
    let maxJump = 0;
    for (let g = 0; g < detail.rivers.segmentCount; g++) {
      const p = segmentPoint(g, 0.5);
      const pre = surface(...p);
      if (Math.abs(toM(pre)) > 4) continue; // only segments at the coast
      mouths++;
      for (let k = 0; k < 4; k++) {
        const t = rng.next();
        let prev = planet.elevationAt(...segmentPoint(g, t, -40 * step));
        for (let i = -39; i <= 40; i++) {
          const e = planet.elevationAt(...segmentPoint(g, t, i * step));
          maxJump = Math.max(maxJump, Math.abs(toM(e - prev)));
          prev = e;
        }
      }
    }
    expect(mouths).toBeGreaterThan(20);
    // A step would be the channel depth (>= 1.5 m) at once; banks are at most ~1.5 m per metre.
    expect(maxJump).toBeLessThan(0.25);
  });

  it('colours the shore continuously across the waterline (land colour fades to sand below)', () => {
    const rng = createRng('shore');
    const a = new Float32Array(3);
    const b = new Float32Array(3);
    const norm = (v: number[]): [number, number, number] => {
      const l = Math.hypot(v[0] as number, v[1] as number, v[2] as number);
      return [(v[0] as number) / l, (v[1] as number) / l, (v[2] as number) / l];
    };
    const span = 20 / 6371; // 20 m probes, bisected to 5 mm across the waterline
    let pairs = 0;
    for (let s = 0; s < 400_000 && pairs < 300; s++) {
      let p = norm([rng.next() * 2 - 1, rng.next() * 2 - 1, rng.next() * 2 - 1]);
      let q = norm([p[0] + span, p[1], p[2]]);
      if (planet.elevationAt(...p) > 0 === planet.elevationAt(...q) > 0) continue;
      if (grid.sampleField(detail.lakeWeight, ...p) > 0) continue;
      for (let i = 0; i < 12; i++) {
        const m = norm([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]);
        if (planet.elevationAt(...m) > 0 === planet.elevationAt(...p) > 0) p = m;
        else q = m;
      }
      planet.colorAt(...p, a, 0);
      planet.colorAt(...q, b, 0);
      for (let c = 0; c < 3; c++) {
        expect(Math.abs((a[c] as number) - (b[c] as number))).toBeLessThan(0.02);
      }
      pairs++;
    }
    expect(pairs).toBeGreaterThan(20);
  });

  it('ribbons channels too narrow to draw at a coarse lod and draws water in them up close (M3-10)', () => {
    const out = new Float32Array(2);
    const coarse = planetT().chunkSurface(chunkVertexSpacing(2, 33));
    let ribboned = 0;
    let drawn = 0;
    let land = 0;
    for (let g = 0; g < detail.rivers.segmentCount; g += 5) {
      const p = segmentPoint(g, 0.5);
      const e = planet.elevationAt(...p);
      if (e <= 0) continue;
      land++;
      coarse.prepareChunk(...p, 0);
      coarse.ribbonAt(...p, out, 0);
      // On the centreline: full ramp weight and some opacity.
      if ((out[0] as number) > 0.99 && (out[1] as number) > 0) ribboned++;
      if (planetT().waterLevelAt(...p) > e) drawn++;
    }
    expect(land).toBeGreaterThan(300);
    expect(ribboned / land).toBeGreaterThan(0.95);
    // Except where a lake's drawn water covers the channel.
    expect(drawn / land).toBeGreaterThan(0.9);
    // The vertex colours no longer paint water (the ribbon does, in the shader).
    const c = new Float32Array(3);
    let blue = 0;
    for (let g = 0; g < detail.rivers.segmentCount; g += 5) {
      const p = segmentPoint(g, 0.5);
      if (planet.elevationAt(...p) <= 0 || grid.sampleField(detail.lakeWeight, ...p) > 0) continue;
      coarse.colorAt(...p, c, 0);
      if ((c[2] as number) > (c[0] as number) * 2) blue++;
    }
    expect(blue).toBe(0);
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
        if (w < LAKE_WEIGHT_SURE) continue;
        const lvl = grid.sampleField(detail.lakeSurface, px / l, py / l, pz / l);
        expect(planet.elevationAt(px / l, py / l, pz / l)).toBeLessThanOrEqual(lvl - margin + 1e-6);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('puts the drawn water at the lake level over every lake cell, over a silt bed (M2-09)', () => {
    const out = new Float32Array(3);
    let lakes = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      if ((data.fields.lakeId[c] as number) < 0) continue;
      const level = data.fields.lakeLevel[c] as number;
      expect(planetT().waterLevelAt(...center(c))).toBeCloseTo(level, 6);
      planet.colorAt(...center(c), out, 0);
      // The bed is silt (no painted blue); the shader draws the water over it.
      expect(out[2] as number).toBeLessThan(out[0] as number);
      lakes++;
    }
    expect(lakes).toBeGreaterThan(100);
  });
});

/** True when every neighbour of `c` satisfies `pred` (the colour warp moves < 1 cell). */
function allNeighbours(c: number, pred: (nb: number) => boolean, rings = 1): boolean {
  let frontier = [c];
  const seen = new Set(frontier);
  for (let r = 0; r < rings; r++) {
    const next: number[] = [];
    for (const f of frontier) {
      for (let m = 0; m < 8; m++) {
        const nb = grid.neighbours[f * 8 + m] as number;
        if (nb < 0 || seen.has(nb)) continue;
        if (!pred(nb)) return false;
        seen.add(nb);
        next.push(nb);
      }
    }
    frontier = next;
  }
  return true;
}

describe('drawn lake and river water (M2-09)', () => {
  const toM = (e: number): number => e * base.params.landRelief * 6371;
  const S = RIVER_SEGMENT_STRIDE;
  function along(g: number, t: number): [number, number, number] {
    const seg = detail.rivers.segments;
    const o = g * S;
    const p: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      p[i] = (seg[o + i] as number) + ((seg[o + 3 + i] as number) - (seg[o + i] as number)) * t;
    }
    const l = Math.hypot(...p);
    return [p[0] / l, p[1] / l, p[2] / l];
  }
  /** Visible water surface over a point (normalized): lake / river level, else sea level, else NaN. */
  function visibleWater(p: [number, number, number]): number {
    const level = planetT().waterLevelAt(...p);
    if (level === level) return level;
    return planet.elevationAt(...p) <= 0 ? 0 : NaN;
  }
  /** Segment index -> its link's node pair (a, b). */
  function linkNodes(): Int32Array {
    const r = detail.rivers;
    const out = new Int32Array(2 * r.segmentCount);
    let g = 0;
    const sub = detail.riverParams.subdivisions;
    for (let a = 0; a < r.nodeCount; a++) {
      const b = r.nodeNext[a] as number;
      if (b < 0) continue;
      for (let s2 = 0; s2 < sub; s2++, g++) {
        out[2 * g] = a;
        out[2 * g + 1] = b;
      }
    }
    return out;
  }

  it('river water surfaces never rise downstream along the channel centrelines', () => {
    const r = detail.rivers;
    for (let g = 0; g < r.segmentCount; g++) {
      expect(r.segments[g * S + 15]).toBeLessThanOrEqual(r.segments[g * S + 14] as number);
      // Above the bed at both ends.
      expect(r.segments[g * S + 14]).toBeGreaterThan(r.segments[g * S + 6] as number);
      expect(r.segments[g * S + 15]).toBeGreaterThan(r.segments[g * S + 7] as number);
    }
    // Sampled drawn level along whole rivers (centreline, 2 m steps, away from lakes).
    let rises = 0;
    let samples = 0;
    const nodes = linkNodes();
    for (let g = 0; g < r.segmentCount; g += 7) {
      const a = nodes[2 * g] as number;
      if (detail.lakeWeight[r.nodeCell[a] as number] !== 0) continue;
      let prev = NaN;
      for (let i = 0; i <= 10; i++) {
        const level = planetT().waterLevelAt(...along(g, i / 10));
        if (level === level && prev === prev && toM(level - prev) > 0.05) rises++;
        if (level === level) prev = level;
        samples++;
      }
    }
    expect(samples).toBeGreaterThan(1000);
    // Only where a confluence's tributary averages in (a few cm), never a step.
    expect(rises / samples).toBeLessThan(0.01);
  });

  it('keeps water continuous from rivers into the sea and out of lakes (no gaps or steps)', () => {
    const r = detail.rivers;
    const nodes = linkNodes();
    const sea = (k: number): boolean =>
      (data.fields.elevation[r.nodeCell[k] as number] as number) < 0 &&
      (data.fields.lakeId[r.nodeCell[k] as number] as number) < 0;
    const lake = (k: number): boolean =>
      (data.fields.lakeId[r.nodeCell[k] as number] as number) >= 0;
    let mouths = 0;
    let outlets = 0;
    let maxStep = 0;
    let gaps = 0;
    for (let g = 0; g < r.segmentCount; g++) {
      const a = nodes[2 * g] as number;
      const b = nodes[2 * g + 1] as number;
      const isMouth = sea(b) && !sea(a);
      const isOutlet = lake(a) && !lake(b);
      if (!isMouth && !isOutlet) continue;
      if (isMouth) mouths++;
      else outlets++;
      let prev = visibleWater(along(g, 0));
      for (let i = 1; i <= 200; i++) {
        const w = visibleWater(along(g, i / 200));
        if (w !== w || prev !== prev) gaps++;
        else maxStep = Math.max(maxStep, Math.abs(toM(w - prev)));
        prev = w;
      }
    }
    expect(mouths).toBeGreaterThan(50);
    expect(outlets).toBeGreaterThan(5);
    // Samples are ~0.4 m apart: the surface slopes, it never jumps (M3-01: rivers from coastal
    // ranges reach the sea steeply, up to ~1:1 over the last metres).
    expect(maxStep).toBeLessThan(0.5);
    expect(gaps / ((mouths + outlets) * 200)).toBeLessThan(0.01);
  });

  it('lake water is flat at the lake level across the lake (shores come from the terrain)', () => {
    const rng = createRng('flat lakes');
    let checked = 0;
    let shore = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      if ((data.fields.lakeId[c] as number) < 0) continue;
      const level = data.fields.lakeLevel[c] as number;
      const [x, y, z] = center(c);
      for (let k = 0; k < 4; k++) {
        const off = 0.8 * (Math.PI / 2 / grid.n);
        const px = x + (rng.next() * 2 - 1) * off;
        const py = y + (rng.next() * 2 - 1) * off;
        const pz = z + (rng.next() * 2 - 1) * off;
        const l = Math.hypot(px, py, pz);
        const p: [number, number, number] = [px / l, py / l, pz / l];
        const w = grid.sampleField(detail.lakeWeight, ...p);
        if (
          w < 0.6 ||
          detail.rivers.bucketStart[grid.cellOf(...p)] !==
            detail.rivers.bucketStart[grid.cellOf(...p) + 1]
        )
          continue;
        const lvl = planetT().waterLevelAt(...p);
        if (lvl !== lvl) {
          // Dry only where the ground rises above the level (an island or the shore).
          expect(planet.elevationAt(...p)).toBeGreaterThanOrEqual(level - 1e-9);
          shore++;
        } else expect(lvl).toBeCloseTo(grid.sampleField(detail.lakeSurface, ...p), 9);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(300);
    expect(shore / checked).toBeLessThan(0.05);
  });

  it('writes the water attribute: dry vertices sit above their level, levels are render heights', () => {
    const surface = planetT().chunkSurface(chunkVertexSpacing(6, 33));
    const out = new Float32Array(2);
    const rng = createRng('water attr');
    let dry = 0;
    let wet = 0;
    for (let s2 = 0; s2 < 20_000; s2++) {
      const g = Math.floor(rng.next() * detail.rivers.segmentCount);
      const p = along(g, rng.next());
      // Jitter sideways up to ~40 m so banks and dry land are sampled too.
      const q: [number, number, number] = [
        p[0] + ((rng.next() * 2 - 1) * 40) / 6371,
        p[1] + ((rng.next() * 2 - 1) * 40) / 6371,
        p[2] + ((rng.next() * 2 - 1) * 40) / 6371,
      ];
      const l = Math.hypot(...q);
      const d: [number, number, number] = [q[0] / l, q[1] / l, q[2] / l];
      const h = planet.heightAt(...d);
      surface.waterAt(...d, out, 0);
      fastExpect(out[1] as number).toBeGreaterThanOrEqual(FLOW_LAKE);
      fastExpect(out[1] as number).toBeLessThanOrEqual(FLOW_SEA);
      if ((out[0] as number) > h) wet++;
      else dry++;
      // Dry land (no lake or river water at full detail) gets a level below its ground. In the
      // sea a river mouth's level is sea level (0), above the floor. Tolerance 1e-4 (~0.6 m):
      // this lod-6 attribute and the full-detail `waterLevelAt` can disagree by a few dm right at
      // a bank (seen on one of 20,000 samples after the M3-03 climate change moved the rivers,
      // and 0.33 m on one sample after the M3-13 ridges moved them again).
      if (h > 0 && planetT().waterLevelAt(...d) !== planetT().waterLevelAt(...d)) {
        fastExpect(out[0] as number).toBeLessThanOrEqual(h + 1e-4);
      }
    }
    expect(wet).toBeGreaterThan(2000);
    expect(dry).toBeGreaterThan(2000);
    // waterLevelAt agrees with the full-detail attribute (render height = level * landRelief).
    const full = planetT().chunkSurface(0);
    for (let s2 = 0; s2 < 2000; s2++) {
      const p = along(Math.floor(rng.next() * detail.rivers.segmentCount), rng.next());
      full.waterAt(...p, out, 0);
      const level = planetT().waterLevelAt(...p);
      if (level === level) expect(out[0] as number).toBeCloseTo(level * base.params.landRelief, 7);
    }
  });

  it('fades narrow rivers out of the drawn water at coarse lods (painted instead)', () => {
    expect(riverDrawWeight(10 / 6371, 0)).toBe(1);
    const half = 8 / 6371; // a 16 m wide river
    const w = [6, 5, 4, 3, 2].map((lod) => riverDrawWeight(half, chunkVertexSpacing(lod, 33)));
    expect(w[0]).toBe(1);
    for (let i = 1; i < w.length; i++) expect(w[i]).toBeLessThanOrEqual(w[i - 1] as number);
    expect(w[4]).toBe(0);
    // ~4.9 m between lod-6 vertices on the 6,371 m planet.
    expect(chunkVertexSpacing(6, 33) * 6371).toBeCloseTo(4.89, 1);
  });

  it('is deterministic and order-independent', () => {
    const other = createPlanetTerrain(base, createPlanetDetail(grid, fieldsOf(data), base, SEED));
    const a = new Float32Array(2);
    const b = new Float32Array(2);
    const sa = planetT().chunkSurface(chunkVertexSpacing(5, 33));
    const sb = (other as PlanetTerrain).chunkSurface(chunkVertexSpacing(5, 33));
    const rng = createRng('order');
    const pts: [number, number, number][] = [];
    for (let i = 0; i < 500; i++)
      pts.push(along(Math.floor(rng.next() * detail.rivers.segmentCount), rng.next()));
    const first = pts.map((p) => {
      sa.waterAt(...p, a, 0);
      return [a[0], a[1]];
    });
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i] as [number, number, number];
      other.heightAt(p[1], p[0], p[2] > 0 ? p[2] : -p[2]); // scramble the cache
      sb.waterAt(...p, b, 0);
      expect([b[0], b[1]]).toEqual(first[i]);
    }
  });
});

describe('dry land is never drawn as lake water (M3-20)', () => {
  // Production chunks (33 x 33 + skirt) at the lods drawn from ~3.3R to 6R, and lod-6 chunks over
  // the largest lake (up close).
  const res = 33;
  const toM = (e: number): number => e * base.params.landRelief * 6371;
  let coarse: ChunkMeshData[] = [];
  let lake: ChunkMeshData[] = [];
  let shore: ChunkMeshData[] = [];
  beforeAll(() => {
    const seasonTemperature = planetDetailDataFor(data)?.seasonTemperature ?? null;
    const build = createTerrainChunkBuild({ seed: SEED, radius: 1, resolution: res }, base, {
      detail,
      grid,
      seasonTemperature,
    });
    coarse = [];
    for (const face of FACES) {
      coarse.push(build({ face, lod: 0, x: 0, y: 0 } as ChunkId));
      for (let k = 0; k < 4; k++)
        coarse.push(build({ face, lod: 1, x: k & 1, y: k >> 1 } as ChunkId));
    }
    // The 2 x 2 lod-6 chunks around the centre of the largest lake.
    const ids = data.fields.lakeId;
    const count = new Map<number, number>();
    for (let c = 0; c < data.cellCount; c++) {
      const l = ids[c] as number;
      if (l >= 0) count.set(l, (count.get(l) ?? 0) + 1);
    }
    const big = [...count].sort((a, b) => b[1] - a[1])[0]?.[0] as number;
    const m: [number, number, number] = [0, 0, 0];
    for (let c = 0; c < data.cellCount; c++) {
      if (ids[c] !== big) continue;
      const p = center(c);
      m[0] += p[0];
      m[1] += p[1];
      m[2] += p[2];
    }
    const ml = Math.hypot(...m);
    const fu = sphereToFaceUv({ x: m[0] / ml, y: m[1] / ml, z: m[2] / ml });
    const s = 1 << 6;
    const cx = Math.min(s - 2, Math.floor(((fu.u + 1) / 2) * s));
    const cy = Math.min(s - 2, Math.floor(((fu.v + 1) / 2) * s));
    lake = [0, 1, 2, 3].map((k) =>
      build({ face: fu.face, lod: 6, x: cx + (k & 1), y: cy + (k >> 1) } as ChunkId),
    );
    // lod-6 chunks on shores of the largest lakes, away from rivers (M3-11).
    shore = [];
    const rivers = riverInfluenced();
    const lakes = [...count]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map((e) => e[0]);
    for (const l of lakes) {
      let found = -1;
      for (let c = 0; c < data.cellCount && found < 0; c++) {
        if (ids[c] !== l || rivers[c]) continue;
        for (let m = 0; m < 4; m++) {
          const q = grid.neighbours[c * 8 + m] as number;
          if (q >= 0 && (ids[q] as number) < 0 && !rivers[q]) found = c;
        }
      }
      if (found < 0) continue;
      const su = sphereToFaceUv({ x: center(found)[0], y: center(found)[1], z: center(found)[2] });
      const sx = Math.min(s - 1, Math.floor(((su.u + 1) / 2) * s));
      const sy = Math.min(s - 1, Math.floor(((su.v + 1) / 2) * s));
      shore.push(build({ face: su.face, lod: 6, x: sx, y: sy } as ChunkId));
    }
  }, 30_000);

  it('keeps every interior point of an all-dry lod-0/1 triangle dry (the shader test)', () => {
    const scan = scanDryTriangles(coarse);
    expect(scan.dryTriangles).toBeGreaterThan(10_000);
    expect(scan.drawnWet).toBe(0);
    // The pre-M3-20 test (fragment radius below the sphere R + level) flooded them: the flat
    // triangles sag up to ~2 m below that sphere at lod 0, the dry margin is 1 m.
    expect(scan.sphereWet / scan.points).toBeGreaterThan(0.05);
  });

  it('still draws real lake water: lake vertices and lake triangle interiors are under water', () => {
    let wetVertices = 0;
    for (const mesh of [...coarse, ...lake]) {
      for (let v = 0; v < res * res; v++) {
        const p = mesh.positions;
        const r = vertexRadius(mesh, v);
        const d: [number, number, number] = [
          (p[3 * v] as number) / r,
          (p[3 * v + 1] as number) / r,
          (p[3 * v + 2] as number) / r,
        ];
        const cell = grid.cellOf(...d);
        if ((data.fields.lakeId[cell] as number) < 0) continue;
        // River channels carved through a lake's bank hold river water (M3-11: drawn where the
        // river is drawn at the chunk's lod, else the shader's ribbon).
        if (detail.rivers.bucketStart[cell + 1] !== detail.rivers.bucketStart[cell]) continue;
        const level = planetT().waterLevelAt(...d);
        // Lake water at least 0.5 m deep at full detail: drawn at every lod (lakes do not depend
        // on the vertex spacing, unlike narrow rivers).
        if (!(toM(level - planet.elevationAt(...d)) > 0.5)) continue;
        wetVertices++;
        expect(isDryVertex(mesh, v)).toBe(false);
        expect(vertexWaterDepth(mesh, v) * 6371).toBeGreaterThan(0.4);
      }
    }
    expect(wetVertices).toBeGreaterThan(500);
    // Up close (lod 6) the interpolated depth matches the old per-pixel sphere depth to well
    // under a millimetre (no visible change), and all-wet triangles are water throughout.
    const bary = interiorBarycentrics();
    let wetTriangles = 0;
    for (const mesh of lake) {
      forEachGridTriangle(mesh, (a, b, c) => {
        if (isDryVertex(mesh, a) || isDryVertex(mesh, b) || isDryVertex(mesh, c)) return;
        wetTriangles++;
        for (const w of bary) {
          fastExpect(drawnLocalWaterAt(mesh, a, b, c, w[0], w[1], w[2])).toBe(true);
          fastExpect(sphereLakeTestAt(mesh, a, b, c, w)).toBe(true);
          const water = mesh.water as Float32Array;
          const p = mesh.positions;
          const at = (k: number): number =>
            w[0] * (p[3 * a + k] as number) +
            w[1] * (p[3 * b + k] as number) +
            w[2] * (p[3 * c + k] as number);
          const level =
            w[0] * (water[2 * a] as number) +
            w[1] * (water[2 * b] as number) +
            w[2] * (water[2 * c] as number);
          const sphereDepth = 1 + level - Math.hypot(at(0), at(1), at(2));
          const linear =
            w[0] * vertexWaterDepth(mesh, a) +
            w[1] * vertexWaterDepth(mesh, b) +
            w[2] * vertexWaterDepth(mesh, c);
          fastExpect(Math.abs(sphereDepth - linear) * 6371).toBeLessThan(1e-3);
        }
      });
    }
    expect(wetTriangles).toBeGreaterThan(1000);
  });

  it('shades skirts under lake or river water as water, and only those (M3-11)', () => {
    const last = res - 1;
    const sides: ((k: number) => number)[] = [
      (k) => k,
      (k) => k * res + last,
      (k) => last * res + (last - k),
      (k) => (last - k) * res,
    ];
    let wetSkirts = 0;
    let drySkirts = 0;
    for (const mesh of [...coarse, ...lake, ...shore]) {
      const drops = skirtDrops(mesh);
      let v = res * res;
      for (const along of sides) {
        for (let k = 0; k < res; k++, v++) {
          const t = along(k);
          expect(drops[v] as number).toBeGreaterThan(0);
          // The skirt vertex carries its edge vertex's water depth: every point of a skirt
          // triangle is drawn as water exactly where the chunk edge above it is.
          const wetTop = drawnLocalWaterAt(mesh, t, t, t, 1, 0, 0);
          expect(drawnWaterWithSkirtAt(mesh, drops, v, v, v, 1, 0, 0)).toBe(wetTop);
          expect(drawnWaterWithSkirtAt(mesh, drops, t, t, t, 1, 0, 0)).toBe(wetTop);
          if (wetTop) wetSkirts++;
          else drySkirts++;
        }
      }
    }
    expect(wetSkirts).toBeGreaterThan(50);
    expect(drySkirts).toBeGreaterThan(1000);
  });

  it('draws a smooth lake shoreline up close: depth changes gently across the edge (M3-11)', () => {
    // On lod-6 chunks the drawn depth within a band of the edge is LAKE_SHORE_SLOPE x the smooth
    // shore distance: a grid edge crossing the shoreline changes depth by about the slope x its
    // length (no cell-shaped steps, so the interpolated waterline follows a smooth curve).
    const edgeM = chunkVertexSpacing(6, res) * 6371;
    let crossings = 0;
    for (const mesh of shore) {
      for (let j = 0; j < res; j++) {
        for (let i = 0; i < res; i++) {
          const a = j * res + i;
          for (const b of [i + 1 < res ? a + 1 : -1, j + 1 < res ? a + res : -1]) {
            if (b < 0) continue;
            const da = vertexWaterDepth(mesh, a) * 6371;
            const db = vertexWaterDepth(mesh, b) * 6371;
            const wa = (mesh.water as Float32Array)[2 * a] as number;
            if (!(wa > 0) || da > 0 === db > 0) continue;
            const r = vertexRadius(mesh, a);
            const p = mesh.positions;
            const cell = grid.cellOf(
              (p[3 * a] as number) / r,
              (p[3 * a + 1] as number) / r,
              (p[3 * a + 2] as number) / r,
            );
            if (detail.rivers.bucketStart[cell + 1] !== detail.rivers.bucketStart[cell]) continue;
            crossings++;
            expect(Math.abs(da - db)).toBeLessThan(3 * LAKE_SHORE_SLOPE * edgeM);
          }
        }
      }
    }
    expect(crossings).toBeGreaterThan(20);
  });
});

describe('lake shorelines (M3-11)', () => {
  it('shapes the shore: beach ramp at the edge, shelf in the lake, bank above the level', () => {
    const level = 100;
    for (const e of [80, 99.5, 100, 100.5, 104, 130]) {
      let prev = lakeShoreProfile(e, level, -80);
      for (let d = -80; d <= 160; d += 0.05) {
        const g = lakeShoreProfile(e, level, d);
        // Continuous in d (slope at most ~ LAKE_SHORE_SLOPE plus the blend back to natural).
        fastExpect(Math.abs(g - prev)).toBeLessThan(0.05 * 1.5 + (0.05 * Math.abs(e - level)) / 8);
        prev = g;
        // Under the level exactly in the lake, at least the bank rise above it on the bank.
        if (d > 0) fastExpect(g).toBeLessThan(level);
        else
          expect(g).toBeGreaterThanOrEqual(
            level + Math.min(LAKE_SHORE_SLOPE * -d, LAKE_BANK_RISE_M) - 1e-9,
          );
        // The exact ramp near the edge: a smooth shoreline whatever the natural ground.
        if (Math.abs(d) <= LAKE_SHORE_EXACT_M && d > 0) {
          expect(g).toBeLessThanOrEqual(level - LAKE_SHORE_SLOPE * d + 1e-9);
        }
        if (d > 0) fastExpect(g).toBeLessThanOrEqual(level - lakeShelfDepth(d) + 1e-9);
      }
    }
    // A lake region's rim (fade 0) leaves the natural ground.
    expect(lakeShoreProfile(97, 100, -30, 0)).toBe(97);
    expect(lakeShelfDepth(0)).toBe(0);
    expect(lakeShelfDepth(-5)).toBe(0);
    expect(lakeShelfDepth(1e4)).toBe(LAKE_SHELF_DEPTH_M);
    for (let d = 0; d < 200; d += 1)
      expect(lakeShelfDepth(d + 1)).toBeGreaterThanOrEqual(lakeShelfDepth(d));
  });

  it('draws water depth linear in the distance near the edge, of its sign everywhere', () => {
    const slope = 0.12;
    const band = 8;
    for (const trueDepth of [-3, -0.001, 0, 0.5, 4]) {
      let prev = shapedWaterDepth(-40, trueDepth, slope, band, 0.01);
      for (let dd = -40; dd <= 40; dd += 0.01) {
        const v = shapedWaterDepth(dd, trueDepth, slope, band, 0.01);
        if (dd > 1e-9) fastExpect(v).toBeGreaterThan(0);
        if (dd < -1e-9) fastExpect(v).toBeLessThan(0);
        if (Math.abs(dd) <= band) expect(v).toBeCloseTo(slope * dd, 12);
        if (
          Math.abs(dd) >= 2 * band &&
          Math.sign(trueDepth) === Math.sign(dd) &&
          Math.abs(trueDepth) > 0.01
        ) {
          expect(v).toBe(trueDepth);
        }
        fastExpect(Math.abs(v - prev)).toBeLessThan(0.05);
        prev = v;
      }
    }
  });

  it('measures the signed distance to a synthetic round lake to within a cell', () => {
    const n = grid.cellCount;
    const cellM = (Math.PI / 2 / grid.n) * 6371;
    for (const [lat, lon, radiusM] of [
      [10, 20, 400],
      [44.5, 45, 260], // across a cube-face corner region
      [0.2, 44.9, 600], // across a cube-face edge
    ] as const) {
      const la = (lat * Math.PI) / 180;
      const lo = (lon * Math.PI) / 180;
      const c0: [number, number, number] = [
        Math.cos(la) * Math.sin(lo),
        Math.sin(la),
        Math.cos(la) * Math.cos(lo),
      ];
      const trueDist = (c: number): number => {
        const p = center(c);
        const dot = p[0] * c0[0] + p[1] * c0[1] + p[2] * c0[2];
        return radiusM - Math.acos(Math.min(1, dot)) * 6371;
      };
      const w = new Float32Array(n);
      for (let c = 0; c < n; c++) if (trueDist(c) > 0) w[c] = 1;
      const d = computeLakeShoreDistance(grid, w, w);
      let near = 0;
      for (let c = 0; c < n; c++) {
        const t = trueDist(c);
        const v = d[c] as number;
        if (t < -LAKE_SHORE_DIST_MAX_M - 2 * cellM) {
          fastExpect(v).toBe(-LAKE_SHORE_DIST_MAX_M);
          continue;
        }
        if (Math.abs(t) > LAKE_SHORE_DIST_MAX_M + cellM) continue;
        near++;
        // Lake cells are inside, dry cells outside; distance within a cell of the true one.
        expect(Math.sign(v)).toBe(w[c] ? 1 : -1);
        expect(Math.abs(v - t)).toBeLessThan(cellM);
        // 1-Lipschitz between neighbours (a distance field: no cell-shaped steps).
        for (let m = 0; m < 4; m++) {
          const q = grid.neighbours[c * 8 + m] as number;
          if (q < 0 || Math.abs(d[q] as number) >= LAKE_SHORE_DIST_MAX_M) continue;
          if (Math.sign(d[q] as number) !== Math.sign(v)) continue;
          const pc = center(c);
          const pq = center(q);
          const chord = Math.hypot(pc[0] - pq[0], pc[1] - pq[1], pc[2] - pq[2]) * 6371;
          expect(Math.abs((d[q] as number) - v)).toBeLessThan(chord * 1.05 + 1e-3);
        }
      }
      expect(near).toBeGreaterThan(30);
    }
    // Close to 5 s with four suites at once on one machine.
  }, 30_000);

  it('gates the shore distance by its support mask exactly (the M3-14 pattern)', () => {
    const mask = lakeShoreSupportMask(detail);
    let on = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      const v = detail.lakeShoreDist[c] as number;
      if (mask[c]) on++;
      else fastExpect(v).toBe(-LAKE_SHORE_DIST_MAX_M);
      if ((data.fields.lakeId[c] as number) >= 0) expect(v).toBeGreaterThan(0);
    }
    expect(on).toBeGreaterThan(100);
    expect(on).toBeLessThan(grid.cellCount / 4);
  });
});

describe('colour field smoothing (M1-09)', () => {
  it('keeps constant fields constant and spreads a step into a ramp', () => {
    const n = grid.cellCount;
    const flat = new Float32Array(n).fill(0.7);
    smoothCellFields(grid.neighbours, [flat], 3);
    for (let c = 0; c < n; c += 97) expect(flat[c]).toBeCloseTo(0.7, 6);
    // A single cell spreads to its neighbours; total roughly conserved.
    const spike = new Float32Array(n);
    const c0 = 5 * grid.n * grid.n + 40 * grid.n + 40;
    spike[c0] = 1;
    smoothCellFields(grid.neighbours, [spike], 1);
    expect(spike[c0]).toBeCloseTo(4 / 16, 6);
    expect(spike[grid.neighbours[c0 * 8] as number]).toBeCloseTo(2 / 16, 6);
    expect(spike[grid.neighbours[c0 * 8 + 1] as number]).toBeCloseTo(1 / 16, 6);
    let sum = 0;
    for (let c = 0; c < n; c++) sum += spike[c] as number;
    expect(sum).toBeCloseTo(1, 5);
  });

  it('smooths across face edges like anywhere else', () => {
    const n = grid.cellCount;
    const f = new Float32Array(n);
    // Cell on a face edge: its neighbour across the edge receives the same share.
    const edgeCell = 0 * grid.n * grid.n + 10 * grid.n + (grid.n - 1);
    f[edgeCell] = 1;
    smoothCellFields(grid.neighbours, [f], 1);
    const across = grid.neighbours[edgeCell * 8] as number; // +u, on the next face
    expect(grid.faceOfCell(across)).not.toBe(grid.faceOfCell(edgeCell));
    expect(f[across]).toBeCloseTo(2 / 16, 6);
  });

  it('is applied to the detail colours (borders become ramps several cells wide)', () => {
    expect(COLOR_SMOOTH_PASSES).toBeGreaterThanOrEqual(1);
    // Some land cell next to a different biome no longer has its exact biome colour.
    let blended = 0;
    for (let c = 0; c < grid.cellCount && blended < 10; c++) {
      if ((data.fields.elevation[c] as number) <= 0.01) continue;
      const b = data.fields.biome[c] as number;
      const nb = grid.neighbours[c * 8] as number;
      if (nb < 0 || data.fields.biome[nb] === b || (data.fields.elevation[nb] as number) <= 0) {
        continue;
      }
      if (Math.abs((detail.colorR[c] as number) - (BIOME_COLORS_LINEAR[3 * b] as number)) > 1e-3) {
        blended++;
      }
    }
    expect(blended).toBe(10);
  });
});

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
      // Colour fields are smoothed (COLOR_SMOOTH_PASSES rings) and sampled at a warped direction
      // (+1 ring): uniform within 3 rings means the cell's own colour.
      if (!allNeighbours(c, same, COLOR_SMOOTH_PASSES + 1)) continue;
      planet.colorAt(...center(c), out, 0);
      for (let i = 0; i < 3; i++)
        expect(out[i]).toBeCloseTo(BIOME_COLORS_LINEAR[3 * b + i] as number, 5);
      expect(planet.biomeAt(...center(c))).toBe(b);
      checked++;
    }
    expect(checked).toBeGreaterThan(50);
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

  it('keeps the ocean depth gradient; sea ice is not geometry or colour (M2-08)', () => {
    const out = new Float32Array(3);
    let ice = 0;
    for (let c = 0; c < grid.cellCount; c += 5) {
      const e = data.fields.elevation[c] as number;
      if (e > -0.05) continue;
      planet.colorAt(...center(c), out, 0);
      const b = data.fields.biome[c] as number;
      const ref = new Float32Array(3);
      base.colorAt(...center(c), ref, 0);
      if (b === Biome.SeaIce) {
        // The real sea floor under (seasonal, shader-drawn) ice: no shelf, no white floor.
        expect(planet.heightAt(...center(c))).toBeLessThan(0);
        expect(out[0]).toBeLessThan(0.5);
        ice++;
      } else if (allNeighbours(c, (nb) => data.fields.biome[nb] !== Biome.SeaIce)) {
        // Same depth gradient as M1-04 in open ocean.
        const t = Math.abs(base.elevationAt(...center(c)) - e) < 1e-6; // rare since M3-01
        if (t) for (let i = 0; i < 3; i++) expect(out[i]).toBeCloseTo(ref[i] as number, 5);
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
    const small = PlanetGrid.fromBuffers(sharedPlanet(SEED, 8).grid);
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
    // A big river on land (M3-01: the middle node can be a thin, undrawn headwater).
    let k = 0;
    for (let i = 0; i < r.nodeCount; i++) {
      const c = r.nodeCell[i] as number;
      if ((data.fields.elevation[c] as number) <= 0 || (data.fields.lakeId[c] as number) >= 0) {
        continue;
      }
      if ((r.nodeDischarge[i] as number) > (r.nodeDischarge[k] as number)) k = i;
    }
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
    const seasonTemperature = planetDetailDataFor(data)?.seasonTemperature ?? null;
    const build = createTerrainChunkBuild(config, base, { detail, grid, seasonTemperature });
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
      for (let i = 0; i < 4; i++) {
        expect((ma.temperatures as Int16Array)[4 * ia + i]).toBe(
          (mb.temperatures as Int16Array)[4 * ib + i],
        );
      }
      for (let i = 0; i < 2; i++) {
        expect((ma.water as Float32Array)[2 * ia + i]).toBe((mb.water as Float32Array)[2 * ib + i]);
        expect((ma.ribbon as Uint8Array)[2 * ia + i]).toBe((mb.ribbon as Uint8Array)[2 * ib + i]);
      }
    }
    // The chunk is on a river: some vertices are under drawn water (level above the ground).
    let wet = 0;
    for (let v = 0; v < res * res; v++) {
      const r = Math.hypot(
        ma.positions[3 * v] as number,
        ma.positions[3 * v + 1] as number,
        ma.positions[3 * v + 2] as number,
      );
      if (1 + ((ma.water as Float32Array)[2 * v] as number) > r) wet++;
    }
    expect(wet).toBeGreaterThan(0);
  });

  it('the worker handler builds the same planet-aware chunks as the sync path', () => {
    const out: ChunkWorkerResponse[] = [];
    const handle = createChunkWorkerHandler((msg) => out.push(msg));
    handle({ type: 'init', config });
    const fields = Object.fromEntries(
      PLANET_DETAIL_FIELDS.map((name) => [name, data.fields[name]]),
    );
    const seasonTemperature = planetDetailDataFor(data)?.seasonTemperature ?? null;
    expect(seasonTemperature).toBeInstanceOf(Int8Array);
    handle({
      type: 'configure',
      epoch: 1,
      shared: { planetGridN: data.gridN, fields, planetDetail: true, seasonTemperature },
    });
    const ids = [...riverChunks(), { face: 2, lod: 1, x: 1, y: 0 } as ChunkId];
    for (const id of ids) handle({ type: 'build', key: chunkKey(id), id, epoch: 1 });
    const sync = createTerrainChunkBuild(config, base, { detail, grid, seasonTemperature });
    const plain = createTerrainChunkBuild(config, base);
    const syncBuilder = createConfigurableSyncBuilder(config, {}, base, () => grid);
    syncBuilder.configure({
      planetGridN: data.gridN,
      fields,
      planetDetail: true,
      seasonTemperature,
    });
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
      expect(msg.mesh.temperatures).toEqual(ref.temperatures);
      expect(msg.mesh.water).toBeInstanceOf(Float32Array);
      expect(msg.mesh.water).toEqual(ref.water);
      expect((polled[i] as ChunkMeshData).water).toEqual(ref.water);
      expect((polled[i] as ChunkMeshData).positions).toEqual(ref.positions);
      expect((polled[i] as ChunkMeshData).colors).toEqual(ref.colors);
      expect((polled[i] as ChunkMeshData).temperatures).toEqual(ref.temperatures);
    });
    // The river chunk differs from the noise-only chunk (carving / correction / colours).
    const first = out[0];
    if (first?.type === 'built') {
      expect(first.mesh.positions).not.toEqual(plain(ids[0] as ChunkId).positions);
      // Seasonal temperatures come from the climate; the noise terrain has the no-climate value.
      const t = first.mesh.temperatures as Int16Array;
      expect(new Set(t).size).toBeGreaterThan(10);
      const noise = plain(ids[0] as ChunkId).temperatures as Int16Array;
      expect(noise.every((v) => v === NO_CLIMATE_TEMPERATURE * TEMPERATURE_SCALE)).toBe(true);
    }
  });

  it('skips seasonal temperatures under an overlay (the shader ignores them there)', () => {
    const overlay = TERRAIN_ELEVATION_OVERLAY;
    const seasonTemperature = planetDetailDataFor(data)?.seasonTemperature ?? null;
    const m = createTerrainChunkBuild(config, base, { detail, overlay, grid, seasonTemperature })(
      riverChunks()[0] as ChunkId,
    );
    const t = m.temperatures as Int16Array;
    expect(t.every((v) => v === NO_CLIMATE_TEMPERATURE * TEMPERATURE_SCALE)).toBe(true);
    // No drawn lake / river water under overlays either (flat, like the sea).
    expect(m.water).toBeUndefined();
  });

  it('planetDetail is merged like other shared keys', () => {
    expect(mergeChunkShared({}, { planetDetail: true }).planetDetail).toBe(true);
    expect(mergeChunkShared({ planetDetail: true }, { overlay: null }).planetDetail).toBe(true);
  });
});

describe('close-up terrain quality (M3-10)', () => {
  const config = { seed: SEED, radius: 1, resolution: 33 };
  const S = RIVER_SEGMENT_STRIDE;
  function along(g: number, t: number): [number, number, number] {
    const seg = detail.rivers.segments;
    const o = g * S;
    const p: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      p[i] = (seg[o + i] as number) + ((seg[o + 3 + i] as number) - (seg[o + i] as number)) * t;
    }
    const l = Math.hypot(...p);
    return [p[0] / l, p[1] / l, p[2] / l];
  }
  /** Ribbon weight (0..1) interpolated over the chunk's triangles at p, or NaN outside it. */
  function interpolatedRibbon(m: ChunkMeshData, p: [number, number, number]): number {
    const fu = sphereToFaceUv({ x: p[0], y: p[1], z: p[2] });
    if (fu.face !== m.id.face) return NaN;
    const { uMin, uMax, vMin, vMax } = chunkUvBounds(m.id);
    const last = m.resolution - 1;
    const gu = ((fu.u - uMin) / (uMax - uMin)) * last;
    const gv = ((fu.v - vMin) / (vMax - vMin)) * last;
    if (!(gu >= 0 && gu < last && gv >= 0 && gv < last)) return NaN;
    const i = Math.floor(gu);
    const j = Math.floor(gv);
    const fx = gu - i;
    const fy = gv - j;
    const r = m.ribbon as Uint8Array;
    const at = (ii: number, jj: number): number =>
      (r[2 * (jj * m.resolution + ii)] as number) / 255;
    const a = at(i, j);
    const b = at(i + 1, j);
    const c = at(i, j + 1);
    const e = at(i + 1, j + 1);
    // Triangles (a, b, e) and (a, e, c), as faceMesh winds them.
    return fx >= fy ? a + (b - a) * fx + (e - b) * fy : a + (e - c) * fx + (c - a) * fy;
  }

  it('river ribbons are continuous along the river centrelines at every lod', () => {
    const build = createTerrainChunkBuild(config, base, { detail, grid });
    const r = detail.rivers;
    for (let lod = 0; lod <= 6; lod++) {
      const spacing = chunkVertexSpacing(lod, config.resolution);
      let chunks = 0;
      let samples = 0;
      for (let g = 0; g < r.segmentCount && chunks < 4; g += 37) {
        const half = r.segments[g * S + 8] as number;
        if (ribbonOpacity((2 * half) / spacing) < 0.2) continue;
        const mid = along(g, 0.5);
        if (planet.elevationAt(...mid) <= 0.01) continue;
        const fu = sphereToFaceUv({ x: mid[0], y: mid[1], z: mid[2] });
        const n = 2 ** lod;
        const id = {
          face: fu.face,
          lod,
          x: Math.min(n - 1, Math.floor(((fu.u + 1) / 2) * n)),
          y: Math.min(n - 1, Math.floor(((fu.v + 1) / 2) * n)),
        };
        const m = build(id);
        chunks++;
        for (let gg = g; gg < Math.min(r.segmentCount, g + 4); gg++) {
          // The next segments can belong to another (narrower) river, undrawn at this lod.
          const halfG = r.segments[gg * S + 8] as number;
          if (ribbonOpacity((2 * halfG) / spacing) < 0.2) continue;
          for (let t = 0; t <= 1; t += 0.05) {
            const p = along(gg, t);
            if (planet.elevationAt(...p) <= 0.01) continue;
            if (grid.sampleField(detail.lakeWeight, ...p) > 0) continue;
            const v = interpolatedRibbon(m, p);
            if (v !== v) continue;
            samples++;
            // The shader paints from RIBBON_EDGE_START (0.4), half at 0.5.
            expect(v, `lod ${lod}, segment ${gg}, t ${t.toFixed(2)}`).toBeGreaterThanOrEqual(0.5);
          }
        }
      }
      expect(chunks, `lod ${lod}`).toBeGreaterThan(0);
      expect(samples, `lod ${lod}`).toBeGreaterThan(10);
    }
  });

  /** The lod-`lod` chunk under a direction and where in it, for `sampleChunkSurface`. */
  function chunkAt(p: [number, number, number], lod: number): [ChunkId, number, number] {
    const { face, u, v } = sphereToFaceUv({ x: p[0], y: p[1], z: p[2] });
    const n = 2 ** lod;
    const cell = (w: number): number => Math.min(n - 1, Math.floor(((w + 1) / 2) * n));
    const id = { face, lod, x: cell(u), y: cell(v) };
    const b = chunkUvBounds(id);
    return [id, (u - b.uMin) / (b.uMax - b.uMin), (v - b.vMin) / (b.vMax - b.vMin)];
  }

  /** Calls `f` for 3 x 3 samples a cell with drawn lake or river water: sample, lake weight, ground (m). */
  function forDrawnWater(
    m: ChunkMeshData,
    f: (s: SurfaceSample, lakeWeight: number, groundM: number) => void,
  ): void {
    const s = createSurfaceSample();
    const b = chunkUvBounds(m.id);
    for (let k = 0; k < 96 * 96; k++) {
      const fu = ((k % 96) + 0.5) / 96;
      const fv = (Math.floor(k / 96) + 0.5) / 96;
      const u = b.uMin + (b.uMax - b.uMin) * fu;
      const d = faceUvToSphere(m.id.face, u, b.vMin + (b.vMax - b.vMin) * fv);
      sampleChunkSurface(m, fu, fv, d.x, d.y, d.z, 1, FIRST_SEASON, 0, s);
      if (!(s.localDepthM > 0)) continue;
      f(s, grid.sampleField(detail.lakeWeight, d.x, d.y, d.z), -s.seaDepthM);
    }
  }

  it('rivers of every width drawn as water hide their bed from bank to bank (M3-24, M3-25)', () => {
    const build = createTerrainChunkBuild(config, base, { detail, grid });
    const r = detail.rivers;
    const s = createSurfaceSample();
    for (const lod of [5, 6]) {
      const spacing = chunkVertexSpacing(lod, config.resolution);
      const meshes = new Map<string, ChunkMeshData>();
      // By width in vertex spacings: samples, and those whose clear water alone shows the bed.
      const count = new Map<number, [number, number]>();
      for (let g = 0; g < r.segmentCount; g++) {
        const half = r.segments[g * S + 8] as number;
        const width = Math.floor((2 * half) / spacing);
        const n = count.get(width) ?? [0, 0];
        if (width < 2 || n[0] >= 300) continue;
        count.set(width, n);
        const a = along(g, 0);
        const d = along(g, 1).map((v, k) => v - (a[k] as number)) as [number, number, number];
        const side = [
          a[1] * d[2] - a[2] * d[1],
          a[2] * d[0] - a[0] * d[2],
          a[0] * d[1] - a[1] * d[0],
        ];
        const sl = Math.hypot(...side);
        // Across the channel, up to a tenth of its half width from the edge.
        for (let f = -0.9; f <= 0.91; f += 0.15) {
          const q = a.map((v, k) => v + ((side[k] as number) / sl) * half * f);
          const l = Math.hypot(...q);
          const p = q.map((v) => v / l) as [number, number, number];
          // On land, clear of the 3 m above the sea where rivers turn into it.
          if (planet.elevationAt(...p) <= 0.01) continue;
          if (grid.sampleField(detail.lakeWeight, ...p) > 0) continue;
          const [id, fu, fv] = chunkAt(p, lod);
          const m = meshes.get(chunkKey(id)) ?? build(id);
          meshes.set(chunkKey(id), m);
          sampleChunkSurface(m, fu, fv, ...p, 1, FIRST_SEASON, 0, s);
          // Share of the ground's green seen from above through the water and the river colour.
          const through = waterTransmittance(Math.max(0, s.localDepthM))[1];
          const bed = through * (1 - riverCover(s.ribbon, s.localDepthM, s.flow, s.seaDepthM));
          n[0]++;
          if (through * (1 - s.ribbon) > 0.5) n[1]++;
          expect(bed, `lod ${lod}, segment ${g}, ${f.toFixed(2)}`).toBeLessThan(0.6);
        }
      }
      expect([...count.keys()].length, `lod ${lod}`).toBeGreaterThanOrEqual(lod === 6 ? 5 : 2);
      for (const [width, [samples, clear]] of count) {
        expect(samples, `lod ${lod}, ${width} spacings`).toBeGreaterThan(100);
        if (width >= 3) expect(clear / samples, `${width} spacings`).toBeGreaterThan(0.5);
      }
    }
  });

  it('the river colour starts at the edge of drawn river water, never on a lake (M3-25)', () => {
    expect(riverCover(0, RIVER_EDGE_M, 1, -1)).toBe(1);
    expect(riverCover(0, 0, 1, -1)).toBe(0);
    expect(riverCover(1, 0, 0, -1)).toBe(1); // a ribbon on dry land
    expect(riverCover(1, 1, 0, -1)).toBe(0); // a lake
    expect(riverCover(1, 0, FLOW_SEA, 1)).toBe(0); // the open sea
    // River water and the sea at the same level look the same.
    for (let d = 0.01; d < 2; d += 0.05) {
      expect(riverCover(0.4, d, 0.7, d)).toBe(riverCover(0.4, 0, 0.7, d));
    }
  });

  it('a bank lower than the water keeps the drawn shoreline off its vertices (M3-25)', () => {
    // 15 m from the edge, water above the ground: as dry as the ramp 8 m from the edge.
    const slope = LAKE_SHORE_SLOPE;
    expect(shapedWaterDepth(-15, 2, slope, 6, 0.01)).toBeCloseTo(-slope * LAKE_SHORE_EXACT_M, 9);
    expect(shapedWaterDepth(-15, -3, slope, 6, 0.01)).toBe(-3);
    for (let dd = -0.25; dd > -30; dd -= 0.25) {
      const depth = shapedWaterDepth(dd, 2, slope, 6, 0.01);
      expect(depth).toBeLessThanOrEqual(-slope * Math.min(-dd, LAKE_SHORE_EXACT_M) + 1e-9);
    }
  });

  it('a river turns into the sea at its mouth without a step (M3-24, M3-25)', () => {
    const build = createTerrainChunkBuild(config, base, { detail, grid });
    const r = detail.rivers;
    const meshes = new Map<string, ChunkMeshData>();
    for (let g = 0; g < r.segmentCount && meshes.size < 24; g++) {
      if (!(planet.elevationAt(...along(g, 0)) > 0 && planet.elevationAt(...along(g, 1)) < 0)) {
        continue;
      }
      const [id] = chunkAt(along(g, 1), 6);
      if (!meshes.has(chunkKey(id))) meshes.set(chunkKey(id), build(id));
    }
    // Rows across the chunks, 1/16 cell (0.3 m) apart: neighbours on either side of a switch
    // between river water and the sea differ little in the river colour drawn over them.
    const s = createSurfaceSample();
    const steps = 32 * 16;
    let switches = 0;
    let covered = 0;
    for (const [key, m] of meshes) {
      const b = chunkUvBounds(m.id);
      for (let j = 0; j < 32; j++) {
        const fv = (j + 0.37) / 32;
        let wasLocal = false;
        let wasSea = false;
        let before = 0;
        for (let i = 0; i <= steps; i++) {
          const fu = i / steps;
          const d = faceUvToSphere(
            m.id.face,
            b.uMin + (b.uMax - b.uMin) * fu,
            b.vMin + (b.vMax - b.vMin) * fv,
          );
          sampleChunkSurface(m, fu, fv, d.x, d.y, d.z, 1, FIRST_SEASON, 0, s);
          const local = s.localDepthM > 0;
          const sea = !local && s.seaDepthM > 0;
          const now = riverCover(s.ribbon, s.localDepthM, s.flow, s.seaDepthM);
          if (i > 0 && ((local && wasSea) || (sea && wasLocal))) {
            switches++;
            if (now > 0.3) covered++;
            expect(Math.abs(now - before), `${key}, row ${j}, ${i}`).toBeLessThan(0.3);
          }
          wasLocal = local;
          wasSea = sea;
          before = now;
        }
      }
    }
    expect(switches).toBeGreaterThan(100);
    expect(covered).toBeGreaterThan(20);
  });

  it('water at a river mouth has no lake share: it freezes like a river (M3-25)', () => {
    const build = createTerrainChunkBuild(config, base, { detail, grid });
    const r = detail.rivers;
    const mouths = new Set<string>();
    let water = 0;
    for (let g = 0; g < r.segmentCount && mouths.size < 24; g++) {
      if (!(planet.elevationAt(...along(g, 0)) > 0 && planet.elevationAt(...along(g, 1)) < 0)) {
        continue;
      }
      const [id] = chunkAt(along(g, 1), 6);
      if (mouths.has(chunkKey(id))) continue;
      mouths.add(chunkKey(id));
      forDrawnWater(build(id), (s, lakeWeight, groundM) => {
        // Upstream the banks are blended with dry land, as along every river.
        if (lakeWeight > 0 || groundM > 6) return;
        water++;
        if (freshIceCover(RIVER_ICE_START_C, s.flow) > 1e-6) {
          expect.fail(`${chunkKey(id)}: flow ${s.flow} at ${groundM} m`);
        }
      });
    }
    expect(water).toBeGreaterThan(1000);
  });

  it('river and lake water share every inlet and outlet without a gap or a jump (M3-25)', () => {
    const build = createTerrainChunkBuild(config, base, { detail, grid });
    const lakeAt = (p: [number, number, number]): number =>
      grid.sampleField(detail.lakeWeight, ...p);
    const r = detail.rivers;
    const done = new Set<string>();
    const kinds = { inlet: 0, outlet: 0 };
    let blended = 0;
    let pairs = 0;
    for (let g = 0; g < r.segmentCount; g++) {
      const from = lakeAt(along(g, 0));
      const to = lakeAt(along(g, 1));
      if (Math.min(from, to) > 0.4 || Math.max(from, to) < 0.6) continue;
      const [id] = chunkAt(along(g, 0.5), 6);
      const key = chunkKey(id);
      if (done.has(key)) continue;
      done.add(key);
      kinds[to > from ? 'inlet' : 'outlet']++;
      const m = build(id);
      // Inside the triangles: all water is river or lake, never neither (which bares the bed).
      forDrawnWater(m, (s, lakeWeight) => {
        if (lakeWeight <= 0) return;
        const river = riverShare(s.flow);
        if (river > 0.1 && river < 0.9) blended++;
        if (Math.abs(river + lakeShare(s.flow) - 1) > 1e-6) {
          expect.fail(`${key}: flow ${s.flow}`);
        }
      });
      // From vertex to vertex over the lake's water the flow changes gradually.
      const water = m.water as Float32Array;
      const wet = (v: number): boolean => {
        const p = [...m.positions.subarray(3 * v, 3 * v + 3)] as [number, number, number];
        const l = Math.hypot(...p);
        return vertexWaterDepth(m, v) > 0 && lakeAt([p[0] / l, p[1] / l, p[2] / l]) > 0;
      };
      for (let v = 0; v < 33 * 33; v++) {
        if (!wet(v)) continue;
        for (const o of [v % 33 < 32 ? v + 1 : v, v < 33 * 32 ? v + 33 : v]) {
          if (o === v || !wet(o)) continue;
          pairs++;
          const step = Math.abs((water[2 * v + 1] as number) - (water[2 * o + 1] as number));
          expect(step, `${key}, vertices ${v} and ${o}`).toBeLessThan(0.7);
        }
      }
    }
    expect(kinds.inlet).toBeGreaterThan(0);
    expect(kinds.outlet).toBeGreaterThan(0);
    expect(blended).toBeGreaterThan(200);
    expect(pairs).toBeGreaterThan(2000);
  });

  it('face-edge chunks match across all 12 cube edges at lod 4 (M3-12 seam scan)', () => {
    // The chunks along every face border, built with the full planet detail (colour detail,
    // seasonal temperatures, ribbons, shore): every vertex two chunks share, within a face or
    // across a cube edge, must carry the same normal, colour, temperatures, ribbon and shore.
    const res = 9;
    const lod = 4;
    const seasonTemperature = planetDetailDataFor(data)?.seasonTemperature ?? null;
    const build = createTerrainChunkBuild({ ...config, resolution: res }, base, {
      detail,
      grid,
      seasonTemperature,
    });
    const key3 = (a: Float32Array, i: number): string =>
      `${a[3 * i]},${a[3 * i + 1]},${a[3 * i + 2]}`;
    const byPos = new Map<string, { attrs: string; face: number }>();
    let crossFace = 0;
    const last = 2 ** lod - 1;
    for (const face of FACES) {
      for (let y = 0; y <= last; y++) {
        for (let x = 0; x <= last; x++) {
          if (x !== 0 && x !== last && y !== 0 && y !== last) continue;
          const m = build({ face, lod, x, y });
          for (let i = 0; i < res * res; i++) {
            const k = key3(m.positions, i);
            const t = m.temperatures as Int16Array;
            const attrs =
              `${key3(m.normals, i)}|${key3(m.colors as Float32Array, i)}|` +
              `${t[4 * i]},${t[4 * i + 1]},${t[4 * i + 2]},${t[4 * i + 3]}|` +
              `${m.ribbon?.[2 * i]},${m.ribbon?.[2 * i + 1]}|${m.shore?.[2 * i]},${m.shore?.[2 * i + 1]}`;
            const prev = byPos.get(k);
            if (prev !== undefined) {
              expect(attrs, `face ${face} chunk ${x},${y} vertex ${i}`).toBe(prev.attrs);
              if (prev.face !== face) crossFace++;
            } else byPos.set(k, { attrs, face });
          }
        }
      }
    }
    // 12 edges x 16 chunks x 8 shared vertices (+ corners).
    expect(crossFace).toBeGreaterThanOrEqual(12 * 2 ** lod * (res - 1));
  });

  it('planet chunks stay seam-free with detail colours, ribbons, shore and grid normals (all faces)', () => {
    const res = 17;
    const build = createTerrainChunkBuild({ ...config, resolution: res }, base, { detail, grid });
    const key3 = (a: Float32Array, i: number): string =>
      `${a[3 * i]},${a[3 * i + 1]},${a[3 * i + 2]}`;
    const byPos = new Map<string, string>();
    let shared = 0;
    for (const face of FACES) {
      for (let y = 0; y < 2; y++) {
        for (let x = 0; x < 2; x++) {
          const m = build({ face, lod: 1, x, y });
          for (let i = 0; i < res * res; i++) {
            const k = key3(m.positions, i);
            const rib = `${m.ribbon?.[2 * i]},${m.ribbon?.[2 * i + 1]}`;
            const sh = `${m.shore?.[2 * i]},${m.shore?.[2 * i + 1]}`;
            const attrs = `${key3(m.normals, i)}|${key3(m.colors as Float32Array, i)}|${rib}|${sh}`;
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

  it('colour detail is band-limited to each lod and adds finer octaves closer in', () => {
    let prevActive = -1;
    for (let lod = 0; lod <= 6; lod++) {
      const spacing = chunkVertexSpacing(lod, 33);
      const w = colorDetailWeights(spacing);
      const active = w ? Array.from(w).filter((x) => x > 0).length : 0;
      expect(active).toBeGreaterThanOrEqual(prevActive);
      prevActive = active;
      for (let k = 0; k < COLOR_DETAIL_OCTAVES; k++) {
        const wavelength = COLOR_DETAIL_WAVELENGTH_M / 2 ** k / 6371;
        if (wavelength < COLOR_DETAIL_MIN_SPACINGS * spacing) expect(w?.[k] ?? 0).toBe(0);
      }
    }
    expect(prevActive).toBe(COLOR_DETAIL_OCTAVES);
    expect(colorDetailWeights(1)).toBeNull();
    // The terrain's own colorAt (overlays, inspector) is the base colour without detail; chunks
    // add it, deterministically.
    const s6 = planetT().chunkSurface(chunkVertexSpacing(6, 33));
    const other = createPlanetTerrain(base, createPlanetDetail(grid, fieldsOf(data), base, SEED));
    const s6b = (other as PlanetTerrain).chunkSurface(chunkVertexSpacing(6, 33));
    const rng = createRng('detail');
    const a = new Float32Array(3);
    const b = new Float32Array(3);
    const c = new Float32Array(3);
    let differs = 0;
    for (let i = 0; i < 300; i++) {
      const v = [rng.next() * 2 - 1, rng.next() * 2 - 1, rng.next() * 2 - 1];
      const l = Math.hypot(v[0] as number, v[1] as number, v[2] as number);
      const p: [number, number, number] = [
        (v[0] as number) / l,
        (v[1] as number) / l,
        (v[2] as number) / l,
      ];
      if (planet.elevationAt(...p) <= 0.01) continue;
      s6.colorAt(...p, a, 0);
      s6b.colorAt(...p, b, 0);
      planet.colorAt(...p, c, 0);
      expect(Array.from(b)).toEqual(Array.from(a));
      if (Math.abs((a[1] as number) - (c[1] as number)) > 1e-3) differs++;
    }
    expect(differs).toBeGreaterThan(50);
  });

  it('chunk colours stay continuous across the waterline with the detail', () => {
    const surface = planetT().chunkSurface(chunkVertexSpacing(6, 33));
    const rng = createRng('shore-detail');
    const a = new Float32Array(3);
    const b = new Float32Array(3);
    const norm = (v: number[]): [number, number, number] => {
      const l = Math.hypot(v[0] as number, v[1] as number, v[2] as number);
      return [(v[0] as number) / l, (v[1] as number) / l, (v[2] as number) / l];
    };
    const span = 20 / 6371;
    let pairs = 0;
    for (let s = 0; s < 400_000 && pairs < 200; s++) {
      let p = norm([rng.next() * 2 - 1, rng.next() * 2 - 1, rng.next() * 2 - 1]);
      let q = norm([p[0] + span, p[1], p[2]]);
      if (planet.elevationAt(...p) > 0 === planet.elevationAt(...q) > 0) continue;
      if (grid.sampleField(detail.lakeWeight, ...p) > 0) continue;
      for (let i = 0; i < 12; i++) {
        const m = norm([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]);
        if (planet.elevationAt(...m) > 0 === planet.elevationAt(...p) > 0) p = m;
        else q = m;
      }
      surface.colorAt(...p, a, 0);
      surface.colorAt(...q, b, 0);
      for (let c = 0; c < 3; c++) {
        expect(Math.abs((a[c] as number) - (b[c] as number))).toBeLessThan(0.02);
      }
      pairs++;
    }
    expect(pairs).toBeGreaterThan(20);
  });
});

describe('coasts in the chunk terrain (M3-02)', () => {
  /** Max slope (rise over run) along the chord from an ocean cell centre to a land cell centre. */
  function transectSlope(land: number, sea: number): number {
    const a = center(sea);
    const b = center(land);
    const steps = 400;
    let prev = NaN;
    let prevP: [number, number, number] = a;
    let max = 0;
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const v = [0, 1, 2].map((i) => (a[i] as number) + ((b[i] as number) - (a[i] as number)) * t);
      const l = Math.hypot(v[0] as number, v[1] as number, v[2] as number);
      const p: [number, number, number] = [
        (v[0] as number) / l,
        (v[1] as number) / l,
        (v[2] as number) / l,
      ];
      const h = planet.heightAt(...p) * 6371;
      if (k > 0) {
        const run = Math.hypot(p[0] - prevP[0], p[1] - prevP[1], p[2] - prevP[2]) * 6371;
        max = Math.max(max, Math.abs(h - prev) / run);
      }
      prev = h;
      prevP = p;
    }
    return max;
  }

  /** Land shore cells of a class with an orthogonal ocean neighbour, away from rivers and lakes. */
  function shorePairs(type: number, limit: number): [number, number][] {
    const rivers = riverInfluenced();
    const lakes = lakeInfluenced();
    const out: [number, number][] = [];
    const f = data.fields;
    for (let c = 0; c < grid.cellCount && out.length < limit; c += 3) {
      if (f.coast[c] !== type || (f.elevation[c] as number) < 0 || rivers[c] || lakes[c]) continue;
      for (let k = 0; k < 8; k += 2) {
        const d = grid.neighbours[c * 8 + k] as number;
        if (d >= 0 && (f.elevation[d] as number) < 0 && (f.lakeId[d] as number) < 0) {
          out.push([c, d]);
          break;
        }
      }
    }
    return out;
  }

  it('classifies the planet coasts into every class', () => {
    const counts = new Int32Array(6);
    for (let c = 0; c < grid.cellCount; c++) {
      const t = data.fields.coast[c] as number;
      counts[t] = (counts[t] as number) + 1;
    }
    for (let t = 1; t < 6; t++) expect(counts[t]).toBeGreaterThan(100);
  });

  it('raises steep faces on cliff coasts, keeps beaches gentle', () => {
    const cliffs = shorePairs(CoastType.Cliff, 60);
    const beaches = shorePairs(CoastType.Beach, 60);
    expect(cliffs.length).toBeGreaterThan(30);
    expect(beaches.length).toBeGreaterThan(30);
    const median = (v: number[]): number => [...v].sort((x, y) => x - y)[v.length >> 1] as number;
    const cliffSlope = median(cliffs.map(([l, s]) => transectSlope(l, s)));
    const beachSlope = median(beaches.map(([l, s]) => transectSlope(l, s)));
    expect(cliffSlope).toBeGreaterThan(1.5);
    expect(beachSlope).toBeLessThan(0.6);
  });

  it('writes the shore attribute near coasts only, in [0, 1]', () => {
    const surface = planetT().chunkSurface(chunkVertexSpacing(4, 33));
    const out = new Float32Array(2);
    let surf = 0;
    for (let c = 0; c < grid.cellCount; c += 11) {
      surface.shoreAt(...center(c), out, 0);
      expect(out[0]).toBeGreaterThanOrEqual(0);
      expect(out[0]).toBeLessThanOrEqual(1);
      expect(out[1]).toBeGreaterThanOrEqual(0);
      expect(out[1]).toBeLessThanOrEqual(1);
      if ((detail.coastSurf[c] as number) === 0) expect(out[0]).toBeLessThan(1e-6);
      if ((out[0] as number) > 1e-3) surf++;
    }
    expect(surf).toBeGreaterThan(100);
  });
});

/** The pre-M3-14 smoothing loop, kept as the reference for the unrolled one. */
function smoothReference(neighbours: Int32Array, field: Float32Array, passes: number): void {
  const n = field.length;
  const tmp = new Float32Array(n);
  for (let p = 0; p < passes; p++) {
    for (let c = 0; c < n; c++) {
      let sum = 4 * (field[c] as number);
      let w = 4;
      for (let k = 0; k < 8; k++) {
        const cc = neighbours[c * 8 + k] as number;
        if (cc === -1) continue;
        const wk = (k & 1) === 0 ? 2 : 1;
        sum += wk * (field[cc] as number);
        w += wk;
      }
      tmp[c] = sum / w;
    }
    field.set(tmp);
  }
}

/** Every typed array of a chunk mesh (plants included) must match byte for byte. */
function expectSameMesh(a: ChunkMeshData, b: ChunkMeshData, what: string): void {
  const arrays = (m: object, prefix: string, out: Map<string, ArrayBufferView>): void => {
    for (const [k, v] of Object.entries(m)) {
      if (ArrayBuffer.isView(v)) out.set(prefix + k, v);
      else if (v && typeof v === 'object') arrays(v as object, `${prefix}${k}.`, out);
    }
  };
  const ma = new Map<string, ArrayBufferView>();
  const mb = new Map<string, ArrayBufferView>();
  arrays(a, '', ma);
  arrays(b, '', mb);
  expect([...ma.keys()].sort(), what).toEqual([...mb.keys()].sort());
  for (const [k, va] of ma) {
    const vb = mb.get(k) as ArrayBufferView;
    const ba = new Uint8Array(va.buffer, va.byteOffset, va.byteLength);
    const bb = new Uint8Array(vb.buffer, vb.byteOffset, vb.byteLength);
    let same = ba.length === bb.length;
    for (let i = 0; same && i < ba.length; i++) same = ba[i] === bb[i];
    if (!same) throw new Error(`${what}: ${k} differs`);
  }
}

describe('start-up and chunk cost (M3-14)', () => {
  it('the unrolled smoothing is bit-identical to the reference loop (cube corners too)', () => {
    const rng = createRng('smooth-ref');
    for (const passes of [1, 2, 3]) {
      const fields = [0, 1].map(() => {
        const f = new Float32Array(grid.cellCount);
        for (let c = 0; c < f.length; c++) f[c] = rng.next() * 2 - 0.5;
        return f;
      });
      const ref = fields.map((f) => f.slice());
      smoothCellFields(grid.neighbours, fields, passes);
      for (const r of ref) smoothReference(grid.neighbours, r, passes);
      for (const [i, f] of fields.entries()) {
        expect(new Uint32Array(f.buffer)).toEqual(new Uint32Array((ref[i] as Float32Array).buffer));
      }
    }
  });

  it('the coast support mask covers every nonzero coast weight', () => {
    const mask = coastSupportMask(detail);
    let near = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      if (mask[c] === 1) near++;
      else {
        for (const f of [detail.coastSand, detail.coastCliff, detail.coastSurf, detail.coastReef]) {
          fastExpect(f[c]).toBe(0);
        }
      }
    }
    // A thin band along the coasts (shore cells + 2 rings), a small part of the planet.
    expect(near).toBeGreaterThan(5000);
    expect(near).toBeLessThan(grid.cellCount / 3);
  });

  /** Chunks touching a shore cell, inland / open-sea chunks, and chunks on face edges per lod. */
  function chunkSample(d: PlanetData, g: PlanetGrid, lods: readonly number[]): ChunkId[] {
    const ids: ChunkId[] = [];
    for (const lod of lods) {
      const side = 2 ** lod;
      let coastal = 0;
      let other = 0;
      const rng = createRng(`chunks-${lod}-${g.n}`);
      for (let tries = 0; tries < 4000 && (coastal < 6 || other < 2); tries++) {
        const id: ChunkId = {
          face: FACES[Math.floor(rng.next() * 6)] as ChunkId['face'],
          lod,
          x: Math.floor(rng.next() * side),
          y: Math.floor(rng.next() * side),
        };
        const b = chunkUvBounds(id);
        let shore = false;
        for (let i = 0; i <= 6 && !shore; i++) {
          for (let j = 0; j <= 6 && !shore; j++) {
            const p = faceUvToSphere(
              id.face,
              b.uMin + ((b.uMax - b.uMin) * i) / 6,
              b.vMin + ((b.vMax - b.vMin) * j) / 6,
            );
            shore = d.fields.coast[g.cellOf(p.x, p.y, p.z)] !== CoastType.None;
          }
        }
        if (shore && coastal < 6) {
          ids.push(id);
          coastal++;
        } else if (!shore && other < 2) {
          ids.push(id);
          other++;
        }
      }
      // Face edges and corners (the stencil falls back to sampleField there).
      ids.push({ face: FACES[lod % 6] as ChunkId['face'], lod, x: 0, y: side - 1 });
      ids.push({ face: FACES[(lod + 3) % 6] as ChunkId['face'], lod, x: side - 1, y: 0 });
    }
    return ids;
  }

  it.each([
    ['deity', 128],
    ['atlas', 64],
  ] as const)(
    'chunks are identical with and without the shared stencils and coast gating (%s, n = %i)',
    (seed, n) => {
      const d = seed === SEED ? data : sharedPlanet(seed, n);
      const g = seed === SEED ? grid : PlanetGrid.fromBuffers(d.grid);
      const b = seed === SEED ? base : createTerrain(seed);
      const dd = planetDetailDataFor(d);
      if (!dd) throw new Error('no detail');
      const det = planetDetailFromData(g, dd, seed);
      const cfg = { seed, radius: 1, resolution: 33 };
      const extras = {
        detail: det,
        grid: g,
        fields: d.fields as never,
        seasonTemperature: dd.seasonTemperature ?? null,
      };
      const fast = createTerrainChunkBuild(cfg, b, extras);
      const ref = createTerrainChunkBuild(cfg, b, {
        ...extras,
        planetTerrain: { fastSampling: false },
      });
      const ids = chunkSample(d, g, [0, 1, 2, 4, 6]);
      expect(ids.length).toBeGreaterThan(40);
      let shoreVertices = 0;
      for (const id of ids) {
        const mf = fast(id);
        expectSameMesh(mf, ref(id), `${seed} ${chunkKey(id)}`);
        for (const v of mf.shore ?? []) if (v > 0) shoreVertices++;
      }
      // The sample really exercises the coast code.
      expect(shoreVertices).toBeGreaterThan(1000);
    },
    30_000,
  );
});
