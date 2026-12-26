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
import type { Vec3 } from '../shared/math';
import { createRng } from '../shared/rng';
import { PLANET_RADIUS_M, elevationToMetres, metresToElevation } from '../shared/scale';
import { BIOME_COLORS_LINEAR, Biome, MOUNTAIN_ELEVATION } from './biomes';
import {
  type CoastDetailFields,
  type CoastWeights,
  cliffOffset,
  cliffProfile,
  computeCoastDetailFields,
  shoreFloorColor,
  shoreLandColor,
} from './coastDetail';
import { type EditedGround, createEditedGround } from './editedGround';
import type { ColorFn, RibbonFn, ShoreFn, WaterFn } from './faceMesh';
import { createFbm, createSimplex3, type Noise3 } from './noise';
import type { PlanetFieldArray } from './planet/planetData';
import type { PlanetData } from './planet/planetData';
import { type NoiseDetailFn, createNoiseDetail } from './planet/tectonics/detail';
import { NO_NEIGHBOUR, PlanetGrid } from './planetGrid';
import {
  fieldSlopes,
  sampleSmooth,
  sampleSmoothEdge,
  sampleSmoothStencil,
} from './planetGridSmooth';
import { encodeSeaLevelTemperatures } from './seasonalTemperature';
import {
  DEFAULT_RIVER_PARAMS,
  buildRiverNetwork,
  carveRivers,
  createRiverCarveInfo,
  nearestRiverPoint,
  RIVER_SEGMENT_STRIDE,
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
import {
  FLOW_LAKE,
  FLOW_RIVER,
  FLOW_SEA,
  type WaterKind,
  riverShare,
  waterKindOfFlow,
} from './waterFlow';
import { LOWERS, RAISES, type TerrainEditField, createTerrainEditField } from './terrainEdits';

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
  'coast',
  'coastExposure',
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
  /** M3-02 coast class and wave exposure of shore cells. */
  readonly coast: Uint8Array;
  readonly coastExposure: Float32Array;
}

/** Lake beds sit at least this far below the lake surface (metres). */
export const LAKE_BED_MARGIN_M = 1.5;
/**
 * Lake weight (sampled lake mask) above which a point counts as lake for colours (sea-floor vs
 * lake-bed colouring below sea level).
 */
const LAKE_WEIGHT_START = 0.25;
/**
 * Lake shore indicator terms (M2-09 push weights; since M3-11 the per-cell indicator of
 * {@link lakeShoreIndicator}): a *shape* term from the smoothed lake mask (`lakeShape`, see
 * {@link LAKE_SHAPE_SMOOTH_PASSES}) between {@link LAKE_SHAPE_START} and {@link LAKE_SHAPE_FULL},
 * which gives round shorelines, and a *core* term from the lake mask between
 * {@link LAKE_WEIGHT_FULL_START} and {@link LAKE_WEIGHT_SURE}, which keeps every lake cell (also
 * one-cell-wide parts) under water.
 */
const LAKE_SHAPE_START = 0.3;
const LAKE_SHAPE_FULL = 0.55;
const LAKE_WEIGHT_FULL_START = 0.7;
/** Lake weight from which beds are always below the level. */
export const LAKE_WEIGHT_SURE = 0.95;
/** Smoothing passes of the lake mask into `lakeShape` (as the colour fields). */
const LAKE_SHAPE_SMOOTH_PASSES = 2;
/**
 * Lake shorelines (M3-11). Per cell, a lake indicator `lambda = smax(a, b)` (smooth maximum,
 * width {@link LAKE_SHORE_SMAX}) of the shape term `a` (`lakeShape` scaled so
 * {@link LAKE_SHAPE_START} -> 0 and {@link LAKE_SHAPE_FULL} -> 1) and the core term `b` (the lake
 * mask, {@link LAKE_WEIGHT_FULL_START} -> 0, {@link LAKE_WEIGHT_SURE} -> 1; non-lake cells are
 * capped {@link LAKE_SHORE_DRY_MARGIN} below the level, so lake cells are always wet and others
 * dry at their centre). The shoreline crosses each lake / non-lake cell pair where `lambda`
 * interpolated linearly between their centres equals {@link LAKE_SHORE_LEVEL}, and
 * `lakeShoreDist` is the signed distance (metres, > 0 in the lake, clamped to
 * +-{@link LAKE_SHORE_DIST_MAX_M}) from each cell centre to the nearest crossing
 * ({@link computeLakeShoreDistance}). Chunk vertices sample it with the C1 interpolant plus
 * {@link LAKE_SHORE_NOISE_M} of shore noise: a smooth distance with a slope near 1, whose zero set
 * is the shoreline. Beds and banks are shaped from it ({@link lakeShoreProfile}) and the drawn
 * water's edge is interpolated from it, so shorelines are smooth curves and the shallows follow
 * them (see docs/ARCHITECTURE.md, "Rivers and lakes rendering").
 */
const LAKE_SHORE_LEVEL = 0.6;
const LAKE_SHORE_SMAX = 0.2;
const LAKE_SHORE_DRY_MARGIN = 0.3;
export const LAKE_SHORE_DIST_MAX_M = 240;
/** Shore noise (metres, the 2-octave `shoreNoise` fbm) added to the shore distance. */
const LAKE_SHORE_NOISE_M = 8;
export const LAKE_SHORE_SLOPE = 0.12;
export const LAKE_SHORE_EXACT_M = 8;
const LAKE_SHORE_BLEND_M = 24;
/**
 * Shelf: lake beds are at least `LAKE_SHELF_DEPTH_M * (1 - (1 - d / W)^2)` below the level,
 * `W = 2 * LAKE_SHELF_DEPTH_M / LAKE_SHORE_SLOPE` (the same slope at the shoreline, full depth
 * from W in), so the shallows follow the shoreline instead of the cell grid.
 */
export const LAKE_SHELF_DEPTH_M = 5;
/** Dry banks within the lake region are at least `min(slope * |d|, this)` above the level. */
export const LAKE_BANK_RISE_M = 1;
/**
 * Drawn shoreline band (M3-11): within `max(LAKE_SHORE_EXACT_M, this * vertex spacing)` of the
 * lake or river edge the water attribute's depth is `LAKE_SHORE_SLOPE * d` (linear in the smooth
 * signed distance), so the shoreline the shader interpolates is a smooth curve at every lod;
 * blended to the true depth (same sign) over as much again.
 */
const SHORE_BAND_SPACINGS = 1.5;
/**
 * Colour-sampling domain warp: biome colours are sampled at the direction displaced by up to this
 * many cells (2-octave fbm with a wavelength of `COLOR_WARP_WAVELENGTH_CELLS`), so biome borders
 * do not trace the cell grid. Heights are never warped.
 */
const COLOR_WARP_CELLS = 0.6;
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
const COAST_CARVE_FADE_M = 3;
/**
 * Coast clamp of the carving (M2-09): within a channel, the carved height is at least
 * `-COAST_CARVE_SLOPE * e` (e = the uncarved height above sea level), so heights stay continuous
 * where a channel reaches the sea (carving is land-only), yet a channel 1.5 m deep is fully
 * carved from 0.5 m above sea level: the drawn river meets the sea without a dry sill. The
 * waterline of a mouth is the original coastline.
 */
const COAST_CARVE_SLOPE = 3;
/** Wavelength (cells) of the 2-octave noise that lets lake shorelines wander a little. */
const LAKE_SHORE_WAVELENGTH_CELLS = 1.5;
/**
 * Colour detail (M3-10): per-vertex tints so close-up ground is not one smooth blend of cell
 * colours. Octave k of two simplex noises has a wavelength of
 * `COLOR_DETAIL_WAVELENGTH_M / 2^k` (1,280 m down to 20 m) and amplitude `COLOR_DETAIL_GAIN^k`;
 * a chunk keeps only octaves at least {@link COLOR_DETAIL_MIN_SPACINGS} vertex spacings long (fully
 * from {@link COLOR_DETAIL_FULL_SPACINGS}), so the detail is band-limited to what its vertices can
 * show (no aliasing; coarse lods keep the coarse octaves, close lods add the fine ones). Noise A
 * scales brightness by up to +-{@link COLOR_DETAIL_BRIGHTNESS}; noise B mixes in dry soil up to
 * {@link COLOR_DETAIL_SOIL} where it is above `PATCH_START..PATCH_FULL` and shifts toward
 * {@link LUSH_TINT} by up to {@link COLOR_DETAIL_LUSH} where it is below minus that (patches with
 * edges a vertex or two wide; both less on snow and ice, `rockable`).
 */
export const COLOR_DETAIL_OCTAVES = 7;
export const COLOR_DETAIL_WAVELENGTH_M = 1280;
const COLOR_DETAIL_GAIN = 0.8;
export const COLOR_DETAIL_MIN_SPACINGS = 2;
const COLOR_DETAIL_FULL_SPACINGS = 4;
const COLOR_DETAIL_BRIGHTNESS = 0.4;
const COLOR_DETAIL_SOIL = 0.4;
const COLOR_DETAIL_LUSH = 0.5;
/** Noise B range over which a soil or lush patch fades in (sharp edges). */
const PATCH_START = 0.12;
const PATCH_FULL = 0.3;
/** Multiplier toward which negative noise B shifts colours (deeper, greener: lush patches). */
const LUSH_TINT: readonly [number, number, number] = [0.7, 0.9, 0.6];
/** Dry soil / bare ground (linear RGB) mixed in by the colour detail. */
const SOIL_LINEAR: readonly [number, number, number] = [0.25, 0.16, 0.08];
/** Relative variation of the beach sand band's height (shore noise, M3-02). */
const SAND_BAND_NOISE = 0.35;
/** Reef patch wavelength (unit-sphere units: 60 m, M3-02). */
const REEF_WAVELENGTH = 60 / PLANET_RADIUS_M;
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
export interface PlanetDetailData extends CoastDetailFields {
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
  /**
   * Signed distance (metres, > 0 in lakes) from the cell centre to the lake shoreline (M3-11,
   * {@link computeLakeShoreDistance}); `-LAKE_SHORE_DIST_MAX_M` away from lakes. Replaces M2-09's
   * `lakeShape` (the smoothed mask it is derived from).
   */
  readonly lakeShoreDist: Float32Array;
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
  /**
   * Limited lattice slopes (`planetGridSmooth.fieldSlopes`, M3-17) of the four fields that shape
   * heights and are sampled with the C1 `sampleSmooth`: `correction`, `uplift`, `lakeShoreDist` and
   * `coastCliff`, each `2 * cellCount` long, in that order ({@link HEIGHT_SLOPE_FIELDS}).
   */
  readonly heightSlopes: Float32Array;
}

/** The fields of {@link PlanetDetailData.heightSlopes}, in order. */
export const HEIGHT_SLOPE_FIELDS = ['correction', 'uplift', 'lakeShoreDist', 'coastCliff'] as const;

/** {@link PlanetDetailData} resolved for sampling (grid, colour warp, parameters). */
export interface PlanetDetail extends PlanetDetailData {
  readonly grid: PlanetGrid;
  readonly riverParams: RiverParams;
  /** Colour domain warp (fbm in [-1, 1]) and its amplitude (unit-sphere units). */
  readonly colorWarp: Noise3;
  readonly colorWarpAmplitude: number;
  /** Lake shore noise (fbm in [-1, 1], M2-09). */
  readonly shoreNoise: Noise3;
  /**
   * Colour detail noises (M3-10, simplex in [-1, 1]): brightness and dry-soil patches, summed
   * over {@link COLOR_DETAIL_OCTAVES} octaves band-limited to a chunk's vertex spacing.
   */
  readonly colorDetailA: Noise3;
  readonly colorDetailB: Noise3;
  /** Per-vertex noise detail on top of `correction` (M3-01, `createNoiseDetail(seed)`). */
  readonly noiseDetail: NoiseDetailFn;
  /** Views into `heightSlopes` per field (M3-17). */
  readonly correctionSlopes: Float32Array;
  readonly upliftSlopes: Float32Array;
  readonly lakeShoreDistSlopes: Float32Array;
  readonly coastCliffSlopes: Float32Array;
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
    f.biome instanceof Uint8Array &&
    f.coast instanceof Uint8Array &&
    f.coastExposure instanceof Float32Array;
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
  const nb = neighbours;
  for (const field of fields) {
    // Ping-pong between the field and `tmp` (M3-14), copying back once after an odd count.
    let src: Float32Array = field;
    let dst: Float32Array = tmp;
    for (let p = 0; p < passes; p++) {
      for (let c = 0, o = 0; c < n; c++, o += 8) {
        const n0 = nb[o] as number;
        const n1 = nb[o + 1] as number;
        const n2 = nb[o + 2] as number;
        const n3 = nb[o + 3] as number;
        const n4 = nb[o + 4] as number;
        const n5 = nb[o + 5] as number;
        const n6 = nb[o + 6] as number;
        const n7 = nb[o + 7] as number;
        if ((n0 | n1 | n2 | n3 | n4 | n5 | n6 | n7) >= 0) {
          // All 8 neighbours (every cell but the 24 cube-corner cells): unrolled, with the same
          // summation order and weights as the general loop below, so bit-identical (M3-14:
          // ~7x faster than the loop for every cell).
          dst[c] =
            (4 * (src[c] as number) +
              2 * (src[n0] as number) +
              (src[n1] as number) +
              2 * (src[n2] as number) +
              (src[n3] as number) +
              2 * (src[n4] as number) +
              (src[n5] as number) +
              2 * (src[n6] as number) +
              (src[n7] as number)) /
            16;
          continue;
        }
        let sum = 4 * (src[c] as number);
        let w = 4;
        for (let k = 0; k < 8; k++) {
          const cc = nb[o + k] as number;
          if (cc === NO_NEIGHBOUR) continue;
          const wk = (k & 1) === 0 ? 2 : 1;
          sum += wk * (src[cc] as number);
          w += wk;
        }
        dst[c] = sum / w;
      }
      const t = src;
      src = dst;
      dst = t;
    }
    if (src !== field) field.set(src);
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
  const lakeShoreDist = computeLakeShoreDistance(grid, lakeWeight, lakeShape);
  const coasts = computeCoastDetailFields(grid, fields.coast, fields.coastExposure);
  const heightSlopes = new Float32Array(8 * n);
  const slopeFields = [correction, fields.uplift, lakeShoreDist, coasts.coastCliff];
  for (const [k, f] of slopeFields.entries()) {
    fieldSlopes(grid, f, heightSlopes.subarray(2 * n * k, 2 * n * (k + 1)));
  }
  const correctionSlopes = heightSlopes.subarray(0, 2 * n);
  const upliftSlopes = heightSlopes.subarray(2 * n, 4 * n);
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
      // The same smooth (M3-17) surface as the chunk terrain's `evaluate`.
      surfaceAt: (x, y, z) =>
        noise.at(x, y, z, sampleSmooth(grid, fields.uplift, upliftSlopes, x, y, z)) +
        sampleSmooth(grid, correction, correctionSlopes, x, y, z),
    },
    riverParams,
  );
  return {
    correction,
    lakeWeight,
    lakeShoreDist,
    lakeSurface,
    colorR,
    colorG,
    colorB,
    rockable,
    biome,
    uplift: fields.uplift,
    rivers,
    ...coasts,
    heightSlopes,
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
    data.lakeShoreDist,
    data.colorR,
    data.biome,
    data.coastSand,
    data.coastSurf,
  ]) {
    if (a.length !== n) throw new RangeError('PlanetDetailData does not match the grid');
  }
  if (data.seasonTemperature && data.seasonTemperature.length !== 4 * n) {
    throw new RangeError('PlanetDetailData season temperatures do not match the grid');
  }
  if (data.heightSlopes.length !== 8 * n) {
    throw new RangeError('PlanetDetailData height slopes do not match the grid');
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
    colorDetailA: createSimplex3(createRng(seed).fork('colorDetailA').seed),
    colorDetailB: createSimplex3(createRng(seed).fork('colorDetailB').seed),
    correctionSlopes: data.heightSlopes.subarray(0, 2 * n),
    upliftSlopes: data.heightSlopes.subarray(2 * n, 4 * n),
    lakeShoreDistSlopes: data.heightSlopes.subarray(4 * n, 6 * n),
    coastCliffSlopes: data.heightSlopes.subarray(6 * n, 8 * n),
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
    data.lakeShoreDist,
    data.lakeSurface,
    data.colorR,
    data.colorG,
    data.colorB,
    data.rockable,
    data.biome,
    data.uplift,
    data.coastSand,
    data.coastCliff,
    data.coastRock,
    data.coastMarsh,
    data.coastReef,
    data.coastSurf,
    data.seasonTemperature,
    data.heightSlopes,
    r.nodeCell,
    r.nodeNext,
    r.nodePos,
    r.nodeDischarge,
    r.nodeBed,
    r.nodeSurface,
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
/**
 * River ribbon colour (linear RGB, M3-10; until then painted into the vertex colours of channels
 * too narrow for the drawn water at a chunk's lod), close to how the drawn water reads.
 */
export const RIVER_WATER_LINEAR: readonly [number, number, number] = [0.03, 0.1, 0.19];
/** Lake and river bed sediment (linear RGB, dark silt), seen through the drawn water (M2-09). */
const WATER_BED_LINEAR: readonly [number, number, number] = [0.09, 0.075, 0.05];
/** Elevation where land colours start fading toward rock (as in M1-04 `terrain.colorAt`). */
const ROCK_START = 0.35;

// Drawn water (M2-09): the terrain shader shades a water column above each fragment that lies
// below the vertex-interpolated water level (see docs/ARCHITECTURE.md, "Rivers and lakes
// rendering"). These constants shape that per-vertex level.
/** Margin (metres) below the ground of the level written where there is no water. */
const DRY_WATER_MARGIN_M = 1;
/** Lake weight over which the lake level fades in at the edge of the lake region. */
const LAKE_WATER_FADE = 0.05;
/** Lake weight band where a river's level hands over to the lake's (inlets and outlets). */
const LAKE_CORE_START = 0.4;
const LAKE_CORE_FULL = 0.6;
/**
 * River water is drawn where the channel is at least this many vertex spacings wide (fully from
 * the second value); narrower channels keep the painted water colour (coarse lods, orbit).
 */
const RIVER_DRAW_MIN_SPACINGS = 1.2;
const RIVER_DRAW_FULL_SPACINGS = 2.2;
/**
 * River ribbons (M3-10): every vertex gets a ribbon weight `max(0, 1 - d / L)` (d = distance to
 * the river centreline, `L = RIBBON_RAMP_SPACINGS * spacing + half width`, max over the rivers
 * reached) and an opacity, and the terrain shader paints river water where the interpolated weight
 * crosses `RIBBON_EDGE_START..END` (render/planetMaterials). A linear ramp interpolates to a value
 * >= `1 - 0.71 / RIBBON_RAMP_SPACINGS` (0.53) everywhere on the centreline for any line through
 * the grid, so the ribbon is continuous at every lod (about 1.5 spacings wide) where the M2-09
 * per-vertex paint showed dashes. Opacity: `smoothstep(RIBBON_ALPHA_START, RIBBON_ALPHA_FULL,
 * width / spacing)`, so rivers much thinner than the vertex spacing fade out with distance
 * instead of drawing as fat lines, times `1 - smoothstep(RIBBON_DRAWN_START, RIBBON_DRAWN_FULL,
 * width / spacing)`: where the drawn water is reliably resolved the ribbon steps back. On
 * screen ribbon and drawn river water are one river ({@link riverCover}).
 */
const RIBBON_RAMP_SPACINGS = 1.5;
export const RIBBON_EDGE_START = 0.4;
export const RIBBON_EDGE_END = 0.6;
const RIBBON_ALPHA_START = 0.05;
const RIBBON_ALPHA_FULL = 0.25;
const RIBBON_DRAWN_START = 2.5;
const RIBBON_DRAWN_FULL = 4;
/**
 * Drawn depth (metres) over which river water takes its own colour at its edge (M3-25): a soft bank
 * line of about a metre, as the drawn depth starts at {@link LAKE_SHORE_SLOPE}.
 */
export const RIVER_EDGE_M = 0.15;

/** Depth of the ground below sea level (metres) over which the ribbon ends at a mouth (M3-24). */
export const RIBBON_SEA_M = 0.5;

/**
 * Height of the ground before carving (metres above the sea) over which a river's flow, and with it
 * its colour, starts at the coast (M3-25). A smooth function of the place, unlike the carved bed or
 * the water depth, so a mouth turns into the sea without the shapes of the triangles.
 */
const MOUTH_FADE_M = 3;
/**
 * Vertices without lake or river water count as the sea's side up to this height (m, before
 * carving) and as lake shore above it, so a river's banks near its mouth never look like a lake's.
 * Only the banks' interpolation depends on it, not the water itself, at any height.
 */
const SEA_SIDE_M = 12;

/**
 * How much of the ground is covered by the river's own colour (0..1), the same rule for every
 * channel width (M3-25): where the ribbon is painted or river water is drawn. Drawn water is only
 * centimetres to a metre or two deep over most of a channel, and clear: without the cover it shows
 * its bed, coloured per vertex, as facets of land. `ribbon` is the ribbon's opacity, `localDepthM`
 * the depth of drawn lake / river water (<= 0: none), `flow` the vertex flow (waterFlow.ts; lakes
 * keep their bed, and so does the open sea), `seaDepthM` the ground's depth below sea level (<= 0 above
 * it). River water and the sea alternate from triangle to triangle at a mouth: the switch is where
 * both depths are equal, so the cover has no step there. Mirrored by the terrain shader.
 */
export function riverCover(
  ribbon: number,
  localDepthM: number,
  flow: number,
  seaDepthM: number,
): number {
  const depth = localDepthM > 0 ? localDepthM : seaDepthM;
  const share = riverShare(flow);
  const painted = ribbon * (1 + (share - 1) * smooth(0, RIBBON_SEA_M, depth));
  return Math.max(painted, share * smooth(0, RIVER_EDGE_M, depth));
}

/** Ribbon opacity for a channel `width / spacing` (see {@link RIBBON_RAMP_SPACINGS}). */
export function ribbonOpacity(widthOverSpacing: number): number {
  return (
    smooth(RIBBON_ALPHA_START, RIBBON_ALPHA_FULL, widthOverSpacing) *
    (1 - smooth(RIBBON_DRAWN_START, RIBBON_DRAWN_FULL, widthOverSpacing))
  );
}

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

/**
 * Octave weights of the colour detail (M3-10) at vertex spacing `spacing` (unit-sphere units; 0 =
 * full detail): `COLOR_DETAIL_GAIN^k` times a fade from {@link COLOR_DETAIL_MIN_SPACINGS} to
 * {@link COLOR_DETAIL_FULL_SPACINGS} spacings per wavelength, divided by the root of the sum of
 * squared amplitudes over all octaves (the sum's spread is then that of one octave at full detail)
 * (so finer lods add contrast instead of rescaling the coarse octaves). Null when no octave is
 * resolved.
 */
export function colorDetailWeights(spacing: number): Float64Array | null {
  const w = new Float64Array(COLOR_DETAIL_OCTAVES);
  let norm = 0;
  let any = false;
  for (let k = 0, a = 1; k < COLOR_DETAIL_OCTAVES; k++, a *= COLOR_DETAIL_GAIN) {
    norm += a * a;
    const wavelength = COLOR_DETAIL_WAVELENGTH_M / 2 ** k / PLANET_RADIUS_M;
    const f =
      spacing > 0
        ? smooth(COLOR_DETAIL_MIN_SPACINGS, COLOR_DETAIL_FULL_SPACINGS, wavelength / spacing)
        : 1;
    w[k] = a * f;
    if (f > 0) any = true;
  }
  norm = Math.sqrt(norm);
  for (let k = 0; k < COLOR_DETAIL_OCTAVES; k++) w[k] = (w[k] as number) / norm;
  return any ? w : null;
}

/**
 * Lake shore profile (M3-11): the ground at signed distance `d` (metres, > 0 in the lake) from
 * the shoreline of a lake at `level`, from the natural ground `e` (both in metres here; the
 * terrain applies it in normalized elevation through a metre scale). Within
 * {@link LAKE_SHORE_EXACT_M} the beach ramp `level - LAKE_SHORE_SLOPE * d` exactly, blended back
 * to `e` over {@link LAKE_SHORE_BLEND_M}; in the lake never shallower than the shelf
 * ({@link lakeShelfDepth}), on the bank (`d <= 0`) at least `min(slope |d|, LAKE_BANK_RISE_M)`
 * above the level, by `fade` (0..1, the lake region's edge). Continuous in `d` and `e`; the
 * ground is below the level exactly where `d > 0` (for `fade` 1).
 */
export function lakeShoreProfile(e: number, level: number, d: number, fade = 1): number {
  const a = d < 0 ? -d : d;
  const ramp = level - LAKE_SHORE_SLOPE * d;
  const beta = fade * (1 - smooth(LAKE_SHORE_EXACT_M, LAKE_SHORE_EXACT_M + LAKE_SHORE_BLEND_M, a));
  let g = e + (ramp - e) * beta;
  if (d > 0) {
    const shelf = level - lakeShelfDepth(d);
    if (g > shelf) g = shelf;
  } else {
    const rise = LAKE_SHORE_SLOPE * a;
    const bank = level + (rise < LAKE_BANK_RISE_M ? rise : LAKE_BANK_RISE_M);
    if (g < bank) g += (bank - g) * fade;
  }
  return g;
}

/** Shelf depth (metres) at distance `d` (metres) into a lake: see {@link LAKE_SHELF_DEPTH_M}. */
export function lakeShelfDepth(d: number): number {
  if (!(d > 0)) return 0;
  const t = 1 - (d * LAKE_SHORE_SLOPE) / (2 * LAKE_SHELF_DEPTH_M);
  return t <= 0 ? LAKE_SHELF_DEPTH_M : LAKE_SHELF_DEPTH_M * (1 - t * t);
}

/** Smooth maximum of `a` and `b` (>= both, C-infinity, `width` wide; {@link LAKE_SHORE_SMAX}). */
function smoothMax(a: number, b: number, width: number): number {
  const d = a - b;
  return 0.5 * (a + b + Math.sqrt(d * d + width * width));
}

/** The lake indicator of a cell from its lake mask `w` (0 / 1) and `lakeShape` (M3-11). */
function lakeShoreIndicator(w: number, shape: number): number {
  const a = (shape - LAKE_SHAPE_START) / (LAKE_SHAPE_FULL - LAKE_SHAPE_START);
  const b = (w - LAKE_WEIGHT_FULL_START) / (LAKE_WEIGHT_SURE - LAKE_WEIGHT_FULL_START);
  const l = smoothMax(a, b, LAKE_SHORE_SMAX);
  const dry = LAKE_SHORE_LEVEL - LAKE_SHORE_DRY_MARGIN;
  return w > 0 || l < dry ? l : dry;
}

/**
 * Signed distance (metres, > 0 in lakes, clamped to +-{@link LAKE_SHORE_DIST_MAX_M}) from each
 * cell centre to the lake shoreline (M3-11, see {@link LAKE_SHORE_LEVEL}): crossing points on the
 * E / N / W / S neighbour pairs whose {@link lakeShoreIndicator} straddles the level (linear
 * between the centres), then a vector distance transform (each cell keeps the nearest crossing
 * point offered by itself or a neighbour, repeated until nothing changes) over the cells within
 * reach of a lake. Chord distances on the unit sphere times the planet radius. Every other cell
 * is `-LAKE_SHORE_DIST_MAX_M`.
 */
export function computeLakeShoreDistance(
  grid: PlanetGrid,
  lakeWeight: Float32Array,
  lakeShape: Float32Array,
): Float32Array {
  const n = grid.cellCount;
  const nb = grid.neighbours;
  const C = grid.centers;
  const capM = LAKE_SHORE_DIST_MAX_M;
  const out = new Float32Array(n).fill(-capM);
  const cap = capM / PLANET_RADIUS_M;
  const level = LAKE_SHORE_LEVEL;
  // Active cells: within reach of a lake cell (rings of the neighbour table).
  const cellAngle = Math.PI / 2 / grid.n;
  const rings = Math.ceil(cap / cellAngle) + 2;
  const ring = new Int32Array(n).fill(-1);
  let active: number[] = [];
  for (let c = 0; c < n; c++) {
    if ((lakeWeight[c] as number) > 0) {
      ring[c] = 0;
      active.push(c);
    }
  }
  if (active.length === 0) return out;
  let frontier = active;
  for (let r = 1; r <= rings; r++) {
    const next: number[] = [];
    for (const c of frontier) {
      for (let m = 0; m < 8; m++) {
        const q = nb[c * 8 + m] as number;
        if (q === NO_NEIGHBOUR || (ring[q] as number) >= 0) continue;
        ring[q] = r;
        next.push(q);
      }
    }
    active = active.concat(next);
    frontier = next;
  }
  const lam = new Float64Array(n);
  for (const c of active)
    lam[c] = lakeShoreIndicator(lakeWeight[c] as number, lakeShape[c] as number);
  // Nearest crossing point per active cell.
  const near = new Float64Array(3 * n);
  const dist = new Float64Array(n).fill(Infinity);
  const offer = (c: number, px: number, py: number, pz: number): boolean => {
    const dx = (C[3 * c] as number) - px;
    const dy = (C[3 * c + 1] as number) - py;
    const dz = (C[3 * c + 2] as number) - pz;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (!(d < (dist[c] as number))) return false;
    dist[c] = d;
    near[3 * c] = px;
    near[3 * c + 1] = py;
    near[3 * c + 2] = pz;
    return true;
  };
  for (const c of active) {
    const lc = lam[c] as number;
    for (let m = 0; m < 4; m++) {
      const q = nb[c * 8 + m] as number;
      if (q === NO_NEIGHBOUR || (ring[q] as number) < 0) continue;
      const lq = lam[q] as number;
      if (lc > level === lq > level) continue;
      const f = (lc - level) / (lc - lq);
      const px = (C[3 * c] as number) + ((C[3 * q] as number) - (C[3 * c] as number)) * f;
      const py =
        (C[3 * c + 1] as number) + ((C[3 * q + 1] as number) - (C[3 * c + 1] as number)) * f;
      const pz =
        (C[3 * c + 2] as number) + ((C[3 * q + 2] as number) - (C[3 * c + 2] as number)) * f;
      offer(c, px, py, pz);
    }
  }
  for (let pass = 0; pass < 4 * rings; pass++) {
    let changed = false;
    for (let k = 0; k < active.length; k++) {
      // Alternate the sweep direction (faster convergence); the result does not depend on it.
      const c = (pass & 1 ? active[active.length - 1 - k] : active[k]) as number;
      for (let m = 0; m < 8; m++) {
        const q = nb[c * 8 + m] as number;
        if (q === NO_NEIGHBOUR || !((dist[q] as number) < Infinity)) continue;
        if (offer(c, near[3 * q] as number, near[3 * q + 1] as number, near[3 * q + 2] as number)) {
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  for (const c of active) {
    const d = dist[c] as number;
    const m = d < cap ? d * PLANET_RADIUS_M : capM;
    out[c] = (lam[c] as number) > level ? m : -m;
  }
  return out;
}

/**
 * Drawn water depth at a vertex (M3-11) from the smooth signed distance `dd` (metres, > 0 under
 * water) to the drawn water's edge and the true depth `trueDepth` (level - ground), both in the
 * same units via `slope` (depth per metre): `slope * dd` within `band` of the edge, the true depth
 * from `2 band`, blended in between. Its sign is always `dd`'s, and it is linear in `dd` near the
 * edge, so the interpolated shoreline is the zero set of the (smooth) interpolated distance. Under
 * water a true depth of the other sign becomes a tiny one; on a bank lower than the water the depth
 * is at least that of the ramp over {@link LAKE_SHORE_EXACT_M} (M3-25: a tiny one pulled the
 * shoreline out to each such vertex, as stairs along the grid).
 */
export function shapedWaterDepth(
  dd: number,
  trueDepth: number,
  slope: number,
  band: number,
  tiny: number,
): number {
  const a = dd < 0 ? -dd : dd;
  const kd = slope * dd;
  if (a <= band) return kd;
  const dry = -slope * (a < LAKE_SHORE_EXACT_M ? a : LAKE_SHORE_EXACT_M);
  const target = dd > 0 ? (trueDepth > tiny ? trueDepth : tiny) : trueDepth < dry ? trueDepth : dry;
  if (a >= 2 * band) return target;
  return kd + (target - kd) * smooth(band, 2 * band, a);
}

/** Vertex spacing (unit-sphere units) of a chunk at `lod` with `resolution` vertices per side. */
export function chunkVertexSpacing(lod: number, resolution: number): number {
  return Math.PI / 2 / 2 ** lod / (resolution - 1);
}

/** The vertex hooks of planet chunks at one vertex spacing. */
export interface PlanetChunkSurface {
  /** Biome colours with colour detail band-limited to this spacing (M3-10). */
  readonly colorAt: ColorFn;
  /**
   * River ribbon weight and opacity (M3-10, see {@link RIBBON_RAMP_SPACINGS}). Call
   * {@link PlanetChunkSurface.prepareChunk} for the chunk first: it selects the river segments
   * that can reach it, so a vertex costs only those.
   */
  readonly ribbonAt: RibbonFn;
  /**
   * Selects the river segments that can reach the cap of directions within `angle` (radians) of
   * the unit direction (cx, cy, cz) (a chunk's bounds). `ribbonAt` is exact for any direction in
   * the cap (the same value whichever chunk asks), so seams stay identical.
   */
  prepareChunk(cx: number, cy: number, cz: number, angle: number): void;
  /**
   * The water attribute (M2-09): `out[offset]` = the water surface level as a render height
   * (`heightAt` units for radius 1: `level * landRelief` above sea level), `out[offset + 1]` =
   * flow (0 lake, 1 river, 2 sea: waterFlow.ts, M3-25). Where there is no water the level is
   * {@link DRY_WATER_MARGIN_M} below the ground, so interpolation toward a dry vertex never
   * floods it.
   */
  readonly waterAt: WaterFn;
  /**
   * The shore attribute (M3-02): `out[offset]` = surf strength (0..1, the shoreline foam band in
   * the water shader), `out[offset + 1]` = murk (marsh / delta: muddy water). 0 away from coasts.
   */
  readonly shoreAt: ShoreFn;
}

/** The planet-aware terrain plus its water (M2-09). */
export interface PlanetTerrain extends Terrain {
  /**
   * Level (normalized elevation) of the lake or river water over the direction at full detail,
   * or NaN where the point is dry or the sea's (picking and the inspector: tapping a lake hits its
   * surface). A lake ends at its shoreline and a river at its channel's edge (M3-30), as drawn
   * close up: a bank lower than the water beside it is dry.
   */
  waterLevelAt(x: number, y: number, z: number): number;
  /**
   * The water over the ground at exactly this point: the one rule for "wet here" (M3-30), which
   * `World.standingWaterAt` and the inspector answer with.
   */
  waterKindAt(x: number, y: number, z: number): WaterKind;
  /**
   * Signed distance (metres, > 0 in the water) from the direction to the edge of the nearest river
   * channel, or -Infinity beyond the banks of any (6 to 24 m wide).
   */
  riverEdgeDistanceAt(x: number, y: number, z: number): number;
  /** The nearest point on a river's centreline within `maxM` metres (`nearestRiverPoint`), or null. */
  nearestRiver(
    x: number,
    y: number,
    z: number,
    maxM: number,
    accept?: (p: Vec3) => boolean,
  ): Vec3 | null;
  /**
   * Signed distance (metres, > 0 inside the lake) from the direction to the nearest lake
   * shoreline, the smooth `lakeShoreDist` the lake banks follow (M3-11), or -Infinity farther than
   * `LAKE_SHORE_DIST_MAX_M` from any lake (gated like the banks: free away from lakes). M3-05 keeps
   * plants off the beach with it.
   */
  lakeShoreDistanceAt(x: number, y: number, z: number): number;
  /**
   * Colour and water hooks for chunks with vertex spacing `spacing` (unit-sphere units,
   * {@link chunkVertexSpacing}; 0 = full detail). Pure functions of the direction for a given
   * spacing, so chunks of one lod share identical seam vertices.
   */
  chunkSurface(spacing: number): PlanetChunkSurface;
  /**
   * The edits on top of the generated terrain (M4-04). Set its list to change the ground: every
   * query sees the new one at once.
   */
  readonly edits: TerrainEditField;
  /** What {@link dryElevationWith} needs to answer for this point again, whatever the edits. */
  rememberGround(x: number, y: number, z: number): GroundMemo;
  /**
   * `elevationAt` with the present edits, or NaN where `waterKindAt` finds water: exactly the same,
   * but for a small part of the work. `memo`: of the same point.
   */
  dryElevationWith(x: number, y: number, z: number, memo: GroundMemo): number;
  /** `elevationAt` as it would be with `metres` more of edits at this point. */
  elevationIfEditedAt(x: number, y: number, z: number, metres: number): number;
}

/** The part of a point's height that no edit changes ({@link PlanetTerrain.rememberGround}). */
export interface GroundMemo {
  /** Generated height (normalized), without edits. */
  readonly e: number;
  /** How far edits can move it (metres). */
  readonly lo: number;
  readonly hi: number;
  /** Dry, and no lake, river or cliff shapes it: edits are simply added. */
  readonly plain: boolean;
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

/** Options of {@link createPlanetTerrain}. */
export interface PlanetTerrainOptions {
  /**
   * Shared sampling stencils and coast gating (M3-14, default true): fields sampled at the same
   * point share one `PlanetGrid.stencilOf`, and coast weights are only sampled where the stencil
   * touches a cell with a nonzero coast weight ({@link coastSupportMask}). Output-identical to
   * `false` (plain `sampleField` everywhere, every coast sample taken; tested), which only exists
   * as the reference for that test.
   */
  readonly fastSampling?: boolean;
  /** Terrain edits (M4-04), possibly shared with other terrains. Default: a field of its own. */
  readonly edits?: TerrainEditField;
}

const coastMasks = new WeakMap<Float32Array, Uint8Array>();

/** Depth (m) standing in for "wet" / "dry" where the true depth disagrees with the shoreline. */
const SHORE_TINY_M = 0.01;
const zeroSlopeArrays = new Map<number, Float32Array>();
/** A shared all-zero slopes array for `cellCount` cells (never written). */
function zeroSlopes(cellCount: number): Float32Array {
  let z = zeroSlopeArrays.get(cellCount);
  if (!z) {
    z = new Float32Array(2 * cellCount);
    zeroSlopeArrays.set(cellCount, z);
  }
  return z;
}

const shoreMasks = new WeakMap<Float32Array, Uint8Array>();

/**
 * 1 on cells whose lake shore distance is above `-LAKE_SHORE_DIST_MAX_M` (within reach of a lake
 * shoreline), else 0 (M3-11, the M3-14 gating pattern): a stencil whose four cells are all 0 here
 * samples exactly `-LAKE_SHORE_DIST_MAX_M` (all four models are that constant), i.e. no shore.
 * Memoized per detail (keyed by its `lakeShoreDist` array).
 */
export function lakeShoreSupportMask(detail: { readonly lakeShoreDist: Float32Array }): Uint8Array {
  let mask = shoreMasks.get(detail.lakeShoreDist);
  if (mask) return mask;
  const f = detail.lakeShoreDist;
  mask = new Uint8Array(f.length);
  for (let c = 0; c < f.length; c++) if ((f[c] as number) > -LAKE_SHORE_DIST_MAX_M) mask[c] = 1;
  shoreMasks.set(f, mask);
  return mask;
}

/**
 * 1 on cells where any coast weight (`coastSand` ... `coastSurf`) is nonzero, else 0 (M3-14):
 * a stencil whose four cells are all 0 here samples exactly 0 from every coast field. Memoized
 * per detail (keyed by its `coastSurf` array).
 */
export function coastSupportMask(detail: CoastDetailFields): Uint8Array {
  let mask = coastMasks.get(detail.coastSurf);
  if (mask) return mask;
  const { coastSand, coastCliff, coastRock, coastMarsh, coastReef, coastSurf } = detail;
  const n = coastSurf.length;
  mask = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (
      coastSand[c] !== 0 ||
      coastCliff[c] !== 0 ||
      coastRock[c] !== 0 ||
      coastMarsh[c] !== 0 ||
      coastReef[c] !== 0 ||
      coastSurf[c] !== 0
    ) {
      mask[c] = 1;
    }
  }
  coastMasks.set(detail.coastSurf, mask);
  return mask;
}

/**
 * The planet-aware terrain. `elevationAt` = clamp(noise detail (M3-01 `createNoiseDetail`, at the
 * sampled `uplift`) + sampled correction (the tectonic base and erosion), moved by the terrain
 * edits (M4-04, before anything that shapes shores and water), lake beds pushed
 * below `lakeLevel - LAKE_BED_MARGIN_M`, then river channels carved on land, [-1, 1]);
 * `heightAt` as M1-04 (land `e * landRelief`, sea floor `e * oceanRelief`; no ice shelf since
 * M2-08: sea ice is seasonal, drawn by the shader); `colorAt` from the climate biome colours
 * (sampled per channel, smoothed), rock with altitude, silt beds and a wet shore under the drawn
 * lake and river water (M2-09), the M1-09 sea floor; `biomeAt` the cell's climate biome.
 * Moisture/temperature stay M1-04's. The water surfaces themselves are `chunkSurface().waterAt`.
 */
export function createPlanetTerrain(
  base: Terrain,
  detail: PlanetDetail,
  options: PlanetTerrainOptions = {},
): PlanetTerrain {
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
    shoreNoise,
    noiseDetail,
    uplift,
    colorDetailA,
    colorDetailB,
    coastSand,
    coastCliff,
    coastRock,
    coastMarsh,
    coastReef,
    coastSurf,
    correctionSlopes,
    upliftSlopes,
    coastCliffSlopes,
    lakeShoreDist,
    lakeShoreDistSlopes,
  } = detail;
  const cliffP = cliffProfile(params.landRelief);
  const metresPerE = elevationToMetres(1, params.landRelief);
  const coastW: CoastWeights = { sand: 0, cliff: 0, rock: 0, marsh: 0, reef: 0 };
  const tint = new Float64Array(3);
  const bedShape = detail.riverParams.bedShape;
  const waterline = metresToElevation(WATERLINE_M, params.landRelief);
  const coastFade = metresToElevation(COAST_CARVE_FADE_M, params.landRelief);
  const sandDepth = metresToElevation(SEABED_SAND_M, params.landRelief);
  const dryMargin = metresToElevation(DRY_WATER_MARGIN_M, params.landRelief);
  const mouthFade = metresToElevation(MOUTH_FADE_M, params.landRelief);
  const seaSide = metresToElevation(SEA_SIDE_M, params.landRelief);
  const bedFade = metresToElevation(BED_FADE_M, params.landRelief);
  const wetBand = metresToElevation(WET_BAND_M, params.landRelief);
  const carve = createRiverCarveInfo();
  // The lake mask's C1 slopes (M3-11): a 0 / 1 mask has none (its one-sided differences never
  // share a sign), so its smooth interpolant is the smootherstep blend of the cell values.
  const lakeWeightSlopes = zeroSlopes(grid.cellCount);
  const shoreSlopeE = metresToElevation(LAKE_SHORE_SLOPE, params.landRelief);
  const shoreTiny = metresToElevation(SHORE_TINY_M, params.landRelief);
  const fast = options.fastSampling !== false;
  // Coast support mask: set by the first chunk surface (`chunkSurface(spacing > 0)`, chunk builds),
  // so the main thread's terrain (picking, the inspector) never computes it (~3 ms cold); without
  // it every coast sample is taken, with the same result.
  let coastMask: Uint8Array | null = null;
  // Lake shore support (M3-11), set with the coast mask (any terrain with fast sampling: also the
  // main thread's, it is ~0.3 ms).
  const shoreMask: Uint8Array | null = fast ? lakeShoreSupportMask(detail) : null;
  const gridN = grid.n;

  // Sampling stencils (M3-14): the vertex's (set by `evaluate`, used by every field sampled at
  // the vertex) and the warped colour point's (set by `warpStencil`). Base -1: no stencil (near
  // a face edge, or `fastSampling: false`), sample with `sampleField`.
  const vStencil = new Float64Array(2);
  let vBase = -1;
  let vFs = 0;
  let vFt = 0;
  let vx = 0;
  let vy = 0;
  let vz = 0;
  /** `field` at the current vertex (bit-identical to `grid.sampleField(field, vertex)`). */
  function atVertex(field: Float32Array): number {
    return vBase >= 0
      ? grid.sampleStencil(field, vBase, vFs, vFt)
      : grid.sampleField(field, vx, vy, vz);
  }
  /**
   * `field` at the current vertex with the C1 interpolant (M3-17; same stencil, bit-identical to
   * `sampleSmooth(grid, field, slopes, vertex)`).
   */
  function smoothAtVertex(field: Float32Array, slopes: Float32Array): number {
    return vBase >= 0
      ? sampleSmoothStencil(gridN, field, slopes, vBase, vFs, vFt)
      : fast
        ? sampleSmoothEdge(grid, field, slopes, vx, vy, vz)
        : sampleSmooth(grid, field, slopes, vx, vy, vz);
  }
  const wStencil = new Float64Array(2);
  let wBase = -1;
  let wFs = 0;
  let wFt = 0;
  /** `field` at the warped colour point (`wx, wy, wz` after `warp` + `warpStencil`). */
  function atWarped(field: Float32Array): number {
    return wBase >= 0
      ? grid.sampleStencil(field, wBase, wFs, wFt)
      : grid.sampleField(field, wx, wy, wz);
  }
  function warpStencil(): void {
    wBase = fast ? grid.stencilOf(wx, wy, wz, wStencil) : -1;
    wFs = wStencil[0] as number;
    wFt = wStencil[1] as number;
  }

  // Terrain edits (M4-04); `extraM` = more metres on trial (`elevationIfEditedAt`).
  const edits = options.edits ?? createTerrainEditField();
  let editedGround: EditedGround | null = null;
  let extraM = 0;
  /** What is remembered of the point asked for. */
  let known: GroundMemo | null = null;
  let cRevision = -1;

  // One-entry cache (mesh building asks for the height, then the colour, of a vertex).
  let cx = NaN;
  let cy = NaN;
  let cz = NaN;
  let cE = 0;
  let cWet = 0;
  /** Sampled lake weight (> 0 within a cell of a lake cell) and the lake level there. */
  let cLakeW = 0;
  let cLakeLevel = NaN;
  /** Signed distance (metres, > 0 in the lake) to the lake shoreline; -Infinity outside. */
  let cLakeD = -Infinity;
  /** Signed distance (unit-sphere chord) to the nearest river channel's edge, NaN if none. */
  let cRiverEdge = NaN;
  /** River channel weight, averaged water surface and half width (riverNetwork). */
  let cRiverP = 0;
  let cRiverS = NaN;
  let cRiverHalf = 0;
  /** Height as generated, before the edits; and whether neither lake nor river shapes it. */
  let cGenerated = 0;
  let cPlain = false;
  /** Height before the cliff profile, lake beds and channels (coast bands, M3-02). */
  let cE0 = 0;
  /** True when the point is within the coast band (cE0 in [bandLow, bandHigh]). */
  let cCoast = false;

  const limits = (): EditedGround =>
    (editedGround ??= createEditedGround(detail, params.landRelief, {
      beachM: LAKE_SHORE_EXACT_M,
      bankM: LAKE_BANK_RISE_M,
    }));

  function evaluate(x: number, y: number, z: number): void {
    if (x === cx && y === cy && z === cz && cRevision === edits.revision) return;
    vx = x;
    vy = y;
    vz = z;
    vBase = fast ? grid.stencilOf(x, y, z, vStencil) : -1;
    vFs = vStencil[0] as number;
    vFt = vStencil[1] as number;
    let e =
      noiseDetail.at(x, y, z, smoothAtVertex(uplift, upliftSlopes)) +
      smoothAtVertex(correction, correctionSlopes);
    // Lake shore distance (M3-11), only where the stencil touches a cell within reach of a
    // shoreline (gated like the coasts: elsewhere it is exactly the cap, i.e. no shore).
    let lakeD = -Infinity;
    if (
      vBase < 0 ||
      shoreMask === null ||
      (shoreMask[vBase] as number) +
        (shoreMask[vBase + 1] as number) +
        (shoreMask[vBase + gridN] as number) +
        (shoreMask[vBase + gridN + 1] as number) >
        0
    ) {
      const sd = smoothAtVertex(lakeShoreDist, lakeShoreDistSlopes);
      if (sd > -LAKE_SHORE_DIST_MAX_M) lakeD = sd + LAKE_SHORE_NOISE_M * shoreNoise(x, y, z);
    }
    const generated = e;
    const moves = edits.gatherAt(x, y, z) | (extraM > 0 ? RAISES : extraM < 0 ? LOWERS : 0);
    if (moves !== 0) {
      // The limits are looked up only for the ways the edits go.
      const hi = moves & RAISES ? (known?.hi ?? limits().highest(x, y, z, lakeD)) : 0;
      const lo =
        moves & LOWERS ? (known?.lo ?? limits().lowest(x, y, z, e * metresPerE, lakeD)) : 0;
      e += edits.foldGathered(lo, hi, extraM) / metresPerE;
    }
    const e0 = e;
    // Coast gating (M3-14): every coast weight is exactly 0 unless the stencil touches a cell of
    // their support (near face edges, without a stencil, always sample).
    const nearCoast =
      vBase < 0 ||
      coastMask === null ||
      (coastMask[vBase] as number) +
        (coastMask[vBase + 1] as number) +
        (coastMask[vBase + gridN] as number) +
        (coastMask[vBase + gridN + 1] as number) >
        0;
    // Cliffs (M3-02): a steep face at the waterline where the coast is a cliff (before the lake
    // push and the channels, so lake beds stay under water and rivers cut gorges through).
    if (nearCoast && e0 > -cliffP.topEnd && e0 < cliffP.topEnd) {
      const cw = smoothAtVertex(coastCliff, coastCliffSlopes);
      if (cw > 0) e += cliffOffset(e0, cw, cliffP);
    }
    const w = atVertex(lakeWeight);
    let level = NaN;
    if (w > 0) {
      // Lake shores (M3-11): the signed distance to the smooth shoreline shapes the bank, the
      // beach ramp and the shelf (only within the lake region: w > 0 exactly where a stencil cell
      // is a lake cell, the support of every lake field, so nothing else pays for it).
      level = atVertex(lakeSurface);
      const fade = smooth(0, LAKE_WATER_FADE, smoothAtVertex(lakeWeight, lakeWeightSlopes));
      e = lakeShoreProfile(e * metresPerE, level * metresPerE, lakeD, fade) / metresPerE;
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
    cRevision = edits.revision;
    cGenerated = generated;
    cPlain = generated > 0 && w === 0 && riverP === 0;
    cE0 = e0;
    cCoast = nearCoast && e0 >= cliffP.bandLow && e0 <= cliffP.bandHigh;
    cE = e < -1 ? -1 : e > 1 ? 1 : e;
    cWet = wet;
    cLakeW = w;
    cLakeLevel = level;
    cLakeD = lakeD;
    cRiverEdge = carve.edge;
    cRiverP = riverP;
    cRiverS = riverS;
    cRiverHalf = riverHalf;
  }

  function elevationAt(x: number, y: number, z: number): number {
    evaluate(x, y, z);
    return cE;
  }

  function rememberGround(x: number, y: number, z: number): GroundMemo {
    evaluate(x, y, z);
    const e = cGenerated;
    // Not beside a cliff at any height: an edit may bring the ground into its reach.
    const plain = cPlain && !(smoothAtVertex(coastCliff, coastCliffSlopes) > 0);
    const hi = limits().highest(x, y, z, cLakeD);
    const lo = limits().lowest(x, y, z, e * metresPerE, cLakeD);
    return { e, lo, hi, plain };
  }

  function dryElevationWith(x: number, y: number, z: number, memo: GroundMemo): number {
    if (memo.plain) {
      let { e } = memo;
      if (edits.gatherAt(x, y, z) !== 0) e += edits.foldGathered(memo.lo, memo.hi, 0) / metresPerE;
      return e > 1 ? 1 : e;
    }
    known = memo;
    const wet = waterKindAt(x, y, z) !== 'none';
    known = null;
    return wet ? NaN : cE;
  }

  function elevationIfEditedAt(x: number, y: number, z: number, metres: number): number {
    cRevision = -1;
    extraM = metres;
    evaluate(x, y, z);
    extraM = 0;
    cRevision = -1;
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
      wFlow = cE0 < seaSide ? FLOW_SEA : FLOW_LAKE;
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
    // From river to sea at the coast, below sea level also over the channel's banks.
    const river = smooth(0, mouthFade, cE0) * (cE < 0 && lakeP <= 0 ? cRiverP : 1);
    wFlow = flow * (FLOW_SEA + (FLOW_RIVER - FLOW_SEA) * river);
    shapeShore(spacing, riverP);
  }

  /**
   * M3-11: near the edge of the drawn lake / river water the level is rewritten so the vertex's
   * water depth is linear in the smooth signed distance to that edge (`shapedWaterDepth`), so
   * the shoreline the shader interpolates is a smooth curve at every lod. The edge is the lake
   * shoreline and, where a river is drawn at this spacing, the channel's edge (union: the larger
   * distance).
   */
  function shapeShore(spacing: number, riverP: number): void {
    const spacingM = spacing * PLANET_RADIUS_M;
    let band = SHORE_BAND_SPACINGS * spacingM;
    const trueDepth = wLevel - cE;
    // The lake shoreline rules inside the lake region; outside it (the distance reaches further)
    // it only shapes dry vertices, never another water's (a river's, a mouth's).
    const lake = cLakeD !== -Infinity && (cLakeW > 0 || trueDepth <= 0);
    // River edges also below sea level (M3-25): beside a mouth's channel the level is then under the
    // sea's, which takes over; its true level there cut the banks into stairs along the grid.
    const river = riverP > 0 && cRiverEdge === cRiverEdge;
    if (!lake && !river) return;
    // Lake banks are exactly the linear beach ramp within LAKE_SHORE_EXACT_M of the shoreline, so
    // where the band fits inside it (fine lods, full detail) the true depth is already linear in
    // the distance: only its sign is taken from the shoreline (no puddles in bank hollows).
    const lakeBand = band > LAKE_SHORE_EXACT_M ? band : 0;
    if (band < LAKE_SHORE_EXACT_M) band = LAKE_SHORE_EXACT_M;
    let depth = -Infinity;
    if (lake) {
      depth =
        spacing > 0
          ? shapedWaterDepth(cLakeD, trueDepth, shoreSlopeE, lakeBand, shoreTiny)
          : // Full detail (picking): no lake water off the shoreline's lake side (bank hollows).
            cLakeD <= 0 && trueDepth > -shoreTiny
            ? -shoreTiny
            : trueDepth;
    }
    if (river && !(spacing > 0)) {
      // Full detail (queries, picking) keeps the true river water inside the channel, also where it
      // crosses a lake's bank. Beside it the ground is dry however low it lies (M3-30), as drawn.
      const inside = cRiverEdge > 0;
      const dRiver = inside ? Math.max(trueDepth, shoreTiny) : Math.min(trueDepth, -shoreTiny);
      if (dRiver > depth) depth = dRiver;
    } else if (river) {
      // A river drawn only in part at this spacing (narrow channel) shrinks with its weight; the
      // band is at most half the half width, so the channel's centre keeps its own level.
      const drawW = riverDrawWeight(cRiverHalf, spacing);
      const halfM = cRiverHalf * PLANET_RADIUS_M;
      const bandR = band < 0.5 * halfM ? band : 0.5 * halfM;
      const dr = cRiverEdge * PLANET_RADIUS_M - (1 - drawW) * (halfM + 2 * bandR);
      const dRiver = shapedWaterDepth(dr, trueDepth, shoreSlopeE, bandR, shoreTiny);
      if (dRiver > depth) depth = dRiver;
    }
    wLevel = cE + depth;
  }

  function waterLevelAt(x: number, y: number, z: number): number {
    evaluate(x, y, z);
    waterOf(0);
    return wLevel > cE && wLevel > 0 ? wLevel : NaN;
  }

  function waterKindAt(x: number, y: number, z: number): WaterKind {
    const level = waterLevelAt(x, y, z);
    if (level !== level) return cE < 0 ? 'ocean' : 'none';
    if (cLakeD > 0) return 'lake';
    const kind = waterKindOfFlow(wFlow);
    // A river's channel goes on under the sea at its mouth; ground above the sea is never the sea's.
    return kind === 'ocean' && cE >= 0 ? 'river' : kind;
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

  /**
   * Samples the coast weights at the cached vertex (after `evaluate`) into `coastW` (M3-02); false
   * when all are 0.
   */
  function sampleCoast(): boolean {
    const sand = atVertex(coastSand);
    const cliff = atVertex(coastCliff);
    const rock = atVertex(coastRock);
    const marsh = atVertex(coastMarsh);
    coastW.sand = sand;
    coastW.cliff = cliff;
    coastW.rock = rock;
    coastW.marsh = marsh;
    coastW.reef = sand > 0 ? atVertex(coastReef) : 0;
    return sand > 0 || cliff > 0 || rock > 0 || marsh > 0;
  }
  /** Reef patches (M3-02): thresholded noise, band-limited to the vertex spacing. */
  function reefPatch(x: number, y: number, z: number, spacing: number): number {
    const amp =
      spacing > 0
        ? smooth(COLOR_DETAIL_MIN_SPACINGS, COLOR_DETAIL_FULL_SPACINGS, REEF_WAVELENGTH / spacing)
        : 1;
    if (amp <= 0) return 0;
    const f = 1 / REEF_WAVELENGTH;
    return amp * smooth(0.1, 0.3, colorDetailB(x * f + 3.7, y * f - 5.1, z * f + 1.3));
  }

  // Colour detail result (M3-10).
  let dR = 0;
  let dG = 0;
  let dB = 0;
  /** Colour detail (M3-10) of (r, g, b) at the direction, band-limited by `weights`: into dR/dG/dB. */
  function colorDetail(
    x: number,
    y: number,
    z: number,
    r: number,
    g: number,
    b: number,
    rockableHere: number,
    weights: Float64Array,
  ): void {
    let na = 0;
    let nb = 0;
    for (let k = 0; k < COLOR_DETAIL_OCTAVES; k++) {
      const wk = weights[k] as number;
      if (wk <= 0) continue;
      const f = detailFrequency[k] as number;
      const off = 7.31 * k;
      na += wk * colorDetailA(x * f + off, y * f - off, z * f + off);
      nb += wk * colorDetailB(x * f - off, y * f + off, z * f - off);
    }
    const veg = 0.25 + 0.75 * rockableHere;
    // Patches with fairly sharp edges (a vertex or two wide): crisp, low-poly-style ground.
    if (nb > 0) {
      const soil = COLOR_DETAIL_SOIL * smooth(PATCH_START, PATCH_FULL, nb) * veg;
      r += (SOIL_LINEAR[0] - r) * soil;
      g += (SOIL_LINEAR[1] - g) * soil;
      b += (SOIL_LINEAR[2] - b) * soil;
    } else {
      const lush = COLOR_DETAIL_LUSH * smooth(PATCH_START, PATCH_FULL, -nb) * veg;
      r *= 1 - (1 - LUSH_TINT[0]) * lush;
      g *= 1 - (1 - LUSH_TINT[1]) * lush;
      b *= 1 - (1 - LUSH_TINT[2]) * lush;
    }
    const k = 1 + COLOR_DETAIL_BRIGHTNESS * na;
    dR = r * k;
    dG = g * k;
    dB = b * k;
  }

  function colorFor(
    x: number,
    y: number,
    z: number,
    out: Float32Array,
    offset: number,
    spacing: number,
    detailWeights: Float64Array | null,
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
      const coastal = cCoast && sampleCoast();
      let fadeIn = 1;
      if (-e < sandDepth) {
        // The shore: the land colour (with its detail) continues below the waterline and fades
        // to sand, so the colour is continuous where the drawn water meets the land (no
        // per-vertex sand teeth).
        warp(x, y, z);
        warpStencil();
        const t = smooth(0, sandDepth, -e);
        let lr = atWarped(colorR);
        let lg = atWarped(colorG);
        let lb = atWarped(colorB);
        if (coastal) {
          tint[0] = lr;
          tint[1] = lg;
          tint[2] = lb;
          shoreLandColor(tint, cE0 * metresPerE, coastW, 1 + SAND_BAND_NOISE * shoreNoise(x, y, z));
          lr = tint[0] as number;
          lg = tint[1] as number;
          lb = tint[2] as number;
        }
        if (detailWeights) {
          colorDetail(x, y, z, lr, lg, lb, atWarped(rockable), detailWeights);
          lr = dR;
          lg = dG;
          lb = dB;
        }
        r = lr * (1 - t) + r * t;
        g = lg * (1 - t) + g * t;
        b = lb * (1 - t) + b * t;
        fadeIn = t;
      }
      if (coastal) {
        // Shore floors seen through the water: coral sand and reefs, rock, mud (M3-02).
        tint[0] = r;
        tint[1] = g;
        tint[2] = b;
        shoreFloorColor(
          tint,
          -e * metresPerE,
          coastW,
          coastW.reef > 0 ? reefPatch(x, y, z, spacing) : 0,
          fadeIn,
        );
        r = tint[0] as number;
        g = tint[1] as number;
        b = tint[2] as number;
      }
    } else {
      warp(x, y, z);
      warpStencil();
      r = atWarped(colorR);
      g = atWarped(colorG);
      b = atWarped(colorB);
      const rockableHere = atWarped(rockable);
      const rock = rockableHere * smooth(ROCK_START, MOUNTAIN_ELEVATION, e);
      if (rock > 0) {
        r += (ROCK[0] - r) * rock;
        g += (ROCK[1] - g) * rock;
        b += (ROCK[2] - b) * rock;
      }
      if (cCoast && sampleCoast()) {
        // Shores (M3-02): beach sand, cliff faces, shore rock, marsh (bands of the height).
        tint[0] = r;
        tint[1] = g;
        tint[2] = b;
        shoreLandColor(tint, cE0 * metresPerE, coastW, 1 + SAND_BAND_NOISE * shoreNoise(x, y, z));
        r = tint[0] as number;
        g = tint[1] as number;
        b = tint[2] as number;
      }
      if (detailWeights) {
        colorDetail(x, y, z, r, g, b, rockableHere, detailWeights);
        r = dR;
        g = dG;
        b = dB;
      }
      // Under drawn water (M2-09): silt beds and a darker wet band along the shore. Rivers too
      // narrow to draw at this spacing keep the painted water colour (faded out toward sea level,
      // where the drawn sea takes over, so the shore colour is continuous across the waterline).
      const wetR = cWet > 0 && e < waterline ? cWet * smooth(0, waterline, e) : cWet;
      // How much drawn water covers this vertex (its interpolated level over the ground): beds
      // where it does, painted water where a channel is not drawn at this spacing.
      let drawn = 0;
      let drawnRiver = 0;
      if (wetR > 0) {
        waterOf(spacing);
        drawn = smooth(0, waterline, wLevel - e);
        drawnRiver = riverWeight(spacing);
      }
      let bed = 0;
      let wetTint = 0;
      if (lakeDepth > -wetBand) {
        // Only on the lake side of its shoreline (M3-11; bank hollows below the level stay dry).
        const lakeP =
          smooth(0, LAKE_WATER_FADE, cLakeW) * smooth(-2 * LAKE_SHORE_EXACT_M, 0, cLakeD);
        bed = lakeP * smooth(0, bedFade, lakeDepth);
        wetTint = lakeP * smooth(-wetBand, 0, lakeDepth);
      }
      if (wetR > 0) {
        // Only along channels drawn at this spacing (M3-10): thinner ones are the shader's
        // ribbons, and a per-vertex band would show as dots between coarse vertices.
        const rb = wetR * drawn;
        if (rb > bed) bed = rb;
        const wt = wetR * drawnRiver;
        if (wt > wetTint) wetTint = wt;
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
    }
    out[offset] = r;
    out[offset + 1] = g;
    out[offset + 2] = b;
  }

  const detailFrequency = new Float64Array(COLOR_DETAIL_OCTAVES);
  for (let k = 0; k < COLOR_DETAIL_OCTAVES; k++) {
    detailFrequency[k] = (PLANET_RADIUS_M * 2 ** k) / COLOR_DETAIL_WAVELENGTH_M;
  }
  // River ribbons (M3-10): segment bounds for the per-chunk candidate selection (lazy).
  let segBounds: Float64Array | null = null;
  function segmentBounds(): Float64Array {
    if (segBounds) return segBounds;
    const seg = rivers.segments;
    const S = RIVER_SEGMENT_STRIDE;
    const b = new Float64Array(rivers.segmentCount * 5);
    for (let k = 0; k < rivers.segmentCount; k++) {
      const o = k * S;
      const ax = seg[o] as number;
      const ay = seg[o + 1] as number;
      const az = seg[o + 2] as number;
      const bx = seg[o + 3] as number;
      const by = seg[o + 4] as number;
      const bz = seg[o + 5] as number;
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      const mz = (az + bz) / 2;
      const ml = Math.hypot(mx, my, mz);
      b[5 * k] = mx / ml;
      b[5 * k + 1] = my / ml;
      b[5 * k + 2] = mz / ml;
      b[5 * k + 3] = Math.hypot(bx - ax, by - ay, bz - az) / 2;
      const ha = seg[o + 8] as number;
      const hb = seg[o + 9] as number;
      b[5 * k + 4] = ha > hb ? ha : hb;
    }
    segBounds = b;
    return b;
  }
  let candidates = new Int32Array(64);
  let candidateBox = new Float64Array(64 * 6);
  let candidateCount = 0;
  function prepareRibbon(spacing: number, cx: number, cy: number, cz: number, angle: number): void {
    candidateCount = 0;
    if (!(spacing > 0) || rivers.segmentCount === 0) return;
    const b = segmentBounds();
    for (let k = 0; k < rivers.segmentCount; k++) {
      const maxHalf = b[5 * k + 4] as number;
      if (ribbonOpacityMax(2 * maxHalf, spacing) <= 0) continue;
      // Reach: the ramp length of the widest end, plus the segment's half length (chord ~ angle
      // at these scales; 2% + 1e-6 rad slack).
      const reach = RIBBON_RAMP_SPACINGS * spacing + maxHalf + (b[5 * k + 3] as number);
      const lim = Math.min(Math.PI, (angle + reach) * 1.02 + 1e-6);
      const dot =
        cx * (b[5 * k] as number) + cy * (b[5 * k + 1] as number) + cz * (b[5 * k + 2] as number);
      if (dot < Math.cos(lim)) continue;
      if (candidateCount === candidates.length) {
        const grown = new Int32Array(candidates.length * 2);
        grown.set(candidates);
        candidates = grown;
        const grownBox = new Float64Array(candidates.length * 6);
        grownBox.set(candidateBox);
        candidateBox = grownBox;
      }
      // Axis-aligned box of every point within the ramp of the segment: a cheap per-vertex
      // reject (exact: the box only skips segments that cannot reach the vertex).
      const seg = rivers.segments;
      const o = k * RIVER_SEGMENT_STRIDE;
      const m = RIBBON_RAMP_SPACINGS * spacing + maxHalf;
      const q = candidateCount * 6;
      for (let a = 0; a < 3; a++) {
        const pa = seg[o + a] as number;
        const pb = seg[o + 3 + a] as number;
        candidateBox[q + 2 * a] = (pa < pb ? pa : pb) - m;
        candidateBox[q + 2 * a + 1] = (pa < pb ? pb : pa) + m;
      }
      candidates[candidateCount++] = k;
    }
  }
  /** Largest opacity a segment whose ends are at most `maxWidth` wide can reach at `spacing`. */
  function ribbonOpacityMax(maxWidth: number, spacing: number): number {
    // Opacity rises then falls with width / spacing: the segment's widths span [0, maxWidth].
    const ratio = maxWidth / spacing;
    if (ratio <= RIBBON_ALPHA_START) return 0;
    return ratio >= RIBBON_ALPHA_FULL ? 1 : ribbonOpacity(ratio);
  }
  function ribbonFor(
    x: number,
    y: number,
    z: number,
    out: Float32Array,
    offset: number,
    spacing: number,
  ): void {
    let v = 0;
    let alpha = 0;
    const seg = rivers.segments;
    const S = RIVER_SEGMENT_STRIDE;
    const ramp = RIBBON_RAMP_SPACINGS * spacing;
    const box = candidateBox;
    for (let c = 0; c < candidateCount; c++) {
      const q = c * 6;
      if (
        x < (box[q] as number) ||
        x > (box[q + 1] as number) ||
        y < (box[q + 2] as number) ||
        y > (box[q + 3] as number) ||
        z < (box[q + 4] as number) ||
        z > (box[q + 5] as number)
      ) {
        continue;
      }
      const o = (candidates[c] as number) * S;
      const ax = seg[o] as number;
      const ay = seg[o + 1] as number;
      const az = seg[o + 2] as number;
      const abx = (seg[o + 3] as number) - ax;
      const aby = (seg[o + 4] as number) - ay;
      const abz = (seg[o + 5] as number) - az;
      const apx = x - ax;
      const apy = y - ay;
      const apz = z - az;
      const ab2 = abx * abx + aby * aby + abz * abz;
      let t = ab2 > 0 ? (apx * abx + apy * aby + apz * abz) / ab2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const halfA = seg[o + 8] as number;
      const half = halfA + ((seg[o + 9] as number) - halfA) * t;
      const len = ramp + half;
      const qx = apx - abx * t;
      const qy = apy - aby * t;
      const qz = apz - abz * t;
      const d2 = qx * qx + qy * qy + qz * qz;
      if (d2 >= len * len) continue;
      const a = ribbonOpacity((2 * half) / spacing);
      if (a <= 0) continue;
      const w = 1 - Math.sqrt(d2) / len;
      if (w > v) v = w;
      const aw = a * (w >= 0.5 ? 1 : 2 * w);
      if (aw > alpha) alpha = aw;
    }
    out[offset] = v;
    out[offset + 1] = alpha;
  }

  const landRelief = params.landRelief;
  const oceanRelief = params.oceanRelief;
  const surfaces = new Map<number, PlanetChunkSurface>();
  function chunkSurface(spacing: number): PlanetChunkSurface {
    const key = spacing > 0 ? spacing : 0;
    let s = surfaces.get(key);
    if (!s) {
      // Chunk surfaces (spacing > 0) turn the coast gating on (M3-14).
      if (fast && key > 0) coastMask ??= coastSupportMask(detail);
      // The terrain's own colorAt (spacing 0) is the base colour without detail (overlays,
      // tests); chunks get the detail band-limited to their spacing.
      const weights = key > 0 ? colorDetailWeights(key) : null;
      s = {
        colorAt: (x, y, z, out, offset) => colorFor(x, y, z, out, offset, key, weights),
        ribbonAt: (x, y, z, out, offset) => ribbonFor(x, y, z, out, offset, key),
        prepareChunk: (cx, cy, cz, angle) => prepareRibbon(key, cx, cy, cz, angle),
        waterAt: (x, y, z, out, offset) => {
          evaluate(x, y, z);
          waterOf(key);
          out[offset] = wLevel > 0 ? wLevel * landRelief : wLevel * oceanRelief;
          out[offset + 1] = wFlow;
        },
        shoreAt: (x, y, z, out, offset) => {
          evaluate(x, y, z);
          if (cCoast) {
            out[offset] = atVertex(coastSurf);
            out[offset + 1] = atVertex(coastMarsh);
          } else {
            out[offset] = 0;
            out[offset + 1] = 0;
          }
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
    waterKindAt,
    riverEdgeDistanceAt(x: number, y: number, z: number): number {
      evaluate(x, y, z);
      return cRiverEdge === cRiverEdge ? cRiverEdge * PLANET_RADIUS_M : -Infinity;
    },
    nearestRiver: (x, y, z, maxM, accept) =>
      nearestRiverPoint(rivers, x, y, z, maxM / PLANET_RADIUS_M, accept),
    lakeShoreDistanceAt(x: number, y: number, z: number): number {
      evaluate(x, y, z);
      return cLakeD;
    },
    chunkSurface,
    edits,
    elevationIfEditedAt,
    rememberGround,
    dryElevationWith,
  };
}
