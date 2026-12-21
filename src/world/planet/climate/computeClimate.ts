/**
 * `computeClimate(grid, elevation)`: the whole climate model on a planet grid, independent of the
 * generation pipeline (tests run it on synthetic elevation). Order: wind bands -> continentality
 * (distance to ocean + maritime air downwind) -> seasonal temperatures (plus the M3-03 ocean
 * current anomaly, if given) -> per-season moisture transport and precipitation. Typed arrays throughout, no per-cell allocation.
 * See docs/ARCHITECTURE.md, "Climate".
 */

import { PLANET_RADIUS_M } from '../../../shared/scale';
import type { PlanetGrid } from '../../planetGrid';
import { computeContinentality, distanceToOcean } from './continentality';
import { DEFAULT_CLIMATE_PARAMS, type ClimateParams } from './params';
import { computeSeasonPrecipitation, createPrecipScratch, smoothField } from './precipitation';
import { SEASON_COUNT, climateAltitudeKm, computeTemperatures } from './temperature';
import {
  createTransportScratch,
  createUpwindGeometry,
  createUpwindStencil,
  upwindStencil,
} from './transport';
import { computeWind, seasonBandShift } from './wind';

/** Output of {@link computeClimate}; every array has one value per grid cell. */
export interface ClimateResult {
  /** Temperature (C) at the 4 season centres (Spring, Summer, Autumn, Winter; northern naming). */
  readonly temperature: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  /** Annual mean temperature (C): the mean of the 4 seasons. */
  readonly temperatureMean: Float32Array;
  /** Annual-mean prevailing wind (mean of the 4 seasons), m/s toward the east / north. */
  readonly windEast: Float32Array;
  readonly windNorth: Float32Array;
  /** Precipitation (mm per season) for the 4 seasons. */
  readonly precipitation: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  /** Annual precipitation (mm/year): the sum of the 4 seasons. */
  readonly precipitationAnnual: Float32Array;
  /** Continentality in [0, 1] (0 ocean / maritime coast, 1 deep interior). Not stored. */
  readonly continentality: Float32Array;
  /**
   * Air temperature anomaly (C) from the ocean currents, `(1 - continentality) x sstAnomaly`
   * (all zero without `sstAnomaly`). Not stored.
   */
  readonly currentAnomaly: Float32Array;
}

function quad(n: number): [Float32Array, Float32Array, Float32Array, Float32Array] {
  return [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
}

/**
 * Computes the climate of `grid` with normalized `elevation` (< 0 = ocean). `report(fraction)`
 * is called as work proceeds. Pure and deterministic (no randomness at all).
 *
 * `sstAnomaly` (M3-03, optional; the `currents` stage's field, C per cell: the sea-surface
 * temperature anomaly over the ocean and its coastal spread over land) couples the ocean
 * currents in: the air anomaly `(1 - continentality) x sstAnomaly` is added to every season's
 * temperature (warm and cold coasts; colder water also evaporates less) and scales the rain-out
 * rate by `exp(seaAnomalyRainPerC x anomaly)` (clamped): stable air over cold currents.
 */
export function computeClimate(
  grid: PlanetGrid,
  elevation: Float32Array,
  params: ClimateParams = DEFAULT_CLIMATE_PARAMS,
  report: (fraction: number) => void = () => {},
  sstAnomaly: Float32Array | null = null,
): ClimateResult {
  const n = grid.cellCount;
  if (elevation.length !== n) throw new Error('elevation length does not match the grid');
  if (sstAnomaly && sstAnomaly.length !== n) {
    throw new Error('sstAnomaly length does not match the grid');
  }
  const { centers } = grid;
  const lat = new Float64Array(n);
  const isOcean = new Uint8Array(n);
  const altitudeKm = new Float64Array(n);
  for (let c = 0; c < n; c++) {
    lat[c] = Math.asin(Math.max(-1, Math.min(1, centers[3 * c + 1] as number)));
    const e = elevation[c] as number;
    isOcean[c] = e < 0 ? 1 : 0;
    altitudeKm[c] = climateAltitudeKm(e, params);
  }

  // Seasonal winds and their annual mean.
  const shifts = [0, 1, 2, 3].map((s) => seasonBandShift(s, params));
  const seasonEast = quad(n);
  const seasonNorth = quad(n);
  const windEast = new Float32Array(n);
  const windNorth = new Float32Array(n);
  for (let s = 0; s < SEASON_COUNT; s++) {
    computeWind(
      lat,
      shifts[s] as number,
      seasonEast[s] as Float32Array,
      seasonNorth[s] as Float32Array,
    );
  }
  for (let s = 0; s < SEASON_COUNT; s++) {
    const e = seasonEast[s] as Float32Array;
    const no = seasonNorth[s] as Float32Array;
    for (let c = 0; c < n; c++) {
      windEast[c] = (windEast[c] as number) + (e[c] as number) / SEASON_COUNT;
      windNorth[c] = (windNorth[c] as number) + (no[c] as number) / SEASON_COUNT;
    }
  }
  report(0.1);

  // Continentality from the annual wind.
  const geometry = createUpwindGeometry(grid);
  const stencil = createUpwindStencil(n);
  const transport = createTransportScratch(n);
  upwindStencil(geometry, windEast, windNorth, PLANET_RADIUS_M, stencil);
  // Beyond ~8 e-folding lengths the coastal term is < 4e-4: no need to search further.
  const dist = distanceToOcean(grid, isOcean, PLANET_RADIUS_M, 8 * params.coastInfluenceKm);
  const continentality = computeContinentality(isOcean, dist, stencil, params, transport);
  report(0.3);

  // Ocean-current anomaly of the air (M3-03) and its rain-out factor.
  const currentAnomaly = new Float32Array(n);
  let rainFactor: Float32Array | null = null;
  if (sstAnomaly) {
    rainFactor = new Float32Array(n);
    for (let c = 0; c < n; c++) {
      const a = (1 - (continentality[c] as number)) * (sstAnomaly[c] as number);
      currentAnomaly[c] = a;
      const f = Math.exp(params.seaAnomalyRainPerC * a);
      rainFactor[c] =
        f < params.seaAnomalyMinRain
          ? params.seaAnomalyMinRain
          : f > params.seaAnomalyMaxRain
            ? params.seaAnomalyMaxRain
            : f;
    }
  }

  // Temperatures.
  const temperature = quad(n);
  const temperatureMean = new Float32Array(n);
  computeTemperatures(
    lat,
    elevation,
    continentality,
    params,
    temperature,
    temperatureMean,
    sstAnomaly ? currentAnomaly : null,
  );
  report(0.45);

  // Precipitation per season.
  const precipitation = quad(n);
  const precipitationAnnual = new Float32Array(n);
  const scratch = createPrecipScratch(n, transport);
  const smoothScratch = new Float32Array(n);
  for (let s = 0; s < SEASON_COUNT; s++) {
    upwindStencil(
      geometry,
      seasonEast[s] as Float32Array,
      seasonNorth[s] as Float32Array,
      PLANET_RADIUS_M,
      stencil,
    );
    const p = precipitation[s] as Float32Array;
    computeSeasonPrecipitation(
      {
        lat,
        isOcean,
        altitudeKm,
        temperature: temperature[s] as Float32Array,
        stencil,
        shiftRad: shifts[s] as number,
        rainFactor,
      },
      params,
      scratch,
      p,
    );
    smoothField(grid, p, params.smoothingPasses, smoothScratch);
    for (let c = 0; c < n; c++) {
      precipitationAnnual[c] = (precipitationAnnual[c] as number) + (p[c] as number);
    }
    report(0.45 + 0.55 * ((s + 1) / SEASON_COUNT));
  }

  return {
    temperature,
    temperatureMean,
    windEast,
    windNorth,
    precipitation,
    precipitationAnnual,
    continentality,
    currentAnomaly,
  };
}
