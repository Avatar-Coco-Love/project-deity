/**
 * What people do as long as they have neither needs nor a schedule (M5-04): stand for a while, walk
 * to a place nearby, by chance but always the same. M5-05 replaces this file: the rest of the
 * movement only asks where someone goes next and how long they stay.
 */

import { localPlane } from '../../shared/localPlane';
import { hash32, hashToUnit } from '../../shared/rng';
import type { SurfacePoint, Tick } from '../../shared/types';
import { type Person, ageAt } from '../people';
import { ADULT_AGE } from '../people/params';
import { ERRANDS, PACE } from './params';

/** Where to, and what for. */
export interface Errand {
  readonly to: SurfacePoint;
  /** What they look at when they are there; null: the way they came. */
  readonly faces: SurfacePoint | null;
}

export interface ErrandPlace {
  /** `hashString` or number of the world's seed. */
  readonly seed: number;
  readonly home: SurfacePoint;
  /** Whether one can stand there, and nobody else does or will. */
  readonly isFree: (p: SurfacePoint) => boolean;
}

type AgeGroup = 'child' | 'adult' | 'elder';

function ageGroup(person: Person, tick: Tick): AgeGroup {
  const age = ageAt(person, tick);
  return age < ADULT_AGE ? 'child' : age >= PACE.elderAge ? 'elder' : 'adult';
}

const between = ([a, b]: readonly [number, number], t: number): number => a + (b - a) * t;

/** Different uses of the same person and tick. */
const Use = { Pace: 1, Rest: 2, Kind: 3, Place: 4 } as const;

/** Metres per second at 1x: everyone has a pace of their own. */
export function paceOf(person: Person, tick: Tick, seed: number): number {
  return between(PACE[ageGroup(person, tick)], hashToUnit(seed, person.id, Use.Pace));
}

/** How long (ticks) they stay where the walk begun at `startTick` led them. */
export function restTicks(person: Person, startTick: Tick, seed: number): number {
  const range = ERRANDS.rest[ageGroup(person, startTick)];
  return Math.round(between(range, hashToUnit(seed, person.id, Use.Rest, startTick)));
}

/** Where someone goes next, decided at `tick`; null if every place tried is taken or closed. */
export function chooseErrand(person: Person, tick: Tick, place: ErrandPlace): Errand | null {
  const { seed, home, isFree } = place;
  const group = ageGroup(person, tick);
  const kind = hashToUnit(seed, person.id, Use.Kind, tick);
  const out = kind < ERRANDS.out[group];
  const middle = !out && kind < ERRANDS.out[group] + ERRANDS.toMiddle[group];
  const range = out ? ERRANDS.outM : middle ? ERRANDS.middleM : ERRANDS.aroundM;
  const { at } = localPlane(home);
  for (let i = 0; i < ERRANDS.tries; i++) {
    const h = hash32(seed, person.id, Use.Place, tick, i);
    const angle = 2 * Math.PI * hashToUnit(h, 1);
    const r = between(range, hashToUnit(h, 2));
    const to = Object.freeze(at(r * Math.cos(angle), r * Math.sin(angle)));
    if (isFree(to)) return { to, faces: middle ? home : null };
  }
  return null;
}

/** Where someone who has no place yet stands: on the ground of the settlement. */
export function firstPlace(person: Person, tick: Tick, place: ErrandPlace): SurfacePoint {
  const { at } = localPlane(place.home);
  let to = place.home;
  for (let i = 0; i < 4 * ERRANDS.tries; i++) {
    const h = hash32(place.seed, person.id, Use.Place, tick, i);
    const angle = 2 * Math.PI * hashToUnit(h, 1);
    const r = between([ERRANDS.middleM[0], ERRANDS.aroundM[1]], Math.sqrt(hashToUnit(h, 2)));
    to = at(r * Math.cos(angle), r * Math.sin(angle));
    if (place.isFree(to)) break;
  }
  return Object.freeze(to);
}
