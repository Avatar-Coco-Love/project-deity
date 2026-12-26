/** How fast people walk (M5-04). */

import { hashToUnit } from '../../shared/rng';
import type { Tick } from '../../shared/types';
import { ageGroup } from '../daily/activities';
import { type Person, ageAt } from '../people';
import { PACE } from './params';

/** Metres per second at 1x: everyone has a pace of their own. */
export function paceOf(person: Person, tick: Tick, seed: number): number {
  const [least, most] = PACE[ageGroup(ageAt(person, tick))];
  return least + (most - least) * hashToUnit(seed, person.id, 1);
}
