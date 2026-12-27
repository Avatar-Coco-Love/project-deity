/**
 * Fixed-timestep driver (M2-08): turns real frame time into sim ticks. Pure (no rAF, no
 * wall-clock reads: the caller passes the frame's `dt`), so the accumulator logic is tested
 * headless; the render loop calls {@link SimDriver.frame} once per animation frame.
 *
 * - Ticks run at `SIM_TICKS_PER_SECOND` x the sim's time speed: `acc += dt * tps * speed`, run
 *   `floor(acc)` ticks, keep the fraction as {@link FixedStep.alpha} for render interpolation
 *   (the sun moves smoothly between ticks: render at `tick + alpha`).
 * - Catch-up clamp: `dt` is capped at {@link MAX_FRAME_SECONDS} (and negative / NaN `dt` counts as
 *   0), so a backgrounded tab or a long frame never makes the sim spiral to catch up; time just
 *   runs slower for that frame.
 * - Paused (speed 0): no ticks accumulate and `alpha` holds; the driver still calls `sim.tick()`
 *   once per frame so queued commands (e.g. unpause) are applied (a paused tick does not advance).
 * - Waiting (M5-36): if a tick does not move the clock although it runs, the sim waits for a worker,
 *   whose answer cannot arrive within this frame: the other ticks of the frame are dropped, the
 *   picture stands still just before the next tick, and each frame tries once more.
 * See docs/ARCHITECTURE.md, "Simulation loop".
 */

import { SIM_TICKS_PER_SECOND } from '../shared/constants';
import type { Sim } from './sim';

/** Most real time (seconds) one frame may feed into the sim. */
export const MAX_FRAME_SECONDS = 0.25;

/** Just short of a tick, but for more than the epsilon below. */
const HELD = 1 - 1e-6;

/** The accumulator. */
export interface FixedStep {
  /** Adds a frame of `dtSeconds` at time speed `speed` and returns how many ticks to run now. */
  advance(dtSeconds: number, speed: number): number;
  /** The sim could not go on: stands still just before the next tick, which is due in any frame. */
  hold(): void;
  /** Fraction of the next tick already elapsed, in [0, 1). */
  readonly alpha: number;
}

export interface FixedStepOptions {
  /** Ticks per second at 1x. Default `SIM_TICKS_PER_SECOND`. */
  readonly ticksPerSecond?: number;
  /** Catch-up clamp on one frame's `dt`. Default {@link MAX_FRAME_SECONDS}. */
  readonly maxFrameSeconds?: number;
}

export function createFixedStep(options: FixedStepOptions = {}): FixedStep {
  const tps = options.ticksPerSecond ?? SIM_TICKS_PER_SECOND;
  const maxDt = options.maxFrameSeconds ?? MAX_FRAME_SECONDS;
  let acc = 0;
  return {
    advance(dtSeconds, speed) {
      const dt = dtSeconds > 0 ? Math.min(dtSeconds, maxDt) : 0; // NaN -> 0
      if (!(speed > 0)) return 0;
      acc += dt * tps * speed;
      // The epsilon absorbs float drift (60 frames of 1/60 s must give exactly 10 ticks).
      const n = Math.floor(acc + 1e-9);
      acc = Math.max(0, acc - n);
      return n;
    },
    hold() {
      acc = HELD;
    },
    get alpha() {
      return acc;
    },
  };
}

/** Steps a {@link Sim} from frame time. */
export interface SimDriver {
  /** Runs the ticks due for a frame of `dtSeconds`; returns how many advanced the clock. */
  frame(dtSeconds: number): number;
  /** Fractional tick to render at: `getView().tick + alpha` (alpha holds while paused). */
  readonly renderTick: number;
  readonly alpha: number;
}

export function createSimDriver(sim: Sim, options: FixedStepOptions = {}): SimDriver {
  const step = createFixedStep(options);
  return {
    frame(dtSeconds) {
      const { tick: t0, timeSpeed: speed } = sim.getView();
      const n = step.advance(dtSeconds, speed);
      if (speed === 0) sim.tick(); // applies queued commands; a paused tick does not advance
      for (let i = 0; speed !== 0 && i < n; i++) {
        const before = sim.getView();
        sim.tick();
        const after = sim.getView();
        if (after.tick > before.tick) continue;
        if (!after.paused) step.hold();
        break;
      }
      return sim.getView().tick - t0;
    },
    get renderTick() {
      return sim.getView().tick + step.alpha;
    },
    get alpha() {
      return step.alpha;
    },
  };
}
