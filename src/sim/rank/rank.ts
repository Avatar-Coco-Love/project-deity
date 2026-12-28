/**
 * The god's power and rank (M5-39). Power is how deeply people believe, not something to spend; the
 * rank is the highest it ever led to and never falls. Pure. See docs/systems/god-powers.md, "Power
 * and rank".
 */

import { RANKS, type Rank } from '../../shared/rank';
import type { Tick } from '../../shared/types';
import type { Felt } from '../beliefs';
import { type People, isAdult } from '../people';
import type { Worship } from '../worship';
import { RANK } from './params';

/** What a world was made with, for good (M5-39). Plain data, saved. */
export interface WorldRules {
  /** It was there before there were ranks: the camera rises as high as it likes. */
  readonly isZoomWhole: boolean;
  /** An effigy stood there when it began. Another may only be raised from the village rank on. */
  readonly startsWithEffigy: boolean;
}

/** Of a new world without anything in it. */
export const NEW_WORLD_RULES: WorldRules = Object.freeze({
  isZoomWhole: false,
  startsWithEffigy: false,
});

export function isRank(x: unknown): x is Rank {
  return RANKS.some((rank) => rank === x);
}

/** The devotion of the adults, added up; `felt`: of each of `people.persons`, in that order. */
export function powerOf({ persons }: People, felt: readonly Felt[], tick: Tick): number {
  const all = persons.reduce(
    (sum, p, i) => (isAdult(p, tick) ? sum + (felt[i]?.devotion ?? 0) : sum),
    0,
  );
  return all / RANK.devotionPerPower;
}

/** The rank after `rank` with so much power; `rank` itself if it does not lead higher. */
export function rankWith(power: number, rank: Rank): Rank {
  let best = rank;
  for (const next of RANKS.slice(RANKS.indexOf(rank) + 1))
    if (power >= RANK.from[next]) best = next;
  return best;
}

/** Checked, frozen copy of what a save holds. Throws on anything malformed. */
export function readRules(raw: unknown): WorldRules {
  const { isZoomWhole, startsWithEffigy } = (raw ?? {}) as Record<string, unknown>;
  if (typeof isZoomWhole !== 'boolean' || typeof startsWithEffigy !== 'boolean') {
    throw new RangeError('world rules');
  }
  return Object.freeze({ isZoomWhole, startsWithEffigy });
}

/**
 * Whether the god may rise at `tick`: it is when a worship is over that they grow, so not before the
 * first, nor while people are at prayer.
 */
export function isTimeToRise(worships: readonly Worship[], tick: Tick): boolean {
  return (
    tick % RANK.stepTicks === 0 &&
    worships.length > 0 &&
    worships.every((w) => tick - w.to >= RANK.quietTicks)
  );
}
