/**
 * Main-thread client of the wildlife worker (M3-07): a `WildlifeSystem` the sim advances every
 * tick. It posts a new target only when the step index changes and keeps the latest two
 * snapshots. The planet fields are copied and sent one per task, so the start costs no long
 * frame. Before `setPlanet` it does nothing.
 */

import type { Tick } from '../shared/types';
import { WILDLIFE_PLANET_FIELDS, type WildlifePlanetFields } from '../sim/wildlife/habitat';
import { type VillageChange, villageStepAt } from '../sim/wildlife/keepOut';
import { DEFAULT_WILDLIFE_PARAMS, type WildlifeParams } from '../sim/wildlife/params';
import type { WildlifeStats, WildlifeSystem } from '../sim/wildlife/system';
import type { WildlifeView } from '../sim/wildlife/view';
import type { PlanetData } from '../world/planet';
import { PlanetGrid } from '../world/planetGrid';
import type { WildlifeWorkerRequest, WildlifeWorkerResponse } from './wildlifeProtocol';

/** The slice of `Worker` the client uses (tests pass a fake). */
export interface WildlifeWorkerLike {
  onmessage: ((e: MessageEvent<WildlifeWorkerResponse>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  postMessage(message: WildlifeWorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
}

export interface WildlifeClientOptions {
  readonly seed: number | string;
  /** The sim's start tick (the wildlife's origin). */
  readonly startTick: Tick;
  readonly params?: WildlifeParams;
  /** Worker factory; default spawns `wildlifeWorker.ts` as a module worker. */
  readonly createWorker?: () => WildlifeWorkerLike;
  /** Runs a task later (default `setTimeout` 0). */
  readonly defer?: (task: () => void) => void;
  /** Called with the first view and the worker's set-up time (ms). */
  readonly onReady?: (view: WildlifeView, initMs: number) => void;
}

export interface WildlifeClient extends WildlifeSystem {
  /** Starts the wildlife of the generated planet (copies the fields it needs to the worker). */
  setPlanet(data: PlanetData): void;
}

function defaultWorker(): WildlifeWorkerLike {
  return new Worker(new URL('./wildlifeWorker.ts', import.meta.url), {
    type: 'module',
    name: 'wildlife',
  }) as WildlifeWorkerLike;
}

export function createWildlifeClient(options: WildlifeClientOptions): WildlifeClient {
  const { stepTicks } = options.params ?? DEFAULT_WILDLIFE_PARAMS;
  const defer = options.defer ?? ((task) => void setTimeout(task, 0));
  let worker: WildlifeWorkerLike | null = null;
  let grid: PlanetGrid | null = null;
  let initMs = Number.NaN;
  let view: WildlifeView | null = null;
  let targetStep = -1;
  /** Changes of the settlements until the worker has its `init`, which takes them along. */
  let early: VillageChange[] | null = [];
  let stepMs = Number.NaN;
  let stepMaxMs = Number.NaN;

  const onMessage = (msg: WildlifeWorkerResponse): void => {
    if (msg.type === 'ready') {
      grid = PlanetGrid.fromBuffers(msg.grid);
      initMs = msg.initMs;
    } else if (msg.type === 'update') {
      const populations = msg.populations ?? view?.current.populations;
      if (!grid || !populations) return;
      if (Number.isFinite(msg.stepMs)) ({ stepMs, stepMaxMs } = msg);
      const current = { step: msg.step, tick: msg.tick, populations, herds: msg.herds };
      const first = view === null;
      view = { grid, previous: view?.current ?? current, current };
      if (first) options.onReady?.(view, initMs);
    } else {
      console.error(`[wildlife] worker error: ${msg.message}`);
    }
  };

  return {
    setPlanet(data) {
      if (worker || (typeof Worker === 'undefined' && !options.createWorker)) return;
      const w = (options.createWorker ?? defaultWorker)();
      worker = w;
      w.onmessage = (e) => onMessage(e.data);
      w.onerror = (e) => console.error(`[wildlife] worker failed: ${e.message}`);
      let sent = 0;
      const send = (): void => {
        if (worker !== w) return; // disposed
        const name = WILDLIFE_PLANET_FIELDS[sent++];
        if (name) {
          const copy = data.fields[name].slice();
          const fields: Partial<WildlifePlanetFields> = { [name]: copy };
          w.postMessage({ type: 'fields', fields }, [copy.buffer as ArrayBuffer]);
          defer(send);
          return;
        }
        const { seed, startTick, params } = options;
        const { gridN } = data;
        w.postMessage({
          type: 'init',
          seed,
          startTick,
          gridN,
          ...(params ? { params } : {}),
          ...(early && early.length > 0 ? { villages: early } : {}),
        });
        early = null;
      };
      defer(send);
      if (targetStep >= 0) w.postMessage({ type: 'advance', tick: targetStep * stepTicks });
    },
    advanceTo(tick) {
      const step = Math.floor(tick / stepTicks);
      if (step <= targetStep) return;
      targetStep = step;
      worker?.postMessage({ type: 'advance', tick });
    },
    setVillages(tick, homes) {
      // What is known at the start is there from the first moment: nothing was computed yet.
      const step = tick <= options.startTick ? 0 : villageStepAt(tick, stepTicks);
      const change = { step, homes: homes.map(({ x, y, z }) => ({ x, y, z })) };
      if (early) early.push(change);
      else worker?.postMessage({ type: 'villages', change });
    },
    getView: () => view,
    get stats(): WildlifeStats {
      const step = view?.current.step ?? -1;
      return { step, lagSteps: step < 0 ? 0 : Math.max(0, targetStep - step), stepMs, stepMaxMs };
    },
    dispose() {
      if (!worker) return;
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      worker = null;
    },
  };
}
