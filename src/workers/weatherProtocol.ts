/**
 * Messages between the main thread and `weatherWorker.ts` (M2-10): plain JSON plus typed arrays
 * (snapshot buffers are transferred, not copied). See docs/ARCHITECTURE.md, "Weather".
 */

import type { WeatherEvent } from '../shared/events';
import type { Tick } from '../shared/types';
import type { WeatherPlanetInputs } from '../sim/weather/climate';
import type { WeatherParams } from '../sim/weather/params';
import type { HourReport, WatchedPlace, WeatherMemory } from '../sim/weather/report';
import type { RiverSnapshot, WeatherSnapshot } from '../sim/weather/view';
import type { PlanetGridBuffers } from '../world/planetGrid';

/** Main -> worker, first: the planet inputs; the model cold-starts at the step of `startTick`. */
export interface WeatherInitMessage {
  readonly type: 'init';
  readonly seed: number | string;
  /** The sim's start tick: the weather is there up to it before `ready`. */
  readonly startTick: Tick;
  /** What it goes on from (M5-36); null: it begins at `startTick` without a past. */
  readonly memory: WeatherMemory | null;
  readonly places: readonly WatchedPlace[];
  readonly planet: WeatherPlanetInputs;
  readonly params?: WeatherParams;
}

/** Main -> worker: compute the weather up to `tick` (targets only grow). */
export interface WeatherAdvanceMessage {
  readonly type: 'advance';
  readonly tick: Tick;
}

/** Main -> worker: watch these places instead, from the next step on (M5-36). */
export interface WeatherWatchMessage {
  readonly type: 'watch';
  readonly places: readonly WatchedPlace[];
}

/** Worker -> main, once after `init`: the weather grid geometry (transferred) and set-up time. */
export interface WeatherReadyMessage {
  readonly type: 'ready';
  readonly grid: PlanetGridBuffers;
  /** Mean climate altitude (km) per weather cell. */
  readonly altitudeKm: Float32Array;
  readonly stepTicks: number;
  readonly initMs: number;
}

/**
 * Worker -> main: progress. `events` are every event of the steps computed since the last update
 * (in step order); `snapshot` the latest state when one was due (at most every
 * `SNAPSHOT_INTERVAL_MS`), `rivers` the river response when it changed (at most every
 * `RIVER_INTERVAL_MS`).
 */
export interface WeatherUpdateMessage {
  readonly type: 'update';
  /** Last computed step and the requested target step. */
  readonly step: number;
  readonly target: number;
  readonly events: readonly WeatherEvent[];
  readonly snapshot?: WeatherSnapshot;
  readonly rivers?: RiverSnapshot;
  /** Mean model step time (ms) of the steps in this update (NaN if none). */
  readonly stepMs: number;
}

/**
 * Worker -> main, at the end of every slice (M5-36): how far it is, so that the sim need not wait
 * for the next snapshot, and the reports of the hours that ended in it.
 */
export interface WeatherProgressMessage {
  readonly type: 'progress';
  readonly step: number;
  readonly reports: readonly HourReport[];
}

export interface WeatherErrorMessage {
  readonly type: 'error';
  readonly message: string;
}

export type WeatherWorkerRequest = WeatherInitMessage | WeatherAdvanceMessage | WeatherWatchMessage;
export type WeatherWorkerResponse =
  WeatherReadyMessage | WeatherUpdateMessage | WeatherProgressMessage | WeatherErrorMessage;
