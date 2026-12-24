/**
 * `PlanetData`: the planet's coarse, per-seed data on the planet grid, as plain transferable data
 * (typed arrays + small metadata). Built by `generatePlanet` (usually in a worker), sent to the
 * main thread with {@link planetTransferables}, and read there through `createPlanetView`.
 * See docs/ARCHITECTURE.md, "Planet generation".
 */

import { hash32 } from '../../shared/rng';
import type { PlanetGridBuffers } from '../planetGrid';
import { COAST_NAMES } from './coasts/params';
import { DEPOSIT_NAMES } from './deposits/registry';
import { BOUNDARY_NAMES, CRUST_NAMES, LANDFORM_NAMES } from './tectonics';
import { PLANT_TYPE_NAMES } from '../vegetation/palette';

/**
 * Version of the generation output. **Bump whenever `generatePlanet` output changes for any seed**
 * (new or changed stage, field, parameter or terrain tweak), so caches and saves can tell stale
 * data from current data.
 */
export const PLANET_GEN_VERSION = 13;

/**
 * The first {@link PLANET_GEN_VERSION} with the ground and water of today: a world saved on it or
 * later finds every effigy where it stood, so nothing is checked and the player is told nothing.
 * **Raise it to the current version whenever `elevation`, `lakeLevel` or `river` change for any
 * seed**, or the drawn terrain changes in another way.
 */
export const PLANET_GROUND_VERSION = 12;

/** Typed arrays a field may use (all transferable). */
export type PlanetFieldArray = Float32Array | Int32Array | Uint16Array | Uint8Array;

/**
 * Per-cell fields, each of length `cellCount` (= 6 * gridN^2) indexed by planet-grid cell index.
 * Later stages add fields here **and** in {@link PLANET_FIELD_INFO} (the compiler enforces the
 * registry is complete). Seasonal fields are one field per season (Spring, Summer, Autumn,
 * Winter: the `sim/clock` Season order, northern naming) because every field has length
 * `cellCount`.
 */
export interface PlanetFields {
  /**
   * Normalized elevation at the cell center, sea level = 0, in [-1, 1]: tectonic relief + M1-04
   * noise detail (M3-01), after hydrology (small pits filled, stream-power erosion, diffusion)
   * and the continental shelf profile on ocean cells (M3-02 `shelf` stage).
   */
  elevation: Float32Array;
  /**
   * `elevation` before hydrology (tectonic relief + noise detail at the cell center). M2-07's
   * correction is `elevation - (elevationBase - tectonicElevation)` (everything but the detail).
   */
  elevationBase: Float32Array;
  /** Tectonic plate index (0..plateCount-1). */
  plateId: Uint8Array;
  /** Crust type: 0 oceanic, 1 continental (`tectonics` `Crust`). */
  crust: Uint8Array;
  /** Plate boundary type: 0 none, 1 convergent, 2 divergent, 3 transform (`BoundaryType`). */
  boundary: Uint8Array;
  /** Relative plate speed at boundary cells (cm/yr), 0 elsewhere. */
  boundarySpeed: Float32Array;
  /** Boundary landform of boundary cells (`tectonics` `Landform`), 0 elsewhere. */
  landform: Uint8Array;
  /** Tectonic base elevation (normalized), before the noise detail and hydrology. */
  tectonicElevation: Float32Array;
  /** Mountain-building uplift included in `tectonicElevation` (normalized, >= 0). */
  uplift: Float32Array;
  /** Lake index (0..lakeCount-1) of lake cells, -1 elsewhere. */
  lakeId: Int32Array;
  /** Water surface (normalized elevation) of lake cells, NaN elsewhere. */
  lakeLevel: Float32Array;
  /** Receiver cell of the cell's runoff; -1 for ocean cells. */
  flowTo: Int32Array;
  /**
   * Precipitation-weighted drainage area, km^2 at land-mean precipitation (`discharge` stage,
   * weighted by `precipitationAnnual` / land mean).
   */
  discharge: Float32Array;
  /** 1 where a river flows (land outside lakes, discharge >= `CLIMATE_RIVER_MIN_DISCHARGE`). */
  river: Uint8Array;
  /** Surface air temperature (C) at the centre of northern spring (vernal equinox). */
  temperatureSpring: Float32Array;
  /** Temperature (C) at the centre of northern summer (northern summer solstice). */
  temperatureSummer: Float32Array;
  /** Temperature (C) at the centre of northern autumn (autumnal equinox). */
  temperatureAutumn: Float32Array;
  /** Temperature (C) at the centre of northern winter (northern winter solstice). */
  temperatureWinter: Float32Array;
  /** Annual mean temperature (C): mean of the four seasons. */
  temperatureMean: Float32Array;
  /** Annual-mean surface wind toward the east (m/s): mean of the four seasons (M3-15). */
  windEast: Float32Array;
  /** Annual-mean surface wind toward the north (m/s): mean of the four seasons (M3-15). */
  windNorth: Float32Array;
  /**
   * Seasonal surface wind toward the east (m/s) in northern spring / summer / autumn / winter
   * (M3-15 `winds` stage: the M2-06 bands plus the pressure-driven part).
   */
  windEastSpring: Float32Array;
  windEastSummer: Float32Array;
  windEastAutumn: Float32Array;
  windEastWinter: Float32Array;
  /** Seasonal surface wind toward the north (m/s), as {@link PlanetFields.windEastSpring}. */
  windNorthSpring: Float32Array;
  windNorthSummer: Float32Array;
  windNorthAutumn: Float32Array;
  windNorthWinter: Float32Array;
  /**
   * Sea-level pressure (hPa) at the centre of northern summer / winter (M3-15): the zonal mean of
   * the latitude plus the land-sea anomaly. Spring and autumn are not stored (display only).
   */
  pressureSummer: Float32Array;
  pressureWinter: Float32Array;
  /** Precipitation during northern spring (mm per season). */
  precipitationSpring: Float32Array;
  /** Precipitation during northern summer (mm per season). */
  precipitationSummer: Float32Array;
  /** Precipitation during northern autumn (mm per season). */
  precipitationAutumn: Float32Array;
  /** Precipitation during northern winter (mm per season). */
  precipitationWinter: Float32Array;
  /** Annual precipitation (mm/year): sum of the four seasons. */
  precipitationAnnual: Float32Array;
  /** Biome id (`world/biomes` `Biome`), classified from climate. */
  biome: Uint8Array;
  /**
   * Coast class of shore cells (`coasts` `CoastType`: beach, cliff, rocky, marsh / delta, coral
   * shallows), 0 elsewhere (M3-02).
   */
  coast: Uint8Array;
  /** Wave exposure of shore cells in [0, 1] (fetch along the prevailing wind), 0 elsewhere. */
  coastExposure: Float32Array;
  /** Annual-mean ocean surface current toward the east (m/s), 0 on land (M3-03). */
  currentEast: Float32Array;
  /** Annual-mean ocean surface current toward the north (m/s), 0 on land (M3-03). */
  currentNorth: Float32Array;
  /**
   * Sea-surface temperature anomaly from the currents (C) against the latitude's temperature;
   * over land the anomaly coastal air brings (fading inland), which the climate weights by
   * `1 - continentality` (M3-03).
   */
  sstAnomaly: Float32Array;
  /**
   * Plant cover fraction of the ground in [0, 1] (M3-04 `vegetation` stage): from the biome
   * palette, climate fertility, slope and altitude; 0 on water, sea ice and ice caps.
   */
  vegetationCover: Float32Array;
  /** Tree canopy share of the ground in [0, 1] (part of `vegetationCover`). */
  treeCover: Float32Array;
  /** Dominant plant type (`world/vegetation` `PlantType`), 0 = bare ground. */
  vegetationType: Uint8Array;
  /** Mineral deposit (`deposits` `DepositType`), 0 = none (M5-01). */
  deposit: Uint8Array;
  /** How rich it is, 1..255, 0 = none; in tonnes: `depositTonnes`. */
  depositRichness: Uint8Array;
}

/** Name of a per-cell field. */
export type PlanetFieldName = keyof PlanetFields;

/** Names of the Float32 fields (the ones `PlanetView.sample` can interpolate). */
export type PlanetFloatFieldName = {
  [K in PlanetFieldName]: PlanetFields[K] extends Float32Array ? K : never;
}[PlanetFieldName];

/** Registry entry describing a field. */
export interface PlanetFieldInfo {
  /** Name of its overlay in the menu and the legend (default: the field's own name). */
  readonly label?: string;
  /** Stage that writes the field. */
  readonly stage: string;
  /** Array type. */
  readonly array: 'f32' | 'i32' | 'u16' | 'u8';
  /** Units / encoding. */
  readonly units: string;
  readonly description: string;
  /**
   * Display hint for map overlays (M2-04): `'log'` for heavy-tailed fields such as discharge.
   * Default `'linear'`. Units containing `°C` get a diverging ramp centred on 0.
   */
  readonly scale?: 'linear' | 'log';
  /**
   * Integer category ids (M3-01): the inspector shows the name (`categories[value]`, if given)
   * and the field gets a categorical overlay (one colour per id).
   */
  readonly categorical?: boolean;
  /** Category names indexed by value. */
  readonly categories?: readonly string[];
  /**
   * Land-only field (M3-04): its overlay colours only land (terrain elevation >= 0); the sea
   * keeps the terrain's own colour, so the coastline is the drawn one, not the cell grid's.
   */
  readonly landOnly?: boolean;
}

/** Field registry: one entry per {@link PlanetFields} key. */
export const PLANET_FIELD_INFO: { readonly [K in PlanetFieldName]: PlanetFieldInfo } = {
  elevation: {
    stage: 'tectonics',
    array: 'f32',
    units: 'normalized elevation, sea level 0, [-1, 1] (metres: shared/scale elevationToMetres)',
    description:
      'tectonic relief + noise detail at the cell center after hydrology (pits, erosion)',
  },
  elevationBase: {
    stage: 'hydrology',
    array: 'f32',
    units: 'normalized elevation, sea level 0',
    description: 'elevation before hydrology (tectonicElevation + noise detail)',
  },
  plateId: {
    stage: 'tectonics',
    array: 'u8',
    units: 'plate index',
    description: 'tectonic plate the cell belongs to',
    categorical: true,
  },
  crust: {
    stage: 'tectonics',
    array: 'u8',
    units: '0 oceanic, 1 continental',
    description: 'crust type (continental crust stands high, oceanic crust forms the ocean floor)',
    categorical: true,
    categories: CRUST_NAMES,
  },
  boundary: {
    stage: 'tectonics',
    array: 'u8',
    units: '0 none, 1 convergent, 2 divergent, 3 transform',
    description: 'plate boundary type (cells next to another plate)',
    categorical: true,
    categories: BOUNDARY_NAMES,
  },
  boundarySpeed: {
    stage: 'tectonics',
    array: 'f32',
    units: 'cm/yr',
    description: 'relative speed of the two plates at a boundary cell (0 away from boundaries)',
  },
  landform: {
    stage: 'tectonics',
    array: 'u8',
    units: 'landform id (tectonics Landform)',
    description: 'what the boundary builds on this side: mountains, trench, arc, ridge, rift...',
    categorical: true,
    categories: LANDFORM_NAMES,
  },
  tectonicElevation: {
    stage: 'tectonics',
    array: 'f32',
    units: 'normalized elevation, sea level 0',
    description: 'tectonic base elevation: crust, shelves, ocean age and boundary landforms',
  },
  uplift: {
    stage: 'tectonics',
    array: 'f32',
    units: 'normalized elevation',
    description: 'mountain-building uplift (collisions, coastal ranges, island arcs)',
  },
  lakeId: {
    stage: 'hydrology',
    array: 'i32',
    units: 'lake index, -1 = no lake',
    description: 'lake the cell belongs to (numbered in flood order)',
  },
  lakeLevel: {
    stage: 'hydrology',
    array: 'f32',
    units: 'normalized elevation of the water surface, NaN = no lake',
    description: 'flat water level of the cell lake (its outlet spill level)',
  },
  flowTo: {
    stage: 'hydrology',
    array: 'i32',
    units: 'cell index, -1 = ocean (no receiver)',
    description: 'D8 steepest-descent receiver; lake cells route to the lake outlet',
  },
  discharge: {
    stage: 'discharge',
    array: 'f32',
    units: 'km^2 at land-mean precipitation (precipitation-weighted upstream area); 0 on ocean',
    description: 'flow accumulation including the cell itself (computeDischarge)',
    scale: 'log',
  },
  river: {
    stage: 'discharge',
    array: 'u8',
    units: '0/1',
    description: 'land outside lakes with discharge >= CLIMATE_RIVER_MIN_DISCHARGE (0.18 km^2)',
  },
  temperatureSpring: {
    stage: 'climate',
    array: 'f32',
    units: 'C',
    description: 'surface temperature at the centre of northern spring (year fraction 0)',
  },
  temperatureSummer: {
    stage: 'climate',
    array: 'f32',
    units: 'C',
    description: 'surface temperature at the centre of northern summer (year fraction 0.25)',
  },
  temperatureAutumn: {
    stage: 'climate',
    array: 'f32',
    units: 'C',
    description: 'surface temperature at the centre of northern autumn (year fraction 0.5)',
  },
  temperatureWinter: {
    stage: 'climate',
    array: 'f32',
    units: 'C',
    description: 'surface temperature at the centre of northern winter (year fraction 0.75)',
  },
  temperatureMean: {
    stage: 'climate',
    array: 'f32',
    units: 'C',
    description: 'annual mean surface temperature (mean of the four seasons)',
  },
  windEast: {
    stage: 'winds',
    array: 'f32',
    units: 'm/s toward the east',
    description: 'annual-mean surface wind (mean of the four seasons), eastward tangent component',
  },
  windNorth: {
    stage: 'winds',
    array: 'f32',
    units: 'm/s toward the north',
    description: 'annual-mean surface wind (mean of the four seasons), northward tangent component',
  },
  windEastSpring: {
    stage: 'winds',
    array: 'f32',
    units: 'm/s toward the east',
    description:
      'surface wind at the centre of northern spring (year fraction 0): bands + pressure-driven part, eastward component',
  },
  windEastSummer: {
    stage: 'winds',
    array: 'f32',
    units: 'm/s toward the east',
    description:
      'surface wind at the centre of northern summer (year fraction 0.25): bands + pressure-driven part, eastward component',
  },
  windEastAutumn: {
    stage: 'winds',
    array: 'f32',
    units: 'm/s toward the east',
    description:
      'surface wind at the centre of northern autumn (year fraction 0.5): bands + pressure-driven part, eastward component',
  },
  windEastWinter: {
    stage: 'winds',
    array: 'f32',
    units: 'm/s toward the east',
    description:
      'surface wind at the centre of northern winter (year fraction 0.75): bands + pressure-driven part, eastward component',
  },
  windNorthSpring: {
    stage: 'winds',
    array: 'f32',
    units: 'm/s toward the north',
    description:
      'surface wind at the centre of northern spring (year fraction 0): bands + pressure-driven part, northward component',
  },
  windNorthSummer: {
    stage: 'winds',
    array: 'f32',
    units: 'm/s toward the north',
    description:
      'surface wind at the centre of northern summer (year fraction 0.25): bands + pressure-driven part, northward component',
  },
  windNorthAutumn: {
    stage: 'winds',
    array: 'f32',
    units: 'm/s toward the north',
    description:
      'surface wind at the centre of northern autumn (year fraction 0.5): bands + pressure-driven part, northward component',
  },
  windNorthWinter: {
    stage: 'winds',
    array: 'f32',
    units: 'm/s toward the north',
    description:
      'surface wind at the centre of northern winter (year fraction 0.75): bands + pressure-driven part, northward component',
  },
  pressureSummer: {
    stage: 'winds',
    array: 'f32',
    units: 'hPa',
    description:
      'sea-level pressure at the centre of northern summer (year fraction 0.25): zonal mean + land-sea anomaly',
  },
  pressureWinter: {
    stage: 'winds',
    array: 'f32',
    units: 'hPa',
    description:
      'sea-level pressure at the centre of northern winter (year fraction 0.75): zonal mean + land-sea anomaly',
  },
  precipitationSpring: {
    stage: 'climate',
    array: 'f32',
    units: 'mm per season',
    description: 'precipitation during northern spring',
  },
  precipitationSummer: {
    stage: 'climate',
    array: 'f32',
    units: 'mm per season',
    description: 'precipitation during northern summer',
  },
  precipitationAutumn: {
    stage: 'climate',
    array: 'f32',
    units: 'mm per season',
    description: 'precipitation during northern autumn',
  },
  precipitationWinter: {
    stage: 'climate',
    array: 'f32',
    units: 'mm per season',
    description: 'precipitation during northern winter',
  },
  precipitationAnnual: {
    stage: 'climate',
    array: 'f32',
    units: 'mm/year',
    description: 'annual precipitation (sum of the four seasons)',
  },
  biome: {
    stage: 'biomes',
    array: 'u8',
    units: 'Biome id (world/biomes)',
    description: 'Whittaker/Koppen-style biome from annual temperature and precipitation',
  },
  coast: {
    stage: 'coasts',
    array: 'u8',
    units: 'coast id (coasts CoastType), 0 = not a shore cell',
    description: 'coast class of shore cells from slope, wave exposure, temperature, river mouths',
    categorical: true,
    categories: COAST_NAMES,
  },
  coastExposure: {
    stage: 'coasts',
    array: 'f32',
    units: '0..1 (0 = sheltered or not a shore cell)',
    description: 'wave exposure: open fetch along the prevailing wind plus openness to the sea',
  },
  currentEast: {
    stage: 'currents',
    array: 'f32',
    units: 'm/s toward the east',
    description:
      'annual-mean ocean surface current (wind-driven gyres, boundary and equatorial currents), eastward component; 0 on land',
  },
  currentNorth: {
    stage: 'currents',
    array: 'f32',
    units: 'm/s toward the north',
    description: 'annual-mean ocean surface current, northward component; 0 on land',
  },
  sstAnomaly: {
    stage: 'currents',
    array: 'f32',
    units: 'C',
    description:
      'sea-surface temperature anomaly from currents and upwelling vs the latitude; on land what coastal air brings (fades inland)',
  },
  vegetationCover: {
    stage: 'vegetation',
    array: 'f32',
    landOnly: true,
    units: 'fraction of the ground 0..1',
    description:
      'plant cover (trees, shrubs, grass) from the biome palette, climate fertility, slope and altitude',
  },
  treeCover: {
    stage: 'vegetation',
    array: 'f32',
    landOnly: true,
    units: 'fraction of the ground 0..1',
    description: 'tree canopy cover (part of the plant cover; moisture and the tree line)',
  },
  vegetationType: {
    stage: 'vegetation',
    array: 'u8',
    units: 'plant type id (vegetation PlantType), 0 = bare',
    description: 'dominant plant type: the palette species with the largest share of the cover',
    categorical: true,
    categories: PLANT_TYPE_NAMES,
  },
  deposit: {
    stage: 'deposits',
    array: 'u8',
    units: 'deposit id (deposits DepositType), 0 = none',
    description: 'mineral deposit within reach of hand tools at the start of the world',
    label: 'Stone, clay, salt and ores',
    categorical: true,
    categories: DEPOSIT_NAMES,
    landOnly: true,
  },
  depositRichness: {
    stage: 'deposits',
    array: 'u8',
    units: '1..255, 0 = none (tonnes: depositTonnes)',
    description: 'how rich the deposit is, poorest to richest of its kind',
  },
};

/** The four seasonal temperature fields, in `sim/clock` Season order (Spring..Winter). */
export const SEASONAL_TEMPERATURE_FIELDS = [
  'temperatureSpring',
  'temperatureSummer',
  'temperatureAutumn',
  'temperatureWinter',
] as const satisfies readonly PlanetFieldName[];

/** The four seasonal precipitation fields, in `sim/clock` Season order (Spring..Winter). */
export const SEASONAL_PRECIPITATION_FIELDS = [
  'precipitationSpring',
  'precipitationSummer',
  'precipitationAutumn',
  'precipitationWinter',
] as const satisfies readonly PlanetFieldName[];

/** The four seasonal eastward wind fields (M3-15), in `sim/clock` Season order. */
export const SEASONAL_WIND_EAST_FIELDS = [
  'windEastSpring',
  'windEastSummer',
  'windEastAutumn',
  'windEastWinter',
] as const satisfies readonly PlanetFieldName[];

/** The four seasonal northward wind fields (M3-15), in `sim/clock` Season order. */
export const SEASONAL_WIND_NORTH_FIELDS = [
  'windNorthSpring',
  'windNorthSummer',
  'windNorthAutumn',
  'windNorthWinter',
] as const satisfies readonly PlanetFieldName[];

/** Field names in registry order. */
export const PLANET_FIELD_NAMES = Object.keys(PLANET_FIELD_INFO) as readonly PlanetFieldName[];

/** The generated planet: plain data, safe to `postMessage` (use {@link planetTransferables}). */
export interface PlanetData {
  /** {@link PLANET_GEN_VERSION} that produced this data. */
  readonly version: number;
  /** World seed as given to `generatePlanet`. */
  readonly seed: number | string;
  /** Planet-grid cells per face side. */
  readonly gridN: number;
  /** 6 * gridN^2. */
  readonly cellCount: number;
  /**
   * The grid geometry the fields live on (`PlanetGrid.toBuffers()`), so the receiver can rebuild
   * the grid without recomputing it. Derivable from `gridN`: caches and saves may drop it.
   */
  readonly grid: PlanetGridBuffers;
  readonly fields: PlanetFields;
}

/**
 * Every `ArrayBuffer` in `data` (grid geometry and fields), deduplicated, for the transfer list of
 * `postMessage(data, transferables)`. The sender's arrays are detached afterwards.
 */
export function planetTransferables(data: PlanetData): ArrayBuffer[] {
  const views: ArrayBufferView[] = [
    data.grid.centers,
    data.grid.areas,
    data.grid.neighbours,
    data.grid.edgeTau,
  ];
  for (const name of PLANET_FIELD_NAMES) views.push(data.fields[name]);
  const out = new Set<ArrayBuffer>();
  for (const v of views) {
    if (v.buffer instanceof ArrayBuffer) out.add(v.buffer);
  }
  return [...out];
}

/**
 * Deterministic uint32 hash of a field's exact bytes (as 32-bit words, or zero-padded bytes for
 * narrower arrays). For snapshot tests and cache keys.
 */
export function hashPlanetField(field: PlanetFieldArray): number {
  let h = hash32(field.length, field.BYTES_PER_ELEMENT);
  if (field.BYTES_PER_ELEMENT === 4) {
    const words = new Uint32Array(field.buffer, field.byteOffset, field.length);
    for (let i = 0; i < words.length; i++) h = hash32(h, words[i] as number);
  } else {
    for (let i = 0; i < field.length; i++) h = hash32(h, field[i] as number);
  }
  return h;
}
