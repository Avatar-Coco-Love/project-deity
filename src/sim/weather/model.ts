/**
 * The weather model (M2-10): a coarse planet-wide weather state on a `PlanetGrid` (n = 32),
 * advanced one step per sim second (every `stepTicks` ticks). Pure TypeScript: no three.js, no
 * DOM, no `Math.random()`; runs in the weather worker and headless in tests.
 *
 * State (advected by the steering wind, relaxed toward a stochastic forcing):
 * - `anomaly` A: dimensionless weather anomaly (high = stormy, wet, low pressure);
 * - `temperatureAnomaly`: air-mass temperature anomaly (C);
 * - `rainEma` (mm/day, `rainMemory`) and `droughtEma` (rain / climate ratio, `droughtMemory`);
 * - flags for snowfall and drought areas, the started storms and the river response.
 * Everything displayed (cloud, precipitation, temperature, humidity, wind, pressure, storm) is
 * diagnosed from the state, the climate of the season and the time of day at each step.
 *
 * The state at step k depends only on the seed, the planet, the parameters and the origin step
 * the model was created at (`startStep`): stepping is sequential and never reads a clock, so the
 * same inputs give bit-identical states however steps are batched or timed. At the end of every
 * game hour the advected state is rounded to what a save keeps of it (`memory`, M5-36), so a model
 * that goes on from there takes the same steps.
 * See docs/ARCHITECTURE.md, "Weather".
 */

import { hashString } from '../../shared/rng';
import { SIM_TICKS_PER_SECOND } from '../../shared/constants';
import type { WeatherEvent } from '../../shared/events';
import type { Tick } from '../../shared/types';
import type { PlanetGrid } from '../../world/planetGrid';
import { prevailingWind } from '../../world/planet/climate/wind';
import { declinationAt } from '../../shared/solar';
import { DEFAULT_CLIMATE_PARAMS } from '../../world/planet/climate/params';
import { TICKS_PER_HOUR, timeOfDay, yearFraction } from '../clock';
import { advect2 } from './advection';
import type { WeatherClimate, WeatherPlanetInputs } from './climate';
import { activeStorms, createWeatherForcing, type WeatherForcing } from './forcing';
import {
  DRY_SUMMER,
  DEFAULT_WEATHER_PARAMS,
  RAD_PER_SIM_SECOND_PER_MPS,
  stepSeconds,
  type WeatherParams,
} from './params';
import type { WatchedPlace, WeatherMemory } from './report';
import { createRiverResponse, type RiverResponse } from './rivers';
import { seasonFieldBlend } from './season';
import { buildWeatherStencils, type WeatherStencils } from './stencils';

/** Storm intensity thresholds for StormStarted / StormEnded. */
const STORM_START = 0.5;
const STORM_END = 0.15;
/** Storm intensity = smoothstep over the anomaly x a wetness factor (dry air makes no storm). */
const STORM_ANOMALY_LOW = 1;
const STORM_ANOMALY_HIGH = 2.2;
/** Snowfall flag: on at >= 0.5 mm/day below 0 C; off below 0.2 mm/day or above 1 C. */
const SNOW_ON_MM = 0.5;
const SNOW_OFF_MM = 0.2;
/** Drought flag on eligible land (land share >= 0.5, annual rate >= 0.8 mm/day). */
const DROUGHT_ON = 0.25;
const DROUGHT_OFF = 0.6;
const DROUGHT_MIN_RATE = 0.8;
/** Drought flags are updated every this many steps. */
const DROUGHT_CHECK_STEPS = 10;
/** Steps of the two anomalies in a `WeatherMemory`: they stay far within +-8 and +-32 C. */
const ANOMALY_STEPS = 4096;
const TEMPERATURE_STEPS = 1000;

/** An area that had snow or drought within this time (s) does not report a new start. */
const EVENT_COOLDOWN_S = 960;

/** Diagnosed weather fields (n = 32 cells each). */
export interface WeatherFields {
  /** Air temperature near the surface (C) at the cell's mean altitude. */
  readonly temperature: Float32Array;
  /** Cloud cover 0..1. */
  readonly cloud: Float32Array;
  /** Precipitation rate (mm/day, Earth-equivalent intensity). */
  readonly precipitation: Float32Array;
  /** Relative humidity 0..1. */
  readonly humidity: Float32Array;
  /** Surface wind (m/s), toward east / north. */
  readonly windEast: Float32Array;
  readonly windNorth: Float32Array;
  /** Sea-level pressure (hPa). */
  readonly pressure: Float32Array;
  /** Storm intensity 0..1. */
  readonly storm: Float32Array;
}

export const WEATHER_FIELD_NAMES = [
  'temperature',
  'cloud',
  'precipitation',
  'humidity',
  'windEast',
  'windNorth',
  'pressure',
  'storm',
] as const satisfies readonly (keyof WeatherFields)[];

export interface WeatherModel {
  readonly params: WeatherParams;
  readonly grid: PlanetGrid;
  readonly climate: WeatherClimate;
  /** Current step index (state is "at" tick `step * stepTicks`). */
  readonly step: number;
  readonly tick: Tick;
  readonly fields: WeatherFields;
  /** Advected state (read-only views; for tests and saves). */
  readonly anomaly: Float32Array;
  readonly temperatureAnomaly: Float32Array;
  readonly rainEma: Float32Array;
  readonly droughtEma: Float32Array;
  readonly snowing: Uint8Array;
  readonly drought: Uint8Array;
  /** River response on the planet grid, or null without planet inputs. */
  readonly rivers: RiverResponse | null;
  /** Tick of the last river update (-1 without rivers). */
  readonly riverTick: Tick;
  /** The state at the end of the last game hour, to go on from; before that, where it began. */
  readonly memory: WeatherMemory;
  /** Climate precipitation rate (mm/day) of the current season (refreshed each minute). */
  readonly climatePrecip: Float32Array;
  /** Climate temperature (C) of the current season. */
  readonly climateTemperature: Float32Array;
  /** From now on the summer is dry around these places, and nowhere else (M5-40). */
  dryAround(places: readonly Pick<WatchedPlace, 'at' | 'dryUntil'>[]): void;
  /** Advances one step; returns the step's events (JSON-serializable, deterministic order). */
  advance(): WeatherEvent[];
}

export interface WeatherModelOptions {
  readonly seed: number | string;
  readonly grid: PlanetGrid;
  readonly climate: WeatherClimate;
  /** Planet-grid inputs for the river response (omit to skip rivers, e.g. in unit tests). */
  readonly planet?: WeatherPlanetInputs | null;
  /** Step index of the cold start (state at tick `startStep * stepTicks`). */
  readonly startStep: number;
  /** `WeatherMemory.cells` of that step: goes on from there instead. */
  readonly cells?: Int16Array | null;
  readonly params?: WeatherParams;
}

/**
 * Latitude bands (10 degrees) whose climate-weighted precipitation is normalised to the climate's
 * at every step: weather only redistributes rain within a band in space and time.
 */
const RAIN_BANDS = 18;

/** Period (s) at which the seasonal climate and base winds are refreshed. */
const SEASON_REFRESH_S = 60;

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

export function createWeatherModel(options: WeatherModelOptions): WeatherModel {
  const params = options.params ?? DEFAULT_WEATHER_PARAMS;
  const { grid, climate } = options;
  if (grid.n !== climate.n) throw new RangeError('weather grid and climate sizes differ');
  const seedHash = typeof options.seed === 'string' ? hashString(options.seed) : options.seed >>> 0;
  const N = grid.cellCount;
  const st: WeatherStencils = buildWeatherStencils(grid);
  const dt = stepSeconds(params);
  const { centers, areas, neighbours } = grid;
  let totalArea = 0;
  for (let c = 0; c < N; c++) totalArea += areas[c] as number;
  const cosLon = new Float64Array(N);
  const sinLon = new Float64Array(N);
  for (let c = 0; c < N; c++) {
    const lon = Math.atan2(centers[3 * c] as number, centers[3 * c + 2] as number);
    cosLon[c] = Math.cos(lon);
    sinLon[c] = Math.sin(lon);
  }

  const forcing: WeatherForcing = createWeatherForcing(
    seedHash,
    centers,
    areas,
    st,
    climate.land,
    params,
  );
  const rivers = options.planet ? createRiverResponse(options.planet, grid.n) : null;

  // State.
  let anomaly = new Float32Array(N);
  let tAnom = new Float32Array(N);
  let scratchA = new Float32Array(N);
  let scratchT = new Float32Array(N);
  const forceA = new Float32Array(N);
  const forceT = new Float32Array(N);
  const rainEma = new Float32Array(N);
  const droughtEma = new Float32Array(N);
  const snowing = new Uint8Array(N);
  const drought = new Uint8Array(N);
  const prevFlag = new Uint8Array(N);
  const snowLastOn = new Float64Array(N).fill(-Infinity);
  const droughtLastOn = new Float64Array(N).fill(-Infinity);
  const cooldownSteps = Math.round(EVENT_COOLDOWN_S / dt);
  const droughtEligible = new Uint8Array(N);
  for (let c = 0; c < N; c++) {
    droughtEligible[c] =
      (climate.land[c] as number) >= 0.5 &&
      (climate.precipAnnualRate[c] as number) >= DROUGHT_MIN_RATE
        ? 1
        : 0;
  }
  const started = new Map<number, { x: number; y: number; z: number; ended: boolean }>();

  // Season-dependent inputs.
  const climT = new Float32Array(N);
  const climP = new Float32Array(N);
  const baseE = new Float32Array(N);
  const baseN = new Float32Array(N);
  const wet = new Float32Array(N);
  const cloudBase = new Float32Array(N);
  const humidityBase = new Float32Array(N);
  const wetCap = new Float32Array(N);
  const stormWet = new Float32Array(N);
  const normalRatio = new Float32Array(N);
  const rainRatio = new Float32Array(N);
  let seasonKey = Number.NaN;

  // Diagnostics.
  const fields: WeatherFields = {
    temperature: new Float32Array(N),
    cloud: new Float32Array(N),
    precipitation: new Float32Array(N),
    humidity: new Float32Array(N),
    windEast: new Float32Array(N),
    windNorth: new Float32Array(N),
    pressure: new Float32Array(N),
    storm: new Float32Array(N),
  };
  const rainShape = new Float32Array(N);
  // Latitude bands of the rain normalisation: tent weights between band centres.
  const bandOf = new Int32Array(N);
  const bandW = new Float32Array(N);
  const bandRain = new Float64Array(RAIN_BANDS);
  const bandClimate = new Float64Array(RAIN_BANDS);
  const bandFactor = new Float64Array(RAIN_BANDS);
  for (let c = 0; c < N; c++) {
    // Band centres at -90 + (b + 0.5) * width; x in [0, RAIN_BANDS - 1] between the outer centres.
    const x = Math.min(
      RAIN_BANDS - 1,
      Math.max(0, (((st.lat[c] as number) + Math.PI / 2) / Math.PI) * RAIN_BANDS - 0.5),
    );
    const b = Math.min(RAIN_BANDS - 2, Math.floor(x));
    bandOf[c] = b;
    bandW[c] = x - b;
  }
  // Cyclonic wind factor: signed by hemisphere, fading out toward the equator (no Coriolis).
  const cyclonic = new Float32Array(N);
  for (let c = 0; c < N; c++) {
    const lat = st.lat[c] as number;
    cyclonic[c] = (lat < 0 ? -1 : 1) * smooth(0, 0.35, Math.abs(lat)) * params.cyclonicWind;
  }

  let step = options.startStep;
  const tickOf = (k: number): number => k * params.stepTicks;

  const refreshSeason = (t: number): void => {
    const key = Math.floor(t / SEASON_REFRESH_S);
    if (key === seasonKey) return;
    seasonKey = key;
    const tq = key * SEASON_REFRESH_S;
    const f = yearFraction(tq * SIM_TICKS_PER_SECOND);
    seasonFieldBlend(climate.temperature, f, climT);
    seasonFieldBlend(climate.precipRate, f, climP);
    let mean = 0;
    for (let c = 0; c < N; c++) mean += (areas[c] as number) * (climP[c] as number);
    mean /= totalArea;
    for (let c = 0; c < N; c++) {
      const w = (climP[c] as number) / Math.max(1e-6, mean);
      wet[c] = w;
      const lw = Math.log(Math.max(0.03, w));
      cloudBase[c] = params.cloudBias + params.cloudWet * lw;
      humidityBase[c] = 0.55 + 0.12 * lw + 0.15 * (1 - (climate.land[c] as number));
      wetCap[c] = Math.min(1, w);
      stormWet[c] = smooth(0.15, 0.6, w);
      const pa = Math.max(1e-3, climate.precipAnnualRate[c] as number);
      normalRatio[c] = (climP[c] as number) / pa;
    }
    // Seasonal surface wind: the planet's stored seasonal winds (M3-15: bands + pressure-driven
    // part) blended like the other climate fields; without them the M2-06 bands following the
    // lagged declination.
    if (climate.windEast && climate.windNorth) {
      seasonFieldBlend(climate.windEast, f, baseE);
      seasonFieldBlend(climate.windNorth, f, baseN);
    } else {
      const shift =
        DEFAULT_CLIMATE_PARAMS.bandShift * declinationAt(f - DEFAULT_CLIMATE_PARAMS.bandShiftLag);
      const w = [0, 0];
      const toDeg = 180 / Math.PI;
      for (let c = 0; c < N; c++) {
        prevailingWind(((st.lat[c] as number) - shift) * toDeg, w);
        baseE[c] = w[0] as number;
        baseN[c] = w[1] as number;
      }
    }
  };

  /**
   * Total wind = seasonal base + cyclonic flow around anomaly maxima (lows). The gradient comes
   * from central differences along the face axes (E - W, N - S) mapped to east/north with the
   * axis inverse (`g = inv^T d`).
   */
  const computeWind = (): void => {
    const { axis, axisInverse: inv } = st;
    for (let c = 0; c < N; c++) {
      const o = 4 * c;
      const dE =
        0.5 * ((anomaly[axis[o] as number] as number) - (anomaly[axis[o + 2] as number] as number));
      const dN =
        0.5 *
        ((anomaly[axis[o + 1] as number] as number) - (anomaly[axis[o + 3] as number] as number));
      const gx = (inv[o] as number) * dE + (inv[o + 2] as number) * dN;
      const gy = (inv[o + 1] as number) * dE + (inv[o + 3] as number) * dN;
      const s = cyclonic[c] as number;
      // Counter-clockwise around maxima in the north: velocity = rotate(grad, -90 deg).
      fields.windEast[c] = (baseE[c] as number) + s * gy;
      fields.windNorth[c] = (baseN[c] as number) - s * gx;
    }
  };

  /** Where the summer is dry, 0-1 by cell, and until when (`dryAround`). */
  let dry: readonly { readonly until: Tick; readonly cells: Float32Array }[] = [];
  const diagnose = (tick: number): void => {
    const land = climate.land;
    const p = params;
    // Local solar phase 2 pi (timeOfDay + lon / 2 pi): cos(phase - peak) via the angle sum.
    const day = timeOfDay(tick) * 2 * Math.PI;
    const pr = day - (2 * Math.PI * p.diurnalPeakHour) / 24;
    const pt = day - (2 * Math.PI * 15) / 24;
    const cr = Math.cos(pr);
    const sr = Math.sin(pr);
    const ct = Math.cos(pt);
    const stt = Math.sin(pt);
    const exponent = p.rainExponent;
    bandRain.fill(0);
    bandClimate.fill(0);
    for (let c = 0; c < N; c++) {
      const r = (anomaly[c] as number) - p.rainThreshold;
      if (r <= 0) {
        rainShape[c] = 0;
        continue;
      }
      const diurnal = cr * (cosLon[c] as number) - sr * (sinLon[c] as number);
      const shape = exponent === 1.5 ? r * Math.sqrt(r) : Math.pow(r, exponent);
      const g = shape * (1 + (land[c] as number) * p.diurnalRain * diurnal);
      rainShape[c] = g;
    }
    // Band normalisation: each latitude band's climate-weighted rain equals its climate total.
    for (let c = 0; c < N; c++) {
      const b = bandOf[c] as number;
      const w = bandW[c] as number;
      const ap = (areas[c] as number) * (climP[c] as number);
      const g = rainShape[c] as number;
      bandRain[b] = (bandRain[b] as number) + (1 - w) * ap * g;
      bandRain[b + 1] = (bandRain[b + 1] as number) + w * ap * g;
      bandClimate[b] = (bandClimate[b] as number) + (1 - w) * ap;
      bandClimate[b + 1] = (bandClimate[b + 1] as number) + w * ap;
    }
    for (let b = 0; b < RAIN_BANDS; b++) {
      const r = bandRain[b] as number;
      bandFactor[b] = r > 1e-12 ? (bandClimate[b] as number) / r : 0;
    }
    for (let c = 0; c < N; c++) {
      const a = anomaly[c] as number;
      const l = land[c] as number;
      const diurnal = ct * (cosLon[c] as number) - stt * (sinLon[c] as number);
      const b = bandOf[c] as number;
      const bw = bandW[c] as number;
      const rel =
        (rainShape[c] as number) *
        ((1 - bw) * (bandFactor[b] as number) + bw * (bandFactor[b + 1] as number));
      let dryness = 0;
      for (const d of dry) if (tick < d.until) dryness = Math.max(dryness, d.cells[c] as number);
      const wet = 1 - (1 - DRY_SUMMER.rain) * dryness;
      const precip = (climP[c] as number) * rel * wet;
      fields.precipitation[c] = precip;
      const conv = l * (diurnal > 0 ? diurnal : 0) * (wetCap[c] as number);
      const z =
        (cloudBase[c] as number) +
        p.cloudAnomaly * a +
        p.cloudConvection * conv -
        DRY_SUMMER.clear * dryness;
      let cloud = 1 / (1 + Math.exp(-z));
      if (rel > 0) cloud = Math.max(cloud, 0.9 * smooth(0, 2, rel * wet));
      fields.cloud[c] = cloud;
      const amp =
        (p.diurnalTempOcean + l * (p.diurnalTempLand - p.diurnalTempOcean)) * (1 - 0.6 * cloud);
      fields.temperature[c] = (climT[c] as number) + amp * diurnal + (tAnom[c] as number);
      let rh = (humidityBase[c] as number) + 0.1 * a - 0.1 * l * diurnal;
      if (precip > 0.1 && rh < 0.9) rh = 0.9;
      fields.humidity[c] = rh < 0.05 ? 0.05 : rh > 1 ? 1 : rh;
      fields.pressure[c] = 1013 - 9 * a;
      fields.storm[c] =
        a > STORM_ANOMALY_LOW
          ? smooth(STORM_ANOMALY_LOW, STORM_ANOMALY_HIGH, a) * (stormWet[c] as number) * wet
          : 0;
    }
  };

  const updateEma = (first: boolean): void => {
    const kr = 1 - Math.exp(-dt / params.rainMemory);
    const kd = 1 - Math.exp(-dt / params.droughtMemory);
    for (let c = 0; c < N; c++) {
      const pc = fields.precipitation[c] as number;
      const cp = Math.max(1e-3, climP[c] as number);
      if (first) {
        rainEma[c] = cp;
        droughtEma[c] = 1;
      } else {
        rainEma[c] = (rainEma[c] as number) + kr * (pc - (rainEma[c] as number));
        droughtEma[c] = (droughtEma[c] as number) + kd * (pc / cp - (droughtEma[c] as number));
      }
      rainRatio[c] = (rainEma[c] as number) / Math.max(1e-3, climate.precipAnnualRate[c] as number);
    }
  };

  const position = (c: number): { x: number; y: number; z: number } => ({
    x: centers[3 * c] as number,
    y: centers[3 * c + 1] as number,
    z: centers[3 * c + 2] as number,
  });

  /**
   * Area-start events after a flag update (`prevFlag` = flags before it): a cell that just turned
   * on starts a new area unless it or a neighbour was on within the last `cooldown` steps
   * (`lastOn`, updated here for every cell that is on), so a flickering edge or an area growing
   * cell by cell reports once.
   */
  const seedEvents = (
    flags: Uint8Array,
    lastOn: Float64Array,
    cooldown: number,
    events: number[] | null,
  ): void => {
    for (let c = 0; c < N; c++) {
      if (flags[c] !== 1) continue;
      if (prevFlag[c] === 0 && events && events.length < params.maxEventsPerStep) {
        let seeded = step - (lastOn[c] as number) > cooldown;
        for (let k = 0; k < 8 && seeded; k++) {
          const nb = neighbours[8 * c + k] as number;
          if (nb >= 0 && step - (lastOn[nb] as number) <= cooldown) seeded = false;
        }
        if (seeded) events.push(c);
      }
      lastOn[c] = step;
    }
  };

  const detect = (tick: number, silent: boolean): WeatherEvent[] => {
    const out: WeatherEvent[] = [];
    const t = (tick / params.stepTicks) * dt;
    // Storms: tracked by id; intensity read at the center cell.
    const alive = new Set<number>();
    let nStart = 0;
    let nEnd = 0;
    for (const s of activeStorms(seedHash, t, params)) {
      alive.add(s.id);
      // The anomaly trails the moving forcing: read the strongest cell around the center.
      const cell = grid.cellOf(s.x, s.y, s.z);
      let e = fields.storm[cell] as number;
      for (let k = 0; k < 8; k++) {
        const nb = neighbours[8 * cell + k] as number;
        if (nb >= 0) e = Math.max(e, fields.storm[nb] as number);
      }
      const rec = started.get(s.id);
      const pos = { x: s.x, y: s.y, z: s.z };
      if (!rec) {
        // Going on: one that has weakened since it was told of is not told of again.
        if (e >= (silent && options.cells ? STORM_END : STORM_START)) {
          started.set(s.id, { ...pos, ended: false });
          if (!silent && nStart < params.maxEventsPerStep) {
            nStart++;
            out.push({
              type: 'StormStarted',
              stormId: s.id,
              position: pos,
              intensity: Math.round(e * 1000) / 1000,
              tick,
            });
          }
        }
      } else if (!rec.ended) {
        rec.x = s.x;
        rec.y = s.y;
        rec.z = s.z;
        if (e < STORM_END) {
          rec.ended = true;
          if (!silent && nEnd < params.maxEventsPerStep) {
            nEnd++;
            out.push({ type: 'StormEnded', stormId: s.id, position: pos, tick });
          }
        }
      }
    }
    for (const [id, rec] of started) {
      if (alive.has(id)) continue;
      if (!rec.ended && !silent && nEnd < params.maxEventsPerStep) {
        nEnd++;
        out.push({
          type: 'StormEnded',
          stormId: id,
          position: { x: rec.x, y: rec.y, z: rec.z },
          tick,
        });
      }
      started.delete(id);
    }
    const { precipitation: P, temperature: T } = fields;
    prevFlag.set(snowing);
    for (let c = 0; c < N; c++) {
      const p = P[c] as number;
      const tc = T[c] as number;
      if (snowing[c] === 0) {
        if (p >= SNOW_ON_MM && tc <= 0) snowing[c] = 1;
      } else if (p < SNOW_OFF_MM || tc > 1) snowing[c] = 0;
    }
    const snowCells: number[] | null = silent ? null : [];
    seedEvents(snowing, snowLastOn, cooldownSteps, snowCells);
    for (const c of snowCells ?? [])
      out.push({ type: 'SnowfallStarted', position: position(c), tick });
    // Droughts change slowly: checked every DROUGHT_CHECK_STEPS steps (absolute step index).
    if (step % DROUGHT_CHECK_STEPS === 0 || silent) {
      prevFlag.set(drought);
      for (let c = 0; c < N; c++) {
        const ok = droughtEligible[c] === 1;
        const r = droughtEma[c] as number;
        if (drought[c] === 0) {
          if (ok && r < DROUGHT_ON) drought[c] = 1;
        } else if (!ok || r > DROUGHT_OFF) drought[c] = 0;
      }
      const droughtCells: number[] | null = silent ? null : [];
      seedEvents(drought, droughtLastOn, cooldownSteps, droughtCells);
      for (const c of droughtCells ?? [])
        out.push({ type: 'DroughtStarted', position: position(c), tick });
    }
    return out;
  };

  let riverTick = -1;
  const updateRivers = (tick: number, silent: boolean, out: WeatherEvent[]): void => {
    if (!rivers) return;
    riverTick = tick;
    const cells = rivers.update(rainRatio, normalRatio, params.maxEventsPerStep, silent);
    for (const c of cells) {
      const p = rivers.center(c);
      out.push({
        type: 'FloodStarted',
        position: { x: p.x, y: p.y, z: p.z },
        flowFactor: Math.round((rivers.flowFactor[c] as number) * 100) / 100,
        tick,
      });
    }
  };

  /** Rounds the advected state to `memory`. */
  let memory: WeatherMemory = { tick: tickOf(step), cells: options.cells ?? null };
  const remember = (tick: number): void => {
    const cells = new Int16Array(2 * N);
    // Beyond the range it is cut, for the running model as for one that goes on.
    const round = (x: number, steps: number): number =>
      Math.max(-32767, Math.min(32767, Math.round(x * steps)));
    for (let c = 0; c < N; c++) {
      cells[c] = round(anomaly[c] as number, ANOMALY_STEPS);
      cells[N + c] = round(tAnom[c] as number, TEMPERATURE_STEPS);
    }
    memory = { tick, cells };
    recall(cells);
  };
  const recall = (cells: Int16Array): void => {
    if (cells.length !== 2 * N) throw new RangeError('weather of another grid');
    for (let c = 0; c < N; c++) {
      anomaly[c] = (cells[c] as number) / ANOMALY_STEPS;
      tAnom[c] = (cells[N + c] as number) / TEMPERATURE_STEPS;
    }
  };

  // Cold start at `startStep`: the anomalies sit at their forcing, the recent rain at the
  // climate; flags and started storms are initialised without events.
  {
    const t = step * dt;
    refreshSeason(t);
    forcing.sample(t, forceA, forceT);
    anomaly.set(forceA);
    tAnom.set(forceT);
    // Or it goes on: the wind and all that is shown follow from these two.
    if (options.cells) recall(options.cells);
    computeWind();
    diagnose(tickOf(step));
    updateEma(true);
    detect(tickOf(step), true);
    updateRivers(tickOf(step), true, []);
  }

  const radPerMps = dt * params.steeringFactor * RAD_PER_SIM_SECOND_PER_MPS;
  const ka = 1 - Math.exp(-dt / params.anomalyTau);
  const kt = 1 - Math.exp(-dt / params.temperatureTau);

  return {
    params,
    grid,
    climate,
    get step() {
      return step;
    },
    get tick() {
      return tickOf(step);
    },
    fields,
    get anomaly() {
      return anomaly;
    },
    get temperatureAnomaly() {
      return tAnom;
    },
    rainEma,
    droughtEma,
    snowing,
    drought,
    rivers,
    get riverTick() {
      return riverTick;
    },
    get memory() {
      return memory;
    },
    dryAround(places) {
      dry = places.flatMap(({ at, dryUntil: until }) => {
        if (!until) return [];
        const cells = Float32Array.from({ length: N }, (_, c) => {
          const chord = Math.hypot(
            (centers[3 * c] as number) - at.x,
            (centers[3 * c + 1] as number) - at.y,
            (centers[3 * c + 2] as number) - at.z,
          );
          return (
            1 - smooth(DRY_SUMMER.whole, DRY_SUMMER.gone, 2 * Math.asin(Math.min(1, chord / 2)))
          );
        });
        return [{ until, cells }];
      });
      // Not only from the next step on: the first look at a dry land must not show rain.
      if (dry.length > 0) diagnose(tickOf(step));
    },
    climatePrecip: climP,
    climateTemperature: climT,
    advance() {
      step++;
      const tick = tickOf(step);
      const t = step * dt;
      refreshSeason(t);
      forcing.sample(t, forceA, forceT);
      // Wind from the previous state, then advect both anomalies with it.
      advect2(st, anomaly, scratchA, tAnom, scratchT, fields.windEast, fields.windNorth, radPerMps);
      [anomaly, scratchA] = [scratchA, anomaly];
      [tAnom, scratchT] = [scratchT, tAnom];
      for (let c = 0; c < N; c++) {
        anomaly[c] = (anomaly[c] as number) + ka * ((forceA[c] as number) - (anomaly[c] as number));
        tAnom[c] = (tAnom[c] as number) + kt * ((forceT[c] as number) - (tAnom[c] as number));
      }
      if (tick % TICKS_PER_HOUR === 0) remember(tick);
      computeWind();
      diagnose(tick);
      updateEma(false);
      const events = detect(tick, false);
      if (Math.floor(t / params.riverPeriod) !== Math.floor((t - dt) / params.riverPeriod)) {
        updateRivers(tick, false, events);
      }
      return events;
    },
  };
}
