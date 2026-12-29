/**
 * Faith as the player reads it (M4-03), and where it comes from (M5-38). Pure, tested. The rate is per hour of the clock in the
 * clock, so it means the same at every time speed and while paused.
 */

import type { TimeSpeed } from '../shared/commands';
import { SIM_TICKS_PER_SECOND } from '../shared/constants';
import { TICKS_PER_DAY } from '../sim/clock';
import { FAITH_UNITS, ticksUntilAffordable } from '../sim/faith';
import { RAIN } from '../sim/miracles/params';
import type { FaithView } from '../sim/sim';

/** A whole amount >= 0 in at most 5 characters or so: `950`, `9,999`, `12.3k`, `4.5M`. */
export function formatFaith(amount: number): string {
  // Always rounded down: what is shown can be spent.
  const n = Math.floor(amount);
  if (n < 1000) return String(n);
  if (n < 10_000) return `${Math.floor(n / 1000)},${String(n % 1000).padStart(3, '0')}`;
  const [size, unit] = n < 1_000_000 ? [1000, 'k'] : [1_000_000, 'M'];
  const tenths = Math.floor(n / (size / 10));
  return `${Math.floor(tenths / 10)}${tenths < 1000 ? `.${tenths % 10}` : ''}${unit}`;
}

/** What the effigies bring in by themselves. */
export function formatFaithRate({ perHour }: Pick<FaithView, 'perHour'>): string {
  return `+${formatFaith(perHour)} / hour`;
}

/** A wait in real time as the player lives it, always rounded up: never promised too early. */
export function formatWait(seconds: number): string {
  if (seconds <= 10) return 'in a moment';
  if (seconds <= 50) return `in ${Math.ceil(seconds / 10) * 10} s`;
  if (seconds <= 3600) return `in ${Math.ceil(seconds / 60)} min`;
  return 'in over an hour';
}

/** What comes in. `worship`: from people (M5-38). */
type Income = Pick<FaithView, 'units' | 'perHour'> & Partial<Pick<FaithView, 'worship'>>;

/** No plan is made further ahead than this. */
const MAX_DAYS = 100;

/**
 * How long until `cost` can be paid. `about`: it counts on people who will worship as they did last
 * time; without them it is exact.
 */
export function faithWait(
  { units, perHour, worship }: Income,
  cost: number,
): { readonly ticks: number; readonly about: boolean } {
  const alone = ticksUntilAffordable(units, perHour, cost);
  if (alone === 0) return { ticks: 0, about: false };
  let missing = cost * FAITH_UNITS - units;
  for (let day = 0; day < MAX_DAYS; day++) {
    for (const next of [...(worship?.next ?? [])].sort((a, b) => a.ticks - b.ticks)) {
      const ticks = next.ticks + day * TICKS_PER_DAY;
      // The effigies alone are there before the prayer is over.
      if (missing <= perHour * ticks) {
        return { ticks: Math.ceil(missing / perHour), about: missing < cost * FAITH_UNITS - units };
      }
      missing -= day === 0 ? next.units : next.daily;
      if (missing <= perHour * ticks) return { ticks, about: true };
    }
  }
  return { ticks: alone, about: false };
}

/** `in 40 s`, or `in about 5 min` when it depends on people. */
function waitText({ ticks, about }: ReturnType<typeof faithWait>, speed: TimeSpeed): string {
  const text = formatWait(ticks / (SIM_TICKS_PER_SECOND * speed));
  return about ? text.replace(/^in (?=\d)/, 'in about ') : text;
}

/** Without the people, of whom nobody knows yet what they give, it would be far too long. */
const isUnknown = ({ worship }: Income, { ticks }: ReturnType<typeof faithWait>): boolean =>
  ticks > 0 && worship?.isNew === true;

/** From the first who begin to pray until the last are done, in ticks: more than the hour of each. */
const PRAYER_TICKS = 880;

/** What people give, in one line: `Worship: 31 pray now, +42 so far`; who only prays gives nothing. */
export function worshipText({ worship }: Pick<FaithView, 'worship'>): string {
  const { praying, visiting, units, hasPrayed } = worship;
  const all = praying + visiting;
  const who = `Worship: ${all} ${all === 1 ? 'prays' : 'pray'} now`;
  const amount = `+${formatFaith(units / FAITH_UNITS)}`;
  if (all > 0) return praying > 0 && units >= FAITH_UNITS ? `${who}, ${amount} so far` : who;
  if (units > 0) return `Worship: ${amount} at the last prayer`;
  return hasPrayed ? 'Worship: nobody is praying right now' : 'Worship: nobody prays to you yet';
}

/** `Next prayer in about 9 min`; null: they pray now, never did, or time stands still. */
export function nextPrayerText(
  { worship }: Pick<FaithView, 'worship'>,
  speed: TimeSpeed,
): string | null {
  const { praying, next } = worship;
  if (praying > 0 || speed === 0 || next.length === 0) return null;
  const ticks = Math.min(...next.map((n) => n.ticks)) - PRAYER_TICKS;
  return ticks > 0 ? `Next prayer ${waitText({ ticks, about: true }, speed)}` : null;
}

/** What faith is gathered for: the next effigy, or while the god can raise none (M5-40) a shower. */
export interface FaithGoal {
  readonly name: string;
  readonly cost: number;
  /** What it says once there is enough. */
  readonly now: string;
}

export const faithGoal = (canRaiseEffigies: boolean, effigyCost: number): FaithGoal =>
  canRaiseEffigies
    ? { name: 'Next effigy', cost: effigyCost, now: 'can be raised now' }
    : { name: 'Rain', cost: RAIN.cost, now: 'can fall now' };

/** What it costs and when it can be paid, at the time speed that is on. */
export interface FaithOffer {
  /** `Next effigy: 100 faith`. */
  readonly cost: string;
  /** `can be raised now`, `in 2 min` or `waits while paused`. */
  readonly when: string;
  readonly ready: boolean;
}

export function faithOffer(income: Income, goal: FaithGoal, speed: TimeSpeed): FaithOffer {
  const wait = faithWait(income, goal.cost);
  const { ticks } = wait;
  const when =
    ticks === 0
      ? goal.now
      : ticks === Infinity
        ? 'no faith comes in'
        : speed === 0
          ? 'waits while paused'
          : isUnknown(income, wait)
            ? 'too early to say when'
            : waitText(wait, speed);
  return { cost: `${goal.name}: ${formatFaith(goal.cost)} faith`, when, ready: ticks === 0 };
}

export function hasFaithFor({ units }: Pick<FaithView, 'units'>, cost: number): boolean {
  return ticksUntilAffordable(units, 0, cost) === 0;
}

/** How long until `cost` can be paid, as a sentence after "Not enough faith." */
export function waitSentence(income: Income, cost: number, speed: TimeSpeed): string {
  const wait = faithWait(income, cost);
  if (wait.ticks === Infinity) return 'No faith comes in.';
  if (speed === 0) return 'Time stands still.';
  if (isUnknown(income, wait)) return 'Too early to say when.';
  return `Enough ${waitText(wait, speed)}.`;
}

/** Share of the price that is there, whole percent: 100 only when it can be paid. */
export function goalPercent({ units }: Pick<FaithView, 'units'>, { cost }: FaithGoal): number {
  return Math.min(100, Math.floor((100 * units) / (cost * FAITH_UNITS)));
}
