/**
 * Faith (M4-03): what the god spends to act. Pure and deterministic, stepped from `Sim.tick()`.
 * It comes from the worship of people (M5-38, `sim/worship`), and a trickle from each effigy.
 * See docs/systems/god-powers.md, "Faith".
 */

import { TICKS_PER_HOUR } from '../clock';

/** The economy's tuning, in whole faith. */
export const FAITH_PARAMS = {
  /** Faith of a new world: always enough for the first effigy. */
  start: 100,
  /**
   * Faith each effigy yields per game hour (40 s at 1x) by itself: a trickle, so that a world
   * without people goes on. The rest comes from worship (M5-38, `WORSHIP`).
   */
  effigyPerHour: 1,
  /** The n-th effigy costs n times this, so that growing income does not speed up expansion. */
  effigyCostStep: 50,
} as const;

/**
 * Faith is counted in whole units of 1 / {@link TICKS_PER_HOUR} faith: a source of N faith per
 * hour then adds exactly N units per tick, so the sum never drifts, does not depend on how ticks
 * are batched, and is saved as one integer.
 */
export const FAITH_UNITS = TICKS_PER_HOUR;

/** Faith per game hour from `effigies` effigies. */
export function effigyFaithPerHour(effigies: number): number {
  return effigies * FAITH_PARAMS.effigyPerHour;
}

/** Cost in faith of the next effigy when `effigies` already stand. */
export function effigyCost(effigies: number): number {
  return (effigies + 1) * FAITH_PARAMS.effigyCostStep;
}

/** Ticks of income at `perHour` until `units` pay for `cost`: 0 = now, Infinity = never. */
export function ticksUntilAffordable(units: number, perHour: number, cost: number): number {
  const missing = cost * FAITH_UNITS - units;
  if (missing <= 0) return 0;
  return perHour > 0 ? Math.ceil(missing / perHour) : Infinity;
}

/** The god's store of faith. Costs and rates are whole numbers of faith. */
export interface FaithStore {
  /** The exact amount in {@link FAITH_UNITS}ths, an integer >= 0: all there is to save. */
  readonly units: number;
  canAfford(cost: number): boolean;
  /** Takes `cost`, or returns false and takes nothing when there is too little. */
  spend(cost: number): boolean;
  /** Adds `amount` faith at once, e.g. a price given back. */
  refund(amount: number): void;
  /** One tick of income at `perHour`. */
  accrue(perHour: number): void;
  /** Adds whole {@link FAITH_UNITS}ths: what worship brings (M5-38). */
  gain(units: number): void;
}

/** A store holding `units` (default {@link FAITH_PARAMS}`.start`). */
export function createFaithStore(units: number = FAITH_PARAMS.start * FAITH_UNITS): FaithStore {
  if (!Number.isSafeInteger(units) || units < 0) {
    throw new RangeError(`faith units must be an integer >= 0, got ${units}`);
  }
  let held = units;
  const unitsOf = (cost: number): number => {
    // A negative cost would create faith, a fraction would end the exact count.
    if (!Number.isInteger(cost) || cost < 0) {
      throw new RangeError(`a faith cost must be an integer >= 0, got ${cost}`);
    }
    return cost * FAITH_UNITS;
  };
  const canAfford = (cost: number): boolean => held >= unitsOf(cost);
  return {
    get units() {
      return held;
    },
    canAfford,
    spend(cost) {
      if (!canAfford(cost)) return false;
      held -= cost * FAITH_UNITS;
      return true;
    },
    refund(amount) {
      held += unitsOf(amount);
    },
    accrue(perHour) {
      held += perHour;
    },
    gain(units) {
      if (!Number.isInteger(units) || units < 0) {
        throw new RangeError(`faith comes in whole units, got ${units}`);
      }
      held += units;
    },
  };
}
