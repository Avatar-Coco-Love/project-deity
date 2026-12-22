/**
 * Pressure-driven wind constants (M3-15). See docs/ARCHITECTURE.md, "Winds". The pressure field
 * and its winds are solved on a coarse latitude-longitude grid (the ocean currents' grid, so the
 * currents read the winds without resampling), in Earth units (one game metre = one km of climate
 * distance). Changing any default changes generation output: bump `PLANET_GEN_VERSION`.
 */

/** Tuning of {@link computeWinds} / {@link solvePressureWinds}. */
export interface WindsParams {
  /** Coarse grid: longitude columns (periodic), latitude rows over `-maxLatDeg..maxLatDeg`. */
  readonly lonCells: number;
  readonly latCells: number;
  readonly maxLatDeg: number;
  /**
   * Gaussian smoothing radius (sigma, km) of the land fraction: the continental scale over which
   * land heats and cools the air above it (small islands and coastal wiggles do not make highs).
   */
  readonly continentalScaleKm: number;
  /**
   * Thermal pressure: hPa per C of the season's land-minus-ocean temperature anomaly (deep
   * interior vs open ocean, from the climate's seasonal gains and lags), times the smoothed land
   * fraction. Hot summer continents make lows, cold winter continents highs.
   */
  readonly thermalHpaPerC: number;
  /**
   * Year-round subtropical highs over the oceans: hPa over open ocean (relative to land) at
   * `subtropicalHighLatDeg` from the thermal equator, gaussian width `subtropicalHighWidthDeg`.
   */
  readonly subtropicalHighHpa: number;
  readonly subtropicalHighLatDeg: number;
  readonly subtropicalHighWidthDeg: number;
  /** Air density (kg/m^3) of the surface layer. */
  readonly airDensity: number;
  /**
   * Surface friction rate (1/s) over ocean and over land (by the smoothed land fraction): turns the
   * geostrophic wind toward low pressure (by `atan(r / f)`, ~20 degrees over mid-latitude oceans)
   * and makes the flow run down the pressure gradient near the equator (no Coriolis there).
   */
  readonly frictionOcean: number;
  readonly frictionLand: number;
  /** The pressure-driven part of the wind is capped at this speed (m/s). */
  readonly maxAnomalyWindMs: number;
  /**
   * The pressure-driven part fades out between these latitudes (degrees; the coarse grid ends at
   * `maxLatDeg` and the polar easterlies stay zonal).
   */
  readonly fadeStartDeg: number;
  readonly fadeEndDeg: number;
}

export const DEFAULT_WINDS_PARAMS: WindsParams = Object.freeze({
  lonCells: 128,
  latCells: 64,
  maxLatDeg: 80,
  continentalScaleKm: 900,
  thermalHpaPerC: 1.0,
  subtropicalHighHpa: 6,
  subtropicalHighLatDeg: 30,
  subtropicalHighWidthDeg: 10,
  airDensity: 1.2,
  frictionOcean: 4e-5,
  frictionLand: 8e-5,
  maxAnomalyWindMs: 8,
  fadeStartDeg: 66,
  fadeEndDeg: 78,
});
