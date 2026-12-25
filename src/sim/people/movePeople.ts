import type { Tick } from '../../shared/types';
import type { Fact } from './facts';
import type { People } from './person';

/** The same people with everything that happened to them `by` ticks later. */
export function movePeopleInTime(people: People, by: Tick): People {
  const fact = (f: Fact): Fact => ({ ...f, tick: f.tick + by });
  return {
    ...people,
    persons: people.persons.map((p) => ({
      ...p,
      birth: p.birth + by,
      history: p.history.map(fact),
    })),
    dead: people.dead.map((p) => ({
      ...p,
      birth: p.birth + by,
      death: p.death + by,
      history: p.history.map(fact),
    })),
    feuds: people.feuds.map((f) => ({ ...f, began: fact(f.began) })),
  };
}
