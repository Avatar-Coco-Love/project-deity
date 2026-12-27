/**
 * What the weather does to the day of people (M5-36). See docs/ARCHITECTURE.md, "Needs and the
 * day".
 */

import type { Tick } from '../../shared/types';
import type { Sky } from '../settlements/sky';
import { SHELTER } from './params';
import { Block } from './schedule';

/** How wet it is outside; null: dry, or no more than a drizzle. */
export type Wet = 'rain' | 'storm' | null;

export const wetOf = ({ storm, rain }: Pick<Sky, 'storm' | 'rain'>): Wet =>
  storm !== null ? 'storm' : rain !== null ? 'rain' : null;

/**
 * Whether the weather keeps them in their hut in an hour for `block`, unless they need something. Not
 * for ever: weather that does not end drives them in only when they are cold.
 */
export function keepsIn({ storm, rain }: Sky, block: Block, tick: Tick): boolean {
  if (block === Block.Sleep) return false;
  if (storm !== null && tick - storm < SHELTER.stormTicks) return true;
  return rain !== null && block !== Block.Worship && tick - rain < SHELTER.rainTicks;
}
