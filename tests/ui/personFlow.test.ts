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

  it('opens the full sheet with the same story, tab by tab, and closes it again (M5-09)', () => {
    const flow = new PersonFlow();
    const view = viewOf([heard, belief(160)]);
    flow.openPerson(one.id, 1 as EventId);
    // Before the card is written, too.
    flow.expand();
    expect(flow.isFull).toBe(true);
    expect(shown(flow.update(view, 0)).card).toMatchObject({ kind: 'sheet', tab: 'now', event: 1 });
    flow.showTab('mind');
    expect(shown(flow.update(view, 1))).toMatchObject({ turned: true, card: { tab: 'mind' } });
    flow.collapse();
    expect(flow.isFull).toBe(false);
    expect(shown(flow.update(view, 2)).card).toMatchObject({ kind: 'person', event: 1 });
    // The next one opens where the last was closed.
    flow.openPerson(two.id);
    flow.update(view, 3);
    flow.expand();
    expect(shown(flow.update(view, 4)).card).toMatchObject({ kind: 'sheet', tab: 'mind' });
    flow.close();
    flow.expand();
    expect(flow.isOpen).toBe(false);
  });

  it('goes from sheet to sheet at the same tab, and back to the tab it was left at', () => {
    const flow = new PersonFlow();
    const view = viewOf([]);
    const [dead] = people.dead;
    if (!dead) throw new Error('nobody died');
    const to = (id: EntityId): Step => ({ at: 'person', id, event: null, via: null });
    flow.openPerson(one.id);
    flow.showTab('family');
    flow.update(view, 0);
    flow.follow(to(dead.id));
    expect(shown(flow.update(view, 1))).toMatchObject({ back: one.name, card: { tab: 'family' } });
    flow.showTab('life');
    flow.update(view, 2);
    flow.follow(to(two.id));
    expect(shown(flow.update(view, 3))).toMatchObject({ back: dead.name, card: { tab: 'life' } });
    flow.back();
    expect(shown(flow.update(view, 4)).card.title).toMatch(/dead$/);
    flow.back();
    expect(shown(flow.update(view, 5)).card).toMatchObject({ id: one.id, tab: 'family' });
    // Once it is small, those on the way back are too.
    flow.follow(to(two.id));
    flow.update(view, 6);
    flow.collapse();
    flow.update(view, 7);
    flow.back();
    expect(shown(flow.update(view, 8)).card.kind).toBe('person');
  });

  it('shows bare numbers to developers alone', () => {
    let isOn = false;
    const flow = new PersonFlow(() => isOn);
    const written = () => {
      flow.openPerson(one.id);
      flow.showTab('body');
      return JSON.stringify(shown(flow.update(viewOf([]), 0)).card);
    };
    expect(written()).not.toContain('100 of 100');
    isOn = true;
    expect(written()).toContain('100 of 100');
  });

  it('keeps a way back that does not grow without end', () => {
    const flow = new PersonFlow();
    const view = viewOf([]);
    flow.openPerson(one.id);
    for (let i = 0; i < 120; i++) {
      flow.update(view, i);
      const id = i % 2 === 0 ? two.id : one.id;
      flow.follow({ at: 'person', id, event: null, via: null });
    }
    let steps = 0;
    while (flow.back()) steps++;
    expect(steps).toBe(50);
  });

  it('lists the favourites, and leads on from there', () => {
    const flow = new PersonFlow();
    const [dead] = people.dead;
    const view = { ...viewOf([]), favourites: [two.id, dead?.id as EntityId] };
    flow.openFavourites();
    const { card, back } = shown(flow.update(view, 0));
    expect(back).toBeNull();
    if (card.kind !== 'people') throw new Error('no list');
    expect(card.rows.map((r) => r.id)).toEqual(view.favourites);
    expect(card.rows[1]?.text).toMatch(/^Died at \d+$/);
    expect(card.rows.every((r) => r.isFavourite)).toBe(true);
    flow.follow({ at: 'person', id: two.id, event: null, via: null });
    expect(shown(flow.update(view, 1))).toMatchObject({ back: 'Favourites' });
    // It opens small, whatever was open before.
    expect(flow.isFull).toBe(false);
    flow.openFavourites();
    expect(shown(flow.update({ ...view, favourites: [] }, 2)).card).toMatchObject({ rows: [] });
  });
});
