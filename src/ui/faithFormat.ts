/**
 * Faith as the player reads it (M4-03). Pure, tested. The rate is per hour of the clock in the
 * time widget, so it means the same at every time speed and while paused.
 */

import type { TimeSpeed } from '../shared/commands';
import { SIM_TICKS_PER_SECOND } from '../shared/constants';
import { ticksUntilAffordable } from '../sim/faith';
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

/** The second line of the readout. */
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

/** What the next effigy costs and when it can be paid, at the time speed that is on. */
export interface EffigyOffer {
  /** `Next effigy: 100 faith`. */
  readonly cost: string;
  /** `can be raised now`, `in 2 min` or `waits while paused`. */
  readonly when: string;
  readonly ready: boolean;
}

export function effigyOffer(
  { units, perHour, effigyCost }: Pick<FaithView, 'units' | 'perHour' | 'effigyCost'>,
  speed: TimeSpeed,
): EffigyOffer {
  const ticks = ticksUntilAffordable(units, perHour, effigyCost);
  const when =
    ticks === 0
      ? 'can be raised now'
      : ticks === Infinity
        ? 'no faith comes in'
        : speed === 0
          ? 'waits while paused'
          : formatWait(ticks / (SIM_TICKS_PER_SECOND * speed));
  return { cost: `Next effigy: ${formatFaith(effigyCost)} faith`, when, ready: ticks === 0 };
}
