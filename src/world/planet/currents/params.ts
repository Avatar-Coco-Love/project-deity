/**
 * Ocean-current constants (M3-03). See docs/ARCHITECTURE.md, "Ocean currents". The currents are
 * solved on a coarse latitude-longitude grid (independent of the planet grid's `n`), in Earth
 * units: one game metre stands for one km of climate distance (see "Climate", scale
 * conventions), so the physics uses the Earth radius `EARTH_RADIUS_M` and SI units. Changing any
 * default changes generation output: bump `PLANET_GEN_VERSION`.
 */

/** Earth radius in metres: the climate-distance radius (`PLANET_RADIUS_M` game metres x 1000). */
export const EARTH_RADIUS_M = 6.371e6;

/** Earth's rotation rate (rad/s). */
export const EARTH_OMEGA = 7.2921e-5;

/** Tuning of {@link computeCurrents} / {@link solveOceanCurrents}. */
export interface CurrentsParams {
  /** Longitude columns of the coarse ocean grid (periodic). */
  readonly lonCells: number;
  /** Latitude rows of the coarse ocean grid, covering `-maxLatDeg..maxLatDeg`. */
  readonly latCells: number;
  /** Rows end here (degrees); beyond is a wall (polar seas have no currents, sea ice). */
  readonly maxLatDeg: number;
  /** A coarse cell is ocean when at least this share of the planet cells in it are ocean. */
  readonly oceanShare: number;
  // --- Wind-driven circulation (Stommel model) ---
  /** Air density (kg/m^3) times the drag coefficient: stress = this x |U| U (N/m^2). */
  readonly airDrag: number;
  /** Sea-water density (kg/m^3). */
  readonly waterDensity: number;
  /** Depth (m) of the wind-driven surface layer: smaller = faster surface currents. */
  readonly layerDepthM: number;
  /** Linear (bottom) friction rate r (1/s): the western boundary layer is r / beta wide. */
  readonly friction: number;
  /**
   * Damping of the streamfunction as a multiple of 2 Omega per radian of longitude: bounds the
   * flow of zonal channels without meridional coasts (a circumpolar current), small in basins.
   */
  readonly channelDamping: number;
  /**
   * Sweeps of the streamfunction solve (column line relaxation with a row-aggregated correction)
   * and its over-relaxation factor (1 = plain line Gauss-Seidel; > ~1.5 diverges).
   */
  readonly solveSweeps: number;
  readonly overRelaxation: number;
  /** Direct wind drift along the equator: current = this x wind (both m/s) at the equator. */
  readonly equatorialDrift: number;
  /** Width (gaussian sigma, degrees) of the equatorial wind drift. */
  readonly equatorialDriftWidthDeg: number;
  /** Surface currents are capped at this speed (m/s). */
  readonly maxSpeed: number;
  // --- Sea-surface temperature ---
  /**
   * Relaxation time (days) of the SST toward its latitude's temperature: currents carry their
   * water's temperature about `speed x time` before the air-sea exchange erases it.
   */
  readonly relaxDays: number;
  /** Cooling (C) of fully upwelling coastal water (cold water from below). */
  readonly upwellingCoolC: number;
  /**
   * Offshore Ekman stress (N/m^2) at which coastal upwelling is full (equatorward winds along a
   * coast with the sea to their left in the north, right in the south).
   */
  readonly upwellingStress: number;
  /** Upwelling fades in between these latitudes (degrees; no Ekman transport at the equator). */
  readonly upwellingMinLatDeg: number;
  readonly upwellingFullLatDeg: number;
  /**
   * ... and fades out between these (degrees): with zonal-mean winds the poleward component of
   * the westerlies would otherwise upwell on mid-latitude east coasts; real coastal upwelling is
   * a subtropical-high (eastern boundary) feature.
   */
  readonly upwellingFadeStartDeg: number;
  readonly upwellingFadeEndDeg: number;
  /** Gauss-Seidel sweeps of the SST solve. */
  readonly sstSweeps: number;
  /**
   * Coastal air over land: the SST anomaly spreads inland this many coarse cells, keeping this
   * share per cell (it is then weighted by `1 - continentality` in the climate).
   */
  readonly landReachCells: number;
  readonly landKeep: number;
}

export const DEFAULT_CURRENTS_PARAMS: CurrentsParams = Object.freeze({
  lonCells: 128,
  latCells: 64,
  maxLatDeg: 80,
  oceanShare: 0.5,
  airDrag: 1.2 * 1.3e-3,
  waterDensity: 1025,
  layerDepthM: 20,
  friction: 1e-5,
  channelDamping: 0.3,
  solveSweeps: 40,
  overRelaxation: 1.3,
  equatorialDrift: 0.035,
  equatorialDriftWidthDeg: 6,
  maxSpeed: 1.5,
  relaxDays: 90,
  upwellingCoolC: 6,
  upwellingStress: 0.04,
  upwellingMinLatDeg: 4,
  upwellingFullLatDeg: 12,
  upwellingFadeStartDeg: 32,
  upwellingFadeEndDeg: 42,
  sstSweeps: 40,
  landReachCells: 3,
  landKeep: 0.6,
});
