/**
 * Beliefs in a save (M5-33): 5 integers each, beside the people. A change of this layout needs a
 * migration. See docs/ARCHITECTURE.md, "Size and cost".
 */

import type { EventId } from '../../shared/chronicle';
import type { EntityId, Tick } from '../../shared/types';
import { type Chronicle, findEvent } from '../chronicle';
import { type Belief, NO_BELIEFS, checkedBelief } from './beliefs';
import { BELIEFS } from './params';
import type { People, Person } from './person';

/** The people as a save holds them: their beliefs are beside them. */
export interface SavedPeople extends Omit<People, 'persons'> {
  readonly persons: readonly Omit<Person, 'beliefs'>[];
}

/**
 * Person; event; tick, lower 32 bits; teller, 0 = none; from the lowest bit up reading (3 bits),
 * certainty (7), hops (6), growth (2), reason (5) and the upper bits of the tick (9, signed).
 */
export const BELIEF_STRIDE = 5;
const CERTAINTY = 3;
const HOPS = 10;
const GROWN = 16;
const WHY = 18;
const TICK = 23;

export function withoutBeliefs(people: People): SavedPeople {
  const persons = people.persons.map((p) => {
    const bare: Omit<Person, 'beliefs'> & { beliefs?: unknown } = { ...p };
    delete bare.beliefs;
    return bare;
  });
  return { ...people, persons };
}

/** In the order of the people, each one's in their own order. */
export function packBeliefs({ persons }: Pick<People, 'persons'>): Int32Array {
  const out = new Int32Array(BELIEF_STRIDE * persons.reduce((n, p) => n + p.beliefs.length, 0));
  let o = 0;
  for (const { id, beliefs } of persons) {
    for (const { event, reading, certainty, from, hops, tick, grown, why } of beliefs) {
      out[o] = id;
      out[o + 1] = event;
      out[o + 2] = tick;
      out[o + 3] = from ?? 0;
      out[o + 4] =
        reading |
        (certainty << CERTAINTY) |
        (hops << HOPS) |
        (grown << GROWN) |
        (why << WHY) |
        (Math.floor(tick / 2 ** 32) << TICK);
      o += BELIEF_STRIDE;
    }
  }
  return out;
}

/** The people with the beliefs of a checked save. */
export function withBeliefs(
  people: SavedPeople,
  beliefs: ReadonlyMap<EntityId, readonly Belief[]>,
): People {
  const persons = people.persons.map((p) =>
    Object.freeze({ ...p, beliefs: beliefs.get(p.id) ?? NO_BELIEFS }),
  );
  return Object.freeze({ ...people, persons: Object.freeze(persons) });
}

function fail(what: string): never {
  throw new RangeError(what);
}

/**
 * Checked beliefs by person out of what a save holds at tick `now`. Throws on the first fault. A
 * teller may be gone; the event and the believer may not.
 */
export function readBeliefs(
  raw: unknown,
  { persons }: SavedPeople,
  chronicle: Chronicle,
  now: Tick,
): ReadonlyMap<EntityId, readonly Belief[]> {
  if (!(raw instanceof Int32Array) || raw.length % BELIEF_STRIDE !== 0) return fail('beliefs');
  const living = new Set<number>(persons.map((p) => p.id));
  const byPerson = new Map<EntityId, Belief[]>();
  for (let o = 0; o < raw.length; o += BELIEF_STRIDE) {
    const [id = 0, event = 0, low = 0, from = 0, rest = 0] = raw.subarray(o, o + BELIEF_STRIDE);
    if (!living.has(id)) fail('belief of nobody');
    const belief = checkedBelief({
      event,
      reading: rest & 7,
      certainty: (rest >> CERTAINTY) & 127,
      from: from === 0 ? null : from,
      hops: (rest >> HOPS) & 63,
      tick: (rest >> TICK) * 2 ** 32 + (low >>> 0),
      grown: (rest >> GROWN) & 3,
      why: (rest >> WHY) & 31,
    });
    const about = findEvent(chronicle, event as EventId) ?? fail('belief about no event');
    if (belief.tick > now || belief.tick < about.tick) fail('time of a belief');
    const own = byPerson.get(id as EntityId) ?? [];
    if (own.some((b) => b.event === event)) fail('belief twice');
    if (own.length >= BELIEFS.most) fail('too many beliefs');
    own.push(belief);
    byPerson.set(id as EntityId, own);
  }
  for (const own of byPerson.values()) Object.freeze(own);
  return byPerson;
}
