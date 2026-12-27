/** The beliefs of everyone in words, for the debug hook (M5-33); the card of a person is M5-35. */

import {
  Author,
  READINGS,
  READING_REASON_NAMES,
  type SimView,
  dayOf,
  eventFinder,
  eventInfo,
} from '../sim';

const AUTHORS: Readonly<Record<Author, string>> = ['nature', 'the god', 'people', 'both'];

/** One entry per person who believes something; the last word on an event is what truly happened. */
export function beliefList(view: Pick<SimView, 'people' | 'feelings' | 'chronicle' | 'tick'>) {
  const { people, feelings, chronicle, tick } = view;
  const find = eventFinder(chronicle);
  const names = new Map([...people.persons, ...people.dead].map((p) => [p.id, p.name]));
  return people.persons.flatMap(({ name, beliefs }, i) => {
    if (beliefs.length === 0) return [];
    const { id = 0, love = 0, fear = 0, awe = 0, devotion = 0 } = feelings[i] ?? {};
    return {
      ...{ id, name, love, fear, awe, devotion },
      beliefs: beliefs.flatMap((b) => {
        const event = find(b.event);
        if (!event) return [];
        return {
          event: `${event.id}: ${eventInfo(event.kind).name}`,
          reading: READINGS[b.reading]?.name ?? '',
          certainty: b.certainty,
          why: READING_REASON_NAMES[b.why],
          from: b.from === null ? 'own eyes' : (names.get(b.from) ?? 'someone'),
          hops: b.hops,
          grown: b.grown,
          days: dayOf(tick) - dayOf(b.tick),
          truth: AUTHORS[event.by],
        };
      }),
    };
  });
}
