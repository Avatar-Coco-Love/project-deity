/**
 * Biomes from climate (Whittaker / Koppen style): annual mean temperature, warmest-season
 * temperature and annual precipitation, plus elevation bands for water, beaches and high
 * mountains. Uses the `Biome` ids of `world/biomes.ts`. See docs/ARCHITECTURE.md, "Climate".
 */

import { BEACH_ELEVATION, Biome, DEEP_OCEAN_ELEVATION, MOUNTAIN_ELEVATION } from '../../biomes';
import { NO_NEIGHBOUR, type PlanetGrid } from '../../planetGrid';

/** Ocean freezes over (sea ice) below this annual mean temperature (C). */
export const SEA_ICE_MEAN_C = -10;
/** Land with a warmest season below this (C) is ice cap (Snow). */
export const ICE_CAP_WARMEST_C = 0;
/** Land with a warmest season below this (C) is treeless (Tundra; Koppen ET). */
export const TREELINE_WARMEST_C = 8;
/** Beaches: low coastal land with an annual mean above this (C). */
export const BEACH_MIN_MEAN_C = 10;
/** Annual mean (C) above which the climate is tropical (Savanna / Rainforest). */
export const TROPICAL_MEAN_C = 20;
/** Annual mean (C) below which humid land is boreal (Taiga). */
export const BOREAL_MEAN_C = 3;
/** Tropical land wetter than this (mm/year) is Rainforest. */
export const RAINFOREST_MM = 1600;

/** Temperate humid land is Forest above this multiple of the aridity threshold, else Grassland. */
export const FOREST_ARIDITY_FACTOR = 1.3;

/**
 * Koppen aridity threshold (mm/year) for an annual mean temperature (C): `20 T + 140`, at least
 * 100. Below half of it is desert, below it semi-arid (steppe / savanna).
 */
export function aridityThreshold(meanC: number): number {
  return Math.max(100, 20 * meanC + 140);
}

/**
 * Classifies a cell. `elevation` is normalized (< 0 ocean), temperatures in C, precipitation in
 * mm/year, `coastal` = the cell is land next to the ocean.
 */
export function classifyClimateBiome(
  elevation: number,
  meanC: number,
  warmestC: number,
  precipMm: number,
  coastal: boolean,
): Biome {
  if (elevation < 0) {
    if (meanC < SEA_ICE_MEAN_C) return Biome.SeaIce;
    return elevation < DEEP_OCEAN_ELEVATION ? Biome.DeepOcean : Biome.Ocean;
  }
  if (warmestC < ICE_CAP_WARMEST_C) return Biome.Snow;
  if (elevation > MOUNTAIN_ELEVATION) return Biome.Mountain;
  if (warmestC < TREELINE_WARMEST_C) return Biome.Tundra;
  if (coastal && elevation < BEACH_ELEVATION && meanC > BEACH_MIN_MEAN_C) return Biome.Beach;
  const dry = aridityThreshold(meanC);
  if (precipMm < 0.5 * dry) return Biome.Desert;
  if (meanC >= TROPICAL_MEAN_C) {
    if (precipMm < RAINFOREST_MM) return Biome.Savanna;
    return Biome.Rainforest;
  }
  if (precipMm < dry) return Biome.Grassland;
  if (meanC < BOREAL_MEAN_C) return Biome.Taiga;
  return precipMm < FOREST_ARIDITY_FACTOR * dry ? Biome.Grassland : Biome.Forest;
}

/** Biome per cell from the climate fields. */
export function computeBiomes(
  grid: PlanetGrid,
  elevation: Float32Array,
  temperatureMean: Float32Array,
  temperatureSeasons: readonly Float32Array[],
  precipitationAnnual: Float32Array,
): Uint8Array {
  const { cellCount, neighbours } = grid;
  const out = new Uint8Array(cellCount);
  for (let c = 0; c < cellCount; c++) {
    const e = elevation[c] as number;
    let warmest = -Infinity;
    for (const t of temperatureSeasons) warmest = Math.max(warmest, t[c] as number);
    let coastal = false;
    if (e >= 0) {
      for (let k = 0; k < 8 && !coastal; k++) {
        const m = neighbours[c * 8 + k] as number;
        if (m !== NO_NEIGHBOUR && (elevation[m] as number) < 0) coastal = true;
      }
    }
    out[c] = classifyClimateBiome(
      e,
      temperatureMean[c] as number,
      warmest,
      precipitationAnnual[c] as number,
      coastal,
    );
  }
  return out;
}
