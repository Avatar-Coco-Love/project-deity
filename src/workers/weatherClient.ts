/**
 * Main-thread client of the weather worker (M2-10): a `WeatherSystem` the sim advances every
 * tick. It posts a new target only when the weather step index changes, collects the worker's
 * events (returned by the next `advanceTo`, so the sim emits them through `on`) and keeps the
 * latest two snapshots as the `WeatherView`. Before `setPlanet` it does nothing (no climate yet).
 * Main-thread cost: a message per weather step and adopting transferred arrays.
 */

import type { WeatherEvent } from '../shared/events';
import type { Tick } from '../shared/types';
import type { WeatherPlanetInputs } from '../sim/weather/climate';
import type { WeatherParams } from '../sim/weather/params';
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
  readonly params?: WeatherParams;
  /** Worker factory; default spawns `weatherWorker.ts` as a module worker. */
  readonly createWorker?: () => WeatherWorkerLike;
  /** Called when a new snapshot (or river state) arrived. */
  readonly onView?: (view: WeatherView) => void;
  /** Called once the worker is set up, with its set-up time (ms, in the worker). */
  readonly onReady?: (initMs: number) => void;
}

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

  const rebuildView = (): void => {
    if (!grid || !altitudeKm || !current || !previous) return;
    view = { grid, altitudeKm, previous, current, rivers };
    options.onView?.(view);
  };

  const onMessage = (msg: WeatherWorkerResponse): void => {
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
    } else {
      console.error(`[weather] worker error: ${msg.message}`);
    }
  };

  return {
    setPlanet(data) {
      if (worker || (typeof Worker === 'undefined' && !options.createWorker)) return;
      const w = (options.createWorker ?? defaultWorker)();
      worker = w;
      w.onmessage = (e) => onMessage(e.data);
      w.onerror = (e) => console.error(`[weather] worker failed: ${e.message}`);
      const planet = weatherPlanetInputs(data);
      w.postMessage(
        {
          type: 'init',
          seed: options.seed,
          startTick: options.startTick,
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
    getView: () => view,
    get stats(): WeatherStats {
      return {
        step: doneStep,
        lagSteps: doneStep < 0 ? 0 : Math.max(0, Math.floor(lastTarget / stepTicks) - doneStep),
        stepMs,
      };
    },
    dispose() {
      if (worker) {
        worker.onmessage = null;
        worker.onerror = null;
        worker.terminate();
        worker = null;
      }
    },
  };
}
