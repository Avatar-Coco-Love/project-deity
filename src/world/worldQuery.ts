/**
 * World queries (M2-11): the stable, read-only interface through which followers and later
 * systems read the generated planet at a point: elevation, water, climate, biome and a derived
 * fertility. Built from `PlanetData` (via `PlanetView`), optionally with the planet-aware terrain
 * for full chunk-detail elevation. Pure, deterministic, allocation-free per query except
 * {@link World.sample}; worker-safe (no DOM, no three.js, no randomness). See
 * docs/ARCHITECTURE.md, "World queries".
 */

import { type Face, latLonToVec3, sphereToFaceUv } from '../shared/cubeSphere';
import { localPlane } from '../shared/localPlane';
import { type Vec3, clamp, smoothstep } from '../shared/math';
import { PLANET_RADIUS_M, elevationToMetres } from '../shared/scale';
import { Biome } from './biomes';
import { type FishStocks, createFishStocks } from './fish';
import { DepositType, depositTonnes } from './planet/deposits/registry';
import { distanceToOcean } from './planet/climate/continentality';
import { SEASONAL_PRECIPITATION_FIELDS, SEASONAL_TEMPERATURE_FIELDS } from './planet/planetData';
import type { PlanetView } from './planet/planetView';
import type { PlanetGrid } from './planetGrid';
import { type GroundMemo, isPlanetTerrain } from './planetTerrain';
import type { Terrain } from './terrain';
import { type TerrainEdit, editMetresAt } from './terrainEdits';
import { createTemperatureFn, encodeSeaLevelTemperatures } from './seasonalTemperature';
import { PLANT_TYPES, PlantKind, PlantType, forageIndex, paletteFor } from './vegetation/palette';
import {
  PLANT_LATTICE_N,
  type PlantDecision,
  type PlantScatter,
  createPlantScatter,
  plantCellKey,
} from './vegetation/scatter';
import type { WaterKind } from './waterFlow';

/** Season index 0..3 (Spring, Summer, Autumn, Winter): the `sim/clock` `Season` ids. */
export type WorldSeason = 0 | 1 | 2 | 3;

export type { WaterKind };

/** Fresh-water distances are capped here (metres); farther land reads this value. */
export const FRESH_WATER_MAX_DISTANCE_M = 2000;

/** Fertility formula constants (documented in ARCHITECTURE.md, "World queries"). */
const FERTILITY_PARAMS = {
  /** Warmest-season temperature (C) ramp: no growing season below `warmMin`, full at `warmFull`. */
  warmMin: 4,
  warmFull: 16,
  /** Heat stress: warmest season above `heatStart` C reduces fertility, to 0 at `heatEnd`. */
  heatStart: 34,
  heatEnd: 44,
  /** Annual precipitation (mm/yr) ramp for rain-fed growth. */
  rainMin: 100,
  rainFull: 700,
  /** Irrigation from fresh water: bonus `irrigation * exp(-distance / irrigationScaleM)`. */
  irrigation: 0.7,
  irrigationScaleM: 200,
  /** Slope (rise over run) ramp: flat below `slopeFlat`, unfarmable above `slopeSteep`. */
  slopeFlat: 0.1,
  slopeSteep: 0.6,
} as const;

/** Inputs of {@link fertility}. */
export interface FertilityInputs {
  readonly water: WaterKind;
  readonly biome: number;
  /** Warmest season temperature, C. */
  readonly warmestC: number;
  /** Annual precipitation, mm/yr. */
  readonly precipitationAnnualMm: number;
  /** Distance to the nearest lake or river cell, metres. */
  readonly freshWaterDistanceM: number;
  /** Ground slope, rise over run (dimensionless). */
  readonly slope: number;
}

/**
 * Fertility in [0, 1]: `temperature * moisture * flatness`, 0 on the ocean, lakes, sea ice and
 * ice caps. `temperature = smoothstep(4, 16, warmest) * (1 - smoothstep(34, 44, warmest))`;
 * `moisture = 1 - (1 - smoothstep(100, 700, rain)) * (1 - 0.7 exp(-d / 200 m))` (a river or lake
 * irrigates dry land); `flatness = 1 - smoothstep(0.1, 0.6, slope)`.
 */
export function fertility(i: FertilityInputs): number {
  if (i.water === 'ocean' || i.water === 'lake') return 0;
  if (i.biome === Biome.SeaIce || i.biome === Biome.Snow) return 0;
  const p = FERTILITY_PARAMS;
  const temp = fertilityTemperature(i.warmestC);
  const moisture = fertilityMoisture(i.precipitationAnnualMm, i.freshWaterDistanceM);
  const flat = 1 - smoothstep(p.slopeFlat, p.slopeSteep, i.slope);
  const f = temp * moisture * flat;
  return f === f ? clamp(f, 0, 1) : 0;
}

/** The temperature term of {@link fertility}: a growing season, minus heat stress. */
export function fertilityTemperature(warmestC: number): number {
  const p = FERTILITY_PARAMS;
  return (
    smoothstep(p.warmMin, p.warmFull, warmestC) * (1 - smoothstep(p.heatStart, p.heatEnd, warmestC))
  );
}

/**
 * The moisture term of {@link fertility} in [0, 1]: rain-fed `smoothstep(100, 700, rain)`, raised
 * by irrigation from fresh water `distanceM` away (`0.7 exp(-d / 200 m)`). Also used by the
 * vegetation cover (M3-04).
 */
export function fertilityMoisture(precipitationAnnualMm: number, distanceM: number): number {
  const p = FERTILITY_PARAMS;
  const rain = smoothstep(p.rainMin, p.rainFull, precipitationAnnualMm);
  const d = Number.isFinite(distanceM) ? Math.max(0, distanceM) : Infinity;
  const irrigated = p.irrigation * Math.exp(-d / p.irrigationScaleM);
  return 1 - (1 - rain) * (1 - irrigated);
}

/** Vegetation at one point (M3-04, {@link World.vegetationAt}). Cover values are ground fractions. */
export interface VegetationSample {
  /** Plant cover in [0, 1] (`tree + shrub + grass`). */
  cover: number;
  treeCover: number;
  shrubCover: number;
  grassCover: number;
  /** Dominant plant type of the containing cell (`PlantType`, 0 = bare). */
  dominant: number;
  /** Standing wood, tonnes of dry wood per hectare (tree cover x the biome's wood density). */
  woodTPerHa: number;
  /**
   * Forage index in [0, 1] (`forageIndex`: grass, shrub and tree cover by palatability and their
   * seasonal foliage): the given season's, or the mean of the four seasons.
   */
  forage: number;
}

/** A mineral deposit (M5-01), as it was at the start of the world: see {@link World.depositAt}. */
export interface DepositSample {
  readonly type: DepositType;
  /** In (0, 1]: poorest to richest of its kind. */
  readonly richness: number;
  /** Tonnes in the containing planet cell (~0.5 ha). */
  readonly tonnes: number;
}

/** What a water can hold when nobody fishes (M5-01), see {@link World.fishAt}. */
export interface FishSample {
  readonly water: Exclude<WaterKind, 'none'>;
  /** At this point, kg per km2 (mean of the year). */
  readonly kgPerKm2: number;
  /** In the whole lake, or in the sea or the rivers of the region (~310 m), kg. */
  readonly stockKg: number;
  readonly areaKm2: number;
}

/** Everything the world knows at one point. */
export interface WorldSample {
  /** Unit direction. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Planet-grid cell containing the point. */
  readonly cell: number;
  /** Ground elevation in metres above sea level (negative = sea floor). */
  readonly elevationM: number;
  readonly water: WaterKind;
  /** Lake water surface in metres above sea level on lake cells, else NaN. */
  readonly lakeLevelM: number;
  /** River discharge (km^2-equivalent drainage area, the `discharge` field); 0 on the ocean. */
  readonly discharge: number;
  /** Distance to the nearest lake or river cell, metres, capped at {@link FRESH_WATER_MAX_DISTANCE_M}. */
  readonly freshWaterDistanceM: number;
  /** Annual mean temperature, C. */
  readonly temperatureMeanC: number;
  /** Temperature per season (Spring..Winter), C. */
  readonly temperatureSeasonsC: readonly [number, number, number, number];
  /** Annual precipitation, mm/yr. */
  readonly precipitationAnnualMm: number;
  /** Precipitation per season (Spring..Winter), mm per season. */
  readonly precipitationSeasonsMm: readonly [number, number, number, number];
  /** `Biome` id (M2-06 climate biome of the cell). */
  readonly biome: number;
  /** Ground slope, rise over run. */
  readonly slope: number;
  /** {@link fertility} in [0, 1]. */
  readonly fertility: number;
  /** `CoastType` of the cell (M3-02; 0 = not a shore cell). */
  readonly coast: number;
  /** Wave exposure of the cell's shore in [0, 1] (0 off the coast). */
  readonly coastExposure: number;
  /** Ocean surface current toward the east / north, m/s (M3-03; 0 on land). */
  readonly currentEast: number;
  readonly currentNorth: number;
  /** Current speed, m/s. */
  readonly currentSpeed: number;
  /**
   * Sea-surface temperature anomaly from the currents, C (M3-03); on land what coastal air
   * brings (the `sstAnomaly` field).
   */
  readonly sstAnomaly: number;
  /** Vegetation (M3-04), forage as the mean of the four seasons. */
  readonly vegetation: VegetationSample;
  /** Mineral deposit (M5-01), null for none. */
  readonly deposit: DepositSample | null;
  /** Fish the water can hold (M5-01), null on dry land. */
  readonly fish: FishSample | null;
}

/**
 * World queries, read-only but for {@link World.setTerrainEdits}. All `(x, y, z)` arguments are **unit** directions from the planet
 * centre; `lat`/`lon` are radians (shared conventions). Values are interpolated (`sampleField`,
 * seam-free) for continuous fields and the containing cell's value for ids and masks.
 */
/** One tree as it was generated (M5-59): bytes as in `PlantInstances.attributes`. */
export interface TreeSample {
  readonly cell: number;
  /** Unit direction of its foot. */
  readonly at: Vec3;
  readonly type: number;
  readonly size: number;
  readonly tint: number;
  readonly rotation: number;
}

/** How tall a tree of that type and size is, in metres. */
export function treeHeightM({ type, size }: Pick<TreeSample, 'type' | 'size'>): number {
  const [low, high] = PLANT_TYPES[type]?.heightM ?? [0, 0];
  return low + ((high - low) * size) / 255;
}

export interface World {
  readonly view: PlanetView;
  /** Planet-grid cell containing the direction. */
  cellAt(x: number, y: number, z: number): number;
  /** Ground elevation in metres (terrain detail when created with a terrain, else the planet field). */
  elevationM(x: number, y: number, z: number): number;
  /** Water of the containing cell: a lake or river cell (~80 m) also has dry ground in it. */
  waterAt(x: number, y: number, z: number): WaterKind;
  /**
   * Water over the ground at exactly this point, as drawn close up and picked: the one rule for
   * "wet here" (M3-30), for everything that stands, is built or walks. The banks of a lake or river
   * are `none`, however low. Needs a planet-aware {@link WorldOptions.terrain}, else {@link waterAt}.
   */
  standingWaterAt(x: number, y: number, z: number): WaterKind;
  /**
   * For whoever asks for the same points again after every edit (M5-04): what to remember of one
   * (null without a planet-aware {@link WorldOptions.terrain}), and from that, far cheaper, its
   * `elevationM`, or NaN where there is standing water.
   */
  rememberGround(x: number, y: number, z: number): GroundMemo | null;
  dryElevationM(x: number, y: number, z: number, memo: GroundMemo): number;
  isOcean(x: number, y: number, z: number): boolean;
  /** River discharge (km^2-equivalent), 0 on the ocean. */
  dischargeAt(x: number, y: number, z: number): number;
  /** Distance to the nearest lake or river cell in metres (capped). */
  freshWaterDistanceM(x: number, y: number, z: number): number;
  /** Temperature in C: the given season's, or the annual mean when `season` is omitted. */
  temperatureC(x: number, y: number, z: number, season?: WorldSeason): number;
  /** Precipitation: mm in the given season, or mm/yr when `season` is omitted. */
  precipitationMm(x: number, y: number, z: number, season?: WorldSeason): number;
  biomeAt(x: number, y: number, z: number): number;
  /** Ground slope (rise over run) by central differences over {@link WorldOptions.slopeStepRad}. */
  slopeAt(x: number, y: number, z: number): number;
  fertilityAt(x: number, y: number, z: number): number;
  /**
   * Coast class of the containing cell (M3-02, `CoastType`: beach, cliff, rocky, marsh / delta,
   * coral shallows; `CoastType.None` = 0 inland and on the open sea). Shore cells are land cells
   * next to the sea and sea cells next to land, so a point just offshore reads its coast too.
   */
  coastAt(x: number, y: number, z: number): number;
  /** Wave exposure of the containing shore cell in [0, 1] (0 off the coast). */
  coastExposureAt(x: number, y: number, z: number): number;
  /**
   * Ocean surface current (M3-03): writes `[east, north]` in m/s to `out` (if given) and returns
   * the speed; 0 on land and lakes (interpolated, so it fades out at the coast).
   */
  currentAt(x: number, y: number, z: number, out?: Float64Array | number[]): number;
  /**
   * Sea-surface temperature anomaly from the ocean currents and upwelling, C (M3-03): warm
   * western boundary currents, cold upwelling and eastern boundary currents. Over land the
   * anomaly the coastal air brings (fading inland).
   */
  seaTemperatureAnomalyAt(x: number, y: number, z: number): number;
  /**
   * Vegetation (M3-04): interpolated `vegetationCover` / `treeCover` split into tree, shrub and
   * grass by the containing cell's biome palette, the cell's dominant plant type, standing wood
   * and the forage index of `season` (or the mean of the four seasons when omitted). All 0 on
   * the ocean and lakes. Writes into `out` when given (allocation-free) and returns it.
   */
  vegetationAt(
    x: number,
    y: number,
    z: number,
    season?: WorldSeason,
    out?: VegetationSample,
  ): VegetationSample;
  /**
   * The tree that grows in a cell of the plant lattice (M5-59), the very one that is drawn; null: none
   * does, or there is no planet-aware {@link WorldOptions.terrain}. The cell (`plantCellKey`) is the
   * tree's name for good: the same in every chunk and lod, after a reload and after shaping the land.
   * What the hand did to it is sim state (`sim/trees`).
   */
  treeAt(cell: number): TreeSample | null;
  /** The trees within so many metres, nearest first (allocates; some 25 cells per 1000 m²). */
  treesNear(at: Vec3, metres: number): TreeSample[];
  /**
   * Mineral deposit of the containing cell (M5-01), null for none and under the sea or a lake. The
   * amount is that of the start of the world; what is left of it is sim state. Shaping the land
   * does not move it.
   */
  depositAt(x: number, y: number, z: number): DepositSample | null;
  /** How much fish the water there can hold (M5-01), null on dry land. */
  fishAt(x: number, y: number, z: number): FishSample | null;
  /** The fish of the whole planet, by planet cell and by water. */
  readonly fishStocks: FishStocks;
  /**
   * Replaces the terrain edits (M4-04) of the planet-aware {@link WorldOptions.terrain} this world
   * reads (nothing without one): elevation, slope, water and fertility follow at once. Only the
   * sim, which owns the list, calls it.
   */
  setTerrainEdits(edits: readonly TerrainEdit[]): void;
  /** `elevationM` as it would be after one more `edit` (the present one without such a terrain). */
  elevationAfterEditM(x: number, y: number, z: number, edit: TerrainEdit): number;
  /** Every query at once (allocates the result). */
  sample(x: number, y: number, z: number): WorldSample;
  sampleLatLon(latRad: number, lonRad: number): WorldSample;
}

export interface WorldOptions {
  /**
   * Planet-aware terrain (`createPlanetTerrain`) for elevation and slope at chunk detail. Without
   * it the interpolated planet `elevation` field is used.
   */
  readonly terrain?: Terrain;
  /** Angular step (radians) of the slope differences; default half a planet-grid cell. */
  readonly slopeStepRad?: number;
}

/**
 * Per-cell distance (metres) to the nearest lake or river cell, capped at `maxM`. Reuses the
 * climate stage's multi-source Dijkstra (`distanceToOcean`) with fresh water as the sources.
 */
export function freshWaterDistanceField(
  view: PlanetView,
  maxM = FRESH_WATER_MAX_DISTANCE_M,
): Float32Array {
  const { lakeId, river } = view.data.fields;
  return freshWaterDistanceCells(view.grid, lakeId, river, maxM);
}

/**
 * {@link freshWaterDistanceField} on a bare grid and fields (the M3-04 `vegetation` stage runs it
 * before any `PlanetView` exists).
 */
export function freshWaterDistanceCells(
  grid: PlanetGrid,
  lakeId: Int32Array,
  river: Uint8Array,
  maxM = FRESH_WATER_MAX_DISTANCE_M,
): Float32Array {
  const n = grid.cellCount;
  const sources = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    sources[c] = (lakeId[c] as number) >= 0 || river[c] === 1 ? 1 : 0;
  }
  const dist = distanceToOcean(grid, sources, PLANET_RADIUS_M, maxM);
  const out = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const d = dist[c] as number;
    out[c] = d <= maxM ? d : maxM;
  }
  return out;
}

/** Creates the world queries over a planet view. The fresh-water distance field is built lazily. */
export function createWorld(view: PlanetView, options: WorldOptions = {}): World {
  const { grid } = view;
  const f = view.data.fields;
  const terrain = options.terrain;
  const step = options.slopeStepRad ?? (0.5 * (Math.PI / 2)) / grid.n;
  const stepLen = Math.atan(step) * PLANET_RADIUS_M;
  const tSeasons = SEASONAL_TEMPERATURE_FIELDS.map((name) => f[name]);
  const pSeasons = SEASONAL_PRECIPITATION_FIELDS.map((name) => f[name]);
  let freshDist: Float32Array | null = null;

  const elevationN = terrain
    ? (x: number, y: number, z: number): number => terrain.elevationAt(x, y, z)
    : (x: number, y: number, z: number): number => grid.sampleField(f.elevation, x, y, z);

  const elevationM = (x: number, y: number, z: number): number =>
    elevationToMetres(elevationN(x, y, z));

  const waterAt = (x: number, y: number, z: number): WaterKind => {
    const c = grid.cellOf(x, y, z);
    if ((f.lakeId[c] as number) >= 0) return 'lake';
    if (elevationN(x, y, z) < 0) return 'ocean';
    return f.river[c] === 1 ? 'river' : 'none';
  };

  const wet = terrain && isPlanetTerrain(terrain) ? terrain : null;
  const standingWaterAt = (x: number, y: number, z: number): WaterKind =>
    wet ? wet.waterKindAt(x, y, z) : waterAt(x, y, z);

  const freshWaterDistanceM = (x: number, y: number, z: number): number => {
    freshDist ??= freshWaterDistanceField(view);
    return grid.sampleField(freshDist, x, y, z);
  };

  const temperatureC = (x: number, y: number, z: number, season?: WorldSeason): number =>
    grid.sampleField(
      season === undefined ? f.temperatureMean : (tSeasons[season] as Float32Array),
      x,
      y,
      z,
    );

  const precipitationMm = (x: number, y: number, z: number, season?: WorldSeason): number =>
    grid.sampleField(
      season === undefined ? f.precipitationAnnual : (pSeasons[season] as Float32Array),
      x,
      y,
      z,
    );

  const biomeAt = (x: number, y: number, z: number): number =>
    f.biome[grid.cellOf(x, y, z)] as number;

  /** Elevation (m) at p + step * d, renormalized. */
  const offsetM = (x: number, y: number, z: number, dx: number, dy: number, dz: number): number => {
    const px = x + step * dx;
    const py = y + step * dy;
    const pz = z + step * dz;
    const pl = Math.hypot(px, py, pz);
    return elevationM(px / pl, py / pl, pz / pl);
  };

  const slopeAt = (x: number, y: number, z: number): number => {
    // Tangent basis (e1, e2) at p; any reference axis not parallel to p.
    const ay = Math.abs(y) < 0.9;
    let e1x = ay ? z : 0;
    let e1y = ay ? 0 : -z;
    let e1z = ay ? -x : y;
    const l = Math.hypot(e1x, e1y, e1z);
    e1x /= l;
    e1y /= l;
    e1z /= l;
    const e2x = y * e1z - z * e1y;
    const e2y = z * e1x - x * e1z;
    const e2z = x * e1y - y * e1x;
    const g1 =
      (offsetM(x, y, z, e1x, e1y, e1z) - offsetM(x, y, z, -e1x, -e1y, -e1z)) / (2 * stepLen);
    const g2 =
      (offsetM(x, y, z, e2x, e2y, e2z) - offsetM(x, y, z, -e2x, -e2y, -e2z)) / (2 * stepLen);
    return Math.hypot(g1, g2);
  };

  const warmestC = (x: number, y: number, z: number): number => {
    let warm = -Infinity;
    for (const t of tSeasons) warm = Math.max(warm, grid.sampleField(t, x, y, z));
    return warm;
  };

  const fertilityAt = (x: number, y: number, z: number): number => {
    const water = waterAt(x, y, z);
    if (water === 'ocean' || water === 'lake') return 0;
    return fertility({
      water,
      biome: biomeAt(x, y, z),
      warmestC: warmestC(x, y, z),
      precipitationAnnualMm: precipitationMm(x, y, z),
      freshWaterDistanceM: freshWaterDistanceM(x, y, z),
      slope: slopeAt(x, y, z),
    });
  };

  const currentAt = (x: number, y: number, z: number, out?: Float64Array | number[]): number => {
    const lake = (f.lakeId[grid.cellOf(x, y, z)] as number) >= 0;
    const e = lake ? 0 : grid.sampleField(f.currentEast, x, y, z);
    const n = lake ? 0 : grid.sampleField(f.currentNorth, x, y, z);
    if (out) {
      out[0] = e;
      out[1] = n;
    }
    return Math.sqrt(e * e + n * n);
  };

  const seaTemperatureAnomalyAt = (x: number, y: number, z: number): number =>
    grid.sampleField(f.sstAnomaly, x, y, z);

  const vegetationAt = (
    x: number,
    y: number,
    z: number,
    season?: WorldSeason,
    out: VegetationSample = {
      cover: 0,
      treeCover: 0,
      shrubCover: 0,
      grassCover: 0,
      dominant: PlantType.None,
      woodTPerHa: 0,
      forage: 0,
    },
  ): VegetationSample => {
    const c = grid.cellOf(x, y, z);
    const water = waterAt(x, y, z);
    const p = paletteFor(f.biome[c] as number);
    let cover =
      water === 'ocean' || water === 'lake' ? 0 : grid.sampleField(f.vegetationCover, x, y, z);
    if (!(cover > 0) || p.maxCover <= 0) cover = 0;
    const tree =
      cover > 0 ? Math.min(cover, Math.max(0, grid.sampleField(f.treeCover, x, y, z))) : 0;
    const shrub = (cover - tree) * p.shrubShare;
    const grass = cover - tree - shrub;
    out.cover = cover;
    out.treeCover = tree;
    out.shrubCover = shrub;
    out.grassCover = grass;
    out.dominant = cover > 0 ? (f.vegetationType[c] as number) : PlantType.None;
    out.woodTPerHa = tree * p.woodTPerHa;
    let forage = 0;
    if (cover > 0) {
      const meanC = temperatureC(x, y, z);
      const one = (s: WorldSeason): number =>
        forageIndex(
          p,
          tree,
          shrub,
          grass,
          meanC,
          grid.sampleField(tSeasons[s] as Float32Array, x, y, z),
          grid.sampleField(pSeasons[s] as Float32Array, x, y, z),
        );
      forage = season === undefined ? (one(0) + one(1) + one(2) + one(3)) / 4 : one(season);
    }
    out.forage = forage;
    return out;
  };

  const depositAt = (x: number, y: number, z: number): DepositSample | null => {
    const c = grid.cellOf(x, y, z);
    const type = f.deposit[c] as DepositType;
    if (type === DepositType.None) return null;
    const water = standingWaterAt(x, y, z);
    if (water === 'ocean' || water === 'lake') return null;
    const richness = f.depositRichness[c] as number;
    return { type, richness: richness / 255, tonnes: depositTonnes(type, richness) };
  };

  const fishStocks = createFishStocks(grid, f);

  /** Water of a planet cell as a whole. */
  const cellWater = (c: number): WaterKind =>
    (f.lakeId[c] as number) >= 0
      ? 'lake'
      : (f.elevation[c] as number) < 0
        ? 'ocean'
        : f.river[c] === 1
          ? 'river'
          : 'none';

  const fishAt = (x: number, y: number, z: number): FishSample | null => {
    const water = standingWaterAt(x, y, z);
    if (water === 'none') return null;
    // The drawn shore is finer than the cells: then the water is the neighbour's.
    let cell = grid.cellOf(x, y, z);
    if (cellWater(cell) !== water) {
      let best = -Infinity;
      const own = cell;
      cell = -1;
      for (let k = 0; k < 8; k++) {
        const c = grid.neighbours[8 * own + k] as number;
        if (c < 0 || cellWater(c) !== water) continue;
        const d =
          x * (grid.centers[3 * c] as number) +
          y * (grid.centers[3 * c + 1] as number) +
          z * (grid.centers[3 * c + 2] as number);
        if (d > best) {
          best = d;
          cell = c;
        }
      }
      if (cell < 0) return null;
    }
    return { water, kgPerKm2: fishStocks.kgPerKm2(cell), ...fishStocks.stockOf(cell) };
  };

  const sample = (x: number, y: number, z: number): WorldSample => {
    const cell = grid.cellOf(x, y, z);
    const current = [0, 0];
    const currentSpeed = currentAt(x, y, z, current);
    const water = waterAt(x, y, z);
    const temperatureSeasonsC = tSeasons.map((t) =>
      grid.sampleField(t, x, y, z),
    ) as unknown as WorldSample['temperatureSeasonsC'];
    const precipitationSeasonsMm = pSeasons.map((p) =>
      grid.sampleField(p, x, y, z),
    ) as unknown as WorldSample['precipitationSeasonsMm'];
    const precipitationAnnualMm = precipitationMm(x, y, z);
    const freshWaterDistance = freshWaterDistanceM(x, y, z);
    const slope = slopeAt(x, y, z);
    const biome = f.biome[cell] as number;
    const lakeLevel = f.lakeLevel[cell] as number;
    return {
      vegetation: vegetationAt(x, y, z),
      deposit: depositAt(x, y, z),
      fish: fishAt(x, y, z),
      coast: f.coast[cell] as number,
      coastExposure: f.coastExposure[cell] as number,
      currentEast: current[0] as number,
      currentNorth: current[1] as number,
      currentSpeed,
      sstAnomaly: seaTemperatureAnomalyAt(x, y, z),
      x,
      y,
      z,
      cell,
      elevationM: elevationM(x, y, z),
      water,
      lakeLevelM: water === 'lake' ? elevationToMetres(lakeLevel) : NaN,
      discharge: water === 'ocean' ? 0 : Math.max(0, grid.sampleField(f.discharge, x, y, z)),
      freshWaterDistanceM: freshWaterDistance,
      temperatureMeanC: temperatureC(x, y, z),
      temperatureSeasonsC,
      precipitationAnnualMm,
      precipitationSeasonsMm,
      biome,
      slope,
      fertility: fertility({
        water,
        biome,
        warmestC: Math.max(...temperatureSeasonsC),
        precipitationAnnualMm,
        freshWaterDistanceM: freshWaterDistance,
        slope,
      }),
    };
  };

  let scatter: PlantScatter | null = null;
  const decision: PlantDecision = {
    ...{ kind: PlantKind.Tree, type: 0, x: 0, y: 0, z: 0 },
    ...{ height: 0, size: 0, tint: 0, rotation: 0 },
  };
  /** What the chunk workers scatter from (`terrainChunk.ts`): the same decisions, one at a time. */
  const treeAt = (cell: number): TreeSample | null => {
    const n = PLANT_LATTICE_N;
    if (!wet || !(Number.isInteger(cell) && cell >= 0 && cell < 6 * n * n)) return null;
    scatter ??= createPlantScatter({
      ...{ seed: view.data.seed, radius: 1, terrain: wet, grid },
      ...{ vegetationCover: f.vegetationCover, treeCover: f.treeCover },
      temperatureFn: createTemperatureFn(
        grid,
        encodeSeaLevelTemperatures(f.elevation, tSeasons as Float32Array[]),
        wet,
      ),
    });
    const row = Math.floor(cell / n);
    const face = Math.floor(row / n) as Face;
    if (!scatter.plantAt(face, cell % n, row % n, decision, true)) return null;
    const { type, x, y, z, size, tint, rotation } = decision;
    return { cell, at: { x, y, z }, type, size, tint, rotation };
  };
  const treesNear = (at: Vec3, metres: number): TreeSample[] => {
    const plane = localPlane(at);
    const n = PLANT_LATTICE_N;
    // Half the narrowest cell of the lattice, so that none is missed.
    const step = (0.4 * PLANET_RADIUS_M * Math.PI) / 2 / n;
    const reach = metres + 2 * step;
    const seen = new Set<number>();
    const found: { tree: TreeSample; away: number }[] = [];
    for (let e = -reach; e <= reach; e += step) {
      for (let m = -reach; m <= reach; m += step) {
        const { face, u, v } = sphereToFaceUv(plane.at(e, m));
        const [i, j] = [u, v].map((w) => clamp(Math.floor(((w + 1) / 2) * n), 0, n - 1));
        const cell = plantCellKey(face, i as number, j as number);
        if (seen.has(cell)) continue;
        seen.add(cell);
        const tree = treeAt(cell);
        if (!tree) continue;
        const { x, y, z } = tree.at;
        const away = PLANET_RADIUS_M * Math.hypot(x - at.x, y - at.y, z - at.z);
        if (away <= metres) found.push({ tree, away });
      }
    }
    return found.sort((a, b) => a.away - b.away || a.tree.cell - b.tree.cell).map((x) => x.tree);
  };

  return {
    view,
    treeAt,
    treesNear,
    cellAt: (x, y, z) => grid.cellOf(x, y, z),
    elevationM,
    waterAt,
    standingWaterAt,
    isOcean: (x, y, z) => waterAt(x, y, z) === 'ocean',
    dischargeAt: (x, y, z) =>
      waterAt(x, y, z) === 'ocean' ? 0 : Math.max(0, grid.sampleField(f.discharge, x, y, z)),
    freshWaterDistanceM,
    temperatureC,
    precipitationMm,
    biomeAt,
    slopeAt,
    fertilityAt,
    coastAt: (x, y, z) => f.coast[grid.cellOf(x, y, z)] as number,
    coastExposureAt: (x, y, z) => f.coastExposure[grid.cellOf(x, y, z)] as number,
    currentAt,
    seaTemperatureAnomalyAt,
    vegetationAt,
    depositAt,
    fishAt,
    fishStocks,
    rememberGround: (x, y, z) => wet?.rememberGround(x, y, z) ?? null,
    dryElevationM: (x, y, z, memo) =>
      wet ? elevationToMetres(wet.dryElevationWith(x, y, z, memo)) : NaN,
    setTerrainEdits: (edits) => wet?.edits.set(edits),
    elevationAfterEditM: (x, y, z, edit) =>
      wet
        ? elevationToMetres(wet.elevationIfEditedAt(x, y, z, editMetresAt(edit, x, y, z)))
        : elevationM(x, y, z),
    sample,
    sampleLatLon: (latRad, lonRad) => {
      const p = latLonToVec3(latRad, lonRad);
      return sample(p.x, p.y, p.z);
    },
  };
}
