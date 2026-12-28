/** The people under the weather (M5-36), with a sky made for the test. */
import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import { Reading } from '../../src/shared/chronicle';
import type { Tick } from '../../src/shared/types';
import {
  Act,
  EventKind,
  FAITH_UNITS,
  Need,
  ReadingReason,
  type SaveData,
  type Sim,
  type SimOptions,
  type SimWorld,
  TICKS_PER_DAY,
  captureSave,
  createFogGrid,
  createSim,
  createSimDriver,
  isFireLit,
  isIndoors,
  readSave,
  savedSimOptions,
} from '../../src/sim';
import type { HourReport, PlaceHour, WatchedPlace, WeatherSystem } from '../../src/sim/weather';
import { hourDue } from '../../src/sim/weather';
import type { GroundMemo } from '../../src/world/planetTerrain';

const land = (airC = 18): SimWorld => ({
  standingWaterAt: () => 'none',
  slopeAt: () => 0,
  elevationM: () => 100,
  elevationAfterEditM: () => 108,
  setTerrainEdits: () => undefined,
  fertilityAt: () => 0.5,
  freshWaterDistanceM: () => 500,
  temperatureC: () => airC,
});

type Hour = Partial<Omit<PlaceHour, 'id'>>;
interface TestSky extends WeatherSystem {
  watched: readonly WatchedPlace[];
  /** Questions that got no answer yet. */
  refused: number;
}
/**
 * `at`: the weather of the hour that ends then. `late`: each report is there only when it was asked
 * for so many times. `due`: when the reports take effect.
 */
function sky(at: (end: Tick) => Hour, late = 0, due = hourDue): TestSky {
  let asked = 0;
  return {
    watched: [],
    refused: 0,
    advanceTo: () => [],
    watch(places) {
      this.watched = places;
    },
    reportDue(tick) {
      const end = due(tick);
      if (end === null) return null;
      if (asked++ < late) {
        this.refused++;
        return undefined;
      }
      asked = 0;
      const hour = { rain: 100, fell: 5, storm: 0, ...at(end) };
      const report: HourReport = {
        tick: end,
        places: this.watched.map(({ id }) => ({ id, ...hour })),
        memory: null,
      };
      return report;
    },
    getView: () => null,
    stats: { step: 0, lagSteps: 0, stepMs: NaN },
    dispose: () => undefined,
  };
}

function start(weather: WeatherSystem, options: SimOptions = {}, world = land()): Sim {
  const sim = createSim({
    ...{ seed: 5, startTick: 0, fog: createFogGrid(), faithUnits: 1000 * FAITH_UNITS },
    ...options,
    weather,
  });
  sim.setWorld(world);
  sim.enqueue({ type: 'PlaceEffigy', position: latLonToVec3(0.35, 1) });
  runTo(sim, 100);
  if (!sim.getView().settlements[0]?.home) throw new Error('nobody lives there');
  return sim;
}
const run = (sim: Sim, ticks: number): void => {
  for (let i = 0; i < ticks; i++) sim.tick();
};
/** `ticks` that count, however often the sim has to wait. */
const runTo = (sim: Sim, tick: number): void => {
  for (let i = 0; sim.getView().tick < tick; i++) {
    if (i > 1e6) throw new Error('it never goes on');
    sim.tick();
  }
};
/** Saved, read and opened again, under the weather `next`. */
const reopened = (sim: Sim, next: TestSky): Sim => {
  const save = captureSave({ view: sim.getView(), camera: null }) as SaveData;
  const reading = readSave(structuredClone(save));
  if (reading.kind !== 'ok') throw new Error(reading.kind);
  const again = createSim({ ...savedSimOptions(reading.save), weather: next });
  again.setWorld(land());
  expect(next.watched).toHaveLength(1);
  return again;
};
const shareOf = (
  sim: Sim,
  is: (w: ReturnType<Sim['getView']>['whereabouts'][number]) => boolean,
) => {
  const { whereabouts } = sim.getView();
  return whereabouts.filter(is).length / whereabouts.length;
};
const kinds = (sim: Sim, kind: EventKind) =>
  sim.getView().chronicle.events.filter((e) => e.kind === kind);
/** Everything but what is made anew with each sim. */
const state = (sim: Sim) => {
  const { tick, whereabouts, settlements, people, chronicle } = sim.getView();
  return { tick, whereabouts, settlements, people, chronicle };
};
const at = (day: number, hour: number): Tick => TICKS_PER_DAY * day + 400 * hour;
const between =
  (from: Tick, to: Tick, hour: Hour, else_: Hour = {}) =>
  (end: Tick): Hour =>
    end > from && end <= to ? hour : else_;

describe('a storm', () => {
  // Local noon lies where the settlement is: a whole day covers every hour.
  const stormy = (hours = 5) =>
    sky(between(at(1, 6), at(1, 6 + hours), { storm: 60, rain: 400, fell: 80 }));

  it('sends everyone to their huts, puts the fire out, and lets them out again', () => {
    const sim = start(stormy());
    runTo(sim, at(1, 7) + 99);
    expect(shareOf(sim, (w) => w.doing.act === Act.Shelter)).toBe(0);
    const before = shareOf(sim, (w) => isIndoors(w, sim.getView().tick));
    expect(before).toBeLessThan(0.5);
    runTo(sim, at(1, 10));
    const { settlements, tick } = sim.getView();
    const s = settlements[0];
    expect(s && isFireLit(s.stocks, s.sky)).toBe(false);
    expect(shareOf(sim, (w) => isIndoors(w, tick))).toBeGreaterThan(0.85);
    expect(kinds(sim, EventKind.Storm)).toMatchObject([{ numbers: [60], who: [s?.id] }]);
    runTo(sim, at(1, 15));
    expect(shareOf(sim, (w) => w.doing.act === Act.Shelter)).toBe(0);
  });

  it('keeps nobody in for days: they eat, sleep, work and pray in one that does not end', () => {
    const sim = start(
      sky(() => ({ storm: 80, rain: 500, fell: 100 })),
      {},
      land(6),
    );
    const seen = new Map<Act, number>();
    let hungriest = 0;
    for (let i = 0; i < 4 * 96; i++) {
      run(sim, 100);
      for (const { doing, needs } of sim.getView().whereabouts) {
        seen.set(doing.act, (seen.get(doing.act) ?? 0) + 1);
        hungriest = Math.max(hungriest, needs[Need.Hunger] ?? 0);
      }
    }
    for (const act of [Act.Eat, Act.Drink, Act.Sleep, Act.Work, Act.Shelter]) {
      expect(seen.get(act), `${act}`).toBeGreaterThan(50);
    }
    expect(seen.get(Act.Worship)).toBeGreaterThan(10);
    expect(hungriest).toBeLessThan(288);
    // One storm, told once.
    expect(kinds(sim, EventKind.Storm)).toHaveLength(1);
  });

  it('is felt the same whether its reports come in time or late, and across a save', () => {
    const whole = start(stormy());
    runTo(whole, at(2, 0));
    const lateSky = sky(between(at(1, 6), at(1, 11), { storm: 60, rain: 400, fell: 80 }), 7);
    const late = start(lateSky);
    runTo(late, at(2, 0));
    expect(lateSky.refused).toBeGreaterThan(300);
    expect(state(late)).toEqual(state(whole));

    // Closed and opened again ten times while it goes on.
    let sim = start(stormy());
    for (let i = 0; i < 10; i++) {
      runTo(sim, at(1, 6) + 150 + 233 * i);
      sim = reopened(sim, stormy());
    }
    runTo(sim, at(2, 0));
    expect(state(sim)).toEqual(state(whole));
    expect(kinds(sim, EventKind.Storm)).toHaveLength(1);
  });

  it('is the same at every speed', () => {
    const [slow, ...others] = ([1, 2, 4, 100] as const).map((timeSpeed) => {
      const sim = start(
        sky((end) => (end >= 800 ? { storm: 60 } : {}), 3),
        { timeSpeed },
      );
      const driver = createSimDriver(sim);
      while (sim.getView().tick < 2000) driver.frame(1 / timeSpeed);
      return sim;
    });
    if (!slow) throw new Error('no sims');
    for (const fast of others) {
      expect(kinds(fast, EventKind.Storm)).toHaveLength(1);
      while (fast.getView().tick < slow.getView().tick) fast.tick();
      while (slow.getView().tick < fast.getView().tick) slow.tick();
      expect(state(fast)).toEqual(state(slow));
    }
  });

  it('that comes back within half a day is the same one, also when that is long ago', () => {
    const hour = (end: Tick): Hour =>
      (end >= at(1, 0) && end < at(1, 3)) || (end >= at(1, 8) && end < at(1, 18))
        ? { storm: end < at(1, 14) ? 40 : 70, rain: 300, fell: 10 }
        : {};
    const sim = start(sky(hour));
    runTo(sim, at(1, 9));
    expect(sim.getView().settlements[0]?.sky.storm).toBe(at(1, 8) + 100);
    runTo(sim, at(2, 0));
    expect(kinds(sim, EventKind.Storm)).toMatchObject([{ tick: at(1, 0) + 100, numbers: [40] }]);
  });

  it('is seen before the day begins, if it is told with its first tick', () => {
    const midnight = (tick: Tick): Tick | null => (tick % 400 === 0 ? tick : null);
    const sim = start(sky((end) => (end === at(1, 0) ? { storm: 90 } : {}), 0, midnight));
    runTo(sim, at(1, 0));
    const [storm] = kinds(sim, EventKind.Storm);
    expect(storm?.tick).toBe(at(1, 0));
    const { persons } = sim.getView().people;
    expect(persons.some((p) => p.beliefs.some((b) => b.event === storm?.id))).toBe(true);
  });
});

describe('people without a hut', () => {
  it('do not wait at a dead fire for warmth: cold rain leaves them their day', () => {
    // Too rough for any building, though walkers find their way.
    const rough: SimWorld = {
      ...land(-5),
      elevationM: (x, y, z) => 100 + 4.9 * Math.sign(Math.sin(1e9 * x + 2e9 * y + 3e9 * z)),
      rememberGround: () => ({}) as GroundMemo,
      dryElevationM: () => 100,
    };
    const sim = start(
      sky(() => ({ rain: 400, fell: 80 })),
      {},
      rough,
    );
    expect(sim.getView().layouts[0]?.huts).toHaveLength(0);
    runTo(sim, at(1, 0));
    const seen = new Map<Act, number>();
    let all = 0;
    for (let i = 0; i < 2 * 96; i++) {
      run(sim, 100);
      for (const { doing } of sim.getView().whereabouts) {
        all++;
        seen.set(doing.act, (seen.get(doing.act) ?? 0) + 1);
        expect(doing.why).not.toBe(Need.Warmth);
      }
    }
    const share = (act: Act): number => (seen.get(act) ?? 0) / all;
    expect(share(Act.Sleep)).toBeGreaterThan(0.25);
    expect(share(Act.Eat) + share(Act.Drink)).toBeGreaterThan(0.03);
    expect(share(Act.Worship)).toBeGreaterThan(0.02);
  });
});

describe('a dry spell and the rain after it', () => {
  const RAIN = at(4, 0);
  const dry = () => sky((end) => (end > RAIN ? { rain: 400, fell: 60 } : { rain: 0, fell: 0 }));

  it('makes people thirsty; the rain fills the store and many see mercy in it', () => {
    const [sim, usual] = [start(dry()), start(sky(() => ({})))];
    const water = (s: Sim): number => s.getView().settlements[0]?.stocks[1] ?? NaN;
    const thirst = (s: Sim): number => {
      const { whereabouts } = s.getView();
      return (
        whereabouts.reduce((sum, w) => sum + (w.needs[Need.Thirst] ?? 0), 0) / whereabouts.length
      );
    };
    for (const s of [sim, usual]) runTo(s, RAIN);
    const [spell] = kinds(sim, EventKind.DrySpell);
    // Opened again ten times, it is still the same one.
    let again = start(dry());
    for (let i = 1; i <= 10; i++) {
      runTo(again, (i * RAIN) / 10);
      again = reopened(again, dry());
    }
    expect(state(again)).toEqual(state(sim));
    expect(water(sim)).toBeLessThan(0.3 * water(usual));
    expect(thirst(sim)).toBeGreaterThan(1.4 * thirst(usual));
    const { persons } = sim.getView().people;
    // Everyone knows, also the sleepers.
    const grown = persons.filter((p) => p.beliefs.length > 0);
    expect(grown.length).toBeGreaterThan(0.7 * persons.length);
    const count = persons.length;

    runTo(sim, RAIN + TICKS_PER_DAY);
    expect(sim.getView().people.persons).toHaveLength(count);
    const [rain] = kinds(sim, EventKind.Rain);
    // Rain, for a prayer, for the dry spell (M5-38).
    const prayer = kinds(sim, EventKind.Prayed).find((e) => e.id === rain?.cause);
    expect(prayer?.cause).toBe(spell?.id);
    expect(rain?.numbers[0]).toBeGreaterThan(60);
    expect(water(sim)).toBeGreaterThan(0.8 * water(usual));
    const held = sim
      .getView()
      .people.persons.flatMap((p) => p.beliefs.filter((b) => b.event === rain?.id));
    expect(held.length).toBeGreaterThan(15);
    expect(held.some((b) => b.reading === Reading.Mercy && b.why === ReadingReason.Eased)).toBe(
      true,
    );
    // No rain is told of on an ordinary day.
    expect(kinds(usual, EventKind.Rain)).toHaveLength(0);
  });
});

describe('waiting for the weather', () => {
  it('a report that is late stops the clock before its tick, once per frame, and nothing goes back', () => {
    const weather = sky(() => ({}), 5);
    const sim = createSim({ startTick: 480, timeSpeed: 10, weather });
    const driver = createSimDriver(sim);
    let shown = driver.renderTick;
    const seen: number[] = [];
    for (let i = 0; i < 12; i++) {
      driver.frame(0.05);
      expect(driver.renderTick).toBeGreaterThanOrEqual(shown);
      shown = driver.renderTick;
      seen.push(sim.getView().tick);
    }
    // 499, five frames of standing still with one question each, and on without catching up.
    expect(seen.filter((t) => t === 499)).toHaveLength(5);
    expect(weather.refused).toBe(5);
    expect(seen.at(-1)).toBeLessThan(530);
    expect(seen.at(-1)).toBeGreaterThan(515);
  });

  it('shows the moment before the tick it waits for, wherever the frames fall', () => {
    const sim = createSim({ startTick: 498, weather: sky(() => ({}), 6) });
    const driver = createSimDriver(sim);
    let shown = driver.renderTick;
    for (let i = 0; i < 20; i++) {
      const moved = driver.frame(0.07);
      expect(driver.renderTick).toBeGreaterThanOrEqual(shown);
      shown = driver.renderTick;
      if (moved === 0 && sim.getView().tick === 499) expect(shown).toBeCloseTo(500, 4);
    }
    expect(shown).toBeGreaterThan(505);
  });

  it('can be paused and unpaused meanwhile', () => {
    const sim = createSim({ startTick: 499, weather: sky(() => ({}), 3) });
    const driver = createSimDriver(sim);
    driver.frame(0.1);
    sim.enqueue({ type: 'SetTimeSpeed', speed: 0 });
    driver.frame(0.1);
    expect(sim.getView()).toMatchObject({ tick: 499, paused: true });
    sim.enqueue({ type: 'SetTimeSpeed', speed: 1 });
    for (let i = 0; i < 6; i++) driver.frame(0.1);
    expect(sim.getView().tick).toBeGreaterThan(499);
  });
});
