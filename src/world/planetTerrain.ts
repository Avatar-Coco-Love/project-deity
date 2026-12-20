/**
 * Terrain from planet data (M2-07): the M1-04 noise terrain refined by `PlanetData`, so zoomed-in
 * chunks agree with the planet: eroded valleys and filled flats (an interpolated correction),
 * river channels carved from the river network, lake beds below their water level, and colours
 * from the climate biomes, blended smoothly between cells. The result is a `Terrain` (same
 * interface), a pure function of the direction + PlanetData, so chunk seams stay closed and the
 * workers and the main thread build bit-identical meshes. No three.js, no DOM.
 * See docs/ARCHITECTURE.md, "Terrain from planet data".
 */

import { latLonToVec3 } from '../shared/cubeSphere';
import { createRng } from '../shared/rng';
import { metresToElevation } from '../shared/scale';
import { BIOME_COLORS_LINEAR, Biome, MOUNTAIN_ELEVATION } from './biomes';
import { createFbm, createSimplex3, type Noise3 } from './noise';
import type { PlanetFieldArray } from './planet/planetData';
import type { PlanetData } from './planet/planetData';
import { NO_NEIGHBOUR, PlanetGrid } from './planetGrid';
import { encodeSeaLevelTemperatures } from './seasonalTemperature';
import {
  DEFAULT_RIVER_PARAMS,
  buildRiverNetwork,
  carveRivers,
  type RiverCarveInfo,
  type RiverNetwork,
  type RiverParams,
} from './riverNetwork';
import {
  createTerrain,
  SEABED_SAND_M,
  seabedColor,
  type Terrain,
  type TerrainSample,
} from './terrain';

/** PlanetData fields the detail reads (sent to every chunk worker once). */
export const PLANET_DETAIL_FIELDS = [
  'elevation',
  'elevationBase',
  'lakeId',
  'lakeLevel',
  'flowTo',
  'discharge',
  'river',
  'biome',
] as const;

/** The typed fields {@link createPlanetDetail} needs. */
export interface PlanetDetailFields {
  readonly elevation: Float32Array;
  readonly elevationBase: Float32Array;
  readonly lakeId: Int32Array;
  readonly lakeLevel: Float32Array;
  readonly flowTo: Int32Array;
  readonly discharge: Float32Array;
  readonly river: Uint8Array;
  readonly biome: Uint8Array;
}

/** Lake beds sit at least this far below the lake surface (metres). */
export const LAKE_BED_MARGIN_M = 1.5;
/** Lake weight (sampled lake mask) where beds start being pushed down / are fully below. */
export const LAKE_WEIGHT_START = 0.25;
export const LAKE_WEIGHT_FULL = 0.5;
/**
 * Colour-sampling domain warp: biome colours are sampled at the direction displaced by up to this
 * many cells (2-octave fbm with a wavelength of `COLOR_WARP_WAVELENGTH_CELLS`), so biome borders
 * do not trace the cell grid. Heights are never warped.
 */
export const COLOR_WARP_CELLS = 0.6;
const COLOR_WARP_WAVELENGTH_CELLS = 3;
/**
 * Smoothing passes (3 x 3 binomial kernel on the cell grid, M1-09) over the per-cell colour and
 * `rockable` fields: each pass turns a categorical biome step into a ramp about a cell wider, so
 * interpolated borders become smooth bands instead of tracing the cell grid (stair steps at orbit
 * zoom). 2 passes = a ~1-cell Gaussian (sigma ~ 0.7 cell per pass).
 */
export const COLOR_SMOOTH_PASSES = 2;
/**
 * Land height (metres above sea level) over which river carving fades in from the coast (M1-09):
 * carving is land-only, and without the fade the height would jump where a channel reaches the
 * sea, which the drawn water surface turns into a jagged coastline.
 */
export const COAST_CARVE_FADE_M = 3;
/** Water depth (metres) over which lake/river colour fades in at the waterline. */
const WATERLINE_M = 0.5;
/** Lake depth (metres) where lake water reaches its deepest colour. */
const LAKE_DEEP_M = 25;

// Hot-loop constants (module locals, not property loads).
const SNOW = Biome.Snow;
const SEA_ICE = Biome.SeaIce;
const BEACH = Biome.Beach;

/**
 * Derived per-cell data and the river network: plain typed arrays (structured-cloneable,
 * transferable). The planet worker builds it next to `PlanetData` and transfers it to the main
 * thread; chunk workers derive it from the raw fields themselves.
 */
export interface PlanetDetailData {
  /** `elevation - elevationBase`. */
  readonly correction: Float32Array;
  /** 1 on lake cells, 0 elsewhere (sampled: smooth shore weight). */
  readonly lakeWeight: Float32Array;
  /** Lake level on lake cells and their neighbours (the highest adjacent lake), 0 elsewhere. */
  readonly lakeSurface: Float32Array;
  /** Biome colour (linear RGB) per cell; ocean cells carry their land neighbours' mean. */
  readonly colorR: Float32Array;
  readonly colorG: Float32Array;
  readonly colorB: Float32Array;
  /** 0 where altitude must not fade to rock (snow, ice), 1 elsewhere. */
  readonly rockable: Float32Array;
  readonly biome: Uint8Array;
  /**
   * Seasonal sea-level temperatures for the chunk vertices (M2-08,
   * `encodeSeaLevelTemperatures`): present when the planet worker derived the detail
   * ({@link planetDetailDataFor}); chunk workers receive it separately (`seasonTemperature`).
   */
  readonly seasonTemperature?: Int8Array;
  readonly rivers: RiverNetwork;
}

/** {@link PlanetDetailData} resolved for sampling (grid, colour warp, parameters). */
export interface PlanetDetail extends PlanetDetailData {
  readonly grid: PlanetGrid;
  readonly riverParams: RiverParams;
  /** Colour domain warp (fbm in [-1, 1]) and its amplitude (unit-sphere units). */
  readonly colorWarp: Noise3;
  readonly colorWarpAmplitude: number;
}

/** The detail fields from a field map, or null if one is missing or has the wrong type/length. */
export function planetDetailFields(
  fields: Readonly<Record<string, PlanetFieldArray | undefined>> | undefined,
  cellCount: number,
): PlanetDetailFields | null {
  if (!fields) return null;
  const f = fields;
  const ok =
    f.elevation instanceof Float32Array &&
    f.elevationBase instanceof Float32Array &&
    f.lakeId instanceof Int32Array &&
    f.lakeLevel instanceof Float32Array &&
    f.flowTo instanceof Int32Array &&
    f.discharge instanceof Float32Array &&
    f.river instanceof Uint8Array &&
    f.biome instanceof Uint8Array;
  if (!ok) return null;
  for (const name of PLANET_DETAIL_FIELDS) if (f[name]?.length !== cellCount) return null;
  return f as unknown as PlanetDetailFields;
}

/**
 * Smooths per-cell fields in place with `passes` of a 3 x 3 binomial kernel (centre 4,
 * orthogonal neighbours 2, diagonal 1, renormalized where a cube-corner cell lacks its diagonal),
 * across face edges through the grid's neighbour table. Constant fields stay constant; the mean
 * is roughly preserved. `neighbours` is `PlanetGrid.neighbours` (8 per cell).
 */
export function smoothCellFields(
  neighbours: Int32Array,
  fields: readonly Float32Array[],
  passes: number,
): void {
  if (passes <= 0 || fields.length === 0) return;
  const n = (fields[0] as Float32Array).length;
  const tmp = new Float32Array(n);
  for (const field of fields) {
    for (let p = 0; p < passes; p++) {
      for (let c = 0; c < n; c++) {
        let sum = 4 * (field[c] as number);
        let w = 4;
        for (let k = 0; k < 8; k++) {
          const cc = neighbours[c * 8 + k] as number;
          if (cc === NO_NEIGHBOUR) continue;
          const wk = (k & 1) === 0 ? 2 : 1;
          sum += wk * (field[cc] as number);
          w += wk;
        }
        tmp[c] = sum / w;
      }
      field.set(tmp);
    }
  }
}

/**
 * Derives the detail data for a planet (10-40 ms at n = 128; run it in a worker). `terrain` is
 * the M1-04 terrain of the same seed (river nodes read its surface).
 */
export function computePlanetDetailData(
  grid: PlanetGrid,
  fields: PlanetDetailFields,
  terrain: Terrain,
  seed: number | string,
  riverParams: RiverParams = DEFAULT_RIVER_PARAMS,
): PlanetDetailData {
  const n = grid.cellCount;
  const { elevation, elevationBase, lakeId, lakeLevel, biome } = fields;
  const nb = grid.neighbours;
  const noNeighbour = NO_NEIGHBOUR;
  const correction = new Float32Array(n);
  const lakeWeight = new Float32Array(n);
  const lakeSurface = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    correction[c] = (elevation[c] as number) - (elevationBase[c] as number);
    if ((lakeId[c] as number) < 0) continue;
    lakeWeight[c] = 1;
    const level = lakeLevel[c] as number;
    for (let m = -1; m < 8; m++) {
      const cc = m < 0 ? c : (nb[c * 8 + m] as number);
      if (cc === NO_NEIGHBOUR) continue;
      // Lake cells keep their own level; neighbours take the highest adjacent lake.
      if ((lakeId[cc] as number) >= 0 && cc !== c) continue;
      if (cc === c || level > (lakeSurface[cc] as number)) lakeSurface[cc] = level;
    }
  }
  const colorR = new Float32Array(n);
  const colorG = new Float32Array(n);
  const colorB = new Float32Array(n);
  const rockable = new Float32Array(n);
  const isLand = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if ((elevation[c] as number) >= 0 || (lakeId[c] as number) >= 0) isLand[c] = 1;
  }
  const lut = BIOME_COLORS_LINEAR;
  for (let c = 0; c < n; c++) {
    let b = biome[c] as number;
    if (isLand[c] === 0) {
      // Ocean cells blend like their land neighbours so coasts do not pick up ocean blue.
      let count = 0;
      let r = 0;
      let g = 0;
      let bl = 0;
      let rk = 0;
      for (let m = 0; m < 8; m++) {
        const cc = nb[c * 8 + m] as number;
        if (cc === noNeighbour || isLand[cc] === 0) continue;
        const nbBiome = biome[cc] as number;
        count++;
        r += lut[3 * nbBiome] as number;
        g += lut[3 * nbBiome + 1] as number;
        bl += lut[3 * nbBiome + 2] as number;
        rk += nbBiome === SNOW || nbBiome === SEA_ICE ? 0 : 1;
      }
      if (count > 0) {
        colorR[c] = r / count;
        colorG[c] = g / count;
        colorB[c] = bl / count;
        rockable[c] = rk / count;
        continue;
      }
      b = BEACH;
    }
    colorR[c] = lut[3 * b] as number;
    colorG[c] = lut[3 * b + 1] as number;
    colorB[c] = lut[3 * b + 2] as number;
    rockable[c] = b === SNOW || b === SEA_ICE ? 0 : 1;
  }
  smoothCellFields(nb, [colorR, colorG, colorB, rockable], COLOR_SMOOTH_PASSES);
  const riverSeed = createRng(seed).fork('rivers').seed;
  const rivers = buildRiverNetwork(
    {
      grid,
      elevation,
      lakeId,
      lakeLevel,
      flowTo: fields.flowTo,
      discharge: fields.discharge,
      river: fields.river,
      seed: riverSeed,
      landRelief: terrain.params.landRelief,
      surfaceAt: (x, y, z) => terrain.elevationAt(x, y, z) + grid.sampleField(correction, x, y, z),
    },
    riverParams,
  );
  return {
    correction,
    lakeWeight,
    lakeSurface,
    colorR,
    colorG,
    colorB,
    rockable,
    biome,
    rivers,
  };
}

/** Resolves detail data (e.g. received from the planet worker) for sampling on `grid`. */
export function planetDetailFromData(
  grid: PlanetGrid,
  data: PlanetDetailData,
  seed: number | string,
  riverParams: RiverParams = DEFAULT_RIVER_PARAMS,
): PlanetDetail {
  const n = grid.cellCount;
  for (const a of [data.correction, data.lakeWeight, data.colorR, data.biome]) {
    if (a.length !== n) throw new RangeError('PlanetDetailData does not match the grid');
  }
  if (data.seasonTemperature && data.seasonTemperature.length !== 4 * n) {
    throw new RangeError('PlanetDetailData season temperatures do not match the grid');
  }
  if (data.rivers.bucketStart.length !== n + 1) {
    throw new RangeError('PlanetDetailData river index does not match the grid');
  }
  const cellAngle = Math.PI / 2 / grid.n;
  const colorWarp = createFbm(createSimplex3(createRng(seed).fork('colorWarp').seed), {
    octaves: 2,
    frequency: 1 / (COLOR_WARP_WAVELENGTH_CELLS * cellAngle),
  });
  return {
    ...data,
    grid,
    riverParams,
    colorWarp,
    colorWarpAmplitude: COLOR_WARP_CELLS * cellAngle,
  };
}

/** {@link computePlanetDetailData} + {@link planetDetailFromData}. */
export function createPlanetDetail(
  grid: PlanetGrid,
  fields: PlanetDetailFields,
  terrain: Terrain,
  seed: number | string,
  riverParams: RiverParams = DEFAULT_RIVER_PARAMS,
): PlanetDetail {
  return planetDetailFromData(
    grid,
    computePlanetDetailData(grid, fields, terrain, seed, riverParams),
    seed,
    riverParams,
  );
}

/**
 * Detail data for generated `PlanetData` (its own grid and seed): what the planet worker runs
 * after `generatePlanet`. Null when the data lacks a detail field.
 */
export function planetDetailDataFor(data: PlanetData): PlanetDetailData | null {
  const grid = PlanetGrid.fromBuffers(data.grid);
  const fields = planetDetailFields(
    data.fields as unknown as Readonly<Record<string, PlanetFieldArray | undefined>>,
    data.cellCount,
  );
  if (!fields) return null;
  const detail = computePlanetDetailData(grid, fields, createTerrain(data.seed), data.seed);
  const f = data.fields;
  const seasons = [
    f.temperatureSpring,
    f.temperatureSummer,
    f.temperatureAutumn,
    f.temperatureWinter,
  ];
  if (seasons.some((t) => !(t instanceof Float32Array))) return detail;
  return {
    ...detail,
    seasonTemperature: encodeSeaLevelTemperatures(f.elevation, seasons as Float32Array[]),
  };
}

/** Every buffer of `data` (deduplicated), for a `postMessage` transfer list. */
export function planetDetailTransferables(data: PlanetDetailData): ArrayBuffer[] {
  const r = data.rivers;
  const arrays = [
    data.correction,
    data.lakeWeight,
    data.lakeSurface,
    data.colorR,
    data.colorG,
    data.colorB,
    data.rockable,
    data.biome,
    data.seasonTemperature,
    r.nodeCell,
    r.nodeNext,
    r.nodePos,
    r.nodeDischarge,
    r.nodeBed,
    r.segments,
    r.bucketStart,
    r.bucketSegs,
  ];
  const out: ArrayBuffer[] = [];
  for (const a of arrays) {
    if (a && a.buffer instanceof ArrayBuffer && !out.includes(a.buffer)) out.push(a.buffer);
  }
  return out;
}

const detailCache = new WeakMap<PlanetGrid, { key: readonly unknown[]; detail: PlanetDetail }[]>();

function cacheKey(
  f: PlanetDetailFields,
  terrain: Terrain,
  seed: number | string,
): readonly unknown[] {
  return [...PLANET_DETAIL_FIELDS.map((name) => f[name]), terrain, seed];
}

function remember(grid: PlanetGrid, key: readonly unknown[], detail: PlanetDetail): void {
  let entries = detailCache.get(grid);
  if (!entries) {
    entries = [];
    detailCache.set(grid, entries);
  }
  entries.push({ key, detail });
  if (entries.length > 2) entries.shift();
}

/**
 * Memoized {@link createPlanetDetail}: the same grid, field arrays, terrain and seed give the same
 * detail object (each thread builds it once per planet; the main thread primes it with the planet
 * worker's result, {@link primePlanetDetail}). Null when the fields are incomplete.
 */
export function planetDetailFor(
  grid: PlanetGrid,
  fields: Readonly<Record<string, PlanetFieldArray | undefined>> | undefined,
  terrain: Terrain,
  seed: number | string,
): PlanetDetail | null {
  const f = planetDetailFields(fields, grid.cellCount);
  if (!f) return null;
  const key = cacheKey(f, terrain, seed);
  const hit = detailCache.get(grid)?.find((e) => e.key.every((v, i) => v === key[i]));
  if (hit) return hit.detail;
  const detail = createPlanetDetail(grid, f, terrain, seed);
  remember(grid, key, detail);
  return detail;
}

/**
 * Registers an already built `detail` (from the planet worker) for these inputs, so
 * {@link planetDetailFor} returns it instead of deriving it again on this thread. Returns false
 * (and stores nothing) when the fields are incomplete.
 */
export function primePlanetDetail(
  grid: PlanetGrid,
  fields: Readonly<Record<string, PlanetFieldArray | undefined>> | undefined,
  terrain: Terrain,
  seed: number | string,
  detail: PlanetDetail,
): boolean {
  const f = planetDetailFields(fields, grid.cellCount);
  if (!f) return false;
  remember(grid, cacheKey(f, terrain, seed), detail);
  return true;
}

/** Linear-RGB colours. */
const color = (b: number): [number, number, number] => [
  BIOME_COLORS_LINEAR[3 * b] as number,
  BIOME_COLORS_LINEAR[3 * b + 1] as number,
  BIOME_COLORS_LINEAR[3 * b + 2] as number,
];
const SHALLOW = color(Biome.Ocean);
const ROCK = color(Biome.Mountain);
/** River / shallow lake water (a little greener and lighter than the open ocean). */
export const RIVER_WATER_LINEAR: readonly [number, number, number] = [0.045, 0.16, 0.3];
/** Elevation where land colours start fading toward rock (as in M1-04 `terrain.colorAt`). */
const ROCK_START = 0.35;

function smooth(edge0: number, edge1: number, x: number): number {
  const t = (x - edge0) / (edge1 - edge0);
  const c = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/**
 * The planet-aware terrain. `elevationAt` = clamp(noise + sampled correction, lake beds pushed
 * below `lakeLevel - LAKE_BED_MARGIN_M`, then river channels carved on land, [-1, 1]);
 * `heightAt` as M1-04 (land `e * landRelief`, sea floor `e * oceanRelief`; no ice shelf since
 * M2-08: sea ice is seasonal, drawn by the shader); `colorAt` from the climate biome colours
 * (sampled per channel, smoothed), rock with altitude, water in lakes and channels, the M1-09 sea
 * floor; `biomeAt` the cell's climate biome. Moisture/temperature stay M1-04's.
 */
export function createPlanetTerrain(base: Terrain, detail: PlanetDetail): Terrain {
  const { params } = base;
  const {
    grid,
    correction,
    lakeWeight,
    lakeSurface,
    colorR,
    colorG,
    colorB,
    rockable,
    biome,
    rivers,
    colorWarp,
    colorWarpAmplitude: warpAmp,
  } = detail;
  const bedShape = detail.riverParams.bedShape;
  const lakeMargin = metresToElevation(LAKE_BED_MARGIN_M, params.landRelief);
  const waterline = metresToElevation(WATERLINE_M, params.landRelief);
  const lakeDeep = metresToElevation(LAKE_DEEP_M, params.landRelief);
  const coastFade = metresToElevation(COAST_CARVE_FADE_M, params.landRelief);
  const sandDepth = metresToElevation(SEABED_SAND_M, params.landRelief);
  const carve: RiverCarveInfo = { wet: 0, bed: NaN };

  // One-entry cache (mesh building asks for the height, then the colour, of a vertex).
  let cx = NaN;
  let cy = NaN;
  let cz = NaN;
  let cE = 0;
  let cWet = 0;
  /** Lake water depth above the point (normalized), <= 0 when not under a lake. */
  let cLakeDepth = 0;

  function evaluate(x: number, y: number, z: number): void {
    if (x === cx && y === cy && z === cz) return;
    let e = base.elevationAt(x, y, z) + grid.sampleField(correction, x, y, z);
    let lakeDepth = 0;
    const w = grid.sampleField(lakeWeight, x, y, z);
    if (w > LAKE_WEIGHT_START) {
      const level = grid.sampleField(lakeSurface, x, y, z);
      const target = level - lakeMargin;
      if (e > target) e -= smooth(LAKE_WEIGHT_START, LAKE_WEIGHT_FULL, w) * (e - target);
      lakeDepth = level - e;
    }
    let wet = 0;
    if (e > 0) {
      // Faded in over the first COAST_CARVE_FADE_M above sea level, so the height stays
      // continuous where a channel meets the coast (M1-09: the drawn water shows any step).
      const k = e >= coastFade ? 1 : smooth(0, coastFade, e);
      const carved = carveRivers(rivers, grid, x, y, z, e, carve, bedShape);
      e += (carved - e) * k;
      wet = carve.wet * k;
    }
    cx = x;
    cy = y;
    cz = z;
    cE = e < -1 ? -1 : e > 1 ? 1 : e;
    cWet = wet;
    cLakeDepth = lakeDepth;
  }

  function elevationAt(x: number, y: number, z: number): number {
    evaluate(x, y, z);
    return cE;
  }

  function heightAt(x: number, y: number, z: number): number {
    evaluate(x, y, z);
    // No ice shelf (M2-08): sea ice is seasonal, drawn by the terrain shader from the vertex
    // temperatures, so the sea floor is always the real floor.
    return cE > 0 ? cE * params.landRelief : cE * params.oceanRelief;
  }

  // Warped colour-sampling direction (unit), shared by colours and `biomeAt`.
  let wx = 0;
  let wy = 0;
  let wz = 0;
  function warp(x: number, y: number, z: number): void {
    const px = x + warpAmp * colorWarp(x + 17.3, y, z);
    const py = y + warpAmp * colorWarp(x, y + 29.1, z);
    const pz = z + warpAmp * colorWarp(x, y, z + 41.7);
    const l = Math.sqrt(px * px + py * py + pz * pz);
    wx = px / l;
    wy = py / l;
    wz = pz / l;
  }

  function biomeAt(x: number, y: number, z: number): Biome {
    warp(x, y, z);
    return biome[grid.cellOf(wx, wy, wz)] as Biome;
  }

  function colorAt(x: number, y: number, z: number, out: Float32Array, offset: number): void {
    evaluate(x, y, z);
    const e = cE;
    let r: number;
    let g: number;
    let b: number;
    if (e <= 0 && cLakeDepth <= 0) {
      // Sea floor (M1-09: the renderer draws the water, and seasonal sea ice, M2-08, over it).
      seabedColor(e, out, offset);
      r = out[offset] as number;
      g = out[offset + 1] as number;
      b = out[offset + 2] as number;
      if (-e < sandDepth) {
        // The shore: the land colour continues below the waterline and fades to sand, so the
        // colour is continuous where the drawn water meets the land (no per-vertex sand teeth).
        warp(x, y, z);
        const t = smooth(0, sandDepth, -e);
        r = grid.sampleField(colorR, wx, wy, wz) * (1 - t) + r * t;
        g = grid.sampleField(colorG, wx, wy, wz) * (1 - t) + g * t;
        b = grid.sampleField(colorB, wx, wy, wz) * (1 - t) + b * t;
      }
    } else {
      warp(x, y, z);
      r = grid.sampleField(colorR, wx, wy, wz);
      g = grid.sampleField(colorG, wx, wy, wz);
      b = grid.sampleField(colorB, wx, wy, wz);
      const rock =
        grid.sampleField(rockable, wx, wy, wz) * smooth(ROCK_START, MOUNTAIN_ELEVATION, e);
      if (rock > 0) {
        r += (ROCK[0] - r) * rock;
        g += (ROCK[1] - g) * rock;
        b += (ROCK[2] - b) * rock;
      }
      // Water (M2-09 adds real surfaces): lakes by depth below their level, river channels
      // (faded out toward sea level, where the drawn sea takes over, so the shore colour is
      // continuous across the waterline).
      let water = e > 0 && e < waterline ? cWet * smooth(0, waterline, e) : cWet;
      let wr = RIVER_WATER_LINEAR[0];
      let wg = RIVER_WATER_LINEAR[1];
      let wb = RIVER_WATER_LINEAR[2];
      if (cLakeDepth > 0) {
        const lw = smooth(0, waterline, cLakeDepth);
        if (lw > water) water = lw;
        const t = smooth(0, lakeDeep, cLakeDepth);
        wr += (SHALLOW[0] - wr) * t;
        wg += (SHALLOW[1] - wg) * t;
        wb += (SHALLOW[2] - wb) * t;
      }
      if (water > 0) {
        r += (wr - r) * water;
        g += (wg - g) * water;
        b += (wb - b) * water;
      }
    }
    out[offset] = r;
    out[offset + 1] = g;
    out[offset + 2] = b;
  }

  function sample(x: number, y: number, z: number, out?: TerrainSample): TerrainSample {
    const s = base.sample(x, y, z, out);
    s.elevation = elevationAt(x, y, z);
    s.biome = biomeAt(x, y, z);
    return s;
  }

  return {
    params,
    elevationAt,
    heightAt,
    moistureAt: (x, y, z) => base.moistureAt(x, y, z),
    temperatureAt: (x, y, z) => base.temperatureAt(x, y, z),
    biomeAt,
    sample,
    colorAt,
    getHeightAt(lat: number, lon: number): number {
      const d = latLonToVec3(lat, lon);
      return heightAt(d.x, d.y, d.z);
    },
  };
}
