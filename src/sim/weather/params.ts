/**
 * Weather model constants (M2-10). All times are in sim seconds (1 sim second = 10 ticks at any
 * time speed). See docs/ARCHITECTURE.md, "Weather".
 */

import { SIM_TICKS_PER_SECOND } from '../../shared/constants';
import { PLANET_RADIUS_M } from '../../shared/scale';
import { DAY_LENGTH_S } from '../clock';

/** Default weather grid: 6 x 32 x 32 = 6,144 cells (~2.8 degrees, ~310 climate km per cell). */
const DEFAULT_WEATHER_GRID_N = 32;

/**
 * Time compression of the weather: one game day stands for one Earth day (86,400 s), so a wind of
 * `v` m/s moves `v * 86400 / DAY_LENGTH_S` climate metres per sim second. Horizontal lengths are
 * climate km = game metres (see "Climate", scale conventions), i.e. the planet radius is
 * {@link PLANET_RADIUS_M} climate km.
 */
const EARTH_SECONDS_PER_SIM_SECOND = 86_400 / DAY_LENGTH_S;

/** Angular displacement (radians) per sim second of a 1 m/s wind. */
export const RAD_PER_SIM_SECOND_PER_MPS = EARTH_SECONDS_PER_SIM_SECOND / (PLANET_RADIUS_M * 1000);

/** Days of the climate year: climate seasonal totals are per quarter of it. */
export const CLIMATE_DAYS_PER_YEAR = 365.25;

export interface WeatherParams {
  /** Weather grid cells per face side (the planet grid's n must be a multiple of it). */
  readonly gridN: number;
  /** Ticks per weather step (10 = one step per sim second). */
  readonly stepTicks: number;
  /**
   * Steering flow = this x the surface wind: weather systems are carried by the winds aloft
   * (~2x the surface wind in mid-latitudes, so a front crosses ~10-15 degrees a day).
   */
  readonly steeringFactor: number;
  /** Relaxation time (s) of the weather anomaly toward its forcing (system lifetime scale). */
  readonly anomalyTau: number;
  /** Relaxation time (s) of the air-temperature anomaly toward its forcing. */
  readonly temperatureTau: number;
  /** Period (s) of the forcing key frames; forcing is linear in time between them. */
  readonly forcingPeriod: number;
  /** Lifetime (s) of one background-noise pattern (two overlap, cross-faded). */
  readonly noiseEpoch: number;
  /** Spatial frequency of the background noise on the unit sphere (features ~1/f rad). */
  readonly noiseFrequency: number;
  /** Background noise weight in the anomaly forcing (std ~1 after normalisation). */
  readonly noiseAmplitude: number;
  /** Standard deviation (C) of the air-temperature anomaly forcing over land / ocean. */
  readonly temperatureNoiseLand: number;
  readonly temperatureNoiseOcean: number;
  /** One storm slot per this many seconds; each spawns a storm with `stormSpawnChance`. */
  readonly stormSlot: number;
  readonly stormSpawnChance: number;
  /** Storm lifetime range (s), peak forcing range, radius range (rad, gaussian sigma). */
  readonly stormLifeMin: number;
  readonly stormLifeMax: number;
  readonly stormPeakMin: number;
  readonly stormPeakMax: number;
  readonly stormSigmaMin: number;
  readonly stormSigmaMax: number;
  /** Cyclonic wind (m/s) per unit of anomaly gradient (per radian), poleward of the tropics. */
  readonly cyclonicWind: number;
  /** Rain factor `max(0, A - threshold)^exponent`, normalised to a planet mean of 1 every step. */
  readonly rainThreshold: number;
  readonly rainExponent: number;
  /** Diurnal convective rain modulation over land (relative amplitude, peak local hour). */
  readonly diurnalRain: number;
  readonly diurnalPeakHour: number;
  /** Diurnal temperature half-range (C) over land / ocean under clear sky. */
  readonly diurnalTempLand: number;
  readonly diurnalTempOcean: number;
  /** Cloud cover logistic: `z = bias + wet * ln(wetness) + anomaly * A + convection`. */
  readonly cloudBias: number;
  readonly cloudWet: number;
  readonly cloudAnomaly: number;
  readonly cloudConvection: number;
  /** Recent-rain memory (s) for soils and rivers (exponential moving average). */
  readonly rainMemory: number;
  /** Drought memory (s): moving average of the rain / climate ratio. */
  readonly droughtMemory: number;
  /** River update period (s). */
  readonly riverPeriod: number;
  /** At most this many events of one type per step (the rest are dropped, deterministically). */
  readonly maxEventsPerStep: number;
}

export const DEFAULT_WEATHER_PARAMS: WeatherParams = Object.freeze({
  gridN: DEFAULT_WEATHER_GRID_N,
  stepTicks: 10,
  steeringFactor: 2,
  anomalyTau: 0.25 * DAY_LENGTH_S,
  temperatureTau: 1 * DAY_LENGTH_S,
  forcingPeriod: 60,
  noiseEpoch: 0.5 * DAY_LENGTH_S,
  noiseFrequency: 3.2,
  noiseAmplitude: 1,
  temperatureNoiseLand: 4,
  temperatureNoiseOcean: 1.5,
  stormSlot: 100,
  stormSpawnChance: 0.85,
  stormLifeMin: 0.8 * DAY_LENGTH_S,
  stormLifeMax: 2 * DAY_LENGTH_S,
  stormPeakMin: 1.8,
  stormPeakMax: 3.2,
  stormSigmaMin: 0.09,
  stormSigmaMax: 0.16,
  cyclonicWind: 1.5,
  rainThreshold: -0.2,
  rainExponent: 1.2,
  diurnalRain: 0.5,
  diurnalPeakHour: 16,
  diurnalTempLand: 5,
  diurnalTempOcean: 0.7,
  cloudBias: -0.7,
  cloudWet: 0.9,
  cloudAnomaly: 1.6,
  cloudConvection: 0.8,
  rainMemory: 1 * DAY_LENGTH_S,
  droughtMemory: 2 * DAY_LENGTH_S,
  riverPeriod: 60,
  maxEventsPerStep: 4,
});

/** The country a dry summer lies over (`WatchedPlace.dryUntil`, M5-40), in radians from its middle. */
export const DRY_SUMMER = {
  /** So much of the rain falls all the same (share). */
  rain: 0.1,
  /** As far as here, and then less and less to there. */
  whole: 0.1,
  gone: 0.22,
  /** How much clearer the sky is there: in the logistic of the cloud cover. */
  clear: 1.5,
} as const;

/** Seconds of sim time per weather step. */
export function stepSeconds(params: WeatherParams): number {
  return params.stepTicks / SIM_TICKS_PER_SECOND;
}
