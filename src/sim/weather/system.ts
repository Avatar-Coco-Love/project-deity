/**
 * The seam between the sim and the weather (M2-10): `Sim.tick()` calls
 * {@link WeatherSystem.advanceTo} after every tick and emits the returned events through
 * `Sim.on`; render and UI read {@link WeatherSystem.getView}. Two implementations: the in-process
 * one below (tests, and the fallback without `Worker`) and the worker-backed client
 * (`workers/weatherClient.ts`), which posts tick targets to the weather worker and receives
 * events and snapshots. Both give the same states and events for the same inputs; the worker's
 * only arrive later (asynchronously). See docs/ARCHITECTURE.md, "Weather".
 */

import type { WeatherEvent } from '../../shared/events';
import type { Tick } from '../../shared/types';
import type { WeatherModel } from './model';
import { type HourReport, type WatchedPlace, hourDue, ordinaryHour } from './report';
import { createSkyWatch } from './skyWatch';
import { buildTextureStencil, type TextureStencil } from './texture';
import { riverSnapshotOf, snapshotOf, type WeatherSnapshot, type WeatherView } from './view';

/** Cost and progress counters (perf HUD). */
export interface WeatherStats {
  /** Last computed step (-1 before the first). */
  readonly step: number;
  /** Steps the weather is behind the requested tick. */
  readonly lagSteps: number;
  /** Mean model step time (ms) over the recent steps where it ran (NaN when not measured). */
  readonly stepMs: number;
}

export interface WeatherSystem {
  /**
   * Requests the weather up to `tick` (every step whose tick is <= `tick`) and returns the events
   * that became available since the last call, in step order. In-process this runs the steps
   * now; the worker client only posts the target and returns what has arrived.
   */
  advanceTo(tick: Tick): readonly WeatherEvent[];
  /** The settlements whose sky is reported from now on (M5-36), instead of those before. */
  watch(places: readonly WatchedPlace[]): void;
  /**
   * The report that takes effect at `tick`, a tick or more after the last `advanceTo`; null: there is
   * none; undefined: it is still being worked out, and the clock has to wait for it. Never undefined
   * for ever: a weather that has failed reports ordinary hours.
   */
  reportDue(tick: Tick): HourReport | null | undefined;
  /** The latest snapshots, or null before the first (e.g. until the planet data exists). */
  getView(): WeatherView | null;
  readonly stats: WeatherStats;
  dispose(): void;
}

/** Weather stepped synchronously in this thread (tests, fallback). */
export function createInProcessWeather(
  model: WeatherModel,
  stencil: TextureStencil = buildTextureStencil(model.grid),
): WeatherSystem {
  const stepTicks = model.params.stepTicks;
  let current: WeatherSnapshot = snapshotOf(model, stencil);
  let previous = current;
  let view: WeatherView | null = null;
  let viewStep = model.step;
  const begun = model.tick;
  const sky = createSkyWatch(model);
  let reports: HourReport[] = [];
  return {
    advanceTo(tick) {
      const target = Math.floor(tick / stepTicks);
      if (target <= model.step) return [];
      const out: WeatherEvent[] = [];
      while (model.step < target) {
        for (const e of model.advance()) out.push(e);
        const report = sky.look();
        if (report) reports.push(report);
      }
      return out;
    },
    watch: (places) => sky.watch(places),
    reportDue(tick) {
      const end = hourDue(tick);
      if (end === null || end <= begun) return null;
      reports = reports.filter((r) => r.tick >= end);
      return reports.find((r) => r.tick === end) ?? ordinaryHour(end);
    },
    getView() {
      if (!view || viewStep !== model.step) {
        if (current.step !== model.step) {
          previous = current;
          current = snapshotOf(model, stencil);
        }
        view = {
          grid: model.grid,
          altitudeKm: model.climate.altitudeKm,
          previous,
          current,
          rivers: riverSnapshotOf(model),
        };
        viewStep = model.step;
      }
      return view;
    },
    get stats() {
      return { step: model.step, lagSteps: 0, stepMs: Number.NaN };
    },
    dispose() {},
  };
}
