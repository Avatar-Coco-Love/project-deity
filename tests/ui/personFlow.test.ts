import { describe, expect, it } from 'vitest';
import type { EntityId } from '../../src/shared/types';
import {
  type Belief,
  type EventId,
  EventKind,
  Reading,
  ReadingReason,
  generateGroup,
} from '../../src/sim';
import type { CardView, Step } from '../../src/ui/personCard';
import { CARD_REFRESH_MS, PersonFlow, type ShownCard } from '../../src/ui/personFlow';

const { people } = generateGroup({ seed: 3, tick: 0 });
const [one, two] = people.persons;
if (!one || !two) throw new Error('nobody');
const event = (n: number) => ({
  ...{ id: n as EventId, tick: 0, kind: EventKind.LandRaised, by: 1 as const },
  ...{ at: null, who: [], numbers: [n], cause: null },
});
const belief = (n: number, over: Partial<Belief> = {}): Belief => ({
  ...{ event: n as EventId, reading: Reading.Wonder, certainty: 80, from: null },
  ...{ hops: 0, tick: 0, grown: 0, why: ReadingReason.Awe },
  ...over,
});
const viewOf = (own: readonly Belief[], tick = 0): CardView => ({
  tick,
  prayers: [],
  people: {
    ...people,
    persons: people.persons.map((p) =>
      p === one ? { ...p, beliefs: own } : p === two ? { ...p, beliefs: [belief(1)] } : p,
    ),
  },
  chronicle: { nextId: 200 as EventId, events: [event(1), event(160)] },
  whereabouts: [],
  settlements: [],
  fog: null,
});
const heard = belief(1, { from: two.id, hops: 1 });
const shown = (x: ReturnType<PersonFlow['update']>): ShownCard => {
  if (!x || x === 'closed') throw new Error('nothing shown');
  return x;
};
const linkOf = ({ card }: ShownCard): Step => {
  const go = card.kind === 'person' ? card.lines.find((l) => l.go)?.go : undefined;
  if (!go) throw new Error('no link');
  return go;
};

describe('the open card', () => {
  it('is about the story they were seen telling, if a sign was over them', () => {
    const flow = new PersonFlow();
    const step = (story?: EventId) => {
      flow.openPerson(one.id, story);
      const { card } = shown(flow.update(viewOf([belief(160), belief(1)]), 0));
      return card.kind === 'person' ? card.event : null;
    };
    for (const id of [1, 160] as EventId[]) expect(step(id)).toBe(id);
    // Forgotten meanwhile: as for any tap.
    expect(step(999 as EventId)).toBe(step());
  });

  it('costs nothing while none is open', () => {
    const untouchable = new Proxy({} as CardView, {
      get: () => {
        throw new Error('read');
      },
    });
    const flow = new PersonFlow();
    expect(flow.update(untouchable, 0)).toBeNull();
    flow.openPerson(one.id);
    flow.close();
    expect(flow.update(untouchable, 1000)).toBeNull();
    expect(flow.isOpen).toBe(false);
  });

  it('is written at once, then a few times a second, and only if the world has moved', () => {
    const flow = new PersonFlow();
    const view = viewOf([]);
    flow.openPerson(one.id);
    expect(shown(flow.update(view, 0))).toMatchObject({ turned: true, back: null });
    expect(flow.update(viewOf([], 1), CARD_REFRESH_MS - 1)).toBeNull();
    const later = viewOf([], 2);
    expect(shown(flow.update(later, CARD_REFRESH_MS))).toMatchObject({ turned: false });
    // Paused: the same view.
    expect(flow.update(later, 10_000)).toBeNull();
  });

  it('leads on to the teller and back to the same story, though a heavier one came', () => {
    const flow = new PersonFlow();
    flow.openPerson(one.id);
    const first = shown(flow.update(viewOf([heard]), 0));
    flow.follow(linkOf(first));
    const teller = shown(flow.update(viewOf([heard]), 1));
    expect(teller).toMatchObject({ back: one.name, turned: true });
    expect(teller.card.title).toContain(two.name);
    const richer = viewOf([heard, belief(160)]);
    expect(flow.back()).toBe(true);
    expect(shown(flow.update(richer, 2))).toMatchObject({ back: null, card: { event: 1 } });
    // Tapped anew it is the heaviest again.
    flow.openPerson(one.id);
    expect(shown(flow.update(richer, 3))).toMatchObject({ card: { event: 160 } });
    expect(flow.back()).toBe(false);
    expect(flow.isOpen).toBe(false);
  });

  it('takes one step for two taps on a name before the next card is written', () => {
    const flow = new PersonFlow();
    const view = viewOf([heard]);
    flow.openPerson(one.id);
    const link = linkOf(shown(flow.update(view, 0)));
    flow.follow(link);
    flow.follow(link);
    expect(shown(flow.update(view, 1))).toMatchObject({ back: one.name });
    expect(flow.back()).toBe(true);
    expect(shown(flow.update(view, 2))).toMatchObject({ back: null });
  });

  it('closes when whoever it is about is not known any more', () => {
    const flow = new PersonFlow();
    flow.openPerson(12_345 as EntityId);
    expect(flow.update(viewOf([belief(160), belief(1)]), 0)).toBe('closed');
    expect(flow.isOpen).toBe(false);
  });
});
