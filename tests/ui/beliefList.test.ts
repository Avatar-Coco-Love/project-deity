import { describe, expect, it } from 'vitest';
import type { EntityId } from '../../src/shared/types';
import {
  Author,
  type Belief,
  type Chronicle,
  type EventId,
  EventKind,
  Reading,
  ReadingReason,
  TICKS_PER_DAY,
  createFelt,
  generateGroup,
} from '../../src/sim';
import { beliefList } from '../../src/ui/beliefList';

describe('the list of beliefs', () => {
  it('says who believes what, from whom, and what truly happened', () => {
    const group = generateGroup({ seed: 3, tick: 0 });
    const [one, two] = group.people.persons;
    if (!one || !two) throw new Error('nobody');
    const event = 900 as EventId;
    const belief: Belief = {
      event,
      reading: Reading.Mercy,
      certainty: 72,
      from: null,
      hops: 0,
      tick: 10,
      grown: 0,
      why: ReadingReason.Love,
    };
    const told = { ...belief, from: one.id, hops: 1, why: ReadingReason.Told };
    const someone = { ...told, from: 9999 as EntityId };
    const persons = group.people.persons.map((p) =>
      p === one ? { ...p, beliefs: [belief] } : p === two ? { ...p, beliefs: [told, someone] } : p,
    );
    const people = { ...group.people, persons };
    const chronicle: Chronicle = {
      nextId: 901 as EventId,
      events: [
        {
          ...{ id: event, tick: 10, kind: EventKind.LandRaised, by: Author.God },
          ...{ at: null, who: [], numbers: [40], cause: null },
        },
      ],
    };
    const tick = 3 * TICKS_PER_DAY + 5;
    const feelings = createFelt()(people, chronicle, 3);
    const list = beliefList({ people, feelings, chronicle, tick });
    expect(list.map((x) => x.name)).toEqual([one.name, two.name]);
    expect(list[0]).toMatchObject({
      ...feelings[0],
      beliefs: [
        {
          event: '900: raised the land',
          reading: 'mercy',
          certainty: 72,
          why: 'love',
          from: 'own eyes',
          days: 3,
          truth: 'the god',
        },
      ],
    });
    expect(list[1]?.beliefs.map((b) => b.from)).toEqual([one.name, 'someone']);
  });
});
