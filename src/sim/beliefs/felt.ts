/** What everyone feels for the god now (M5-33), worked out from their beliefs, never stored. */

import type { EntityId } from '../../shared/types';
import { type Chronicle, eventFinder } from '../chronicle';
import { type Feelings, type People, devotion, feelingsOf } from '../people';

/** What a living person feels today. */
export interface Felt extends Feelings {
  readonly id: EntityId;
  /** 0-100, `devotion` of the three. */
  readonly devotion: number;
}

/** Of everyone, in the order of `people.persons`. */
export type FeltBy = (people: People, chronicle: Chronicle, day: number) => readonly Felt[];

/** Worked out again only when the people, the chronicle or the day is another. */
export function createFelt(): FeltBy {
  let known: { args: Parameters<FeltBy>; felt: readonly Felt[] } | null = null;
  return (...args) => {
    if (known && args.every((x, i) => x === known?.args[i])) return known.felt;
    const [{ persons }, chronicle, day] = args;
    const find = eventFinder(chronicle);
    const felt = Object.freeze(
      persons.map((p) => {
        const { love, fear, awe } = feelingsOf(p, find, day);
        return Object.freeze({
          id: p.id,
          love,
          fear,
          awe,
          devotion: devotion({ love, fear, awe }),
        });
      }),
    );
    known = { args, felt };
    return felt;
  };
}
