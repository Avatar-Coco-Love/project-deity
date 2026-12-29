/**
 * The seam between the sim and the wildlife (M3-07), shaped like the weather's (`WeatherSystem`):
 * `Sim.tick()` calls {@link WildlifeSystem.advanceTo} after every tick and `SimView.wildlife` is
 * its latest view. The in-process one below serves tests; the app uses the worker client
 * (`workers/wildlifeClient.ts`). Both compute the same steps.
 */

import type { Vec3 } from '../../shared/math';
import type { Tick } from '../../shared/types';
import { villageStepAt } from './keepOut';
import type { WildlifeModel } from './model';
import { type WildlifeSnapshot, type WildlifeView, herdSnapshotOf, populationsOf } from './view';

export interface WildlifeStats {
  /** Last computed step (-1 before the first). */
  readonly step: number;
  readonly lagSteps: number;
  /** Mean and longest step time (ms) in the last update (NaN when not measured). */
  readonly stepMs: number;
  readonly stepMaxMs: number;
}

export interface WildlifeSystem {
  /** Requests every step whose tick is <= `tick`. */
  advanceTo(tick: Tick): void;
  /**
   * Where people live (the middles of all settlements) as of `tick` (M5-68), in force from the first
   * step after it. Called when it changes, with ticks that never go back.
   */
  setVillages(tick: Tick, homes: readonly Vec3[]): void;
  /** The latest snapshots (a new object whenever they change), or null before the first. */
  getView(): WildlifeView | null;
  readonly stats: WildlifeStats;
  dispose(): void;
}

/** Wildlife stepped synchronously in this thread. */
export function createInProcessWildlife(model: WildlifeModel): WildlifeSystem {
  const snapshot = (last: WildlifeSnapshot | null, version: number): WildlifeSnapshot => ({
    step: model.step,
    tick: model.tick,
    populations:
      last && version === model.populationVersion ? last.populations : populationsOf(model),
    herds: herdSnapshotOf(model),
  });
  let version = model.populationVersion;
  let current = snapshot(null, version);
  let view: WildlifeView = { grid: model.grid, previous: current, current };
  return {
    advanceTo(tick) {
      const target = Math.floor(tick / model.params.stepTicks);
      while (model.step < target) model.advance();
    },
    setVillages(tick, homes) {
      model.setVillages({ step: villageStepAt(tick, model.params.stepTicks), homes });
    },
    getView() {
      if (current.step !== model.step || version !== model.populationVersion) {
        const previous = current.step === model.step ? view.previous : current;
        current = snapshot(current, version);
        version = model.populationVersion;
        view = { grid: model.grid, previous, current };
      }
      return view;
    },
    get stats() {
      return { step: model.step, lagSteps: 0, stepMs: Number.NaN, stepMaxMs: Number.NaN };
    },
    dispose() {},
  };
}
