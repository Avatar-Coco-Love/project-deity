/**
 * `computeClimate(grid, elevation)`: the whole climate model on a planet grid, independent of the
 * generation pipeline (tests run it on synthetic elevation). Order: seasonal winds (the M3-15
 * pressure-driven winds if given, else the M2-06 bands) -> continentality per season (distance to
 * ocean + maritime air downwind) -> seasonal temperatures (plus the M3-03 ocean current anomaly,
 * if given) -> per-season moisture transport and precipitation. Typed arrays throughout, no
 * per-cell allocation.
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
  type UpwindStencil,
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
  /**
   * Continentality in [0, 1] (0 ocean / maritime coast, 1 deep interior): the mean of the four
   * seasons' (M3-15; the annual-mean wind's until then). Not stored.
   */
  readonly continentality: Float32Array;
  /** Continentality of each season's wind (M3-15; used for that season's temperature). */
  readonly seasonContinentality: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  /**
   * Air temperature anomaly (C) from the ocean currents, `(1 - continentality) x sstAnomaly`
   * (all zero without `sstAnomaly`), with the annual continentality. Not stored.
   */
  readonly currentAnomaly: Float32Array;
}

/**
 * Seasonal surface winds for {@link computeClimate} (M3-15, the `winds` stage): per season
 * (`Season` order) the wind toward east / north (m/s) and the sea-level pressure anomaly (hPa,
 * zonal mean 0) of every cell.
 */
export interface ClimateWinds {
  readonly east: readonly Float32Array[];
  readonly north: readonly Float32Array[];
  readonly pressureAnomaly: readonly Float32Array[];
  /** The pressure-driven part of `north` (m/s): its poleward sign sets the rain factor. */
  readonly anomalyNorth: readonly Float32Array[];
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
  winds: ClimateWinds | null = null,
): ClimateResult {
  const n = grid.cellCount;
  if (elevation.length !== n) throw new Error('elevation length does not match the grid');
  if (sstAnomaly && sstAnomaly.length !== n) {
    throw new Error('sstAnomaly length does not match the grid');
  }
  if (winds) {
    for (const a of [
      ...winds.east,
      ...winds.north,
      ...winds.pressureAnomaly,
      ...winds.anomalyNorth,
    ]) {
      if (a.length !== n) throw new Error('winds length does not match the grid');
    }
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

  // Seasonal winds (the pressure-driven ones, else the bands) and their annual mean.
  const shifts = [0, 1, 2, 3].map((s) => seasonBandShift(s, params));
  let seasonEast: readonly Float32Array[];
  let seasonNorth: readonly Float32Array[];
  if (winds) {
    seasonEast = winds.east;
    seasonNorth = winds.north;
  } else {
    const be = quad(n);
    const bn = quad(n);
    for (let s = 0; s < SEASON_COUNT; s++) {
      computeWind(lat, shifts[s] as number, be[s] as Float32Array, bn[s] as Float32Array);
    }
    seasonEast = be;
    seasonNorth = bn;
  }
  const windEast = new Float32Array(n);
  const windNorth = new Float32Array(n);
  for (let s = 0; s < SEASON_COUNT; s++) {
    const e = seasonEast[s] as Float32Array;
    const no = seasonNorth[s] as Float32Array;
    for (let c = 0; c < n; c++) {
      windEast[c] = (windEast[c] as number) + (e[c] as number) / SEASON_COUNT;
      windNorth[c] = (windNorth[c] as number) + (no[c] as number) / SEASON_COUNT;
    }
  }
  report(0.1);

  // Continentality of each season's wind (M3-15); the annual one is their mean.
  const geometry = createUpwindGeometry(grid);
  const stencils = [0, 1, 2, 3].map(() => createUpwindStencil(n));
  const transport = createTransportScratch(n);
  // Beyond ~8 e-folding lengths the coastal term is < 4e-4: no need to search further.
  const dist = distanceToOcean(grid, isOcean, PLANET_RADIUS_M, 8 * params.coastInfluenceKm);
  const seasonContinentality = quad(n);
  const continentality = new Float32Array(n);
  for (let s = 0; s < SEASON_COUNT; s++) {
    const st = stencils[s] as UpwindStencil;
    upwindStencil(
      geometry,
      seasonEast[s] as Float32Array,
      seasonNorth[s] as Float32Array,
      PLANET_RADIUS_M,
      st,
    );
    const k = computeContinentality(isOcean, dist, st, params, transport);
    seasonContinentality[s] = k;
    for (let c = 0; c < n; c++) {
      continentality[c] = (continentality[c] as number) + (k[c] as number) / SEASON_COUNT;
    }
  }
  report(0.3);

  // Ocean-current anomaly of the air (M3-03), per season, and the rain-out factors: air
  // stability over cold / warm water and (M3-15) the pressure anomaly and poleward flow.
  const polewardSin = Math.sin((params.polewardFullLatDeg * Math.PI) / 180);
  const currentAnomaly = new Float32Array(n);
  const seasonAnomaly = quad(n);
  const rainFactors = quad(n);
  for (let s = 0; s < SEASON_COUNT; s++) {
    const k = seasonContinentality[s] as Float32Array;
    const anomaly = seasonAnomaly[s] as Float32Array;
    const rf = rainFactors[s] as Float32Array;
    const pa = winds ? (winds.pressureAnomaly[s] as Float32Array) : null;
    const an = winds ? (winds.anomalyNorth[s] as Float32Array) : null;
    for (let c = 0; c < n; c++) {
      let f = 1;
      if (sstAnomaly) {
        const a = (1 - (k[c] as number)) * (sstAnomaly[c] as number);
        anomaly[c] = a;
        const g = Math.exp(params.seaAnomalyRainPerC * a);
        f =
          g < params.seaAnomalyMinRain
            ? params.seaAnomalyMinRain
            : g > params.seaAnomalyMaxRain
              ? params.seaAnomalyMaxRain
              : g;
      }
      if (pa && an) {
        // Poleward = northward in the north; faded in from the equator like the Coriolis
        // parameter (the vorticity balance needs f), so the factor is continuous there.
        const sl = Math.sin(lat[c] as number) / polewardSin;
        const poleward = (sl > 1 ? 1 : sl < -1 ? -1 : sl) * (an[c] as number);
        const g = Math.exp(
          -params.pressureRainPerHpa * (pa[c] as number) + params.polewardRainPerMs * poleward,
        );
        f *=
          g < params.pressureMinRain
            ? params.pressureMinRain
            : g > params.pressureMaxRain
              ? params.pressureMaxRain
              : g;
      }
      rf[c] = f;
    }
  }
  if (sstAnomaly) {
    for (let c = 0; c < n; c++) {
      currentAnomaly[c] = (1 - (continentality[c] as number)) * (sstAnomaly[c] as number);
    }
  }
  const useRain = sstAnomaly !== null || winds !== null;

  // Temperatures (each season with its own continentality).
  const temperature = quad(n);
  const temperatureMean = new Float32Array(n);
  computeTemperatures(
    lat,
    elevation,
    seasonContinentality,
    params,
    temperature,
    temperatureMean,
    sstAnomaly ? seasonAnomaly : null,
  );
  report(0.45);

  // Precipitation per season.
  const precipitation = quad(n);
  const precipitationAnnual = new Float32Array(n);
  const scratch = createPrecipScratch(n, transport);
  const smoothScratch = new Float32Array(n);
  for (let s = 0; s < SEASON_COUNT; s++) {
    const p = precipitation[s] as Float32Array;
    computeSeasonPrecipitation(
      {
        lat,
        isOcean,
        altitudeKm,
        temperature: temperature[s] as Float32Array,
        stencil: stencils[s] as UpwindStencil,
        shiftRad: shifts[s] as number,
        rainFactor: useRain ? (rainFactors[s] as Float32Array) : null,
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
    seasonContinentality,
    currentAnomaly,
  };
}
