/**
 * Faith as the player reads it (M4-03). Pure, tested. The rate is per hour of the clock in the
 * time widget, so it means the same at every time speed and while paused.
 */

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
