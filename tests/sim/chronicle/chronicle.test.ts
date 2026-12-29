import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import { type EntityId, entityId } from '../../../src/shared/types';
import {
  Author,
  CHRONICLE,
  type Chronicle,
  type ChronicleEvent,
  EMPTY_CHRONICLE,
  EVENTS,
  EVENT_STRIDE,
  type EventId,
  type EventKindInfo,
  EventKind,
  type EventReport,
  type EventRoots,
  MAX_NUMBERS,
  MAX_WHO,
  createChronicle,
  eventInfo,
  eventWeight,
  findEvent,
  packChronicle,
  readChronicle,
  sweepEvents,
} from '../../../src/sim/chronicle';
import { TICKS_PER_DAY } from '../../../src/sim/clock';
import {
  type Group,
  MAX_MAJOR_EVENTS,
  type People,
  SKILL_COUNT,
  forgetEvents,
  generateGroup,
  moveGroup,
  readPeople,
  rememberedEvents,
} from '../../../src/sim/people';

const at = (eastM: number, northM = 0) =>
  latLonToVec3(northM / PLANET_RADIUS_M, eastM / PLANET_RADIUS_M);
const id = (n: number): EventId => n as EventId;
const who = (...ids: number[]): EntityId[] => ids.map(entityId);

/** One dab of the brush. */
const dab = (tick: number, eastM = 0, over: Partial<EventReport> = {}): EventReport => ({
  tick,
  kind: EventKind.LandRaised,
  by: Author.God,
  at: at(eastM),
  who: [],
  numbers: [8],
  ...over,
});
const deed = (tick: number, kind: EventKind, ...ids: number[]): EventReport => ({
  tick,
  kind,
  by: Author.People,
  at: null,
  who: who(...ids),
  numbers: eventInfo(kind).numbers.map(() => 1),
});

describe('the registry of events', () => {
  it('has entries that fit the packed form and can be weighed', () => {
    EVENTS.forEach((info: EventKindInfo, kind) => {
      expect(kind, info.name).toBeLessThan(256);
      expect(info.who.length, info.name).toBeLessThanOrEqual(MAX_WHO);
      expect(info.numbers.length, info.name).toBeLessThanOrEqual(MAX_NUMBERS);
      for (const { max } of info.numbers) expect(max, info.name).toBeLessThan(2 ** 31);
      for (const share of [0, 0.001, 1]) {
        const numbers = info.numbers.map((n) => Math.round(n.max * share));
        const weight = eventWeight({ kind: kind as EventKind, numbers });
        expect(weight, info.name).toBeGreaterThanOrEqual(1);
        expect(weight, info.name).toBeLessThanOrEqual(100);
      }
      // `Feud.houses` follows from who wronged whom.
      if (info.startsFeud) expect(info.who.map((w) => w.is)).toEqual(['person', 'person']);
    });
  });

  it('knows how many skills there are, though it does not import the people', () => {
    expect(EVENTS[EventKind.Taught].numbers[0].max).toBe(SKILL_COUNT - 1);
  });

  it('weighs shaped land by how much moved', () => {
    const weight = (metres: number) =>
      eventWeight({ kind: EventKind.LandLowered, numbers: [metres] });
    expect(weight(8)).toBeLessThan(18);
    expect(weight(80)).toBeGreaterThan(30);
    expect([weight(160), weight(5000)]).toEqual([50, 50]);
  });
});

describe('recording', () => {
  it('gives ids from 1 up in the order of the reports and tells of each new event', () => {
    const heard: ChronicleEvent[] = [];
    const store = createChronicle(undefined, (e) => heard.push(e));
    expect(store.chronicle).toBe(EMPTY_CHRONICLE);
    store.record(deed(50, EventKind.Married, 1, 2));
    // Not in order of time, which is no reason to change the ids.
    store.record({ ...deed(-70, EventKind.StoleHerd, 3, 1), cause: id(1) });
    const { nextId, events } = store.chronicle;
    expect(nextId).toBe(3);
    expect(events).toEqual([
      {
        id: 1,
        tick: 50,
        kind: EventKind.Married,
        by: Author.People,
        at: null,
        who: [1, 2],
        numbers: [],
        cause: null,
      },
      {
        id: 2,
        tick: -70,
        kind: EventKind.StoleHerd,
        by: Author.People,
        at: null,
        who: [3, 1],
        numbers: [1],
        cause: 1,
      },
    ]);
    expect(heard).toEqual(events);
    expect(JSON.parse(JSON.stringify(events))).toEqual(events);
    for (const x of [store.chronicle, events, events[0], events[0]?.who]) {
      expect(Object.isFrozen(x)).toBe(true);
    }
    expect(findEvent(store.chronicle, id(2))).toBe(events[1]);
    expect(findEvent(store.chronicle, id(3))).toBeUndefined();
  });

  it('keeps places to a few centimetres', () => {
    const [x, y, z] = createChronicle().record(dab(0, 1234)).at ?? [];
    const p = at(1234);
    expect(Math.hypot(Number(x) - p.x, Number(y) - p.y, Number(z) - p.z)).toBeLessThan(1e-5);
    for (const n of [x, y, z]) expect(Number(Number(n).toFixed(5))).toBe(n);
  });

  it.each<[string, Partial<EventReport>]>([
    ['an unknown kind', { kind: 99 as EventKind }],
    ['an unknown author', { by: 9 as Author }],
    ['half a tick', { tick: 0.5 }],
    ['a missing number', { numbers: [] }],
    ['a fraction', { numbers: [0.5] }],
    ['a negative number', { numbers: [-1] }],
    ['someone too many', { who: who(1) }],
    ['a place in the sky', { at: { x: 0, y: 2, z: 0 } }],
    ['a cause nobody recorded', { cause: id(7) }],
    ['itself as its cause', { cause: id(1) }],
  ])('refuses what no save could be read with: %s', (_, wrong) => {
    const store = createChronicle();
    expect(() => store.record(dab(0, 0, wrong))).toThrow(RangeError);
    expect(store.chronicle).toBe(EMPTY_CHRONICLE);
  });

  it('refuses one person in both parts, and nobody where somebody is needed', () => {
    const { record } = createChronicle();
    expect(() => record(deed(0, EventKind.Married, 4, 4))).toThrow(RangeError);
    expect(() => record({ ...deed(0, EventKind.Married, 4), who: [entityId(4), null] })).toThrow(
      RangeError,
    );
  });

  it('cuts a number that is too large', () => {
    const { record } = createChronicle();
    const { max } = EVENTS[EventKind.LandRaised].numbers[0];
    expect(record(dab(0, 0, { numbers: [max + 5] })).numbers).toEqual([max]);
    expect(record(dab(1)).numbers).toEqual([max]);
  });
});

describe('merging', () => {
  const { ticks, metres } = EVENTS[EventKind.LandRaised].mergeWithin;

  it('makes one event of a stroke, whose number grows', () => {
    const heard: ChronicleEvent[] = [];
    const store = createChronicle(undefined, (e) => heard.push(e));
    // 40 dabs along 300 m; the first one says when and where.
    for (let i = 0; i < 40; i++) store.record(dab(100 + 10 * i, 7.5 * i));
    expect(store.chronicle.events).toMatchObject([
      { id: 1, tick: 100, by: Author.God, numbers: [320] },
    ]);
    expect(store.chronicle.events[0]?.at).toEqual(heard[0]?.at);
    expect(store.chronicle.nextId).toBe(2);
    expect(heard).toHaveLength(1);
  });

  it('of a storm that grows is as strong as its worst hour, not the sum (M5-36)', () => {
    const store = createChronicle();
    const who = [entityId(1)];
    for (const [i, n] of [30, 70, 50].entries()) {
      store.record(
        dab(400 * i, 0, { kind: EventKind.Storm, by: Author.Nature, who, numbers: [n] }),
      );
    }
    expect(store.chronicle.events).toMatchObject([{ kind: EventKind.Storm, numbers: [70] }]);
  });

  it('starts a new one later, farther away or for another kind', () => {
    const store = createChronicle();
    store.record(dab(0));
    store.record(dab(ticks));
    store.record(dab(ticks + 1));
    store.record(dab(ticks + 1, 2 * metres));
    store.record(dab(ticks + 1, 0, { kind: EventKind.LandLowered }));
    // It joins the newest one it can, also with others in between.
    store.record(dab(ticks + 2, 10));
    expect(store.chronicle.events.map((e) => [e.id, e.kind, e.numbers[0]])).toEqual([
      [1, EventKind.LandRaised, 16],
      [2, EventKind.LandRaised, 16],
      [3, EventKind.LandRaised, 8],
      [4, EventKind.LandLowered, 8],
    ]);
    // Never into the future, as when the past of a group is told late.
    expect(store.record(dab(-1)).id).toBe(5);
  });

  it('calls the author Mixed when a miracle and nature did it together', () => {
    const by = (...authors: Author[]) => {
      const store = createChronicle();
      authors.forEach((a, i) => store.record(dab(i, 0, { by: a })));
      return store.chronicle.events;
    };
    const { God, Nature, Mixed } = Author;
    expect(by(God, Nature)).toMatchObject([{ by: Mixed, numbers: [16] }]);
    expect(by(Nature, God, God)).toMatchObject([{ by: Mixed, numbers: [24] }]);
    // Whoever did it: the same number of events, or their number would tell the author.
    const without = (events: readonly ChronicleEvent[]) => events.map((e) => ({ ...e, by: 0 }));
    expect(without(by(God, Nature, God))).toEqual(without(by(God, God, God)));
    expect(by(Nature, Nature)[0]?.by).toBe(Nature);
  });

  it('keeps the first cause, or takes one that comes later', () => {
    const store = createChronicle();
    store.record(deed(0, EventKind.Quarrelled, 1, 2));
    store.record(deed(0, EventKind.Quarrelled, 1, 3));
    store.record(dab(0));
    expect(store.record(dab(1, 0, { cause: id(1) })).cause).toBe(1);
    expect(store.record(dab(2, 0, { cause: id(2) })).cause).toBe(1);
  });

  it('keeps apart what may not be merged', () => {
    const store = createChronicle();
    for (let i = 0; i < 2; i++) store.record(deed(5, EventKind.Quarrelled, 1, 2));
    expect(store.chronicle.events).toHaveLength(2);
  });
});

/** An event of every kind and of odd moments and places. */
function variety(): Chronicle {
  const store = createChronicle();
  EVENTS.forEach((info: EventKindInfo, kind) => {
    store.record({
      tick: (kind - 8) * 7919,
      kind: kind as EventKind,
      by: (kind % 4) as Author,
      at: kind % 3 === 0 ? null : latLonToVec3(kind / 5 - 1.4, kind - 6),
      who: info.who.map((_, i) => entityId(10 ** (kind % 9) + i)),
      numbers: info.numbers.map((n) => n.max),
      cause: kind > 4 ? id(kind - 3) : null,
    });
  });
  return store.chronicle;
}

describe('packing', () => {
  const NOW = 200_000;
  it('brings every kind of event back exactly', () => {
    const chronicle = variety();
    const packed = packChronicle(chronicle);
    expect(packed.events).toHaveLength(EVENT_STRIDE * EVENTS.length);
    const read = readChronicle(structuredClone(packed), NOW);
    expect(read).toEqual(chronicle);
    expect(Object.isFrozen(read.events[0]?.who)).toBe(true);
    expect(packChronicle(read)).toEqual(packed);
    expect(readChronicle(packChronicle(EMPTY_CHRONICLE), 0)).toEqual(EMPTY_CHRONICLE);
  });

  it('bears any time a save can have', () => {
    for (const tick of [-1e12, -(2 ** 32), -(2 ** 31) - 1, -1, 0, 2 ** 31, 2 ** 32 + 5, 1e12]) {
      const store = createChronicle();
      store.record(dab(tick));
      const read = readChronicle(packChronicle(store.chronicle), 1e12);
      expect(read.events[0]?.tick).toBe(tick);
    }
  });

  const row = (n: number) => EVENT_STRIDE * n;
  /** Places in `variety`: 0 a wedding, 5 a theft with a cause, 10 an effigy, 11 raised land. */
  it.each<[string, (e: Int32Array) => unknown]>([
    ['an id of 0', (e) => (e[0] = 0)],
    ['an id twice', (e) => (e[row(1)] = 1)],
    ['an id still to come', (e) => (e[row(EVENTS.length - 1)] = 1000)],
    ['an unknown kind', (e) => (e[2] = 200)],
    ['an unknown author', (e) => (e[2] = 9 << 8)],
    ['a day still to come', (e) => (e[row(11) + 1] = NOW + 1)],
    ['a time beyond all', (e) => (e[2] = 0x7fff << 16)],
    ['a cause that is not there', (e) => (e[row(5) + 3] = 99)],
    ['itself as cause', (e) => (e[row(5) + 3] = 6)],
    ['a place in the sky', (e) => (e[row(11) + 4] = 300_000)],
    ['nobody', (e) => (e[7] = 0)],
    ['one person twice', (e) => (e[8] = e[7] as number)],
    ['a person below nobody', (e) => (e[7] = -4)],
    ['one person too many', (e) => (e[9] = 3)],
    ['a number too large', (e) => (e[row(5) + 10] = 1001)],
    ['a negative number', (e) => (e[row(5) + 10] = -1)],
    ['a number too many', (e) => (e[10] = 1)],
  ])('refuses %s', (_, spoil) => {
    const packed = packChronicle(variety());
    expect(() => readChronicle(packed, NOW)).not.toThrow();
    spoil(packed.events);
    expect(() => readChronicle(packed, NOW)).toThrow(RangeError);
  });

  it.each<[string, unknown]>([
    ['nothing', undefined],
    ['a list', []],
    ['no counter', { events: new Int32Array(0) }],
    ['a counter of 0', { nextId: 0, events: new Int32Array(0) }],
    ['half a counter', { nextId: 1.5, events: new Int32Array(0) }],
    ['a plain list', { nextId: 1, events: [] }],
    ['part of an event', { nextId: 5, events: new Int32Array(EVENT_STRIDE - 1) }],
    [
      'too many events',
      {
        nextId: 1e6,
        events: packChronicle({ nextId: id(1e6), events: crowd(CHRONICLE.readable + 1) }).events,
      },
    ],
  ])('refuses %s in place of a chronicle', (_, raw) => {
    expect(() => readChronicle(raw, 1e6)).toThrow(RangeError);
  });

  it('reads as many as a day can leave', () => {
    const chronicle = { nextId: id(1e6), events: crowd(CHRONICLE.readable) };
    expect(readChronicle(packChronicle(chronicle), 1e6).events).toHaveLength(CHRONICLE.readable);
  });
});

/** So many quarrels, one per tick. */
function crowd(count: number, first = 1): ChronicleEvent[] {
  return Array.from({ length: count }, (_, i) => ({
    ...deed(i, EventKind.Quarrelled, 1, 2),
    at: null,
    numbers: [],
    cause: null,
    id: id(first + i),
  }));
}

describe('forgetting', () => {
  const roots = (remembered: number[], held: number[] = []): EventRoots[] => [
    { remembered: remembered.map(id), held: held.map(id) },
  ];
  const chain = (...causes: (number | null)[]): ChronicleEvent[] =>
    crowd(causes.length).map((e, i) => ({ ...e, cause: causes[i] as EventId | null }));
  const left = (events: readonly ChronicleEvent[]) => events.map((e) => [e.id, e.cause]);

  it('keeps what is referred to and its direct cause, one step, and clears what dangles', () => {
    // 5 <- 4 <- 3 <- 2 <- 1
    const events = chain(null, 1, 2, 3, 4);
    expect(left(sweepEvents(events, roots([5])))).toEqual([
      [4, null],
      [5, 4],
    ]);
    expect(left(sweepEvents(events, roots([1], [4])))).toEqual([
      [1, null],
      [3, null],
      [4, 3],
    ]);
    expect(sweepEvents(events, [])).toEqual([]);
    // Several systems ask, and what they name may be gone.
    expect(left(sweepEvents(events, [...roots([1]), ...roots([2, 99])]))).toEqual([
      [1, null],
      [2, 1],
    ]);
  });

  it('changes nothing when nothing goes', () => {
    const events = chain(null, 1);
    expect(sweepEvents(events, roots([1, 2]))).toBe(events);
    const store = createChronicle({ nextId: id(3), events });
    const before = store.chronicle;
    store.sweep(roots([1, 2]));
    expect(store.chronicle).toBe(before);
    // Ids are not given again after everything went.
    store.sweep([]);
    expect(store.chronicle).toEqual({ nextId: 3, events: [] });
    expect(store.record(dab(5)).id).toBe(3);
  });

  it('lets the lightest, then the oldest go above the limit, but nothing that is held', () => {
    const { Quarrelled, Slew, Married } = EventKind;
    const events = [Quarrelled, Slew, Quarrelled, Married, Slew, Quarrelled].map((kind, i) => ({
      ...(crowd(1, i + 1)[0] as ChronicleEvent),
      kind,
      // The third is the oldest.
      tick: i === 2 ? -5 : i,
      cause: i === 4 ? id(1) : null,
    }));
    const all = [1, 2, 3, 4, 5, 6];
    const kept = (keep: number, held: number[] = []) =>
      left(sweepEvents(events, roots(all, held), keep)).map(([x]) => x);
    expect(kept(6)).toEqual(all);
    expect(kept(5)).toEqual([1, 2, 4, 5, 6]);
    expect(kept(3)).toEqual([2, 4, 5]);
    expect(kept(1)).toEqual([5]);
    expect(kept(2, [3, 6])).toEqual([3, 6]);
    // Held ones are bounded elsewhere: they stay even past the limit.
    expect(kept(1, [3, 6])).toEqual([3, 6]);
    expect(left(sweepEvents(events, roots(all), 4))).toContainEqual([5, null]);
  });

  it('is due at the start of a day, or when there is too much', () => {
    const store = createChronicle();
    expect([0, 1, TICKS_PER_DAY - 1, TICKS_PER_DAY].map((t) => store.isSweepDue(t))).toEqual([
      true,
      false,
      false,
      true,
    ]);
    store.adopt(crowd(CHRONICLE.crowded));
    expect(store.isSweepDue(1)).toBe(true);
    store.sweep([{ remembered: store.chronicle.events.map((e) => e.id), held: [] }]);
    expect(store.chronicle.events).toHaveLength(CHRONICLE.keep);
    expect(store.isSweepDue(1)).toBe(false);
  });
});

/** One sweep as the sim does it. */
function sweep(people: People, chronicle: Chronicle): Group {
  const store = createChronicle(chronicle);
  store.sweep([rememberedEvents(people)]);
  const left = forgetEvents(people, (e) => findEvent(store.chronicle, e) !== undefined);
  return { people: left, events: store.chronicle.events };
}
const chronicleOf = (events: readonly ChronicleEvent[], nextId = 1e6): Chronicle => ({
  nextId: id(nextId),
  events,
});

describe('what people keep from being forgotten', () => {
  const TICK = 200_000;
  const group = generateGroup({ seed: 3, tick: TICK });

  it('is what the living remember; the dead protect nothing', () => {
    const { people, events } = sweep(group.people, chronicleOf(group.events));
    const living = new Set(group.people.persons.flatMap((p) => p.history));
    const feuds = new Set(group.people.feuds.map((f) => f.began));
    const wanted = group.events.filter((e) => living.has(e.id) || feuds.has(e.id));
    expect(events).toEqual(wanted);
    expect(events.length).toBeLessThan(group.events.length);
    expect(people.persons).toEqual(group.people.persons);
    // All the dead are still there, with what the living remember of them.
    expect(people.dead.map((d) => d.id)).toEqual(group.people.dead.map((d) => d.id));
    const kept = new Set(events.map((e) => e.id));
    people.dead.forEach((d, i) => {
      expect(d.history).toEqual(group.people.dead[i]?.history.filter((e) => kept.has(e)));
    });
    expect(people.dead.some((d) => d.history.length > 0)).toBe(true);
    expect(() => readPeople(people, TICK, chronicleOf(events))).not.toThrow();
    // A second sweep finds nothing more.
    const again = forgetEvents(people, (e) => kept.has(e));
    expect(again).toBe(people);
  });

  it('ends a feud when one of the houses has no living member', () => {
    const [feud] = group.people.feuds;
    if (!feud) throw new Error('no feud');
    const [gone] = feud.houses;
    const persons = group.people.persons
      .filter((p) => p.house !== gone)
      .map((p) => ({ ...p, history: p.history.filter((e) => e !== feud.began) }));
    const { people, events } = sweep({ ...group.people, persons }, chronicleOf(group.events));
    expect(people.feuds).toEqual(group.people.feuds.filter((f) => !f.houses.includes(gone)));
    expect(events.map((e) => e.id)).not.toContain(feud.began);
  });

  it('is within the limit with five large settlements that remember all they can', () => {
    const groups: Group[] = [];
    let [persons, houses, next] = [0, 0, 0];
    for (let seed = 0; seed < 5; seed++) {
      const made = generateGroup({ seed, tick: TICK, size: 150 });
      groups.push(moveGroup(made, { persons, houses, events: next }));
      persons += made.people.persons.length + made.people.dead.length;
      houses += made.people.houses.length;
      next += made.events.length;
    }
    // Everyone's own weddings and rescues, up to the cap.
    const extra: ChronicleEvent[] = [];
    const full = groups.flatMap((g) => {
      const major = new Set(
        g.events.filter((e) => eventInfo(e.kind).major).map((e) => e.id as number),
      );
      return g.people.persons.map((p, i) => {
        const other = g.people.persons[(i + 1) % g.people.persons.length] as typeof p;
        const history = [...p.history];
        for (let k = history.filter((e) => major.has(e)).length; k < MAX_MAJOR_EVENTS; k++) {
          const kind = k % 3 === 0 ? EventKind.SavedLife : EventKind.Married;
          const e = { ...deed(TICK - 40 + k, kind, p.id, other.id), id: id(++next) };
          extra.push({ ...e, at: null, cause: null });
          history.push(e.id);
        }
        return { ...p, history };
      });
    });
    const people: People = {
      version: group.people.version,
      persons: full,
      dead: groups.flatMap((g) => g.people.dead),
      houses: groups.flatMap((g) => g.people.houses),
      feuds: groups.flatMap((g) => g.people.feuds),
    };
    const before = chronicleOf([...groups.flatMap((g) => g.events), ...extra], next + 1);
    expect(before.events.length).toBeGreaterThan(2 * CHRONICLE.keep);
    expect(() => readPeople(people, TICK, before)).not.toThrow();

    const after = sweep(people, before);
    expect(after.events).toHaveLength(CHRONICLE.keep);
    expect(after.people.feuds).toEqual(people.feuds);
    // Every reference to what went is gone, and the save can be read.
    const chronicle = readChronicle(packChronicle(chronicleOf(after.events, next + 1)), TICK);
    expect(readPeople(after.people, TICK, chronicle)).toEqual(after.people);
    // The lightest went: the rescues are all there.
    const rescues = (events: readonly ChronicleEvent[]) =>
      events.filter((e) => e.kind === EventKind.SavedLife && e.id > (extra[0]?.id ?? 0)).length;
    expect(rescues(after.events)).toBe(rescues(before.events));
  });

  it('moves a group above names that are in use', () => {
    const shift = { ticks: 500, persons: 1000, houses: 50, events: 7000 };
    const moved = moveGroup(group, shift);
    expect(() => readPeople(moved.people, TICK + 500, chronicleOf(moved.events))).not.toThrow();
    expect(moved.events[0]).toMatchObject({
      id: 7001,
      tick: (group.events[0]?.tick ?? 0) + 500,
      who: group.events[0]?.who.map((x) => Number(x) + 1000),
    });
    expect(moveGroup(moved, { ticks: -500, persons: -1000, houses: -50, events: -7000 })).toEqual(
      group,
    );
    const store = createChronicle(chronicleOf(crowd(3), 7001));
    store.adopt(moved.events);
    expect(store.chronicle.nextId).toBe(7001 + group.events.length);
    expect(() => store.adopt(moved.events)).toThrow(RangeError);
  });
});
