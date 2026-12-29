/**
 * The five needs of a person (M5-05): whole numbers from 0 (satisfied) up, in steps of 50 ticks.
 * Hunger and thirst are the food and water a person has gone without: a meal takes exactly that
 * from the stores. In a dry spell they need more water than on other days. See docs/ARCHITECTURE.md, "Needs and the day".
 */

import { APPETITE, COLD, PER_STEP } from './params';
import type { Wet } from './shelter';

/** Need ids: the index in {@link Needs}. Saved: append new ones at the end. */
export const Need = { Hunger: 0, Thirst: 1, Rest: 2, Warmth: 3, Company: 4 } as const;
export type Need = (typeof Need)[keyof typeof Need];

/**
 * What people can pray for: a need of the body, or something else that a village lacks (M5-40), from
 * 16 up. Saved in events: append only, at most {@link MAX_PLEA}.
 */
export const Plea = {
  Water: Need.Thirst,
  /** A way to the water that somebody with full jars can go. */
  Way: 16,
  /** Somebody of theirs who is out in the wild and does not find home (M5-58). */
  Lost: 17,
  /** Firewood: theirs is burnt, and the hearth is cold (M5-59). */
  Wood: 18,
} as const;
export type Plea = (typeof Plea)[keyof typeof Plea];
export const MAX_PLEA = 63;

/** By {@link Need}, each from 0 to `NEEDS[need].full`. */
export type Needs = readonly number[];

export interface NeedInfo {
  /** What a person says is the matter: `because of hunger`. */
  readonly name: string;
  /** It does not grow beyond this. */
  readonly full: number;
  /** From here on it breaks the schedule. */
  readonly urgent: number;
  /** Then it is seen to until it is down to this, so nobody runs to and fro between two needs. */
  readonly eased: number;
}

/** By {@link Need}. A day has 192 steps, an hour 8. */
export const NEEDS: readonly NeedInfo[] = [
  { name: 'hunger', full: 288, urgent: 216, eased: 24 },
  { name: 'thirst', full: 144, urgent: 108, eased: 16 },
  { name: 'tiredness', full: 240, urgent: 200, eased: 104 },
  { name: 'cold', full: 96, urgent: 72, eased: 16 },
  { name: 'loneliness', full: 192, urgent: 144, eased: 48 },
];

/** Where somebody is while a step passes. */
export interface Surroundings {
  readonly asleep: boolean;
  readonly indoors: boolean;
  /** At a fire that burns. */
  readonly byFire: boolean;
  /** Small, or old. */
  readonly weak: boolean;
  readonly airC: number;
  /** What falls on whoever is outside. */
  readonly wet: Wet;
  /** A dry spell is on. */
  readonly dry: boolean;
  /** What the others around them, or being alone, add. */
  readonly company: number;
}

/** What a step of being outside in this air adds to the cold. */
export function coldPerStep(airC: number, wet: Wet = null): number {
  const { comfortC, perC, fastest, chillC, wetLeast } = COLD;
  if (wet !== null) return Math.max(wetLeast, coldPerStep(airC - chillC[wet]));
  if (airC >= comfortC) return PER_STEP.warmWeather;
  return Math.min(fastest, Math.ceil((comfortC - airC) / perC));
}

/** The needs a step later. */
export function needsAfter(needs: Needs, s: Surroundings): Needs {
  const awake = s.weak ? PER_STEP.awakeWeak : PER_STEP.awake;
  const warmth = s.byFire
    ? PER_STEP.byFire
    : s.indoors
      ? PER_STEP.indoors
      : coldPerStep(s.airC, s.wet);
  const change = [
    PER_STEP.hunger,
    s.dry && !s.indoors && !s.asleep ? PER_STEP.thirstDry : PER_STEP.thirst,
    s.asleep ? PER_STEP.asleep : awake,
    warmth,
    s.company,
  ];
  return Object.freeze(
    NEEDS.map(({ full }, i) =>
      Math.min(full, Math.max(0, (needs[i] as number) + (change[i] as number))),
    ),
  );
}

/** The need that breaks the schedule, the one nearest to its end first; null for none. */
export function urgentNeed(
  needs: Needs,
  asleep: boolean,
  canEase: (need: Need) => boolean,
): Need | null {
  let worst: Need | null = null;
  let most = 0;
  NEEDS.forEach(({ urgent, full }, i) => {
    const level = needs[i] as number;
    // Only the worst wakes a sleeper.
    if (level < (asleep ? full : urgent) || level / full <= most || !canEase(i as Need)) return;
    worst = i as Need;
    most = level / full;
  });
  return worst;
}

/** What is due in free time before it is urgent: a meal, else a drink. */
export function appetite(needs: Needs): Need | null {
  if ((needs[Need.Hunger] as number) >= APPETITE.hunger) return Need.Hunger;
  return (needs[Need.Thirst] as number) >= APPETITE.thirst ? Need.Thirst : null;
}

function fail(what: string): never {
  throw new RangeError(what);
}

/** Checked, frozen copy of what a save holds. */
export function readNeeds(raw: unknown): Needs {
  if (!Array.isArray(raw) || raw.length !== NEEDS.length) return fail('needs');
  const levels = Array.from(raw as unknown[], (x, i) =>
    typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= (NEEDS[i] as NeedInfo).full
      ? x
      : fail('needs'),
  );
  return Object.freeze(levels);
}
