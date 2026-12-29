import { describe, expect, it } from 'vitest';
import type { TimeSpeed } from '../../../src/shared/commands';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import { type EntityId, type SurfacePoint, type Tick, entityId } from '../../../src/shared/types';
import {
  Author,
  BELIEFS,
  EVENTS,
  type EventKindInfo,
  EventKind,
  FAITH_UNITS,
  LIGHTNING,
  Plea,
  Need,
  PRAYED_FOR,
  PRAYER,
  RAIN,
  Reading,
  ReadingReason,
  type SaveData,
  type Sim,
  type SimOptions,
  type SimWorld,
  SMALL_CHILD_AGE,
  TICKS_PER_DAY,
  TICKS_PER_HOUR,
  WORSHIP,
  type Worship,
  addWorship,
  ageAt,
  captureSave,
  createFogGrid,
  createSim,
  createSimDriver,
  effigyFaithPerHour,
  findEvent,
  generateGroup,
  isAnswerTo,
  readSave,
  savedSimOptions,
  worshipOver,
  worshipUnits,
} from '../../../src/sim';
import {
  type HourReport,
  type PlaceHour,
  type WatchedPlace,
  type WeatherSystem,
  hourDue,
} from '../../../src/sim/weather';
import { FOUNDING_SIZE } from '../../../src/sim/people/params';

const HERE = latLonToVec3(0.35, 1);
const land = (): SimWorld => ({
  standingWaterAt: () => 'none',
  slopeAt: () => 0,
  elevationM: () => 100,
  elevationAfterEditM: () => 108,
  setTerrainEdits: () => undefined,
  fertilityAt: () => 0.5,
  freshWaterDistanceM: () => 500,
  temperatureC: () => 18,
});

type Hour = Partial<Omit<PlaceHour, 'id'>>;
/** The same weather for everyone: that of the hour that ends then. */
function weatherOf(at: (end: Tick) => Hour): WeatherSystem {
  let watched: readonly WatchedPlace[] = [];
  return {
    advanceTo: () => [],
    watch: (places) => void (watched = places),
    reportDue(tick): HourReport | null {
      const end = hourDue(tick);
      if (end === null) return null;
      const hour = { rain: 100, fell: 5, storm: 0, ...at(end) };
      return { tick: end, places: watched.map(({ id }) => ({ id, ...hour })), memory: null };
    },
    getView: () => null,
    stats: { step: 0, lagSteps: 0, stepMs: NaN },
    dispose: () => undefined,
  };
}
const NO_RAIN = { rain: 0, fell: 0 };
/** No drop until `end`, then `after`. */
const dryUntil = (until: Tick, after: Hour = {}) =>
  weatherOf((end) => (end > until ? after : NO_RAIN));

const runTo = (sim: Sim, tick: Tick): void => {
  while (sim.getView().tick < tick) sim.tick();
};
/** With people from tick 100 on. */
function village(options: SimOptions = {}): Sim {
  const sim = createSim({
    ...{ seed: 5, startTick: 0, fog: createFogGrid(), faithUnits: 1000 * FAITH_UNITS },
    ...options,
  });
  sim.setWorld(land());
  sim.enqueue({ type: 'PlaceEffigy', position: HERE });
  return sim;
}
function reopened(sim: Sim, weather: WeatherSystem | null = null): Sim {
  const save = structuredClone(captureSave({ view: sim.getView(), camera: null }));
  const reading = readSave(save);
  if (reading.kind !== 'ok') throw new Error(JSON.stringify(reading));
  const again = createSim({ ...savedSimOptions(reading.save), weather });
  again.setWorld(land());
  return again;
}
/** Everything but what is made anew with each sim. */
const state = (sim: Sim) => {
  const { fog, wildlife, weatherMemory, ...view } = sim.getView();
  return { ...view, fog: fog?.cells, made: !!wildlife && weatherMemory === undefined };
};
const kinds = (sim: Sim, kind: EventKind) =>
  sim.getView().chronicle.events.filter((e) => e.kind === kind);
const homeOf = (sim: Sim): SurfacePoint => {
  const home = sim.getView().settlements[0]?.home;
  if (!home) throw new Error('nobody lives there');
  return home;
};
const rain = (sim: Sim) =>
  sim.enqueue({ type: 'CastMiracle', miracle: 'rain', target: homeOf(sim) });

describe('what worship is worth', () => {
  const STEPS = TICKS_PER_HOUR / 50;
  const id = entityId(1);

  it("one believer's day pays for one rain or two bolts", () => {
    let all: readonly Worship[] = [];
    let units = 0;
    for (let i = 0; i < STEPS; i++) {
      const added = addWorship(all, id, 100, 1000 + 50 * i);
      all = added.all;
      units += added.units;
    }
    expect(units).toBe(20 * FAITH_UNITS);
    expect(units).toBe(RAIN.cost * FAITH_UNITS);
    expect(units).toBe(2 * LIGHTNING.cost * FAITH_UNITS);
  });

  it('is whole, and the same in whatever order people pray', () => {
    const devotions = Array.from({ length: 300 }, (_, i) => (i * 37.7) % 101);
    const sumOf = (list: readonly number[]): readonly [number, readonly Worship[]] => {
      let all: readonly Worship[] = [];
      let sum = 0;
      for (const d of list) {
        const added = addWorship(all, id, d, 500);
        expect(Number.isInteger(added.units)).toBe(true);
        all = added.all;
        sum += added.units;
      }
      return [sum, all];
    };
    const [sum, all] = sumOf(devotions);
    expect(sumOf([...devotions].reverse())).toEqual([sum, all]);
    expect(sum).toBe(worshipUnits(all[0]?.points ?? 0));
  });

  it('falls with every further believer, but never to nothing', () => {
    const worth = [800, 1600, 8000, 16_000, 96_000].map((p) => worshipUnits(p) / p);
    worth.slice(1).forEach((x, i) => expect(x).toBeLessThan(worth[i] as number));
    expect(worshipUnits(1_000_001) - worshipUnits(1_000_000)).toBe(1);
  });

  it('begins anew after half a day, each settlement for itself, and knows the one before', () => {
    const other = entityId(2);
    let { all } = addWorship([], id, 80, 0);
    all = addWorship(all, other, 50, 10).all;
    all = addWorship(all, id, 80, WORSHIP.restTicks - 1).all;
    expect(all).toMatchObject([{ points: 160, before: 0, from: 0 }, { points: 50 }]);
    const next = addWorship(all, id, 30, 2 * WORSHIP.restTicks);
    expect(next.units).toBe(300);
    expect(next.all).toMatchObject([{ points: 30, before: 160 }, { points: 50 }]);
  });

  it('a founding group gives at most 6 faith an hour with its effigy, whatever it feels', () => {
    const perHour = (points: number): number =>
      worshipUnits(points) / FAITH_UNITS / 24 + effigyFaithPerHour(1);
    // The largest there can be, nobody too young to pray, nobody in doubt.
    expect(perHour(FOUNDING_SIZE[1] * STEPS * 100)).toBeLessThanOrEqual(6);
    for (let seed = 0; seed < 5; seed++) {
      const { persons } = generateGroup({ seed, tick: 0 }).people;
      const old = persons.filter((p) => ageAt(p, 0) > SMALL_CHILD_AGE).length;
      // At the devotion they come with.
      expect(perHour(old * STEPS * 60), `seed ${seed}`).toBeGreaterThan(3.5);
    }
  });
});

describe('worship in the sim', () => {
  it('faith is what the effigy and the worship gave, to the unit, at any speed and over saves', () => {
    const END = 13_500;
    const whole = village();
    runTo(whole, END);
    const { faith, worships } = whole.getView();
    const [today] = worships;
    const given = worshipUnits(today?.before ?? 0) + worshipUnits(today?.points ?? 0);
    expect(faith.units).toBe(950 * FAITH_UNITS + END + given);
    // Two mornings.
    expect(today?.before).toBeGreaterThan(8000);
    expect(today?.points).toBeGreaterThan(8000);

    const fast = village({ timeSpeed: 100 as TimeSpeed });
    const driver = createSimDriver(fast);
    while (fast.getView().tick < END) driver.frame(0.1);
    expect(fast.getView().tick).toBe(END);
    expect(fast.getView().faith).toEqual(faith);

    let again = village();
    for (let i = 1; i <= 9; i++) {
      runTo(again, Math.round((i * END) / 9));
      again = reopened(again);
    }
    expect(state(again)).toEqual(state(whole));
  });

  it('the first day brings no more than 6 an hour, thanks for coming included', () => {
    const sim = village();
    runTo(sim, TICKS_PER_DAY);
    const perHour = (sim.getView().faith.amount - 950) / 24;
    expect(perHour).toBeLessThanOrEqual(6);
    expect(perHour).toBeGreaterThan(3.5);
  });

  it('the view tells who prays, what it brought and when the next hour is over', () => {
    const sim = village();
    // In the middle of the first morning.
    runTo(sim, 1500);
    const during = sim.getView().faith.worship;
    expect(during.praying).toBeGreaterThan(10);
    expect(during.units).toBeGreaterThan(0);
    runTo(sim, 3000);
    const { tick, faith, worships } = sim.getView();
    expect(faith.worship.praying).toBe(0);
    const [next] = faith.worship.next;
    expect(next?.daily).toBe(worshipUnits(worships[0]?.points ?? 0));
    const over = tick + (next?.ticks ?? NaN);
    // About a day after this one.
    expect(over).toBeGreaterThan(10_000);
    expect(over).toBeLessThan(12_500);
    runTo(sim, over);
    expect(sim.getView().faith.worship.praying).toBe(0);
    expect(sim.getView().worships[0]?.to).toBeGreaterThan(over - TICKS_PER_HOUR * 2);
  });

  it('makes no guess before a worship is over, then a good one', () => {
    // The morning comes right after the thanks, or many hours later.
    for (const position of [HERE, latLonToVec3(0.35, -1.5)]) {
      const sim = createSim({ seed: 5, startTick: 0, fog: createFogGrid(), faithUnits: 20_000 });
      sim.setWorld(land());
      sim.enqueue({ type: 'PlaceEffigy', position });
      runTo(sim, 600);
      const { worship } = sim.getView().faith;
      expect(worship).toMatchObject({ isNew: true, next: [] });
      expect(worship.praying).toBeGreaterThan(0);
      while (sim.getView().faith.worship.isNew) sim.tick();
      const { tick, faith } = sim.getView();
      const [next] = faith.worship.next;
      if (!next) throw new Error('no guess');
      runTo(sim, tick + next.ticks);
      const came = sim.getView().faith.units - faith.units - next.ticks;
      expect(came / next.units).toBeGreaterThan(0.8);
      expect(came / next.units).toBeLessThan(1.25);
    }
  });

  it('knows when an hour of worship is over, day after day', () => {
    let at = worshipOver(HERE, 0);
    for (let day = 1; day < 16; day++) {
      const next = worshipOver(HERE, at + 1);
      expect(next - at).toBeGreaterThan(0.9 * TICKS_PER_DAY);
      expect(next - at).toBeLessThan(1.1 * TICKS_PER_DAY);
      at = next;
    }
  });
});

describe('prayers', () => {
  /** The store is nearly empty by then, in a dry spell. */
  const PRAYING = 4 * TICKS_PER_DAY;
  /** Until somebody prays. */
  const untilPrayer = (sim: Sim): void => {
    while (sim.getView().prayers.length === 0) {
      sim.tick();
      if (sim.getView().tick > PRAYING) throw new Error('nobody prays');
    }
  };

  it('every need people pray for has a power or the hand that eases it, and an event that answers it', () => {
    const answered = EVENTS.flatMap(({ answers }: EventKindInfo) => answers ?? []);
    for (const { need } of PRAYED_FOR) expect(answered).toContain(need);
    for (const need of answered) expect(PRAYED_FOR.some((p) => p.need === need)).toBe(true);
    // Nobody prays because of hunger, cold, tiredness or loneliness.
    expect(PRAYED_FOR.map(({ need, miracles }) => [need, miracles])).toEqual([
      [Plea.Water, ['rain']],
      [Plea.Way, ['lowerLand', 'raiseLand']],
      // The hand alone (M5-58).
      [Plea.Lost, []],
      // And M5-59.
      [Plea.Wood, []],
    ]);
  });

  it('nobody prays on ordinary days, nor to a god nobody can feel', () => {
    const usual = village();
    runTo(usual, 2 * TICKS_PER_DAY);
    expect(kinds(usual, EventKind.Prayed)).toEqual([]);
  });

  it('in a dry spell a few pray for rain; the god answers all of them at once', () => {
    const sim = village({ weather: dryUntil(Infinity) });
    untilPrayer(sim);
    runTo(sim, sim.getView().tick + 300);
    const { prayers, people, chronicle } = sim.getView();
    expect(prayers).toHaveLength(PRAYER.most);
    const [spell] = kinds(sim, EventKind.DrySpell);
    for (const p of prayers) {
      const event = findEvent(chronicle, p.event);
      expect(event).toMatchObject({ kind: EventKind.Prayed, numbers: [Need.Thirst] });
      expect(event).toMatchObject({ cause: spell?.id, who: [p.person, p.settlement] });
      expect(people.persons.find((x) => x.id === p.person)?.history).toContain(p.event);
    }
    expect(new Set(prayers.map((p) => p.person)).size).toBe(prayers.length);

    // An open prayer comes through a save, and is answered all the same.
    const again = reopened(sim, dryUntil(Infinity));
    expect(state(again)).toEqual(state(sim));
    for (const s of [sim, again]) {
      rain(s);
      s.tick();
      const view = s.getView();
      expect(view.prayers).toEqual([]);
      const answer = view.chronicle.events.at(-1);
      expect(answer).toMatchObject({ kind: EventKind.Rain, by: Author.God });
      expect(answer?.cause).toBe(prayers[0]?.event);
      // Everyone who prayed knows it was for them, whoever the event names.
      const find = (id: Parameters<typeof findEvent>[1]) => findEvent(view.chronicle, id);
      for (const p of view.people.persons) {
        const prayed = prayers.some((x) => x.person === p.id);
        expect(answer && isAnswerTo(answer, p, find)).toBe(prayed);
        const belief = p.beliefs.find((b) => b.event === answer?.id);
        if (belief && prayed && belief.why === ReadingReason.Prayed) {
          expect(belief.reading).toBe(Reading.Mercy);
        }
      }
    }
    expect(state(again)).toEqual(state(sim));
    // Nothing is left to go unanswered, and nobody asks again at once.
    runTo(sim, sim.getView().tick + 2000);
    expect(kinds(sim, EventKind.PrayerUnanswered)).toEqual([]);
    expect(kinds(sim, EventKind.Prayed)).toHaveLength(prayers.length);
  });

  it('nature can answer too, and people cannot tell the difference', () => {
    const start = village({ weather: dryUntil(Infinity) });
    untilPrayer(start);
    const asked = start.getView();
    const sim = reopened(start, dryUntil(asked.tick, { rain: 400, fell: 60 }));
    runTo(sim, asked.tick + 900);
    const [answer] = kinds(sim, EventKind.Rain);
    expect(answer).toMatchObject({ by: Author.Nature, cause: asked.prayers[0]?.event });
    expect(sim.getView().prayers).toEqual([]);
  });

  it('goes unanswered after a day, once, and who prayed holds it against the god or not', () => {
    const sim = village({ weather: dryUntil(Infinity) });
    untilPrayer(sim);
    const [prayer] = sim.getView().prayers;
    if (!prayer) throw new Error('none');
    expect(prayer.until - (findEvent(sim.getView().chronicle, prayer.event)?.tick ?? 0)).toBe(
      PRAYER.openTicks,
    );
    runTo(sim, prayer.until - 1);
    expect(kinds(sim, EventKind.PrayerUnanswered)).toEqual([]);
    sim.tick();
    const [event] = kinds(sim, EventKind.PrayerUnanswered);
    expect(event).toMatchObject({ tick: prayer.until, cause: prayer.event });
    expect(event?.who).toEqual([prayer.person, prayer.settlement]);
    const { people, prayers } = sim.getView();
    expect(prayers.some((p) => p.event === prayer.event)).toBe(false);
    const knows = (id: EntityId) =>
      people.persons.find((p) => p.id === id)?.beliefs.find((b) => b.event === event?.id);
    expect(knows(prayer.person)).toMatchObject({ from: null });
    // For a day nobody has the heart to ask again.
    runTo(sim, prayer.until + PRAYER.quietTicks - 1);
    const later = kinds(sim, EventKind.Prayed).filter((e) => e.tick > prayer.until);
    expect(later).toEqual([]);
    // Then it is somebody else.
    runTo(sim, prayer.until + PRAYER.quietTicks + 0.6 * TICKS_PER_DAY);
    const next = kinds(sim, EventKind.Prayed).filter((e) => e.tick > prayer.until);
    expect(next.length).toBeGreaterThan(0);
    expect(next.every((e) => e.who[0] !== prayer.person)).toBe(true);
  });

  it('nobody who hardly believes prays', () => {
    const sim = village({ weather: dryUntil(Infinity) });
    runTo(sim, 1.5 * TICKS_PER_DAY);
    const save = captureSave({ view: sim.getView(), camera: null });
    const cold: SaveData = {
      ...save,
      people: {
        ...save.people,
        persons: save.people.persons.map((p) => ({
          ...p,
          feelings: { love: 0, fear: 0, awe: 0 },
        })),
      },
      beliefs: new Int32Array(0),
    };
    const again = createSim({ ...savedSimOptions(cold), weather: dryUntil(Infinity) });
    again.setWorld(land());
    runTo(again, PRAYING - 5000);
    expect(BELIEFS.most).toBeGreaterThan(0);
    expect(kinds(again, EventKind.Prayed)).toEqual([]);
    expect(again.getView().settlements[0]?.stores[1]?.days).toBeLessThan(PRAYER.waterDays);
  });
});

describe('worship and prayers in a save', () => {
  const sim = village({ weather: dryUntil(Infinity) });
  const saved = (): SaveData => {
    while (sim.getView().prayers.length === 0) sim.tick();
    return structuredClone(captureSave({ view: sim.getView(), camera: null }));
  };

  it('refuses what cannot be', () => {
    const save = saved();
    expect(readSave(save).kind).toBe('ok');
    const [worship] = save.worships;
    const [prayer] = save.prayers;
    if (!worship || !prayer) throw new Error('nothing saved');
    const bad: readonly Partial<Record<keyof SaveData, unknown>>[] = [
      { worships: null },
      { worships: [worship, worship] },
      { worships: [{ ...worship, settlement: 77 }] },
      { worships: [{ ...worship, points: 1.5 }] },
      { worships: [{ ...worship, to: save.tick + 1 }] },
      { worships: [{ ...worship, from: worship.to + 1 }] },
      { prayers: null },
      { prayers: [null] },
      { prayers: [prayer, prayer] },
      { prayers: [{ ...prayer, event: 1 }] },
      { prayers: [{ ...prayer, until: save.tick }] },
      { prayers: [{ ...prayer, until: prayer.until + 1 }] },
    ];
    for (const change of bad) {
      expect(readSave({ ...save, ...change }).kind, JSON.stringify(change)).toBe('unreadable');
    }
  });
});
