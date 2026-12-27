/**
 * What the chronicle means to people (M5-32): their histories and feuds hold ids of its events. What
 * the records already say (births, deaths, children) is no event of its own. See
 * docs/ARCHITECTURE.md, "The event record" and "Forgetting".
 */

import type { ChronicleEvent, EventId } from '../../shared/chronicle';
import type { EntityId, Tick } from '../../shared/types';
import { type EventRoots, eventInfo, eventWeight } from '../chronicle';
import type { Feud, Kin, People } from './person';

/** Events a person remembers of those that are not major. */
export const MAX_MINOR_EVENTS = 12;
/** Major events a person remembers: a long and wild life. */
export const MAX_MAJOR_EVENTS = 32;

/** What a history asks of an event. */
export type Told = Pick<ChronicleEvent, 'tick' | 'kind' | 'numbers'>;

/**
 * `history` (oldest first) with `item` in its place. Past the caps the oldest minor one is lost, or
 * the lightest major one. `eventOf` finds the event of an entry: a history holds ids, or while a
 * past is made up the events themselves.
 */
export function remember<T>(
  history: readonly T[],
  item: T,
  eventOf: (entry: T) => Told,
): readonly T[] {
  const { tick, kind } = eventOf(item);
  let at = history.length;
  while (at > 0 && eventOf(history[at - 1] as T).tick > tick) at--;
  const next = [...history.slice(0, at), item, ...history.slice(at)];
  const { major } = eventInfo(kind);
  const alike = next.filter((x) => eventInfo(eventOf(x).kind).major === major);
  if (alike.length <= (major ? MAX_MAJOR_EVENTS : MAX_MINOR_EVENTS)) return next;
  const weight = (x: T): number => eventWeight(eventOf(x));
  const lost = major
    ? alike.reduce((least, x) => (weight(x) < weight(least) ? x : least))
    : alike[0];
  return next.filter((x) => x !== lost);
}

/** Feuds end with the last living member of either house. */
function livingFeuds({ persons, feuds }: People): readonly Feud[] {
  const houses = new Set<EntityId>(persons.map((p) => p.house));
  return feuds.filter((f) => f.houses.every((h) => houses.has(h)));
}

/**
 * What the people keep from being forgotten: the living what they remember and what they believe
 * something about, the dead nothing.
 */
export function rememberedEvents(people: People): EventRoots {
  return {
    remembered: people.persons.flatMap((p) => [...p.history, ...p.beliefs.map((b) => b.event)]),
    held: livingFeuds(people).map((f) => f.began),
  };
}

/**
 * The people after a sweep: without what `isKept` denies in any history, and without the feuds that
 * have ended. Beliefs come before (`letBeliefsGo`), as they leave something behind. The same object if
 * nothing changes.
 */
export function forgetEvents(people: People, isKept: (id: EventId) => boolean): People {
  let changed = false;
  const trim = <T extends Kin>(list: readonly T[]): readonly T[] =>
    list.map((x) => {
      const history = x.history.filter(isKept);
      if (history.length === x.history.length) return x;
      changed = true;
      return { ...x, history };
    });
  const persons = trim(people.persons);
  const dead = trim(people.dead);
  const feuds = livingFeuds(people);
  if (!changed && feuds.length === people.feuds.length) return people;
  return { ...people, persons, dead, feuds };
}

/** People with their past: ids of persons, houses and events from 1 on. */
export interface Group {
  readonly people: People;
  /** By ascending id, which here is the order of time. */
  readonly events: readonly ChronicleEvent[];
}

/** How far to move a group: later in time, and above ids that are in use. */
export interface GroupShift {
  readonly ticks?: Tick;
  readonly persons?: number;
  readonly houses?: number;
  readonly events?: number;
}

/** The same group as if it had been made at another time or after other people. */
export function moveGroup(group: Group, shift: GroupShift): Group {
  const { ticks = 0, persons = 0, houses = 0, events = 0 } = shift;
  const person = (id: EntityId): EntityId => (id + persons) as EntityId;
  const house = (id: EntityId): EntityId => (id + houses) as EntityId;
  const event = (id: EventId): EventId => (id + events) as EventId;
  const kin = <T extends Kin>(x: T): T => ({
    ...x,
    id: person(x.id),
    house: house(x.house),
    birth: x.birth + ticks,
    parents: x.parents.map(person) as [] | [EntityId, EntityId],
    spouse: x.spouse && person(x.spouse),
    history: x.history.map(event),
  });
  const { people } = group;
  return {
    people: {
      ...people,
      persons: people.persons.map((p) => ({
        ...kin(p),
        bonds: p.bonds.map((b) => ({ ...b, to: person(b.to) })),
        beliefs: p.beliefs.map((b) => ({
          ...b,
          event: event(b.event),
          from: b.from && person(b.from),
          tick: b.tick + ticks,
        })),
      })),
      dead: people.dead.map((p) => ({ ...kin(p), death: p.death + ticks })),
      houses: people.houses.map((h) => ({ ...h, id: house(h.id) })),
      feuds: people.feuds.map((f) => ({
        houses: [house(f.houses[0]), house(f.houses[1])],
        began: event(f.began),
      })),
    },
    events: group.events.map((e) =>
      Object.freeze({
        ...e,
        id: event(e.id),
        tick: e.tick + ticks,
        // The past of a group speaks of nothing but persons and houses.
        who: Object.freeze(
          e.who.map((id, i) => {
            if (id === null) return id;
            return eventInfo(e.kind).who[i]?.is === 'house' ? house(id) : person(id);
          }),
        ),
        cause: e.cause && event(e.cause),
      }),
    ),
  };
}
