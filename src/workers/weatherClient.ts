/**
 * Main-thread client of the weather worker (M2-10): a `WeatherSystem` the sim advances every
 * tick. It posts a new target only when the weather step index changes, collects the worker's
 * events (returned by the next `advanceTo`, so the sim emits them through `on`) and keeps the
 * latest two snapshots as the `WeatherView`. Before `setPlanet` it does nothing (no climate yet).
 * Main-thread cost: a message per weather step and adopting transferred arrays.
 *
 * The reports of the settlements' sky (M5-36) wait here until they take effect. The sim waits for one
 * that is late, but never for a worker that is not there, has failed or says nothing for
 * {@link PATIENCE_MS}: then the hours are ordinary ones until the world is opened again.
 */

import type { WeatherEvent } from '../shared/events';
import type { Tick } from '../shared/types';
import type { WeatherPlanetInputs } from '../sim/weather/climate';
import type { WeatherParams } from '../sim/weather/params';
import {
  type HourReport,
  type WatchedPlace,
  type WeatherMemory,
  hourDue,
  ordinaryHour,
} from '../sim/weather/report';
import type { WeatherStats, WeatherSystem } from '../sim/weather/system';
import type { RiverSnapshot, WeatherSnapshot, WeatherView } from '../sim/weather/view';
import type { PlanetData } from '../world/planet';
import { SEASONAL_WIND_EAST_FIELDS, SEASONAL_WIND_NORTH_FIELDS } from '../world/planet/planetData';
import { PlanetGrid } from '../world/planetGrid';
import type { WeatherWorkerRequest, WeatherWorkerResponse } from './weatherProtocol';

/** The slice of `Worker` the client uses (tests pass a fake). */
export interface WeatherWorkerLike {
  onmessage: ((e: MessageEvent<WeatherWorkerResponse>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  postMessage(message: WeatherWorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
}

export interface WeatherClientOptions {
  readonly seed: number | string;
  /** The sim's start tick (the weather's origin). */
  readonly startTick: Tick;
  /** What a saved world's weather goes on from (M5-36). Default: it begins at `startTick`. */
  readonly memory?: WeatherMemory | null | undefined;
  readonly params?: WeatherParams;
  /** Worker factory; default spawns `weatherWorker.ts` as a module worker. */
  readonly createWorker?: () => WeatherWorkerLike;
  /** Called when a new snapshot (or river state) arrived. */
  readonly onView?: (view: WeatherView) => void;
  /** Called once the worker is set up, with its set-up time (ms, in the worker). */
  readonly onReady?: (initMs: number) => void;
  /** Real time (ms), for how long to wait for a worker that says nothing. */
  readonly now?: () => number;
}

/**
 * The clock has stood still for so long (ms) without a word from the worker: it is given up. Far more
 * than its set-up takes on a slow phone.
 */
export const PATIENCE_MS = 10_000;
/** Between two questions at most so much counts: with the page hidden, the worker may sleep too. */
const PATIENCE_STEP_MS = 250;

export interface WeatherClient extends WeatherSystem {
  /** Starts the weather for the generated planet (copies the inputs it needs to the worker). */
  setPlanet(data: PlanetData): void;
}

function defaultWorker(): WeatherWorkerLike {
  return new Worker(new URL('./weatherWorker.ts', import.meta.url), {
    type: 'module',
    name: 'weather',
  }) as WeatherWorkerLike;
}

/** Copies of the seasonal wind fields (M3-15), if the data has all eight. */
function seasonalWindInputs(data: PlanetData): Pick<WeatherPlanetInputs, 'wind'> {
  const f = data.fields as Partial<PlanetData['fields']>;
  const east = SEASONAL_WIND_EAST_FIELDS.map((k) => f[k]);
  const north = SEASONAL_WIND_NORTH_FIELDS.map((k) => f[k]);
  if (east.some((a) => !a) || north.some((a) => !a)) return {};
  const copy = (a: (Float32Array | undefined)[]) =>
    a.map((x) => (x as Float32Array).slice()) as [
      Float32Array,
      Float32Array,
      Float32Array,
      Float32Array,
    ];
  return { wind: { east: copy(east), north: copy(north) } };
}

/** Copies of the planet fields the weather needs (transferable, the view keeps its own). */
export function weatherPlanetInputs(data: PlanetData): WeatherPlanetInputs {
  const f = data.fields;
  return {
    gridN: data.gridN,
    areas: data.grid.areas.slice(),
    elevation: f.elevation.slice(),
    temperature: [
      f.temperatureSpring.slice(),
      f.temperatureSummer.slice(),
      f.temperatureAutumn.slice(),
      f.temperatureWinter.slice(),
    ],
    precipitation: [
      f.precipitationSpring.slice(),
      f.precipitationSummer.slice(),
      f.precipitationAutumn.slice(),
      f.precipitationWinter.slice(),
    ],
    precipitationAnnual: f.precipitationAnnual.slice(),
    flowTo: f.flowTo.slice(),
    river: f.river.slice(),
    ...seasonalWindInputs(data),
  };
}

function inputTransferables(p: WeatherPlanetInputs): ArrayBuffer[] {
  return [
    p.areas,
    p.elevation,
    ...p.temperature,
    ...p.precipitation,
    p.precipitationAnnual,
    p.flowTo,
    p.river,
    ...(p.wind ? [...p.wind.east, ...p.wind.north] : []),
  ].map((a) => a.buffer as ArrayBuffer);
}

export function createWeatherClient(options: WeatherClientOptions): WeatherClient {
  let worker: WeatherWorkerLike | null = null;
  let grid: PlanetGrid | null = null;
  let altitudeKm: Float32Array | null = null;
  let stepTicks = options.params?.stepTicks ?? 10;
  let previous: WeatherSnapshot | null = null;
  let current: WeatherSnapshot | null = null;
  let rivers: RiverSnapshot | null = null;
  let view: WeatherView | null = null;
  let queue: WeatherEvent[] = [];
  let postedStep = -1;
  let lastTarget = -1;
  let doneStep = -1;
  let stepMs = Number.NaN;
  let places: readonly WatchedPlace[] = [];
  let reports: HourReport[] = [];
  let failed = false;
  /** How long the sim has waited without a word from the worker, and when it last asked. */
  let waitedMs = 0;
  let askedAt: number | null = null;
  const now = options.now ?? (() => performance.now());
  const begun = options.memory?.tick ?? options.startTick;

  /** From now on there is no worker: what is shown stays, and nobody waits. */
  const giveUp = (why: string): void => {
    if (failed) return;
    failed = true;
    console.error(`[weather] worker given up: ${why}`);
    stop();
  };
  const stop = (): void => {
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
    worker = null;
  };

  const rebuildView = (): void => {
    if (!grid || !altitudeKm || !current || !previous) return;
    view = { grid, altitudeKm, previous, current, rivers };
    options.onView?.(view);
  };

  const onMessage = (msg: WeatherWorkerResponse): void => {
    waitedMs = 0;
    if (msg.type === 'ready') {
      grid = PlanetGrid.fromBuffers(msg.grid);
      altitudeKm = msg.altitudeKm;
      stepTicks = msg.stepTicks;
      options.onReady?.(msg.initMs);
    } else if (msg.type === 'update') {
      for (const e of msg.events) queue.push(e);
      doneStep = msg.step;
      if (Number.isFinite(msg.stepMs)) stepMs = msg.stepMs;
      let changed = false;
      if (msg.snapshot) {
        previous = current ?? msg.snapshot;
        current = msg.snapshot;
        changed = true;
      }
      if (msg.rivers) {
        rivers = msg.rivers;
        changed = true;
      }
      if (changed) rebuildView();
    } else if (msg.type === 'progress') {
      doneStep = msg.step;
      reports.push(...msg.reports);
    } else {
      giveUp(msg.message);
    }
  };

  return {
    setPlanet(data) {
      if (worker || failed || (typeof Worker === 'undefined' && !options.createWorker)) return;
      let w: WeatherWorkerLike;
      try {
        w = (options.createWorker ?? defaultWorker)();
      } catch (err) {
        giveUp(err instanceof Error ? err.message : String(err));
        return;
      }
      worker = w;
      w.onmessage = (e) => onMessage(e.data);
      // A script that cannot be loaded gives no message.
      w.onerror = (e) => giveUp(e.message || 'it did not start');
      const planet = weatherPlanetInputs(data);
      w.postMessage(
        {
          type: 'init',
          seed: options.seed,
          startTick: options.startTick,
          memory: options.memory ?? null,
          places,
          planet,
          ...(options.params ? { params: options.params } : {}),
        },
        inputTransferables(planet),
      );
      if (lastTarget >= 0) {
        postedStep = Math.floor(lastTarget / stepTicks);
        w.postMessage({ type: 'advance', tick: lastTarget });
      }
    },
    advanceTo(tick) {
      lastTarget = tick;
      if (worker) {
        const s = Math.floor(tick / stepTicks);
        if (s > postedStep) {
          postedStep = s;
          worker.postMessage({ type: 'advance', tick });
        }
      }
      if (queue.length === 0) return [];
      const out = queue;
      queue = [];
      return out;
    },
    watch(next) {
      places = next;
      worker?.postMessage({ type: 'watch', places });
    },
    reportDue(tick) {
      const end = hourDue(tick);
      if (end === null || end <= begun) return null;
      reports = reports.filter((r) => r.tick >= end);
      const report = reports.find((r) => r.tick === end);
      if (report || !worker || doneStep * stepTicks >= end) {
        askedAt = null;
        return report ?? ordinaryHour(end);
      }
      const t = now();
      if (askedAt !== null) waitedMs += Math.min(PATIENCE_STEP_MS, Math.max(0, t - askedAt));
      askedAt = t;
      if (waitedMs < PATIENCE_MS) return undefined;
      giveUp(`no word for ${PATIENCE_MS / 1000} s`);
      return ordinaryHour(end);
    },
    getView: () => view,
    get stats(): WeatherStats {
      return {
        step: doneStep,
        lagSteps: doneStep < 0 ? 0 : Math.max(0, Math.floor(lastTarget / stepTicks) - doneStep),
        stepMs,
      };
    },
    dispose() {
      stop();
    },
  };
}
