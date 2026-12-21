/**
 * Tunable constants of the planet climate model (`computeClimate`). All values are documented in
 * docs/ARCHITECTURE.md, "Climate". Changing any default changes generation output: bump
 * `PLANET_GEN_VERSION`.
 *
 * Scale conventions (the planet is a 1:1000 Earth with stylized, exaggerated relief):
 * - Horizontal: one game metre stands for one kilometre of Earth climate distance, so the length
 *   constants below are given in "km" = game metres (`PLANET_RADIUS_M` 6371 m <-> 6371 km).
 * - Vertical: climate altitude = metres above sea level * `altitudeScale`. With the default 25,
 *   normalized elevation 1 (254.8 m) is 6.37 km of climate altitude, so the 6.5 C/km lapse rate
 *   cools the highest peaks by ~41 C. Applying 6.5 C/km to the raw 255 m would cool peaks by
 *   only 1.7 C and mountains would be climatically invisible.
 */

export interface ClimateParams {
  // --- Temperature ---
  /** Lapse rate in C per km of climate altitude. */
  readonly lapseRate: number;
  /** Climate altitude per metre of terrain height (see file header). */
  readonly altitudeScale: number;
  /** Seasonal temperature response, C per W/m^2 of insolation anomaly, over open ocean. */
  readonly seasonalGainOcean: number;
  /** Seasonal temperature response, C per W/m^2, deep inland (continentality 1). */
  readonly seasonalGainLand: number;
  /** Thermal lag behind the insolation, in year fractions, over the ocean. */
  readonly lagOcean: number;
  /** Thermal lag behind the insolation, in year fractions, deep inland. */
  readonly lagLand: number;
  /** Continentality: e-folding distance (km) of the isotropic coastal influence. */
  readonly coastInfluenceKm: number;
  /** Continentality: e-folding distance (km) of maritime air carried downwind over land. */
  readonly maritimeReachKm: number;

  // --- Wind ---
  /** Thermal-equator (wind band / ITCZ) shift as a fraction of the lagged solar declination. */
  readonly bandShift: number;
  /** Lag (year fraction) of the band shift behind the declination. */
  readonly bandShiftLag: number;

  // --- Moisture and precipitation ---
  /** Relative humidity of air in equilibrium with the ocean surface. */
  readonly oceanHumidity: number;
  /** e-folding distance (km) for air over the ocean to reach that humidity. */
  readonly evaporationKm: number;
  /** Clausius-Clapeyron factor: saturation moisture ~ exp(ccRate * (T - 25)). */
  readonly ccRate: number;
  /** Background rain-out length (km) everywhere. */
  readonly backgroundRainKm: number;
  /** Rain-out length (km) at the centre of the ITCZ (convergence near the thermal equator). */
  readonly itczRainKm: number;
  /** ITCZ half-width (gaussian sigma) in degrees of latitude. */
  readonly itczWidthDeg: number;
  /** Rain-out length (km) at the centre of the mid-latitude storm track. */
  readonly stormRainKm: number;
  /** Storm-track centre latitude (degrees, relative to the thermal equator). */
  readonly stormLatDeg: number;
  /** Storm-track width (gaussian sigma, degrees). */
  readonly stormWidthDeg: number;
  /** Fraction of rain-out removed at the centre of the subtropical high. */
  readonly subtropicalSuppression: number;
  /** Subtropical high centre latitude (degrees, relative to the thermal equator). */
  readonly subtropicalLatDeg: number;
  /** Subtropical high width (gaussian sigma, degrees). */
  readonly subtropicalWidthDeg: number;
  /** Orographic rain-out per km of climate altitude climbed along the wind. */
  readonly orographicPerKm: number;
  /** Lee-side drying: rain-out multiplied by exp(-leePerKm * km descended). */
  readonly leePerKm: number;
  /** Fraction of rain over land that re-evaporates into the air (moisture recycling). */
  readonly recycling: number;
  /** Converts moisture * rain-out rate (per 1000 km) to mm per season. */
  readonly precipScale: number;
  /** Neighbour-averaging passes applied to the seasonal precipitation (eddy mixing). */
  readonly smoothingPasses: number;
  // --- Ocean-current coupling (M3-03) ---
  /**
   * Rain-out factor per C of the current-driven air temperature anomaly: the rate is multiplied
   * by `exp(seaAnomalyRainPerC x anomaly)`, clamped to [`seaAnomalyMinRain`,
   * `seaAnomalyMaxRain`]. Cold water stabilizes the air above it (fog and stratus, little rain:
   * coastal deserts), warm water feeds convection.
   */
  readonly seaAnomalyRainPerC: number;
  readonly seaAnomalyMinRain: number;
  readonly seaAnomalyMaxRain: number;
  // --- Pressure-driven winds (M3-15) ---
  /**
   * Rain-out factor from the season's sea-level pressure anomaly and the poleward part of the
   * pressure-driven wind: the rate is multiplied by
   * `exp(-pressureRainPerHpa x anomaly + polewardRainPerMs x poleward)`, clamped to
   * [`pressureMinRain`, `pressureMaxRain`]. Lows (summer continents, monsoon troughs) converge and
   * lift the air, highs (winter continents, the subtropical highs) subside; poleward flow on the
   * western flank of a subtropical high rises (humid east coasts), equatorward flow on its
   * eastern flank sinks (dry west coasts; the vorticity balance `beta v = f dw/dz`).
   */
  readonly pressureRainPerHpa: number;
  readonly polewardRainPerMs: number;
  /**
   * The poleward term grows with `sin(latitude)` up to this latitude (degrees; full beyond): the
   * vorticity balance needs the Coriolis parameter, and the term must not jump at the equator.
   */
  readonly polewardFullLatDeg: number;
  readonly pressureMinRain: number;
  readonly pressureMaxRain: number;
}

export const DEFAULT_CLIMATE_PARAMS: ClimateParams = Object.freeze({
  lapseRate: 6.5,
  altitudeScale: 10,
  seasonalGainOcean: 0.02,
  seasonalGainLand: 0.13,
  lagOcean: 0.125,
  lagLand: 0.07,
  coastInfluenceKm: 150,
  maritimeReachKm: 1500,

  bandShift: 0.25,
  bandShiftLag: 1 / 12,

  oceanHumidity: 0.8,
  evaporationKm: 300,
  ccRate: 0.065,
  backgroundRainKm: 2500,
  itczRainKm: 500,
  itczWidthDeg: 7,
  stormRainKm: 600,
  stormLatDeg: 50,
  stormWidthDeg: 10,
  subtropicalSuppression: 0.9,
  subtropicalLatDeg: 25,
  subtropicalWidthDeg: 8,
  orographicPerKm: 0.3,
  leePerKm: 2,
  recycling: 0.6,
  precipScale: 500,
  smoothingPasses: 1,
  seaAnomalyRainPerC: 0.12,
  seaAnomalyMinRain: 0.35,
  seaAnomalyMaxRain: 1.4,
  pressureRainPerHpa: 0.06,
  polewardRainPerMs: 0.15,
  polewardFullLatDeg: 20,
  pressureMinRain: 0.4,
  pressureMaxRain: 2.5,
});
