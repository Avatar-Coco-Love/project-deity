/**
 * Terrain from planet data (M2-07): the M1-04 noise terrain refined by `PlanetData`, so zoomed-in
 * chunks agree with the planet: tectonic relief, eroded valleys and filled flats (an interpolated
 * correction under per-vertex noise detail),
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
import type { ColorFn, WaterFn } from './faceMesh';
import { createFbm, createSimplex3, type Noise3 } from './noise';
import type { PlanetFieldArray } from './planet/planetData';
import type { PlanetData } from './planet/planetData';
import { type NoiseDetailFn, createNoiseDetail } from './planet/tectonics/detail';
import { NO_NEIGHBOUR, PlanetGrid } from './planetGrid';
import { encodeSeaLevelTemperatures } from './seasonalTemperature';
import {
  DEFAULT_RIVER_PARAMS,
  buildRiverNetwork,
  carveRivers,
  createRiverCarveInfo,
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
  'tectonicElevation',
  'uplift',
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
  readonly tectonicElevation: Float32Array;
  readonly uplift: Float32Array;
  readonly lakeId: Int32Array;
  readonly lakeLevel: Float32Array;
  readonly flowTo: Int32Array;
  readonly discharge: Float32Array;
  readonly river: Uint8Array;
  readonly biome: Uint8Array;
}

/** Lake beds sit at least this far below the lake surface (metres). */
export const LAKE_BED_MARGIN_M = 1.5;
/**
 * Lake weight (sampled lake mask) above which a point counts as lake for colours (sea-floor vs
 * lake-bed colouring below sea level).
 */
export const LAKE_WEIGHT_START = 0.25;
/**
 * Lake beds (M2-09): beds are pushed below the level by the larger of a *shape* weight, from the
 * smoothed lake mask `lakeShape` (+ shore noise) between {@link LAKE_SHAPE_START} and
 * {@link LAKE_SHAPE_FULL}, which gives round, natural shorelines, and a *core* weight from the raw
 * lake weight between {@link LAKE_WEIGHT_FULL_START} and {@link LAKE_WEIGHT_SURE}, which keeps
 * every lake cell (also one-cell-wide parts) under water.
 */
export const LAKE_SHAPE_START = 0.3;
export const LAKE_SHAPE_FULL = 0.55;
export const LAKE_WEIGHT_FULL_START = 0.7;
/** Lake weight from which beds are always below the level. */
export const LAKE_WEIGHT_SURE = 0.95;
/** Smoothing passes of the lake mask into `lakeShape` (as the colour fields). */
export const LAKE_SHAPE_SMOOTH_PASSES = 2;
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
 * Land height (metres above sea level) over which the painted river colour fades in from the
 * coast (M1-09; until M2-09 carving faded in the same way).
 */
export const COAST_CARVE_FADE_M = 3;
/**
 * Coast clamp of the carving (M2-09): within a channel, the carved height is at least
 * `-COAST_CARVE_SLOPE * e` (e = the uncarved height above sea level), so heights stay continuous
 * where a channel reaches the sea (carving is land-only), yet a channel 1.5 m deep is fully
 * carved from 0.5 m above sea level: the drawn river meets the sea without a dry sill. The
 * waterline of a mouth is the original coastline.
 */
export const COAST_CARVE_SLOPE = 3;
/**
 * Lake shore noise (M2-09): the shape weight is perturbed by up to this much (2-octave fbm,
 * wavelength {@link LAKE_SHORE_WAVELENGTH_CELLS} cells), so shorelines wander a little.
 */
export const LAKE_SHORE_NOISE = 0.12;
const LAKE_SHORE_WAVELENGTH_CELLS = 1.5;
/** Raw lake weight over which the shape push fades in at the edge of the lake region. */
const LAKE_SHAPE_EDGE = 0.15;
/** Water depth (metres) over which lake/river colour fades in at the waterline. */
const WATERLINE_M = 0.5;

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
  /**
   * `elevation - (elevationBase - tectonicElevation)`: the planet elevation minus its noise detail
   * at the cell centre, i.e. the M3-01 tectonic relief plus M2-05 erosion and pit filling. The
   * chunk terrain adds the noise detail back per vertex.
   */
  readonly correction: Float32Array;
  /** The `uplift` field (scales the ridged detail, M3-01). */
  readonly uplift: Float32Array;
  /** 1 on lake cells, 0 elsewhere (sampled: smooth shore weight). */
  readonly lakeWeight: Float32Array;
  /** The lake mask smoothed ({@link LAKE_SHAPE_SMOOTH_PASSES}): round shorelines (M2-09). */
  readonly lakeShape: Float32Array;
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
  /** Lake shore noise (fbm in [-1, 1], M2-09). */
  readonly shoreNoise: Noise3;
  /** Per-vertex noise detail on top of `correction` (M3-01, `createNoiseDetail(seed)`). */
  readonly noiseDetail: NoiseDetailFn;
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
    f.tectonicElevation instanceof Float32Array &&
    f.uplift instanceof Float32Array &&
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
  const { elevation, elevationBase, tectonicElevation, lakeId, lakeLevel, biome } = fields;
  const nb = grid.neighbours;
  const noNeighbour = NO_NEIGHBOUR;
  const correction = new Float32Array(n);
  const lakeWeight = new Float32Array(n);
  const lakeSurface = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    correction[c] =
      (elevation[c] as number) - ((elevationBase[c] as number) - (tectonicElevation[c] as number));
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
  const lakeShape = lakeWeight.slice();
  smoothCellFields(nb, [lakeShape], LAKE_SHAPE_SMOOTH_PASSES);
  const noise = createNoiseDetail(seed);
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
      surfaceAt: (x, y, z) =>
        noise.at(x, y, z, grid.sampleField(fields.uplift, x, y, z)) +
        grid.sampleField(correction, x, y, z),
    },
    riverParams,
  );
  return {
    correction,
    lakeWeight,
    lakeShape,
    lakeSurface,
    colorR,
    colorG,
    colorB,
    rockable,
    biome,
    uplift: fields.uplift,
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
  for (const a of [
    data.correction,
    data.uplift,
    data.lakeWeight,
    data.lakeShape,
    data.colorR,
    data.biome,
  ]) {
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
    shoreNoise: createFbm(createSimplex3(createRng(seed).fork('lakeShore').seed), {
      octaves: 2,
      frequency: 1 / (LAKE_SHORE_WAVELENGTH_CELLS * cellAngle),
    }),
    noiseDetail: createNoiseDetail(seed),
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
    data.lakeShape,
    data.lakeSurface,
    data.colorR,
    data.colorG,
    data.colorB,
    data.rockable,
    data.biome,
    data.uplift,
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
const ROCK = color(Biome.Mountain);
/** River water colour painted on channels too narrow for the drawn water at a chunk's lod. */
export const RIVER_WATER_LINEAR: readonly [number, number, number] = [0.045, 0.16, 0.3];
/** Lake and river bed sediment (linear RGB, dark silt), seen through the drawn water (M2-09). */
export const WATER_BED_LINEAR: readonly [number, number, number] = [0.09, 0.075, 0.05];
/** Elevation where land colours start fading toward rock (as in M1-04 `terrain.colorAt`). */
const ROCK_START = 0.35;

// Drawn water (M2-09): the terrain shader shades a water column above each fragment that lies
// below the vertex-interpolated water level (see docs/ARCHITECTURE.md, "Rivers and lakes
// rendering"). These constants shape that per-vertex level.
/** Margin (metres) below the ground of the level written where there is no water. */
export const DRY_WATER_MARGIN_M = 1;
/** Lake weight over which the lake level fades in at the edge of the lake region. */
export const LAKE_WATER_FADE = 0.2;
/** Lake weight band where a river's level hands over to the lake's (inlets and outlets). */
export const LAKE_CORE_START = 0.4;
export const LAKE_CORE_FULL = 0.6;
/**
 * River water is drawn where the channel is at least this many vertex spacings wide (fully from
 * the second value); narrower channels keep the painted water colour (coarse lods, orbit).
 */
export const RIVER_DRAW_MIN_SPACINGS = 0.8;
export const RIVER_DRAW_FULL_SPACINGS = 1.6;
/** Depth (metres) below the waterline over which beds fade to {@link WATER_BED_LINEAR}. */
const BED_FADE_M = 2;
/** Height above the waterline (metres) of the wet shore band, and how much it darkens. */
const WET_BAND_M = 0.8;
const WET_DARKEN = 0.35;

/** Channel weight -> drawn-river weight: full over the inner half of the bank. */
function riverPresence(presence: number): number {
  return presence >= 0.5 ? 1 : 2 * presence;
}

/**
 * Drawn-river weight for a channel of half width `half` at vertex spacing `spacing` (both
 * unit-sphere units): 0 below {@link RIVER_DRAW_MIN_SPACINGS} spacings of width, 1 from
 * {@link RIVER_DRAW_FULL_SPACINGS}. `spacing` 0 = full detail (always 1).
 */
export function riverDrawWeight(half: number, spacing: number): number {
  if (!(spacing > 0)) return 1;
  return smooth(RIVER_DRAW_MIN_SPACINGS, RIVER_DRAW_FULL_SPACINGS, (2 * half) / spacing);
}

/** Vertex spacing (unit-sphere units) of a chunk at `lod` with `resolution` vertices per side. */
export function chunkVertexSpacing(lod: number, resolution: number): number {
  return Math.PI / 2 / 2 ** lod / (resolution - 1);
}

/** The vertex hooks of planet chunks at one vertex spacing. */
export interface PlanetChunkSurface {
  /** Biome colours; channels too narrow for drawn water at this spacing are painted. */
  readonly colorAt: ColorFn;
  /**
   * The water attribute (M2-09): `out[offset]` = the water surface level as a render height
   * (`heightAt` units for radius 1: `level * landRelief` above sea level), `out[offset + 1]` =
   * flow (0 still lake water, 1 river). Where there is no water the level is
   * {@link DRY_WATER_MARGIN_M} below the ground, so interpolation toward a dry vertex never
   * floods it.
   */
  readonly waterAt: WaterFn;
}

/** The planet-aware terrain plus its water (M2-09). */
export interface PlanetTerrain extends Terrain {
  /**
   * Level (normalized elevation) of the lake or river water over the direction at full detail,
   * or NaN where the point is dry or the sea's (picking and the inspector: tapping a lake hits its
   * surface).
   */
  waterLevelAt(x: number, y: number, z: number): number;
  /**
   * Colour and water hooks for chunks with vertex spacing `spacing` (unit-sphere units,
   * {@link chunkVertexSpacing}; 0 = full detail). Pure functions of the direction for a given
   * spacing, so chunks of one lod share identical seam vertices.
   */
  chunkSurface(spacing: number): PlanetChunkSurface;
}

/** True for a terrain made by {@link createPlanetTerrain}. */
export function isPlanetTerrain(t: Terrain): t is PlanetTerrain {
  return typeof (t as Partial<PlanetTerrain>).chunkSurface === 'function';
}

function smooth(edge0: number, edge1: number, x: number): number {
  const t = (x - edge0) / (edge1 - edge0);
  const c = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/**
 * The planet-aware terrain. `elevationAt` = clamp(noise detail (M3-01 `createNoiseDetail`, at the
 * sampled `uplift`) + sampled correction (the tectonic base and erosion), lake beds pushed
 * below `lakeLevel - LAKE_BED_MARGIN_M`, then river channels carved on land, [-1, 1]);
 * `heightAt` as M1-04 (land `e * landRelief`, sea floor `e * oceanRelief`; no ice shelf since
 * M2-08: sea ice is seasonal, drawn by the shader); `colorAt` from the climate biome colours
 * (sampled per channel, smoothed), rock with altitude, silt beds and a wet shore under the drawn
 * lake and river water (M2-09), the M1-09 sea floor; `biomeAt` the cell's climate biome.
 * Moisture/temperature stay M1-04's. The water surfaces themselves are `chunkSurface().waterAt`.
 */
export function createPlanetTerrain(base: Terrain, detail: PlanetDetail): PlanetTerrain {
  const { params } = base;
  const {
    grid,
    correction,
    lakeWeight,
    lakeShape,
    lakeSurface,
    colorR,
    colorG,
    colorB,
    rockable,
    biome,
    rivers,
    colorWarp,
    colorWarpAmplitude: warpAmp,
    shoreNoise,
    noiseDetail,
    uplift,
  } = detail;
  const bedShape = detail.riverParams.bedShape;
  const lakeMargin = metresToElevation(LAKE_BED_MARGIN_M, params.landRelief);
  const waterline = metresToElevation(WATERLINE_M, params.landRelief);
  const coastFade = metresToElevation(COAST_CARVE_FADE_M, params.landRelief);
  const sandDepth = metresToElevation(SEABED_SAND_M, params.landRelief);
  const dryMargin = metresToElevation(DRY_WATER_MARGIN_M, params.landRelief);
  const bedFade = metresToElevation(BED_FADE_M, params.landRelief);
  const wetBand = metresToElevation(WET_BAND_M, params.landRelief);
  const carve = createRiverCarveInfo();

  // One-entry cache (mesh building asks for the height, then the colour, of a vertex).
  let cx = NaN;
  let cy = NaN;
  let cz = NaN;
  let cE = 0;
  let cWet = 0;
  /** Sampled lake weight (> 0 within a cell of a lake cell) and the lake level there. */
  let cLakeW = 0;
  let cLakeLevel = NaN;
  /** River channel weight, averaged water surface and half width (riverNetwork). */
  let cRiverP = 0;
  let cRiverS = NaN;
  let cRiverHalf = 0;

  function evaluate(x: number, y: number, z: number): void {
    if (x === cx && y === cy && z === cz) return;
    let e =
      noiseDetail.at(x, y, z, grid.sampleField(uplift, x, y, z)) +
      grid.sampleField(correction, x, y, z);
    const w = grid.sampleField(lakeWeight, x, y, z);
    let level = NaN;
    if (w > 0) {
      level = grid.sampleField(lakeSurface, x, y, z);
      // Round shorelines from the smoothed mask (faded in from the region's edge), and every lake
      // cell surely under water from the raw mask.
      let push =
        smooth(
          LAKE_SHAPE_START,
          LAKE_SHAPE_FULL,
          grid.sampleField(lakeShape, x, y, z) + LAKE_SHORE_NOISE * shoreNoise(x, y, z),
        ) * smooth(0, LAKE_SHAPE_EDGE, w);
      const core = smooth(LAKE_WEIGHT_FULL_START, LAKE_WEIGHT_SURE, w);
      if (core > push) push = core;
      const target = level - lakeMargin;
      if (push > 0 && e > target) e -= push * (e - target);
    }
    let wet = 0;
    // Below sea level nothing is carved, but a river mouth's water (level -> 0) still reaches.
    const carved = carveRivers(rivers, grid, x, y, z, e, carve, bedShape);
    if (e > 0) {
      // Clamped near the coast so the height stays continuous where a channel meets the sea
      // (the drawn water shows any step); the painted colour fades in over COAST_CARVE_FADE_M.
      const floor = -COAST_CARVE_SLOPE * e;
      wet = carve.wet * (e >= coastFade ? 1 : smooth(0, coastFade, e));
      e = carved > floor ? carved : floor;
    }
    const riverP = carve.presence;
    const riverS = carve.surface;
    const riverHalf = carve.half;
    cx = x;
    cy = y;
    cz = z;
    cE = e < -1 ? -1 : e > 1 ? 1 : e;
    cWet = wet;
    cLakeW = w;
    cLakeLevel = level;
    cRiverP = riverP;
    cRiverS = riverS;
    cRiverHalf = riverHalf;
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

  // Water of the cached point (M2-09), for a vertex spacing: level (normalized) and flow.
  let wLevel = 0;
  let wFlow = 0;
  /** Drawn-river weight of the cached point at `spacing` (0 when no channel reaches it). */
  function riverWeight(spacing: number): number {
    if (cRiverP <= 0) return 0;
    return riverPresence(cRiverP) * riverDrawWeight(cRiverHalf, spacing);
  }
  function waterOf(spacing: number): void {
    const dry = cE - dryMargin;
    const riverP = riverWeight(spacing);
    const lakeP = cLakeW > 0 ? smooth(0, LAKE_WATER_FADE, cLakeW) : 0;
    if (riverP <= 0 && lakeP <= 0) {
      wLevel = dry;
      wFlow = 0;
      return;
    }
    let level: number;
    let presence: number;
    let flow: number;
    if (lakeP > 0) {
      // Inside the lake the lake level rules; on its shore band a river keeps its own level, so
      // outlets drop away from the lake and inlets meet it without a step.
      flow = riverP * (1 - smooth(LAKE_CORE_START, LAKE_CORE_FULL, cLakeW));
      level = flow > 0 ? cLakeLevel + (cRiverS - cLakeLevel) * flow : cLakeLevel;
      presence = lakeP > riverP ? lakeP : riverP;
    } else {
      flow = 1;
      level = cRiverS;
      presence = riverP;
    }
    wLevel = dry + (level - dry) * presence;
    wFlow = flow;
  }

  function waterLevelAt(x: number, y: number, z: number): number {
    evaluate(x, y, z);
    waterOf(0);
    return wLevel > cE && wLevel > 0 ? wLevel : NaN;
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

  function colorFor(
    x: number,
    y: number,
    z: number,
    out: Float32Array,
    offset: number,
    spacing: number,
  ): void {
    evaluate(x, y, z);
    const e = cE;
    // Lake water depth over the point (normalized; < 0 above the lake level).
    const lakeDepth = cLakeW > 0 ? cLakeLevel - e : -Infinity;
    let r: number;
    let g: number;
    let b: number;
    if (e <= 0 && !(lakeDepth > 0 && cLakeW > LAKE_WEIGHT_START)) {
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
      // Under drawn water (M2-09): silt beds and a darker wet band along the shore. Rivers too
      // narrow to draw at this spacing keep the painted water colour (faded out toward sea level,
      // where the drawn sea takes over, so the shore colour is continuous across the waterline).
      const wetR = cWet > 0 && e < waterline ? cWet * smooth(0, waterline, e) : cWet;
      // How much drawn water covers this vertex (its interpolated level over the ground): beds
      // where it does, painted water where a channel is not drawn at this spacing.
      let drawn = 0;
      let paintK = 0;
      if (wetR > 0) {
        waterOf(spacing);
        drawn = smooth(0, waterline, wLevel - e);
        paintK = (1 - drawn) * (1 - smooth(0.5, 1, riverWeight(spacing)));
      }
      let bed = 0;
      let wetTint = 0;
      if (lakeDepth > -wetBand) {
        const lakeP = smooth(0, LAKE_WATER_FADE, cLakeW);
        bed = lakeP * smooth(0, bedFade, lakeDepth);
        wetTint = lakeP * smooth(-wetBand, 0, lakeDepth);
      }
      if (wetR > 0) {
        const rb = wetR * drawn;
        if (rb > bed) bed = rb;
        if (wetR > wetTint) wetTint = wetR;
      }
      if (bed > 0) {
        r += (WATER_BED_LINEAR[0] - r) * bed;
        g += (WATER_BED_LINEAR[1] - g) * bed;
        b += (WATER_BED_LINEAR[2] - b) * bed;
      }
      if (wetTint > 0) {
        const k = 1 - WET_DARKEN * wetTint;
        r *= k;
        g *= k;
        b *= k;
      }
      const paint = wetR * paintK;
      if (paint > 0) {
        r += (RIVER_WATER_LINEAR[0] - r) * paint;
        g += (RIVER_WATER_LINEAR[1] - g) * paint;
        b += (RIVER_WATER_LINEAR[2] - b) * paint;
      }
    }
    out[offset] = r;
    out[offset + 1] = g;
    out[offset + 2] = b;
  }

  const landRelief = params.landRelief;
  const oceanRelief = params.oceanRelief;
  const surfaces = new Map<number, PlanetChunkSurface>();
  function chunkSurface(spacing: number): PlanetChunkSurface {
    const key = spacing > 0 ? spacing : 0;
    let s = surfaces.get(key);
    if (!s) {
      s = {
        colorAt: (x, y, z, out, offset) => colorFor(x, y, z, out, offset, key),
        waterAt: (x, y, z, out, offset) => {
          evaluate(x, y, z);
          waterOf(key);
          out[offset] = wLevel > 0 ? wLevel * landRelief : wLevel * oceanRelief;
          out[offset + 1] = wFlow;
        },
      };
      surfaces.set(key, s);
    }
    return s;
  }
  const full = chunkSurface(0);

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
    colorAt: full.colorAt,
    getHeightAt(lat: number, lon: number): number {
      const d = latLonToVec3(lat, lon);
      return heightAt(d.x, d.y, d.z);
    },
    waterLevelAt,
    chunkSurface,
  };
}
