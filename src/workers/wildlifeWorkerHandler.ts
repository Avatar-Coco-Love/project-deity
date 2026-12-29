/**
 * The wildlife worker's message handling (M3-07), separated from the `self` binding so it is
 * testable in node. Like the weather's: steps run toward the target in slices of at most
 * `SLICE_MS`, and the state is posted at most every `SNAPSHOT_INTERVAL_MS`. Timing decides only
 * how often the display gets a snapshot, never which steps are computed.
 */

import {
  type WildlifePlanetFields,
  WILDLIFE_PLANET_FIELDS,
  wildlifePlanetInputs,
} from '../sim/wildlife/habitat';
import { type WildlifeModel, createWildlifeModel } from '../sim/wildlife/model';
import { DEFAULT_WILDLIFE_PARAMS } from '../sim/wildlife/params';
import { herdSnapshotOf, populationsOf } from '../sim/wildlife/view';
import type { WeatherHandlerDeps } from './weatherWorkerHandler';
import type {
  WildlifeInitMessage,
  WildlifeWorkerRequest,
  WildlifeWorkerResponse,
} from './wildlifeProtocol';

/** Longest run of steps before yielding to the message queue (ms). */
const SLICE_MS = 12;
/** States are posted at most this often (ms of real time). */
const WILDLIFE_SNAPSHOT_INTERVAL_MS = 200;

export function createWildlifeWorkerHandler(
  post: (message: WildlifeWorkerResponse, transfer?: Transferable[]) => void,
  deps: WeatherHandlerDeps,
): (req: WildlifeWorkerRequest) => void {
  let model: WildlifeModel | null = null;
  let begun: WildlifeInitMessage | null = null;
  const fields: Partial<WildlifePlanetFields> = {};
  let targetTick = 0;
  let running = false;
  let flushPending = false;
  let postedAt = -Infinity;
  let postedVersion = -1;
  let ms: number[] = [];

  const flush = (m: WildlifeModel): void => {
    const wait = WILDLIFE_SNAPSHOT_INTERVAL_MS - (deps.now() - postedAt);
    if (wait > 0) {
      if (flushPending) return;
      flushPending = true;
      deps.schedule(() => {
        flushPending = false;
        flush(model ?? m);
      }, wait);
      return;
    }
    const herds = herdSnapshotOf(m);
    const populations = m.populationVersion === postedVersion ? null : populationsOf(m);
    const { ids, species, sizes, positions, headings, states } = herds;
    const arrays = [
      ids,
      species,
      sizes,
      positions,
      headings,
      states,
      ...(populations ? [populations] : []),
    ];
    post(
      {
        type: 'update',
        step: m.step,
        tick: m.tick,
        herds,
        ...(populations ? { populations } : {}),
        stepMs: ms.length > 0 ? ms.reduce((a, b) => a + b, 0) / ms.length : Number.NaN,
        stepMaxMs: ms.length > 0 ? Math.max(...ms) : Number.NaN,
      },
      arrays.map((a) => a.buffer as ArrayBuffer),
    );
    postedAt = deps.now();
    postedVersion = m.populationVersion;
    ms = [];
  };

  const behind = (m: WildlifeModel): boolean =>
    m.step < Math.floor(targetTick / m.params.stepTicks);

  const run = (m: WildlifeModel): void => {
    const start = deps.now();
    let t = start;
    while (behind(m) && t - start < SLICE_MS) {
      m.advance();
      const now = deps.now();
      ms.push(now - t);
      t = now;
    }
    flush(m);
    running = behind(m);
    if (running) deps.schedule(() => run(m), 0);
  };

  const wake = (): void => {
    const m = model;
    if (!m || running || !behind(m)) return;
    running = true;
    deps.schedule(() => run(m), 0);
  };

  const build = (req: WildlifeInitMessage): WildlifeModel => {
    const params = req.params ?? DEFAULT_WILDLIFE_PARAMS;
    begun = req;
    return createWildlifeModel({
      seed: req.seed,
      planet: wildlifePlanetInputs(req.gridN, fields as WildlifePlanetFields),
      startStep: Math.floor(req.startTick / params.stepTicks),
      params,
      ...(req.villages ? { villages: req.villages } : {}),
    });
  };

  return (req) => {
    try {
      if (req.type === 'fields') {
        Object.assign(fields, req.fields);
      } else if (req.type === 'init') {
        const t0 = deps.now();
        const missing = WILDLIFE_PLANET_FIELDS.filter((name) => !fields[name]);
        if (missing.length > 0) throw new Error(`missing planet fields: ${missing.join(', ')}`);
        model = build(req);
        // The model keeps its grid: the main thread gets copies.
        const g = model.grid.toBuffers();
        const grid = {
          n: g.n,
          centers: g.centers.slice(),
          areas: g.areas.slice(),
          neighbours: g.neighbours.slice(),
          edgeTau: g.edgeTau.slice(),
        };
        post({ type: 'ready', grid, initMs: deps.now() - t0 }, [
          grid.centers.buffer,
          grid.areas.buffer,
          grid.neighbours.buffer,
          grid.edgeTau.buffer,
        ]);
        flush(model);
        wake();
      } else if (req.type === 'villages') {
        if (!model || !begun) throw new Error('villages before init');
        if (req.change.step === 0) {
          // Known at the start tick, but told after `init`: begin again as if it had come along.
          model = build({ ...begun, villages: [...(begun.villages ?? []), req.change] });
          postedVersion = -1;
          flush(model);
        } else model.setVillages(req.change);
      } else {
        targetTick = Math.max(targetTick, req.tick);
        wake();
      }
    } catch (err) {
      post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  };
}
