/**
 * The names of things (M5-32). An event may speak of an effigy, a settlement, a house or a person
 * long after it is gone, so an id is never given twice: each sort has a counter, and it is saved.
 */

import { type EntityId, entityId } from '../shared/types';

/** Highest id (a signed 32 bit integer, as events are packed). No honest world comes near. */
export const MAX_ID = 2 ** 31 - 1;

/** What the next of each sort will be called. Persons and the dead share one range. */
export interface IdCounters {
  readonly effigy: number;
  readonly settlement: number;
  readonly house: number;
  readonly person: number;
}
export type IdSort = keyof IdCounters;

export interface IdSource {
  /** Frozen, a new object whenever an id is given. */
  readonly counters: IdCounters;
  /** Gives `count` ids in a row and returns the first. */
  take(sort: IdSort, count?: number): EntityId;
}

export function createIdSource(counters: IdCounters): IdSource {
  let now = Object.freeze({ ...counters });
  return {
    get counters() {
      return now;
    },
    take(sort, count = 1) {
      const first = entityId(now[sort]);
      now = Object.freeze({ ...now, [sort]: first + count });
      return first;
    },
  };
}

type Named = readonly { readonly id: number }[];

/** Everything in a world that has an id. */
export interface NamedThings {
  readonly effigies: Named;
  readonly settlements: Named;
  readonly people: { readonly persons: Named; readonly dead: Named; readonly houses: Named };
}

/** For a world that has no counters: above whatever is there. */
export function idsAbove({ effigies, settlements, people }: NamedThings): IdCounters {
  const above = (...lists: readonly Named[]): number =>
    lists.reduce((next, list) => list.reduce((n, { id }) => Math.max(n, id + 1), next), 1);
  return Object.freeze({
    effigy: above(effigies),
    settlement: above(settlements),
    house: above(people.houses),
    person: above(people.persons, people.dead),
  });
}

/** Checked counters of a save. Throws if one could give a name again that is in use. */
export function readIds(raw: unknown, things: NamedThings): IdCounters {
  const least = idsAbove(things);
  const x = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const read = (sort: IdSort): number => {
    const next = x[sort];
    if (typeof next === 'number' && Number.isInteger(next) && next <= MAX_ID) {
      if (next >= least[sort]) return next;
    }
    throw new RangeError(`next ${sort}`);
  };
  return Object.freeze({
    effigy: read('effigy'),
    settlement: read('settlement'),
    house: read('house'),
    person: read('person'),
  });
}
