import { describe, expect, it } from 'vitest';
import { localPlane } from '../../../src/shared/localPlane';
import type { EntityId, Tick } from '../../../src/shared/types';
import {
  Act,
  Author,
  BELIEFS,
  CHRONICLE,
  type Belief,
  type Chronicle,
  type ChronicleEvent,
  EVENTS,
  type EventId,
  type EventKindInfo,
  EventKind,
  type Feelings,
  type Mind,
  type People,
  type Person,
  READINGS,
  READING,
  READING_REASON_NAMES,
  Reading,
  ReadingReason,
  type Reader,
  type SeenEvent,
  TICKS_PER_DAY,
  Trait,
  type Whereabouts,
  ageAt,
  beliefShares,
  beliefWeight,
  chanceToNotice,
  checkedBelief,
  createChronicle,
  createFelt,
  createIdSource,
  createSettlementSystem,
  createSim,
  dayOf,
  devotion,
  eventFinder,
  eventWeight,
  fadeBeliefs,
  feelingsOf,
  forgetEvents,
  generateGroup,
  idsAbove,
  isReadable,
  letBeliefsGo,
  letGo,
  moveGroup,
  readBeliefs,
  packBeliefs,
  readBefore,
  readEvent,
  inDoubt,
  readPeople,
  rememberedEvents,
  standing,
  sweepEvents,
  easedOf,
  touchOf,
  touchedBy,
  withBelief,
  withoutBeliefs,
  witness,
} from '../../../src/sim';

const DAY = 30;
const NOW: Tick = DAY * TICKS_PER_DAY + 4000;
const SEED = 7;
const PLACE = { x: 0, y: 0, z: 1 };
const { at } = localPlane(PLACE);
const id = (n: number) => n as EventId;
const { Mercy, Wrath, Wonder, Neglect, Chance } = Reading;

const land = (n: number, over: Partial<ChronicleEvent> = {}): ChronicleEvent =>
  Object.freeze({
    id: id(n),
    tick: NOW,
    kind: EventKind.LandRaised,
    by: Author.God,
    at: [0, 0, 1] as const,
    who: [],
    numbers: [80],
    cause: null,
    ...over,
  });
const belief = (event: number, over: Partial<Belief> = {}): Belief => ({
  event: id(event),
  reading: Wonder,
  certainty: 60,
  from: null,
  hops: 0,
  tick: NOW,
  grown: 0,
  why: ReadingReason.Common,
  ...over,
});
const finder = (events: readonly SeenEvent[]) => (n: EventId) => events.find((e) => e.id === n);
const calm: Feelings = { love: 0, fear: 0, awe: 0 };
const reader = (over: Partial<Reader> = {}): Reader => ({
  id: 5 as EntityId,
  traits: [],
  feelings: calm,
  touch: null,
  ...over,
});
/** How often each reading comes out over many events. */
function readings(who: Partial<Reader>, event: Partial<ChronicleEvent> = {}, told?: Reading) {
  const count = READINGS.map(() => 0);
  for (let n = 1; n <= 400; n++) {
    const judged = readEvent(land(n, event), reader(who), SEED, told);
    if (judged) count[judged.reading] = (count[judged.reading] ?? 0) + 1 / 400;
  }
  return count as [number, number, number, number, number];
}

const GROUP = generateGroup({ seed: 3, tick: NOW }).people;
const LARGE = generateGroup({ seed: 3, tick: NOW, size: 150 }).people;
/** Everyone out in the open near the middle, or in their huts, asleep or not. */
const places = (people: People, indoors = false, act: Act = Act.Stroll): Whereabouts[] =>
  people.persons.map((p, i) => ({
    id: p.id,
    walk: standing(at((i % 12) * 6, (i % 7) * 8), NOW - 100),
    faces: null,
    indoors,
    doing: { act, block: 1, why: null },
    needs: [0, 0, 0, 0, 0],
    thought: null,
  }));
const believers = ({ persons }: People, event: number) =>
  persons.filter((p) => p.beliefs.some((b) => b.event === event));
const see = (event: SeenEvent, people: People, whereabouts: Whereabouts[], known = [event]) =>
  witness(event, people, { seed: SEED, tick: NOW, whereabouts, find: finder(known) });

describe('the registries', () => {
  it('have an entry per reading and reason', () => {
    expect(Object.values(Reading)).toEqual(READINGS.map((_, i) => i));
    expect(new Set(READINGS.map((r) => r.name)).size).toBe(READINGS.length);
    expect(Object.values(ReadingReason)).toEqual(READING_REASON_NAMES.map((_, i) => i));
    // The packed form has 3 and 5 bits for them.
    expect(READINGS.length).toBeLessThanOrEqual(8);
    expect(READING_REASON_NAMES.length).toBeLessThanOrEqual(32);
  });

  it('say of every kind who can see it, whom it touches and what can be made of it', () => {
    EVENTS.forEach((info: EventKindInfo, kind) => {
      expect(info.seenFromM, info.name).toBeGreaterThanOrEqual(0);
      const { readings: known } = info;
      expect(isReadable({ kind: kind as EventKind }), info.name).toBe(known !== undefined);
      if (!known) return;
      // Everyone can take it for chance, and chance is near at hand: one deed converts nobody.
      const points = Object.values(known);
      expect(known[Chance], info.name).toBeGreaterThan(0);
      expect(points.length, info.name).toBeGreaterThan(2);
      for (const p of points) expect(p, info.name).toBeGreaterThan(0);
    });
    const readable = EVENTS.filter((e: EventKindInfo) => e.readings).map((e) => e.name);
    expect(readable).toEqual([
      'saved a life',
      'burned the winter store',
      'raised an effigy',
      'raised the land',
      'lowered the land',
      'storm',
      'rain',
      'dry spell',
      'lightning',
      'end of a dry spell',
      'unanswered prayer',
      'way cut off',
      'way opened',
      'carried by the hand',
      'brought home by the hand',
      'given a tree',
      'tree pulled up',
    ]);
  });
});

describe('the weather over a village (M5-36)', () => {
  const HOME = 77 as EntityId;
  const livesIn = () => HOME;
  const nature = { by: Author.Nature, who: [HOME] };
  const watch = (event: SeenEvent, where: Whereabouts[], lives = livesIn) =>
    witness(event, GROUP, {
      ...{ seed: SEED, tick: NOW, whereabouts: where, find: finder([event]) },
      livesIn: lives,
    });

  it('a dry spell is known to all who live there, asleep or not, and to nobody else', () => {
    const spell = land(1, { ...nature, kind: EventKind.DrySpell, numbers: [] });
    const asleep = places(GROUP, true, Act.Sleep);
    const all = GROUP.persons.length;
    expect(believers(watch(spell, asleep), 1).length).toBeGreaterThan(0.7 * all);
    expect(
      believers(
        watch(spell, asleep, () => 78 as EntityId),
        1,
      ),
    ).toHaveLength(0);
  });

  it('rain is mercy to those who missed it, the more the drier it was', () => {
    const rain = (drought: number): SeenEvent =>
      land(1, { ...nature, kind: EventKind.Rain, numbers: [drought] });
    expect(easedOf(rain(70), 5 as EntityId, livesIn)).toBe(0.7);
    expect(easedOf(rain(70), 5 as EntityId, () => null)).toBe(0);
    expect(easedOf(land(1, { who: [HOME] }), 5 as EntityId, livesIn)).toBe(0);
    const event = { kind: EventKind.Rain, by: Author.Nature, who: [HOME] };
    const mercy = [0, 0.3, 0.6, 0.9].map(
      (eased) => readings({ eased, feelings: { ...calm, love: 40 } }, event)[Mercy],
    );
    expect(mercy).toEqual([...mercy].sort((a, b) => a - b));
    expect(mercy[0]).toBeLessThan(0.05);
    expect(mercy[3]).toBeGreaterThan(0.3);
    const why = readEvent(
      land(3, event),
      reader({ eased: 1, feelings: { ...calm, love: 90 } }),
      SEED,
    );
    expect(why).toMatchObject({ reading: Mercy, why: ReadingReason.Eased });
  });
});

describe('a reading', () => {
  it('of the same deed differs with the devout, the doubting and the harmed', () => {
    const devout = readings({ traits: [Trait.Devout] });
    const doubting = readings({ traits: [Trait.Doubting] });
    const harmed = readings({ touch: { how: 'harmed', whom: 'self', points: READING.self } });
    expect(devout[Wonder] + devout[Mercy]).toBeGreaterThan(0.9);
    expect(doubting[Chance]).toBeGreaterThan(0.9);
    expect(harmed[Wrath]).toBeGreaterThan(0.9);
    // The rest are of two minds.
    const others = readings({});
    expect(others[Chance]).toBeGreaterThan(0.3);
    expect(others[Chance]).toBeLessThan(0.7);
  });

  it('gives the reason that weighed most', () => {
    const why = (who: Partial<Reader>, reading: Reading, told?: Reading) => {
      for (let n = 1; n <= 400; n++) {
        const judged = readEvent(land(n), reader(who), SEED, told);
        if (judged?.reading === reading) return judged.why;
      }
      throw new Error('never read so');
    };
    const touched = (how: 'helped' | 'harmed', whom: 'self' | 'loved' | 'hated') => ({
      touch: { how, whom, points: 30 },
    });
    expect(why({}, Chance)).toBe(ReadingReason.Common);
    expect(why({ traits: [Trait.Doubting] }, Chance)).toBe(ReadingReason.Character);
    expect(why(touched('harmed', 'self'), Wrath)).toBe(ReadingReason.Harmed);
    expect(why(touched('harmed', 'loved'), Wrath)).toBe(ReadingReason.LovedOneHarmed);
    expect(why(touched('harmed', 'hated'), Mercy)).toBe(ReadingReason.EnemyHarmed);
    expect(why(touched('helped', 'self'), Mercy)).toBe(ReadingReason.Helped);
    expect(why({ feelings: { ...calm, awe: 90 } }, Wonder)).toBe(ReadingReason.Awe);
    expect(why({ feelings: { ...calm, fear: 90 } }, Wrath)).toBe(ReadingReason.Fear);
    expect(why({}, Wrath, Wrath)).toBe(ReadingReason.Told);
    // Who feels next to nothing does not judge by it.
    expect(why({ feelings: { ...calm, awe: 10 } }, Wonder)).toBe(ReadingReason.Common);
  });

  it('leans to what they feel, but not by that alone', () => {
    const loving = readings({ feelings: { love: 80, fear: 0, awe: 0 } });
    expect(loving[Mercy]).toBeGreaterThan(readings({})[Mercy] + 0.3);
    expect(loving[Mercy]).toBeLessThan(0.9);
    expect(readings({ feelings: { love: 0, fear: 100, awe: 0 } })[Wrath]).toBeGreaterThan(0.5);
  });

  it('leans to that of whoever tells of it, but not against strong feelings', () => {
    const alone = readings({});
    const told = readings({}, {}, Wrath);
    expect(told[Wrath]).toBeGreaterThan(alone[Wrath] + 0.2);
    expect(told[Wonder]).toBeGreaterThan(0);
    const awed = { feelings: { love: 0, fear: 0, awe: 60 } };
    expect(readings(awed, {}, Wonder)[Wonder]).toBeGreaterThan(0.95);
    expect(readings(awed, {}, Wrath)[Wonder]).toBeGreaterThan(0.5);
  });

  it('of the same person differs from world to world, by the noise alone', () => {
    const all = (seed: number) =>
      Array.from({ length: 200 }, (_, n) => readEvent(land(n + 1), reader(), seed));
    const [here, there] = [all(SEED), all(SEED + 1)];
    const same = here.filter((x, i) => x?.reading === there[i]?.reading).length;
    expect(same).toBeGreaterThan(20);
    expect(same).toBeLessThan(180);
    expect(all(SEED)).toEqual(here);
  });

  it('is surer the greater the lead, within 30 and 95, and the same whenever asked', () => {
    const certainties = (who: Partial<Reader>) =>
      Array.from({ length: 200 }, (_, n) => readEvent(land(n + 1), reader(who), SEED)?.certainty);
    const mean = (list: (number | undefined)[]) =>
      list.reduce<number>((sum, c) => sum + (c ?? NaN), 0) / list.length;
    const torn = certainties({});
    const sure = certainties({ traits: [Trait.Doubting] });
    expect(mean(sure)).toBeGreaterThan(mean(torn) + 15);
    for (const c of [...torn, ...sure]) {
      expect(Number.isInteger(c)).toBe(true);
      expect(c).toBeGreaterThanOrEqual(30);
      expect(c).toBeLessThanOrEqual(95);
    }
    expect(certainties({})).toEqual(torn);
  });

  it('is only one that fits the kind, and there is none of a wedding', () => {
    const helped = { touch: { how: 'helped', whom: 'self', points: 99 } } as const;
    const burned = { kind: EventKind.BurnedStore, numbers: [], who: [1, 2] as EntityId[] };
    expect(readings(helped, burned)[Wonder]).toBe(0);
    const wedding = land(1, { kind: EventKind.Married, numbers: [], who: [1, 2] as EntityId[] });
    expect(readEvent(wedding, reader(), SEED)).toBeNull();
    expect(see(wedding, GROUP, places(GROUP))).toBe(GROUP);
  });
});

describe('deeds of people', () => {
  const inGroup = (kind: EventKind, a: Person, b: Person, n = 1) =>
    land(n, { kind, numbers: [], who: [a.id, b.id], by: Author.People });
  const adults = GROUP.persons.filter((p) => ageAt(p, NOW) >= 16);
  const byId = (n: EntityId | undefined) => GROUP.persons.find((p) => p.id === n);

  it('touch those they happen to, their kin and whoever loves or hates them', () => {
    const owner = adults.find((p) => p.spouse !== null && byId(p.spouse)) as Person;
    const other = adults.find((p) => p.id !== owner.id && p.id !== owner.spouse) as Person;
    const touched = touchedBy(inGroup(EventKind.BurnedStore, other, owner), GROUP);
    expect(touched).toEqual([[owner, 'harmed']]);
    expect(touchOf(owner, touched)).toMatchObject({ how: 'harmed', whom: 'self' });
    expect(touchOf(byId(owner.spouse as EntityId) as Person, touched)).toMatchObject({
      whom: 'loved',
      points: READING.kin,
    });
    const stranger = { ...other, id: 9999 as EntityId, parents: [], spouse: null } as const;
    const bound = (regard: number) => ({ ...stranger, bonds: [{ to: owner.id, regard }] });
    expect(touchOf({ ...stranger, bonds: [] }, touched)).toBeNull();
    expect(touchOf(bound(50), touched)).toMatchObject({ whom: 'loved', points: READING.bond / 2 });
    expect(touchOf(bound(-100), touched)).toMatchObject({ whom: 'hated', points: READING.bond });
    const siblings = GROUP.persons.filter((p) => p.parents.length > 0);
    const [one, two] = siblings.flatMap((a) => {
      const b = siblings.find((x) => x !== a && x.parents[0] === a.parents[0]);
      return b ? [a, b] : [];
    }) as [Person, Person];
    expect(touchOf(one, [[two, 'helped']])).toMatchObject({ whom: 'loved' });
  });

  it('are read as the doing of the god by some: a rescue as mercy, a fire as wrath', () => {
    const all = { rescue: READINGS.map(() => 0), fire: READINGS.map(() => 0), owner: 0, tries: 0 };
    for (let n = 0; n < 60; n++) {
      const [a, b] = [adults[n % adults.length], adults[(7 * n + 3) % adults.length]];
      if (!a || !b || a === b) continue;
      for (const [name, kind] of [
        ['rescue', EventKind.SavedLife],
        ['fire', EventKind.BurnedStore],
      ] as const) {
        const event = inGroup(kind, a, b, 2 * n + 1);
        const { persons } = see(event, GROUP, places(GROUP));
        for (const p of persons) {
          const [made] = p.beliefs;
          if (!made) continue;
          all[name][made.reading] = (all[name][made.reading] ?? 0) + 1;
          if (name === 'fire' && p.id === b.id) {
            all.tries++;
            if (made.reading === Wrath || made.reading === Neglect) all.owner++;
          }
        }
        // Whoever took part knows of it wherever they are.
        const nowhere = see(event, GROUP, []);
        expect(believers(nowhere, event.id).map((p) => p.id)).toEqual(
          [a.id, b.id].sort((x, y) => x - y),
        );
      }
    }
    const [rescue, fire] = [all.rescue, all.fire].map((l) => {
      const sum = l.reduce((x, y) => x + y, 0);
      return l.map((x) => x / sum);
    }) as [number[], number[]];
    expect(rescue[Mercy]).toBeGreaterThan(0.4);
    expect(rescue[Chance]).toBeGreaterThan(0.05);
    expect(rescue[Wrath]).toBe(0);
    expect(fire[Wrath]).toBeGreaterThan(0.2);
    expect(fire[Neglect]).toBeGreaterThan(0.02);
    expect(fire[Chance]).toBeGreaterThan(0.2);
    // Whoever lost their winter store seldom calls it chance.
    expect(all.tries).toBeGreaterThan(40);
    expect(all.owner / all.tries).toBeGreaterThan(0.85);
  });
});

describe('witnesses', () => {
  const share = (event: SeenEvent, people: People, whereabouts: Whereabouts[]) => {
    const grown = people.persons.filter((p) => ageAt(p, NOW) >= BELIEFS.fromAge);
    let seen = 0;
    for (let n = 1; n <= 20; n++) {
      const e = { ...event, id: id(n) };
      seen += believers(see(e, people, whereabouts), n).length / grown.length / 20;
    }
    return seen;
  };
  const far = (metres: number): Partial<ChronicleEvent> => {
    const { x, y, z } = at(metres, 0);
    return { at: [x, y, z] };
  };

  it('are fewer the farther it is, few by night, and nobody beyond its range', () => {
    const out = places(LARGE);
    const near = share(land(1, far(100)), LARGE, out);
    const middle = share(land(1, far(400)), LARGE, out);
    expect(near).toBeGreaterThan(0.75);
    expect(near).toBeLessThan(1);
    expect(middle).toBeGreaterThan(0.3);
    expect(middle).toBeLessThan(0.65);
    expect(share(land(1, far(1100)), LARGE, out)).toBe(0);
    const asleep = share(land(1, far(100)), LARGE, places(LARGE, true, Act.Sleep));
    expect(asleep).toBeGreaterThan(0.03);
    expect(asleep).toBeLessThan(0.25);
    const inside = share(land(1, far(100)), LARGE, places(LARGE, true));
    expect(inside).toBeGreaterThan(asleep);
    expect(inside).toBeLessThan(near / 2);
  });

  it('sleep through what is quiet, and see nothing of what has no place', () => {
    const [w] = places(GROUP, true, Act.Sleep) as [Whereabouts];
    const rescue = land(1, { kind: EventKind.SavedLife, numbers: [], who: [1, 2] as EntityId[] });
    expect(chanceToNotice(rescue, w, NOW)).toBe(0);
    expect(
      chanceToNotice(rescue, { ...w, doing: { ...w.doing, act: Act.Eat } }, NOW),
    ).toBeGreaterThan(0);
    expect(chanceToNotice(land(1), w, NOW)).toBeGreaterThan(0);
    expect(chanceToNotice({ ...land(1), at: null }, places(GROUP)[0] as Whereabouts, NOW)).toBe(0);
  });

  it('are at least six years old and have a place', () => {
    const after = see(land(1), LARGE, places(LARGE));
    const small = LARGE.persons.filter((p) => ageAt(p, NOW) < BELIEFS.fromAge);
    expect(small.length).toBeGreaterThan(3);
    const saw = new Set(believers(after, 1).map((p) => p.id));
    for (const p of small) expect(saw.has(p.id)).toBe(false);
    expect(see(land(1), LARGE, [])).toBe(LARGE);
  });

  it('believe what they saw themselves, from that moment on; the others are untouched', () => {
    const after = see(land(1), LARGE, places(LARGE));
    LARGE.persons.forEach((before, i) => {
      const p = after.persons[i] as Person;
      if (p === before) return;
      expect(p).toEqual({ ...before, beliefs: p.beliefs });
      expect(p.beliefs).toMatchObject([{ event: 1, from: null, hops: 0, grown: 0, tick: NOW }]);
    });
    expect(new Set(believers(after, 1).map((p) => p.beliefs[0]?.reading)).size).toBeGreaterThan(2);
  });
});

describe('the true author', () => {
  it('is not even looked at', () => {
    const blind = (event: ChronicleEvent): SeenEvent =>
      Object.defineProperty({ ...event }, 'by', {
        get() {
          throw new Error('somebody looked');
        },
      });
    const events = [land(1), land(2), land(3, { kind: EventKind.LandLowered })].map(blind);
    let people = LARGE;
    for (const e of events) people = see(e, people, places(LARGE), events);
    const find = finder(events);
    expect(people.persons.some((p) => p.beliefs.length === 3)).toBe(true);
    for (const p of people.persons) feelingsOf(p, find, DAY);
    fadeBeliefs(people, find, DAY + 40);
    letBeliefsGo(people, (b) => b.event === 2, find, DAY);
    expect(() => (events[0] as ChronicleEvent).by).toThrow();
  });

  it('changes neither beliefs nor feelings, also when two did it together', () => {
    const { God, Nature, People: Them } = Author;
    const [{ x, y, z }] = [at(150, 0)];
    const played = (...authors: Author[]) => {
      let people = LARGE;
      const fresh: EventId[] = [];
      const store = createChronicle(undefined, (e) => fresh.push(e.id));
      authors.forEach((by, i) => {
        // The first four are one stroke, then another begins.
        const tick = NOW + (i < 4 ? i : 5000 + i);
        const kind = i < 6 ? EventKind.LandRaised : EventKind.LandLowered;
        store.record({ tick, kind, by, at: { x, y, z }, who: [], numbers: [8] });
        const find = eventFinder(store.chronicle);
        for (const n of fresh.splice(0)) {
          const scene = { seed: SEED, tick, whereabouts: places(LARGE), find };
          people = witness(find(n) as SeenEvent, people, scene);
        }
      });
      const { chronicle } = store;
      const days = [DAY, DAY + 5].map((day) => createFelt()(people, chronicle, day));
      const later = fadeBeliefs(people, eventFinder(chronicle), DAY + 9);
      return { people, days, later, by: chronicle.events.map((e) => e.by) };
    };
    const all = [
      played(God, God, God, God, God, God, God),
      played(Nature, Nature, Nature, Nature, Nature, Nature, Nature),
      played(God, Nature, God, Them, Nature, God, Them),
    ];
    expect(all.map((x) => x.by)).toEqual([
      [God, God, God],
      [Nature, Nature, Nature],
      [Author.Mixed, Author.Mixed, Them],
    ]);
    const [first, ...others] = all.map(({ people, days, later }) => ({ people, days, later }));
    expect(first?.people.persons.some((p) => p.beliefs.length === 3)).toBe(true);
    for (const x of others) expect(x).toEqual(first);
  });
});

describe('feelings', () => {
  const settled: Feelings = { love: 10, fear: 10, awe: 10 };
  const mind = (...beliefs: Belief[]): Mind => ({ feelings: settled, beliefs });
  // 160 metres: weight 50.
  const events = [1, 2, 3, 4].map((n) => land(n, { numbers: [160] }));
  const find = finder(events);

  it('are the settled ones and the points of each belief by weight and certainty', () => {
    expect(eventWeight(events[0] as ChronicleEvent)).toBe(50);
    expect(feelingsOf(mind(), find, DAY)).toEqual(settled);
    const felt = (b: Partial<Belief>, day = DAY) => feelingsOf(mind(belief(1, b)), find, day);
    // 45 x 0.5 x 0.6 of awe, 5 x 0.5 x 0.6 of fear.
    expect(felt({}).awe).toBeCloseTo(10 + 13.5);
    expect(felt({}).fear).toBeCloseTo(10 + 1.5);
    expect(felt({ grown: 2 }).awe).toBeCloseTo(10 + 13.5 * 1.4);
    expect(felt({ reading: Chance })).toEqual(settled);
    expect(felt({ reading: Neglect }).love).toBeCloseTo(10 - 9);
    // Never below nothing, nor above everything.
    expect(felt({ reading: Neglect, certainty: 100 }).love).toBe(0);
    const many = mind(...events.map((e) => belief(e.id, { reading: Wrath, certainty: 100 })));
    expect(feelingsOf({ ...many, feelings: { ...settled, fear: 80 } }, find, DAY).fear).toBe(100);
  });

  it('fade by whole days: fear fast, awe slower, love slowest', () => {
    const gained = (reading: Reading, day: number) => {
      const { love, fear, awe } = feelingsOf(mind(belief(1, { reading })), find, day);
      return { love: love - 10, fear: fear - 10, awe: awe - 10 };
    };
    for (const [feeling, reading, fade] of [
      ['love', Mercy, 0.96],
      ['fear', Wrath, 0.8],
      ['awe', Wonder, 0.88],
    ] as const) {
      const first = gained(reading, DAY)[feeling];
      expect(first).toBeGreaterThan(10);
      for (const d of [1, 2, 7]) {
        expect(gained(reading, DAY + d)[feeling]).toBeCloseTo(first * fade ** d);
      }
    }
  });

  it('count repeats less: the third of the same kind and reading half', () => {
    const awe = (...beliefs: Belief[]) => feelingsOf(mind(...beliefs), find, DAY).awe - 10;
    const one = awe(belief(1));
    expect(awe(belief(1), belief(2))).toBeCloseTo(1.7 * one);
    expect(awe(belief(1), belief(2), belief(3))).toBeCloseTo(2.19 * one);
    // Another reading, or another kind, counts in full.
    const lowered = land(4, { kind: EventKind.LandLowered, numbers: [160] });
    const varied = finder([...events.slice(0, 3), lowered]);
    expect(feelingsOf(mind(belief(1), belief(4)), varied, DAY).awe - 10).toBeCloseTo(2 * one);
    // The strongest first, in whatever order they came.
    const weak = belief(2, { certainty: 30 });
    expect(awe(weak, belief(1))).toBeCloseTo(one + 0.35 * one);
    expect(awe(belief(1), weak)).toBeCloseTo(one + 0.35 * one);
  });

  it('grow with an event that grows, without a second belief', () => {
    const at80 = feelingsOf(mind(belief(1)), finder([land(1, { numbers: [80] })]), DAY).awe;
    const at160 = feelingsOf(mind(belief(1)), find, DAY).awe;
    expect(at160).toBeGreaterThan(at80 + 2);
  });

  it('of everyone come with their devotion, and are worked out once', () => {
    const people = see(land(1), GROUP, places(GROUP));
    const chronicle: Chronicle = { nextId: id(2), events: [land(1)] };
    const felt = createFelt();
    const now = felt(people, chronicle, DAY);
    people.persons.forEach((p, i) => {
      const f = feelingsOf(p, finder([land(1)]), DAY);
      expect(now[i]).toEqual({ id: p.id, ...f, devotion: devotion(f) });
    });
    expect(felt(people, chronicle, DAY)).toBe(now);
    expect(felt(people, chronicle, DAY + 1)).not.toBe(now);
  });
});

describe('letting go', () => {
  const settled: Feelings = { love: 10, fear: 10, awe: 10 };
  const events = Array.from({ length: 40 }, (_, i) => land(i + 1, { numbers: [160] }));
  const find = finder(events);

  it('leaves half of what the belief added', () => {
    const mind: Mind = { feelings: settled, beliefs: [belief(1), belief(2, { reading: Wrath })] };
    const [wonder, wrath] = beliefShares(mind.beliefs, find, DAY + 2) as [Feelings, Feelings];
    const after = letGo(mind, (b) => b.event === 2, find, DAY + 2);
    expect(after.beliefs).toEqual([belief(1)]);
    expect(after.feelings.fear).toBeCloseTo(10 + wrath.fear / 2);
    expect(after.feelings.love).toBeCloseTo(10 + wrath.love / 2);
    const none = letGo(mind, () => true, find, DAY + 2);
    expect(none.feelings.awe).toBeCloseTo(10 + (wrath.awe + wonder.awe) / 2);
    expect(letGo(mind, () => false, find, DAY)).toBe(mind);
    // Within bounds, or the save could not be read.
    const full = letGo(
      { ...mind, feelings: { love: 0, fear: 99, awe: 100 } },
      () => true,
      find,
      DAY,
    );
    expect(full.feelings).toEqual({ love: 0, fear: 100, awe: 100 });
  });

  it('comes to what is faint, at the start of a day', () => {
    const [p] = GROUP.persons as [Person];
    const believer = {
      ...p,
      beliefs: [belief(1, { reading: Wrath }), belief(2, { reading: Mercy })],
    };
    const people = { ...GROUP, persons: [believer, ...GROUP.persons.slice(1)] };
    const weight = (day: number) =>
      beliefWeight(believer.beliefs[0] as Belief, land(1, { numbers: [160] }), day);
    const last = Array.from({ length: 40 }, (_, i) => DAY + i)
      .filter((d) => weight(d) >= BELIEFS.faint)
      .at(-1) as number;
    expect(last).toBeGreaterThan(DAY + 5);
    expect(fadeBeliefs(people, find, last)).toBe(people);
    const after = fadeBeliefs(people, find, last + 1);
    expect(after.persons[0]?.beliefs).toEqual([believer.beliefs[1]]);
    expect(after.persons[0]?.feelings.fear).toBeGreaterThan(p.feelings.fear);
    expect(after.persons[1]).toBe(people.persons[1]);
  });

  it('makes room for a new belief: the lightest of the others goes, never the new one', () => {
    let mind: Mind = { feelings: settled, beliefs: [] };
    for (let n = 1; n <= BELIEFS.most; n++) {
      mind = withBelief(mind, belief(n, { certainty: n === 7 ? 35 : 60 + n }), find, DAY);
    }
    expect(mind.beliefs).toHaveLength(BELIEFS.most);
    expect(mind.feelings).toEqual(settled);
    const share = beliefShares(mind.beliefs, find, DAY)[6] as Feelings;
    const after = withBelief(mind, belief(30, { certainty: 1 }), find, DAY);
    expect(after.beliefs.map((b) => b.event)).toEqual([
      ...mind.beliefs.map((b) => b.event).filter((n) => n !== 7),
      30,
    ]);
    expect(after.feelings.awe).toBeCloseTo(10 + share.awe / 2);
  });

  it('does not come with a change of mind: there is one belief per event, and nothing is left', () => {
    const mind: Mind = { feelings: settled, beliefs: [belief(1), belief(2)] };
    const told = belief(1, { reading: Wrath, from: 9 as EntityId, hops: 2, grown: 1 });
    expect(withBelief(mind, told, find, DAY)).toEqual({
      feelings: settled,
      beliefs: [told, belief(2)],
    });
  });

  it('also comes when the limit takes the event, and the dead need no change', () => {
    const chronicle: Chronicle = { nextId: id(100), events: [land(1, { numbers: [0] }), land(2)] };
    const [p] = GROUP.persons as [Person];
    const believer: Person = { ...p, history: [], beliefs: [belief(1), belief(2)] };
    const people: People = { ...GROUP, persons: [believer], dead: [], feuds: [] };
    const roots = rememberedEvents(people);
    expect([...roots.remembered]).toEqual([1, 2]);
    // Both are roots, but there is room for one: the lighter goes.
    const kept = sweepEvents(chronicle.events, [roots], 1);
    expect(kept.map((e) => e.id)).toEqual([2]);
    const isGone = (n: EventId) => !kept.some((e) => e.id === n);
    const share = beliefShares(believer.beliefs, eventFinder(chronicle), DAY)[0] as Feelings;
    const after = forgetEvents(
      letBeliefsGo(people, (b) => isGone(b.event), eventFinder(chronicle), DAY),
      (n) => !isGone(n),
    );
    expect(after.persons[0]?.beliefs).toEqual([belief(2)]);
    expect(share.awe).toBeGreaterThan(1);
    expect(after.persons[0]?.feelings.awe).toBeCloseTo(p.feelings.awe + share.awe / 2);
  });

  it('is what the settlements do after a sweep', () => {
    const store = createChronicle({ nextId: id(100), events: [land(1), land(2)] });
    const persons = GROUP.persons.map((p) => ({
      ...p,
      history: [],
      beliefs: [belief(1), belief(2)],
    }));
    const people: People = { ...GROUP, persons, feuds: [], dead: [] };
    const settlements = createSettlementSystem({
      seed: SEED,
      startTick: NOW,
      fog: null,
      effigies: () => [],
      terrainEdits: () => null,
      people,
      ids: createIdSource(idsAbove({ effigies: [], settlements: [], people })),
      chronicle: store,
    });
    const before = store.chronicle;
    store.sweep([{ remembered: [id(2)], held: [] }]);
    settlements.forget(before, NOW);
    settlements.people.persons.forEach((p, i) => {
      const [share] = beliefShares([belief(1), belief(2)], eventFinder(before), DAY) as [Feelings];
      expect(p.beliefs).toEqual([belief(2)]);
      const { awe } = (persons[i] as Person).feelings;
      expect(p.feelings.awe).toBeCloseTo(Math.min(100, awe + share.awe / 2));
    });
  });
});

describe('the sweep of the sim', () => {
  it('leaves half of a belief whose event the limit takes', () => {
    // More beliefs than people can have, so that one village reaches the limit.
    const events = Array.from({ length: 9000 }, (_, i) => land(i + 1, { numbers: [160] }));
    const each = Math.ceil(events.length / LARGE.persons.length);
    const persons = LARGE.persons.map((p, i) => ({
      ...p,
      history: [],
      feelings: { love: 0, fear: 0, awe: 0 },
      beliefs: events.slice(i * each, (i + 1) * each).map((e) => belief(e.id)),
    }));
    const sim = createSim({
      seed: SEED,
      startTick: (DAY + 1) * TICKS_PER_DAY - 1,
      people: { ...LARGE, persons, dead: [], feuds: [] },
      chronicle: { nextId: id(events.length + 1), events },
    });
    sim.tick();
    const { chronicle, people } = sim.getView();
    expect(chronicle.events).toHaveLength(CHRONICLE.keep);
    const kept = new Set(chronicle.events.map((e) => e.id));
    let losers = 0;
    people.persons.forEach((p, i) => {
      const before = (persons[i] as Person).beliefs;
      expect(p.beliefs).toEqual(before.filter((b) => kept.has(b.event)));
      const shares = beliefShares(before, finder(events), DAY + 1);
      const lost = shares.filter((_, k) => !kept.has((before[k] as Belief).event));
      const awe = lost.reduce((sum, s) => sum + s.awe, 0);
      if (awe > 0.1) losers++;
      expect(p.feelings.awe).toBeCloseTo(Math.min(100, awe * BELIEFS.settles));
    });
    expect(losers).toBeGreaterThan(5);
  });
});

describe('beliefs in a save', () => {
  const events = Array.from({ length: 20 }, (_, i) => land(i + 1, { tick: 0 }));
  const chronicle: Chronicle = { nextId: id(100), events };
  const [one, two] = GROUP.persons as [Person, Person];
  const held = [
    belief(3),
    belief(1, { reading: Neglect, certainty: 1, tick: 0, why: ReadingReason.EnemyHarmed }),
    belief(20, {
      reading: Chance,
      certainty: 100,
      from: 9999 as EntityId,
      hops: 63,
      grown: 3,
      why: ReadingReason.Told,
    }),
  ];
  const bare = withoutBeliefs(GROUP);
  const withThem: People = {
    ...GROUP,
    persons: GROUP.persons.map((p) => (p === two ? { ...p, beliefs: held } : p)),
  };
  const read = (raw: unknown, now = NOW) => readBeliefs(raw, bare, chronicle, now);

  it('come back exactly, in their order, 5 integers each', () => {
    const packed = packBeliefs(withThem);
    expect(packed).toHaveLength(15);
    expect([...read(structuredClone(packed))]).toEqual([[two.id, held]]);
    // With the people themselves, here without their past.
    const persons = bare.persons.map((p) => ({ ...p, history: [] }));
    const dead = bare.dead.map((p) => ({ ...p, history: [] }));
    const raw = { ...bare, persons, dead, feuds: [] };
    expect(readPeople(raw, NOW, chronicle, packed).persons[1]?.beliefs).toEqual(held);
    expect(readPeople(raw, NOW, chronicle).persons[1]?.beliefs).toEqual([]);
    expect(packBeliefs(GROUP)).toHaveLength(0);
    for (const p of bare.persons) expect(p).not.toHaveProperty('beliefs');
  });

  it('bear any time a save can have', () => {
    const early: Chronicle = { ...chronicle, events: [land(1, { tick: -1e12 })] };
    for (const tick of [-1e12, -(2 ** 32) - 1, -1, 0, 2 ** 31, 2 ** 32 + 5, 1e12]) {
      const packed = packBeliefs({ persons: [{ ...one, beliefs: [belief(1, { tick })] }] });
      expect(readBeliefs(packed, bare, early, 1e12).get(one.id)?.[0]?.tick).toBe(tick);
    }
  });

  it.each<[string, (b: Int32Array) => unknown]>([
    ['nobody', (b) => (b[0] = 9999)],
    ['one of the dead', (b) => (b[0] = GROUP.dead[0]?.id ?? 0)],
    ['no event', (b) => (b[1] = 0)],
    ['a forgotten event', (b) => (b[1] = 50)],
    ['one event twice', (b) => (b[6] = b[1] as number)],
    ['a day to come', (b) => (b[2] = NOW + 1)],
    ['a time beyond all', (b) => (b[4] = (b[4] as number) | (255 << 23))],
    ['a teller below nobody', (b) => (b[3] = -2)],
    ['own eyes and a teller', (b) => (b[3] = 5)],
    ['an unknown reading', (b) => (b[4] = (b[4] as number) | 7)],
    ['no certainty', (b) => (b[4] = (b[4] as number) & ~(127 << 3))],
    ['too much certainty', (b) => (b[4] = (b[4] as number) | (127 << 3))],
    ['an unknown reason', (b) => (b[4] = (b[4] as number) | (31 << 18))],
  ])('are refused: %s', (_, spoil) => {
    const packed = packBeliefs(withThem);
    expect(() => read(packed)).not.toThrow();
    spoil(packed);
    expect(() => read(packed)).toThrow(RangeError);
  });

  it.each([undefined, [], new Int32Array(4), new Uint8Array(5)])('are refused: %o', (raw) => {
    expect(() => read(raw)).toThrow(RangeError);
  });

  it('are refused from before the event, or beyond the cap', () => {
    const late: Chronicle = { ...chronicle, events: [land(1, { tick: 100 })] };
    const early = packBeliefs({ persons: [{ ...one, beliefs: [belief(1, { tick: 99 })] }] });
    expect(() => readBeliefs(early, bare, late, NOW)).toThrow(RangeError);
    const many = (count: number) =>
      packBeliefs({
        persons: [{ ...one, beliefs: Array.from({ length: count }, (_, i) => belief(i + 1)) }],
      });
    expect(() => read(many(BELIEFS.most))).not.toThrow();
    expect(() => read(many(BELIEFS.most + 1))).toThrow(RangeError);
  });

  it('are never made if they could not be read again', () => {
    for (const wrong of [
      { certainty: 0 },
      { certainty: 50.5 },
      { hops: 1 },
      { from: 3 as EntityId },
      { from: 3 as EntityId, hops: 64 },
      { grown: 4 },
      { tick: 0.5 },
    ]) {
      expect(() => checkedBelief(belief(1, wrong)), JSON.stringify(wrong)).toThrow(RangeError);
    }
  });

  it('fit with five large settlements that believe all they can, after a sweep at the limit', () => {
    const deeds = Array.from({ length: 9000 }, (_, i) =>
      land(i + 1, { tick: i, numbers: [i % 160] }),
    );
    let [persons, houses, next] = [0, 0, deeds.length];
    const groups = [0, 1, 2, 3, 4].map((seed) => {
      const made = generateGroup({ seed, tick: NOW, size: 150 });
      const group = moveGroup(made, { persons, houses, events: next });
      persons += made.people.persons.length + made.people.dead.length;
      houses += made.people.houses.length;
      next += made.events.length;
      return group;
    });
    let n = 0;
    const people: People = {
      version: GROUP.version,
      persons: groups.flatMap((g) =>
        g.people.persons.map((p) => {
          const beliefs = Array.from({ length: BELIEFS.most }, () =>
            belief((n++ % deeds.length) + 1, { reading: (n % 4) as Reading }),
          );
          return { ...p, beliefs };
        }),
      ),
      dead: groups.flatMap((g) => g.people.dead),
      houses: groups.flatMap((g) => g.people.houses),
      feuds: groups.flatMap((g) => g.people.feuds),
    };
    const before: Chronicle = {
      nextId: id(next + 1),
      events: [...deeds, ...groups.flatMap((g) => g.events)],
    };
    const store = createChronicle(before);
    store.sweep([rememberedEvents(people)]);
    const kept = new Set(store.chronicle.events.map((e) => e.id));
    expect(kept.size).toBe(CHRONICLE.keep);
    const after = forgetEvents(
      letBeliefsGo(people, (b) => !kept.has(b.event), eventFinder(before), DAY),
      (e) => kept.has(e),
    );
    const left = after.persons.reduce((sum, p) => sum + p.beliefs.length, 0);
    expect(left).toBeLessThan(750 * BELIEFS.most);
    const packed = packBeliefs(after);
    expect(packed.byteLength).toBeLessThan(240_000);
    expect(readPeople(withoutBeliefs(after), NOW, store.chronicle, packed)).toEqual(after);
  });

  it('move with their group', () => {
    const [, , last] = held as [Belief, Belief, Belief];
    const group = { people: withThem, events };
    const moved = moveGroup(group, { ticks: 500, persons: 1000, houses: 50, events: 7000 });
    expect(moved.people.persons[1]?.beliefs[2]).toEqual({
      ...last,
      event: 7020,
      from: 10_999,
      tick: NOW + 500,
    });
    expect(moved.people.persons[1]?.beliefs[0]?.from).toBeNull();
  });

  it('know whole days', () => {
    expect([-1, 0, TICKS_PER_DAY - 1, TICKS_PER_DAY].map(dayOf)).toEqual([-1, 0, 0, 1]);
  });
});

describe('people of a village that does not believe (M5-40)', () => {
  const events = [
    land(1),
    land(2, { kind: EventKind.LandLowered }),
    land(3, { kind: EventKind.Lightning }),
    land(4, { kind: EventKind.Rain, by: Author.God, cause: id(9), numbers: [1] }),
    land(5, { kind: EventKind.Rain, by: Author.God, numbers: [1] }),
  ] as const;
  const find = finder(events);
  const after =
    (...beliefs: Belief[]) =>
    (event: ChronicleEvent) =>
      readBefore({ beliefs }, event, find);

  it('take the same wonder again for how things are, and another kind for one more', () => {
    const seen = after(belief(1), belief(2));
    expect(seen(events[0])[Wonder]).toBeLessThan(0);
    expect(seen(events[2])[Wonder]).toBe(1);
    // The event itself, of which they hear a second time, is no other.
    expect(after(belief(3))(events[2])[Wonder]).toBe(0);
  });

  it('take blow upon blow for a thunderstorm, and one after half a day for wrath', () => {
    const blow = (n: number, tick: number) => land(n, { kind: EventKind.Lightning, tick });
    const blows = [blow(1, 0), blow(2, 2400), blow(3, 7200)];
    const wrath = (event: ChronicleEvent, ...of: Belief[]) =>
      readBefore({ beliefs: of }, event, finder(blows))[Wrath];
    const [first, soon, later] = blows as [ChronicleEvent, ChronicleEvent, ChronicleEvent];
    // Whatever they took the first for.
    for (const reading of [Wrath, Reading.Chance]) {
      expect(wrath(soon, belief(1, { reading }))).toBeLessThan(0);
      expect(wrath(later, belief(2, { reading }))).toBeCloseTo(0);
    }
    expect(wrath(first)).toBeCloseTo(0);
  });

  it('take a kindness for one more only if somebody had prayed for it', () => {
    const helped = after(belief(4, { reading: Mercy }), belief(1, { reading: Mercy }));
    expect(helped(events[3])[Mercy]).toBe(2);
    expect(helped(events[4])[Mercy]).toBe(0);
  });

  it('doubt less the more they love or admire, and as much as ever while they only fear', () => {
    expect(inDoubt(0.5, calm)).toBe(0.5);
    const some = inDoubt(0.5, { love: 20, fear: 0, awe: 10 });
    expect(some).toBeGreaterThan(0.5);
    expect(inDoubt(0.5, { love: 70, fear: 0, awe: 0 })).toBe(1);
    expect(inDoubt(0.5, { love: 0, fear: 100, awe: 0 })).toBe(0.5);
  });

  it('are less sure of a god in what they see than those who believe', () => {
    const bolt = land(3, { kind: EventKind.Lightning });
    const all = new Set(LARGE.persons.map((p) => p.id));
    const scene = { seed: SEED, tick: NOW, whereabouts: places(LARGE), find };
    const sure = (people: People, reading: Reading): number => {
      const found = people.persons.flatMap((p) => p.beliefs).filter((b) => b.reading === reading);
      return found.reduce((sum, b) => sum + b.certainty, 0) / found.length;
    };
    const none = { ...LARGE, persons: LARGE.persons.map((p) => ({ ...p, feelings: calm })) };
    const doubting = witness(bolt, none, { ...scene, doubts: (p) => all.has(p) });
    expect(sure(doubting, Wrath)).toBeLessThan(0.75 * sure(witness(bolt, none, scene), Wrath));
  });
});
