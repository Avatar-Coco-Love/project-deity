/**
 * The weather worker's message handling (M2-10), separated from the `self` binding so it is
 * testable in node. It owns the model: on `init` it builds the weather grid, resamples the
 * climate and cold-starts the model; on `advance` it computes steps toward the target in slices
 * of at most `SLICE_MS` (yielding between slices so new targets arrive), posting events with
 * every slice, how far it is with the reports of the hours that ended (M5-36), and snapshots at most every `SNAPSHOT_INTERVAL_MS`. Which steps exist never
 * depends on timing: only how often the display gets a snapshot does.
 */

import type { WeatherEvent } from '../shared/events';
import { resampleClimate } from '../sim/weather/climate';
import { createWeatherModel, type WeatherModel } from '../sim/weather/model';
import { DEFAULT_WEATHER_PARAMS } from '../sim/weather/params';
import type { HourReport } from '../sim/weather/report';
import { type SkyWatch, createSkyWatch } from '../sim/weather/skyWatch';
import { buildTextureStencil, type TextureStencil } from '../sim/weather/texture';
import {
  riverSnapshotOf,
  snapshotOf,
  snapshotTransferables,
  type RiverSnapshot,
  type WeatherSnapshot,
} from '../sim/weather/view';
import { createPlanetGrid } from '../world/planetGrid';
import type {
  WeatherUpdateMessage,
  WeatherWorkerRequest,
  WeatherWorkerResponse,
} from './weatherProtocol';

/** Longest run of steps before yielding to the message queue (ms). */
const SLICE_MS = 12;
/** Snapshots are posted at most this often (ms of real time). */
export const SNAPSHOT_INTERVAL_MS = 200;
/** River snapshots (98k cells) are posted at most this often (ms). */
const RIVER_INTERVAL_MS = 1000;

export interface WeatherHandlerDeps {
  now(): number;
  /** Runs `fn` after `ms` (a macrotask, so queued messages are handled first). */
  schedule(fn: () => void, ms: number): void;
}

export type WeatherPostFn = (message: WeatherWorkerResponse, transfer?: Transferable[]) => void;

export function createWeatherWorkerHandler(
  post: WeatherPostFn,
  deps: WeatherHandlerDeps,
): (req: WeatherWorkerRequest) => void {
  let model: WeatherModel | null = null;
  let stencil: TextureStencil | null = null;
  let target = -1;
  let running = false;
  let flushPending = false;
  let lastSnapshot = -Infinity;
  let lastRivers = -Infinity;
  let riverTick = -1;
  let events: WeatherEvent[] = [];
  let sky: SkyWatch | null = null;
  let reports: HourReport[] = [];
  let stepMsSum = 0;
  let stepCount = 0;

  const flush = (force: boolean): void => {
    const m = model;
    const tex = stencil;
    if (!m || !tex) return;
    const now = deps.now();
    const snapDue = force || now - lastSnapshot >= SNAPSHOT_INTERVAL_MS;
    if (!snapDue && events.length === 0) {
      if (!flushPending) {
        flushPending = true;
        deps.schedule(
          () => {
            flushPending = false;
            flush(false);
          },
          SNAPSHOT_INTERVAL_MS - (now - lastSnapshot),
        );
      }
      return;
    }
    const transfer: Transferable[] = [];
    let snapshot: WeatherSnapshot | undefined;
    let rivers: RiverSnapshot | undefined;
    if (snapDue) {
      snapshot = snapshotOf(m, tex);
      transfer.push(...snapshotTransferables(snapshot));
      lastSnapshot = now;
      if (m.riverTick !== riverTick && (force || now - lastRivers >= RIVER_INTERVAL_MS)) {
        rivers = riverSnapshotOf(m) ?? undefined;
        if (rivers) {
          transfer.push(
            rivers.flowFactor.buffer as ArrayBuffer,
            rivers.flood.buffer as ArrayBuffer,
          );
          lastRivers = now;
          riverTick = m.riverTick;
        }
      }
    } else if (!flushPending) {
      flushPending = true;
      deps.schedule(
        () => {
          flushPending = false;
          flush(false);
        },
        SNAPSHOT_INTERVAL_MS - (now - lastSnapshot),
      );
    }
    const msg: WeatherUpdateMessage = {
      type: 'update',
      step: m.step,
      target,
      events,
      stepMs: stepCount > 0 ? stepMsSum / stepCount : Number.NaN,
      ...(snapshot ? { snapshot } : {}),
      ...(rivers ? { rivers } : {}),
    };
    events = [];
    stepMsSum = 0;
    stepCount = 0;
    post(msg, transfer);
  };

  const step = (m: WeatherModel): readonly WeatherEvent[] => {
    const now = m.advance();
    const report = sky?.look();
    if (report) reports.push(report);
    return now;
  };
  const tellProgress = (m: WeatherModel): void => {
    // Copied, not transferred: the model keeps its memory.
    post({ type: 'progress', step: m.step, reports });
    reports = [];
  };

  const run = (): void => {
    running = false;
    const m = model;
    if (!m || m.step >= target) return;
    const t0 = deps.now();
    let t = t0;
    while (m.step < target && t - t0 < SLICE_MS) {
      const s0 = t;
      for (const e of step(m)) events.push(e);
      t = deps.now();
      stepMsSum += t - s0;
      stepCount++;
    }
    const behind = m.step < target;
    tellProgress(m);
    flush(false);
    if (behind) {
      running = true;
      deps.schedule(run, 0);
    }
  };

  return (req) => {
    try {
      if (req.type === 'init') {
        const t0 = deps.now();
        const params = req.params ?? DEFAULT_WEATHER_PARAMS;
        const grid = createPlanetGrid(params.gridN);
        const climate = resampleClimate(req.planet, params.gridN);
        const { memory } = req;
        const m = createWeatherModel({
          seed: req.seed,
          grid,
          climate,
          planet: req.planet,
          startStep: Math.floor((memory?.tick ?? req.startTick) / params.stepTicks),
          cells: memory?.cells ?? null,
          params,
        });
        model = m;
        sky = createSkyWatch(m);
        sky.watch(req.places);
        // At most an hour and a bit; its events were told when it was first lived through.
        while ((m.step + 1) * params.stepTicks <= req.startTick) step(m);
        stencil = buildTextureStencil(grid);
        target = Math.max(target, m.step);
        const b = grid.toBuffers();
        const buffers = {
          n: b.n,
          centers: b.centers.slice(),
          areas: b.areas.slice(),
          neighbours: b.neighbours.slice(),
          edgeTau: b.edgeTau.slice(),
        };
        const altitudeKm = climate.altitudeKm.slice();
        post(
          {
            type: 'ready',
            grid: buffers,
            altitudeKm,
            stepTicks: params.stepTicks,
            initMs: deps.now() - t0,
          },
          [
            buffers.centers.buffer,
            buffers.areas.buffer,
            buffers.neighbours.buffer,
            buffers.edgeTau.buffer,
            altitudeKm.buffer,
          ],
        );
        tellProgress(m);
        flush(true);
        if (m.step < target && !running) {
          running = true;
          deps.schedule(run, 0);
        }
      } else if (req.type === 'watch') {
        sky?.watch(req.places);
      } else if (req.type === 'advance') {
        const params = model?.params ?? DEFAULT_WEATHER_PARAMS;
        target = Math.max(target, Math.floor(req.tick / params.stepTicks));
        if (model && !running && model.step < target) {
          running = true;
          deps.schedule(run, 0);
        }
      }
    } catch (err) {
      post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  };
}
