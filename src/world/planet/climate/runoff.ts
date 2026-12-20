/**
 * Precipitation weights for the final discharge pass (the `discharge` stage): hydrology first
 * routes uniform rain (weight 1 per cell); once the climate exists, discharge is recomputed with
 * `weight = precipitationAnnual / (area-weighted land-mean precipitationAnnual)`, so a cell with
 * land-mean rain still weighs 1 and discharge stays in km^2-equivalent units (comparable with
 * `RIVER_MIN_DISCHARGE`). See docs/ARCHITECTURE.md, "Climate".
 */

import type { PlanetGrid } from '../../planetGrid';

/**
 * River threshold (km^2 at land-mean rain) for the precipitation-weighted discharge. Lower than
 * hydrology's uniform-rain `RIVER_MIN_DISCHARGE` (0.25) because large catchments are drier than
 * the land mean (wet tropics raise it): 0.18 keeps a network of similar size (seed 'deity',
 * n = 128: 1048 river cells / 130 mouths with uniform rain -> 956 / 146), with rivers moved from
 * deserts to wet regions.
 */
export const CLIMATE_RIVER_MIN_DISCHARGE = 0.18;

/** Area-weighted mean of `precipitation` over land cells (`elevation >= 0`); 0 if no land. */
export function landMeanPrecipitation(
  grid: PlanetGrid,
  elevation: ArrayLike<number>,
  precipitation: ArrayLike<number>,
): number {
  let sum = 0;
  let area = 0;
  for (let c = 0; c < grid.cellCount; c++) {
    if ((elevation[c] as number) < 0) continue;
    const a = grid.areas[c] as number;
    sum += (precipitation[c] as number) * a;
    area += a;
  }
  return area > 0 ? sum / area : 0;
}

/** Per-cell rain weights: precipitation / land mean (all 1 if the land mean is 0). */
export function precipitationWeights(
  grid: PlanetGrid,
  elevation: ArrayLike<number>,
  precipitation: ArrayLike<number>,
): Float32Array {
  const mean = landMeanPrecipitation(grid, elevation, precipitation);
  const out = new Float32Array(grid.cellCount);
  for (let c = 0; c < grid.cellCount; c++) {
    out[c] = mean > 0 ? (precipitation[c] as number) / mean : 1;
  }
  return out;
}
