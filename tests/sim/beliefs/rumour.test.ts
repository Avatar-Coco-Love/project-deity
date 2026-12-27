import { describe, expect, it } from 'vitest';
import { localPlane } from '../../../src/shared/localPlane';
import type { EntityId, Tick } from '../../../src/shared/types';
import {
  Act,
  Author,
  BELIEFS,
  type Belief,
  type ChronicleEvent,
  type EventId,
  EventKind,
  type Feud,
  type People,
  type Person,
  RUMOUR,
  READING,
  Reading,
  ReadingReason,
  type SeenEvent,
  THINK,
  TICKS_PER_DAY,
  Trait,
  type Whereabouts,
  chainOf,
  checkedBelief,
  fadeBeliefs,
  generateGroup,
  isTellingTick,
  readEvent,
  standing,
  storiesOf,
  tellStories,
  trustIn,
  withBelief,
} from '../../../src/sim';

const DAY = 30;
const NOW: Tick = DAY * TICKS_PER_DAY + 4000;
const { at } = localPlane({ x: 0, y: 0, z: 1 });
const id = (n: number) => n as EventId;
const pid = (n: number) => n as EntityId;
const { Wrath, Wonder, Chance } = Reading;

const land = (n: number, over: Partial<ChronicleEvent> = {}): ChronicleEvent =>
  Object.freeze({
    id: id(n),
    tick: NOW,
    kind: EventKind.LandRaised,
    by: Author.God,
    at: [0, 0, 1] as const,
    who: [],
    numbers: [160],
    cause: null,
    ...over,
  });
const belief = (event: number, over: Partial<Belief> = {}): Belief => ({
  event: id(event),
  reading: Wonder,
  certainty: 80,
  from: null,
  hops: 0,
  tick: NOW,
  grown: 0,
  why: ReadingReason.Common,
  ...over,
});
const GROUP = generateGroup({ seed: 3, tick: NOW, size: 36 }).people;
const CALM = { love: 0, fear: 0, awe: 0 };
const ADULT = GROUP.persons[0] as Person;
/** Somebody grown up without kin, friends or leanings. */
const person = (n: number, over: Partial<Person> = {}): Person => ({
  ...ADULT,
  id: pid(n),
  house: pid(n),
  parents: [],
  spouse: null,
  traits: [],
  bonds: [],
  feelings: CALM,
  beliefs: [],
  ...over,
});
const village = (persons: readonly Person[], feuds: readonly Feud[] = []): People => ({
  ...GROUP,
  persons,
  feuds,
});
/** They stand side by side, so many metres apart, awake and outdoors. */
const places = (
  { persons }: People,
  apartM = 2,
  over: (id: number) => Partial<Whereabouts> = () => ({}),
): Whereabouts[] =>
  persons.map((p, i) => ({
    id: p.id,
    walk: standing(at(i * apartM, 0), NOW - 100),
    faces: null,
    indoors: false,
    doing: { act: Act.ByFire, block: 1, why: null },
    needs: [0, 0, 0, 0, 0],
    thought: null,
    ...over(p.id),
  }));
/** Where they are, by the fire if they have no hut. */
const asleep = { doing: { act: Act.Sleep, block: 0, why: null } } as const;
const known =
  (...events: SeenEvent[]) =>
  (n: EventId) =>
    events.find((e) => e.id === n);
const EVENT = land(1);
/** The first of two tells the other; what came of it, and what the listener believes then. */
function tell(
  told: Partial<Belief>,
  over: Partial<Person> = {},
  teller: Partial<Person> = {},
  feuds: readonly Feud[] = [],
  seed = 7,
) {
  const event = told.event ?? 1;
  const before = village([
    person(1, { beliefs: [belief(event, told)], ...teller }),
    person(2, over),
  ]);
  const people = { ...before, feuds };
  const scene = { seed, tick: NOW, whereabouts: places(people), find: () => land(event) };
  const { people: after, told: talks } = tellStories(people, [pid(1)], scene);
  const own = after.persons[1]?.beliefs.find((b) => b.event === event);
  return { heard: talks[0]?.heard, own, same: after === people, talks };
}

describe('trust', () => {
  const [a, b] = [person(1), person(2)];
  const feud: Feud = { houses: [pid(2), pid(1)], began: id(1) };

  it('rises with kinship and friendship and falls with grudges, feuds and doubt', () => {
    const plain = trustIn(a, b, []);
    expect(plain).toBe(RUMOUR.trust.base);
    const wed = { ...a, spouse: b.id };
    expect(trustIn(wed, { ...b, spouse: a.id }, [])).toBeGreaterThan(plain);
    expect(trustIn(a, { ...b, parents: [a.id, pid(9)] }, [])).toBeGreaterThan(plain);
    const regard = (n: number) => ({ ...b, bonds: [{ to: a.id, regard: n }] });
    expect(trustIn(a, regard(50), [])).toBeGreaterThan(plain);
    expect(trustIn(a, regard(-50), [])).toBeLessThan(plain);
    expect(trustIn(a, { ...b, traits: [Trait.Doubting] }, [])).toBeLessThan(plain);
    // What the teller feels does not matter, and a feud only between their houses.
    expect(trustIn({ ...a, bonds: [{ to: b.id, regard: -100 }] }, b, [])).toBe(plain);
    expect(trustIn(a, b, [{ ...feud, houses: [pid(1), pid(3)] }])).toBe(plain);
    expect(trustIn(a, b, [feud])).toBeLessThan(RUMOUR.trust.least);
    expect(trustIn(wed, { ...b, spouse: a.id, bonds: [{ to: a.id, regard: 100 }] }, [])).toBe(1);
  });

  it('too small, nothing is believed: a teller who is doubted, or of a house at feud', () => {
    for (const { heard, own, same } of [
      tell({}, {}, {}, [feud]),
      tell({}, { traits: [Trait.Doubting], bonds: [{ to: a.id, regard: -80 }] }),
    ]) {
      expect(heard).toBe('doubted');
      expect(own).toBeUndefined();
      expect(same).toBe(true);
    }
    // A close friend is believed across a feud, though not much.
    const friend = tell({}, { bonds: [{ to: a.id, regard: 100 }] }, {}, [feud]);
    expect(friend.heard).toBe('new');
    expect(friend.own?.certainty).toBeLessThan(tell({}).own?.certainty as number);
  });
});

describe('who is told', () => {
  it('is less sure than the teller, and knows from whom', () => {
    const { own, heard, talks } = tell({ hops: 4, from: pid(8) });
    expect(heard).toBe('new');
    expect(own).toMatchObject({
      certainty: Math.round(80 * RUMOUR.trust.base * RUMOUR.keeps),
      from: 1,
      hops: 5,
      tick: NOW,
    });
    const between = { teller: 1, listener: 2, event: 1 };
    expect(talks).toEqual([
      { type: 'StoryTold', ...between, reading: Wonder, heard: 'new', tick: NOW },
    ]);
    // As many steps as a save has room for.
    const last = tell({ hops: BELIEFS.maxHops, from: pid(8) }).own as Belief;
    expect(last.hops).toBe(BELIEFS.maxHops);
    expect(checkedBelief(last)).toEqual(last);
  });

  it('the same becomes surer, up to a limit, but not by an echo', () => {
    let own = belief(1, { certainty: 40 });
    const first = tell({}, { beliefs: [own] });
    expect(first.heard).toBe('surer');
    expect(first.own).toEqual({ ...own, certainty: first.own?.certainty });
    for (let i = 0; i < 60; i++) own = tell({}, { beliefs: [own] }).own as Belief;
    expect(own.certainty).toBeGreaterThan(85);
    expect(own.certainty).toBeLessThanOrEqual(READING.sure);
    expect(tell({}, { beliefs: [own] })).toMatchObject({ heard: 'unmoved', same: true });
    // They have it from the teller already, or the teller has it from them.
    const again = belief(1, { from: pid(1), hops: 1, certainty: 40 });
    expect(tell({}, { beliefs: [again] }).heard).toBe('unmoved');
    const mine = belief(1, { certainty: 40 });
    expect(tell({ from: pid(2), hops: 1 }, { beliefs: [mine] }).heard).toBe('unmoved');
  });

  it('something else changes their mind only if it is surer; own eyes count more', () => {
    // 80 comes to 51 with the listener, whose own eyes hold 40 as 60.
    const wrath = { reading: Wrath } as const;
    const fearful = { feelings: { love: 0, fear: 100, awe: 0 }, traits: [Trait.Timid] };
    const heard = belief(1, { certainty: 40, from: pid(9), hops: 3 });
    const turned = tell(wrath, { ...fearful, beliefs: [heard] });
    expect(turned.heard).toBe('turned');
    expect(turned.own).toMatchObject({ reading: Wrath, from: 1, hops: 1, certainty: 51 });
    const surer = { ...heard, certainty: 52 };
    expect(tell(wrath, { ...fearful, beliefs: [surer] }).heard).toBe('unmoved');
    const saw = belief(1, { certainty: 40 });
    expect(tell(wrath, { ...fearful, beliefs: [saw] }).heard).toBe('unmoved');
    expect(tell(wrath, { ...fearful, beliefs: [{ ...saw, certainty: 30 }] }).heard).toBe('turned');
  });

  it('can be talked out of a shrug, also over what they saw, and never into one', () => {
    let turned = 0;
    let shrugs = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const shrug = belief(1, { reading: Chance, certainty: 45 });
      const { own, heard } = tell({}, { beliefs: [shrug] }, {}, [], seed);
      if (heard === 'turned') turned++;
      else expect(own).toEqual(shrug);
      const doubter = {
        traits: [Trait.Doubting],
        beliefs: [belief(1, { reading: Wrath, certainty: 30, from: pid(9), hops: 1 })],
      };
      const reader = { id: pid(2), traits: doubter.traits, feelings: CALM, touch: null };
      // Sure enough to turn them, and most would now say it was nothing: then they stay as they are.
      if (readEvent(EVENT, reader, seed, Wonder)?.reading !== Chance) continue;
      shrugs++;
      expect(tell({ certainty: 95 }, doubter, {}, [], seed)).toMatchObject({
        heard: 'unmoved',
        own: doubter.beliefs[0],
      });
    }
    expect(shrugs).toBeGreaterThan(30);
    expect(turned).toBeGreaterThan(40);
  });

  it('with a full mind only takes what weighs more than the lightest', () => {
    const events = Array.from({ length: BELIEFS.most }, (_, i) => land(i + 2));
    const own = events.map((e) => belief(e.id, { certainty: 60 }));
    const people = (certainty: number) =>
      village([person(1, { beliefs: [belief(1, { certainty })] }), person(2, { beliefs: own })]);
    const scene = {
      ...{ seed: 7, tick: NOW, find: known(EVENT, ...events) },
      whereabouts: places(people(1)),
    };
    // 90 comes to 57, 95 to 61.
    expect(tellStories(people(90), [pid(1)], scene).told[0]?.heard).toBe('unmoved');
    const after = tellStories(people(95), [pid(1)], scene).people.persons[1] as Person;
    expect(after.beliefs).toHaveLength(BELIEFS.most);
    expect(after.beliefs.at(-1)?.event).toBe(1);
  });
});

describe('a teller', () => {
  it('tells what weighs most, never a shrug, a doubt or what is stale', () => {
    const events = [
      land(1, { numbers: [10] }),
      land(2),
      land(3),
      land(4),
      land(5, { tick: NOW - 40 * TICKS_PER_DAY }),
    ];
    const beliefs = [
      belief(1),
      belief(2, { certainty: 50 }),
      belief(3, { reading: Chance, certainty: 95 }),
      belief(4, { certainty: RUMOUR.certain - 1 }),
      // Heard only now, but it happened long ago.
      belief(5, { from: pid(9), hops: 1 }),
    ];
    const stories = storiesOf({ beliefs }, known(...events), DAY);
    expect(stories.map((s) => s.event.id)).toEqual([2, 1]);
    // One that has grown weighs more, and nobody tells of what is forgotten.
    const grown = [belief(1, { grown: 3, certainty: 95 }), belief(2, { certainty: 30 })];
    expect(storiesOf({ beliefs: grown }, known(...events), DAY)[0]?.event.id).toBe(1);
    expect(storiesOf({ beliefs }, () => undefined, DAY)).toEqual([]);
  });

  it('tells news first: the heaviest the listener has not heard, else the heaviest of all', () => {
    const events = [land(1), land(2, { numbers: [80] }), land(3, { numbers: [10] })];
    const beliefs = events.map((e) => belief(e.id));
    const told = (knows: number[]) => {
      const people = village([
        person(1, { beliefs }),
        person(2, { beliefs: knows.map((n) => belief(n)) }),
      ]);
      const scene = {
        ...{ seed: 7, tick: NOW, find: known(...events) },
        whereabouts: places(people),
      };
      return tellStories(people, [pid(1)], scene).told[0]?.event;
    };
    expect([told([]), told([1]), told([1, 2]), told([1, 2, 3])]).toEqual([1, 2, 3, 1]);
  });

  it('has one turn an hour', () => {
    // The sim only asks those who are stepped at a tick.
    expect(RUMOUR.everyTicks % THINK.stepTicks).toBe(0);
    for (const n of [1, 17, 400, 4321]) {
      const turns = Array.from({ length: 800 }, (_, i) => NOW + i).filter((t) =>
        isTellingTick(pid(n), t),
      );
      expect(turns).toHaveLength(2);
      expect((turns[1] as number) - (turns[0] as number)).toBe(TICKS_PER_DAY / 24);
    }
  });
});

describe('talk', () => {
  const listenerOf = (
    persons: Person[],
    apartM: number,
    over?: (id: number) => Partial<Whereabouts>,
  ) => {
    const people = village(persons);
    const whereabouts = places(people, apartM, over);
    const scene = { seed: 7, tick: NOW, whereabouts, find: known(EVENT) };
    return tellStories(people, [pid(1)], scene).told[0]?.listener;
  };
  const teller = person(1, { beliefs: [belief(1)] });

  it('needs somebody awake, near and old enough', () => {
    expect(listenerOf([teller, person(2)], 14)).toBe(2);
    expect(listenerOf([teller, person(2)], 16)).toBeUndefined();
    expect(listenerOf([teller], 1)).toBeUndefined();
    // One of them sleeps, out in the open or in the hut they share.
    for (const indoors of [false, true]) {
      for (const sleeper of [1, 2]) {
        const state = (n: number) => ({ indoors, ...(n === sleeper && asleep) });
        expect(listenerOf([teller, person(2)], 0, state)).toBeUndefined();
      }
      expect(listenerOf([teller, person(2)], 0, () => ({ indoors }))).toBe(2);
    }
    const child = person(2, { birth: NOW - 5.5 * 8 * TICKS_PER_DAY });
    expect(listenerOf([teller, child], 2)).toBeUndefined();
    const older = { ...child, birth: NOW - 6.5 * 8 * TICKS_PER_DAY };
    expect(listenerOf([teller, older], 2)).toBe(2);
  });

  it('does not go through the wall of a hut, but within one', () => {
    const inside = { indoors: true };
    expect(listenerOf([teller, person(2)], 2, (n) => (n === 2 ? inside : {}))).toBeUndefined();
    expect(listenerOf([teller, person(2)], 2, (n) => (n === 1 ? inside : {}))).toBeUndefined();
    expect(listenerOf([teller, person(2)], 0, () => inside)).toBe(2);
    // The next hut.
    expect(listenerOf([teller, person(2)], 8, () => inside)).toBeUndefined();
  });

  it('is with one of those near, by chance, whatever the order of the lists', () => {
    const count = new Map<number, number>();
    const persons = GROUP.persons.map((p, i) => (i % 3 ? p : { ...p, beliefs: [belief(1)] }));
    const people = village(persons, GROUP.feuds);
    const reversed = { ...people, persons: [...persons].reverse() };
    const whereabouts = places(people, 0.4);
    const byId = (p: People) => [...p.persons].sort((a, b) => a.id - b.id);
    // All at once: whoever is told may tell it on in the same tick.
    const all = persons.map((p) => p.id);
    for (let i = 0; i < 40; i++) {
      const scene = { seed: 7, tick: NOW + i, whereabouts, find: known(EVENT) };
      const one = tellStories(people, all, scene);
      const other = tellStories(reversed, [...all].reverse(), {
        ...scene,
        whereabouts: [...whereabouts].reverse(),
      });
      expect(other.told).toEqual(one.told);
      expect(byId(other.people)).toEqual(byId(one.people));
      for (const t of one.told) count.set(t.listener, (count.get(t.listener) ?? 0) + 1);
    }
    const old = persons.filter((p) => (NOW - p.birth) / (8 * TICKS_PER_DAY) >= BELIEFS.fromAge);
    expect(count.size).toBe(old.length);
  });
});

describe('a story on its way', () => {
  it('mostly keeps its meaning, sometimes becomes another miracle or none, and grows', () => {
    for (const feelings of [null, { love: 4, fear: 4, awe: 4 }]) {
      let [heard, turned, shrugged, grown] = [0, 0, 0, 0];
      for (let seed = 1; seed <= 60; seed++) {
        const { persons, feuds } = generateGroup({ seed, tick: NOW, size: 36 }).people;
        const event = land(seed);
        const eyes = persons.map((p) => {
          const own = { ...p, feelings: feelings ?? p.feelings };
          const judged = readEvent(event, { ...own, touch: null }, seed);
          return p.id % 2 && judged ? { ...own, beliefs: [belief(seed, judged)] } : own;
        });
        const people = village(eyes, feuds);
        const scene = { seed, tick: NOW, whereabouts: places(people, 0.3), find: known(event) };
        const all = persons.map((p) => p.id);
        const after = tellStories(people, all, scene);
        for (const t of after.told) {
          if (t.heard !== 'new') continue;
          const own = after.people.persons.find((p) => p.id === t.listener)?.beliefs[0] as Belief;
          heard++;
          if (own.reading === Chance) shrugged++;
          else if (own.reading !== t.reading) turned++;
          if (own.grown > 0) grown++;
        }
      }
      expect(heard).toBeGreaterThan(250);
      // Another miracle: only such a story is told on.
      expect(turned / heard).toBeGreaterThan(0.06);
      expect(turned / heard).toBeLessThan(0.25);
      // Nothing special.
      expect(shrugged / heard).toBeGreaterThan(0.04);
      expect(shrugged / heard).toBeLessThan(0.3);
      expect(grown / heard).toBeGreaterThan(0.08);
      expect(grown / heard).toBeLessThan(0.4);
    }
  });

  it('grows more often with some tellers, and never beyond its largest', () => {
    const growing = (traits: Trait[], grown = 0) => {
      let sum = 0;
      for (let n = 1; n <= 300; n++)
        sum += (tell({ event: id(n), grown }, {}, { traits }).own?.grown ?? 0) - grown;
      return sum / 300;
    };
    expect(growing([Trait.Restless, Trait.Sociable])).toBeGreaterThan(growing([]) + 0.1);
    expect(growing([Trait.Patient])).toBeLessThan(growing([]));
    expect(growing([], BELIEFS.maxGrown)).toBe(0);
  });

  it('never says who truly did it', () => {
    const blind = Object.defineProperty({ ...EVENT }, 'by', {
      get() {
        throw new Error('somebody looked');
      },
    });
    const people = village(
      GROUP.persons.map((p, i) => (i % 2 ? p : { ...p, beliefs: [belief(1)] })),
      GROUP.feuds,
    );
    const all = people.persons.map((p) => p.id);
    const scene = { seed: 7, tick: NOW, whereabouts: places(people, 0.3), find: () => blind };
    expect(tellStories(people, all, scene).told.some((t) => t.heard === 'new')).toBe(true);
  });
});

describe('a chain', () => {
  const link = (n: number, over: Partial<Belief> | null) =>
    person(n, { beliefs: over ? [belief(1, over)] : [] });
  const heard = (from: number, hops: number) => ({ from: pid(from), hops });
  const ends = (...persons: Person[]) => {
    const chain = chainOf({ persons }, pid(1), id(1));
    return chain && [chain.links.map((l) => l.id), chain.end, chain.from];
  };

  it('leads to a witness, or to whoever changed their mind, forgot or is gone', () => {
    expect(ends(link(1, null))).toBeNull();
    expect(ends(link(1, {}))).toEqual([[1], 'witness', null]);
    const [a, b] = [link(1, heard(2, 2)), link(2, heard(3, 1))];
    expect(ends(a, b, link(3, {}))).toEqual([[1, 2, 3], 'witness', null]);
    expect(ends(a, b, link(3, null))).toEqual([[1, 2], 'forgotten', 3]);
    expect(ends(a, b)).toEqual([[1, 2], 'gone', 3]);
    expect(ends(a, b, link(3, heard(1, 3)))).toEqual([[1, 2], 'differs', 3]);
    // At the most hops there are, it cannot be told who was first.
    const most = BELIEFS.maxHops;
    expect(ends(link(1, heard(2, most)), link(2, heard(1, most)))).toEqual([[1], 'differs', 2]);
  });

  it('ends for everyone in a long life with forgetting, retelling and deaths', () => {
    const events: ChronicleEvent[] = [];
    const seen = { witness: 0, differs: 0, forgotten: 0, gone: 0 };
    const [forgot, again] = [new Set<string>(), new Set<string>()];
    let people: People = GROUP;
    for (let day = DAY; day < DAY + 160; day++) {
      const start = day * TICKS_PER_DAY;
      const find = known(...events);
      const before = people;
      people = fadeBeliefs(people, find, day);
      people.persons.forEach((p, i) => {
        for (const b of before.persons[i]?.beliefs ?? []) {
          if (!p.beliefs.includes(b)) forgot.add(`${p.id} ${b.event}`);
        }
      });
      if (day < DAY + 30) {
        // A small and a great deed by turns, seen by two who do not agree.
        const event = land(day, { tick: start, numbers: [day % 2 ? 160 : 40] });
        events.push(event);
        const eyes = [day % 36, (day * 7 + 5) % 36].map((i) => people.persons[i]?.id);
        const persons = people.persons.map((p) => {
          const which = eyes.indexOf(p.id);
          if (which < 0) return p;
          const saw = { reading: which ? Wrath : Wonder, certainty: 70 + 25 * which };
          return withBelief(p, belief(day, { tick: start, ...saw }), known(...events), day);
        });
        people = { ...people, persons };
        // The dead take their beliefs with them.
        if (day % 6 === 0) people = { ...people, persons: people.persons.slice(1) };
      }
      const all = people.persons.map((p) => p.id);
      for (let hour = 6; hour < 21; hour += 3) {
        const tick = start + hour * 400;
        // Not everyone meets everyone: they stand elsewhere every time.
        const whereabouts = places(people).map((w) => {
          const spot = at(((w.id * 7 + hour * 31 + day) % 36) * 3, 0);
          return { ...w, walk: standing(spot, 0) };
        });
        const scene = { seed: 7, tick, whereabouts, find: known(...events) };
        const { people: after, told } = tellStories(people, all, scene);
        people = after;
        for (const t of told) {
          if (t.heard === 'new' && forgot.has(`${t.listener} ${t.event}`)) {
            again.add(`${t.listener} ${t.event}`);
          }
        }
      }
      for (const p of people.persons) {
        for (const b of p.beliefs) {
          expect(() => checkedBelief(b)).not.toThrow();
          const chain = chainOf(people, p.id, b.event);
          const hops = chain?.links.map((l) => l.belief.hops) ?? [];
          expect(hops.length).toBeGreaterThan(0);
          expect(hops.every((h, i) => i === 0 || h < (hops[i - 1] as number))).toBe(true);
          if (chain) seen[chain.end]++;
        }
      }
    }
    // Each way to end comes up.
    expect(Object.values(seen)).not.toContain(0);
    expect(again.size).toBeGreaterThan(0);
    // Nor does any story go on for ever: even a kindness is forgotten within 130 days.
    expect(people.persons.flatMap((p) => p.beliefs)).toEqual([]);
  });
});
