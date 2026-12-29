import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import { localPlane } from '../../../src/shared/localPlane';
import { declinationAt } from '../../../src/shared/solar';
import type { SurfacePoint } from '../../../src/shared/types';
import { type Person, generateGroup } from '../../../src/sim/people';
import {
  ACTS,
  Act,
  type ActInfo,
  Block,
  FAITH_UNITS,
  NEEDS,
  Need,
  type NeedInfo,
  Resource,
  STOCK_UNITS_PER_KG,
  type SaveData,
  type Sim,
  type SimOptions,
  type SimWorld,
  TICKS_PER_DAY,
  TICKS_PER_HOUR,
  TICKS_PER_YEAR,
  type Surroundings,
  type VillageLayout,
  type Wet,
  type Whereabouts,
  blockOfHour,
  arrivalTick,
  captureSave,
  coldPerStep,
  createFogGrid,
  createMovementSystem,
  type Hut,
  createSchedule,
  createSim,
  createWalkPose,
  isAdult,
  isIndoors,
  localDays,
  mealUnits,
  metresBetween,
  needsAfter,
  readDoing,
  readNeeds,
  readSave,
  remedyOf,
  savedSimOptions,
  sunOfDay,
  urgentNeed,
  walkPose,
  yearFraction,
} from '../../../src/sim';
import { createThinker } from '../../../src/sim/movement/thinker';

const DEG = Math.PI / 180;
const hoursOf = (lat: number, startTick: number): number[] => {
  const s = createSchedule(latLonToVec3(lat * DEG, 1));
  const hours = [0, 0, 0, 0];
  for (let i = 0; i < 480; i++) (hours[s.blockAt(startTick + i * 20)] as number) += 1 / 20;
  return hours;
};
/** Ticks at which it is summer and winter in the north. */
const [SUMMER, WINTER] = [1, -1].map((sign) => {
  let best = 0;
  for (let t = 0; t < TICKS_PER_YEAR; t += TICKS_PER_DAY) {
    const d = (x: number): number => sign * declinationAt(yearFraction(x));
    if (d(t) > d(best)) best = t;
  }
  return best;
}) as [number, number];

describe('the hours of a day', () => {
  it('follow the sun: long work in summer, short in winter, enough sleep in both', () => {
    const summer = hoursOf(50, SUMMER);
    const winter = hoursOf(50, WINTER);
    expect(summer[Block.Work]).toBeGreaterThan((winter[Block.Work] as number) + 6);
    expect(winter[Block.Work]).toBeGreaterThan(3);
    for (const hours of [summer, winter]) {
      expect(hours[Block.Worship]).toBeCloseTo(1, 1);
      expect(hours[Block.Sleep]).toBeGreaterThan(6.4);
      expect(hours[Block.Sleep]).toBeLessThan(9.2);
      expect(hours.reduce((a, b) => a + b, 0)).toBeCloseTo(24, 6);
    }
    // South of the equator it is the other way round.
    expect(hoursOf(-50, SUMMER)[Block.Work]).toBeLessThan((winter[Block.Work] as number) + 1);
  });

  it('get up around dawn and stop work before dusk, at every longitude', () => {
    for (const lon of [-170, -60, 0, 45, 130]) {
      const place = latLonToVec3(40 * DEG, lon * DEG);
      const s = createSchedule(place);
      for (let tick = SUMMER; tick < SUMMER + 2 * TICKS_PER_DAY; tick += 37) {
        const days = localDays(tick, lon * DEG);
        const hour = 24 * (days - Math.floor(days));
        const { dawn, dusk, rises } = sunOfDay(Math.floor(days), 40 * DEG, lon * DEG);
        expect(rises).toBe(true);
        const block = s.blockAt(tick);
        if (block === Block.Work) expect(hour > dawn && hour < dusk).toBe(true);
        if (hour < dawn - 0.6) expect(block).toBe(Block.Sleep);
        expect(24 * s.timeOfDay(tick)).toBeCloseTo(hour, 6);
      }
    }
  });

  it('go by the clock in polar day and night', () => {
    for (const start of [SUMMER, WINTER]) {
      const { dawn, dusk, rises } = sunOfDay(Math.floor(localDays(start, 1)), 80 * DEG, 1);
      expect([dawn, dusk, rises]).toEqual([6, 18, false]);
      const hours = hoursOf(80, start);
      expect(hours[Block.Work]).toBeCloseTo(8.5, 0);
      expect(hours[Block.Sleep]).toBeCloseTo(9, 0);
    }
    expect(sunOfDay(3, Math.PI / 2, 0).rises).toBe(false);
    expect(sunOfDay(3, -Math.PI / 2, 0).rises).toBe(false);
  });

  it('come once each and in order, on every day of the year and at every latitude', () => {
    for (let lat = -90; lat <= 90; lat += 6) {
      for (let day = 0; day < 8; day++) {
        const sun = sunOfDay(day, lat * DEG, 0);
        const order: number[] = [];
        for (let h = 0; h < 24; h += 0.05) {
          const b = blockOfHour(h, sun);
          if (order[order.length - 1] !== b) order.push(b);
        }
        const { Sleep, Free, Worship, Work } = Block;
        expect(order).toEqual([Sleep, Free, Worship, Work, Free, Sleep]);
      }
    }
  });

  it('are shifted for each person, and children go to bed earlier', () => {
    const s = createSchedule(latLonToVec3(0.3, 0));
    const at = 0.4 * TICKS_PER_DAY;
    expect(s.blockAt(at + 0.5 * TICKS_PER_HOUR, 0.5)).toBe(s.blockAt(at));
    const sun = { dawn: 6, dusk: 18, rises: true };
    expect(blockOfHour(19.8, sun)).toBe(Block.Free);
    expect(blockOfHour(19.8, sun, 1.5)).toBe(Block.Sleep);
  });
});

const CALM = {
  asleep: false,
  indoors: false,
  byFire: false,
  weak: false,
  airC: 20,
  wet: null,
  dry: false,
  company: 0,
};
const NONE = [0, 0, 0, 0, 0];

describe('needs', () => {
  it('grow and ease in whole steps and stay in their range', () => {
    let needs = NONE as readonly number[];
    for (let i = 0; i < 192; i++) needs = needsAfter(needs, CALM);
    // A day without food and water.
    expect(needs.slice(0, 2)).toEqual([192, 144]);
    for (let i = 0; i < 500; i++) needs = needsAfter(needs, { ...CALM, airC: -30, company: 1 });
    expect(needs).toEqual(NEEDS.map((n) => n.full));
    for (let i = 0; i < 500; i++) {
      needs = needsAfter(needs, { ...CALM, asleep: true, indoors: true, company: -1 });
    }
    expect(needs.slice(2)).toEqual([0, 0, 0]);
  });

  it('cold comes faster the colder it is, and goes by a fire even in frost', () => {
    expect(coldPerStep(12)).toBeLessThan(0);
    expect([11, 0, -10, -60].map((c) => coldPerStep(c))).toEqual([1, 2, 3, 4]);
    const cold = [0, 0, 0, 50, 0];
    expect(needsAfter(cold, { ...CALM, airC: -40, byFire: true })[Need.Warmth]).toBeLessThan(50);
    expect(needsAfter(cold, { ...CALM, airC: -40, indoors: true })[Need.Warmth]).toBeLessThan(50);
  });

  it('the wet chills whoever is outside, and a dry spell makes them thirstier (M5-36)', () => {
    expect([null, 'rain', 'storm'].map((wet) => coldPerStep(11, wet as Wet))).toEqual([1, 2, 2]);
    expect(coldPerStep(35, 'rain')).toBe(1);
    const after = (s: Partial<Surroundings>, n: Need) => needsAfter(NONE, { ...CALM, ...s })[n];
    expect(after({ wet: 'rain' }, Need.Warmth)).toBe(1);
    expect(after({ wet: 'storm', indoors: true }, Need.Warmth)).toBe(0);
    expect(after({ dry: true }, Need.Thirst)).toBe(2);
    expect(after({ dry: true, indoors: true }, Need.Thirst)).toBe(1);
    expect(remedyOf(Need.Warmth)).toBe(Act.ByFire);
    expect(remedyOf(Need.Warmth, 'rain')).toBe(Act.Shelter);
  });

  it('the worst urgent one counts, only if something can be done; the worst alone wakes', () => {
    const any = (): boolean => true;
    expect(
      urgentNeed(
        NEEDS.map((n) => n.urgent - 1),
        false,
        any,
      ),
    ).toBeNull();
    const both = [230, 120, 0, 0, 0];
    expect(urgentNeed(both, false, any)).toBe(Need.Thirst);
    expect(urgentNeed(both, false, (n) => n !== Need.Thirst)).toBe(Need.Hunger);
    expect(urgentNeed(both, true, any)).toBeNull();
    expect(urgentNeed([0, 144, 0, 0, 0], true, any)).toBe(Need.Thirst);
  });

  it('a broken save is refused', () => {
    expect(readNeeds([1, 2, 3, 4, 5])).toEqual([1, 2, 3, 4, 5]);
    for (const bad of [
      null,
      [1, 2, 3, 4],
      [0, 0, 0, 0, -1],
      [0, 0, 0, 0, 1.5],
      [999, 0, 0, 0, 0],
    ]) {
      expect(() => readNeeds(bad)).toThrow(RangeError);
    }
    expect(readDoing({ act: 2, block: 1, why: 0 })).toEqual({ act: 2, block: 1, why: 0 });
    for (const bad of [
      null,
      { act: 10, block: 1, why: null },
      { act: 1, block: 4, why: null },
      { act: 1, block: 1, why: 5 },
    ]) {
      expect(() => readDoing(bad)).toThrow(RangeError);
    }
  });
});

/** Flat, dry land with one temperature. */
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
function start(lat: number, startTick: number, world = land(), options: SimOptions = {}): Sim {
  const sim = createSim({
    seed: 5,
    startTick,
    fog: createFogGrid(),
    faithUnits: 1000 * FAITH_UNITS,
    ...options,
  });
  sim.setWorld(world);
  sim.enqueue({ type: 'PlaceEffigy', position: latLonToVec3(lat * DEG, 1) });
  run(sim, 100);
  if (!sim.getView().settlements[0]?.home) throw new Error('nobody lives there');
  return sim;
}
const run = (sim: Sim, ticks: number): void => {
  for (let i = 0; i < ticks; i++) sim.tick();
};
function stored(sim: Sim, change: (s: SaveData) => SaveData = (s) => s): SaveData {
  const save = change(captureSave({ view: sim.getView(), camera: null }));
  const reading = readSave(structuredClone(save));
  if (reading.kind !== 'ok') throw new Error(JSON.stringify(reading));
  return reading.save;
}
const resumed = (save: SaveData, world = land()): Sim => {
  const sim = createSim(savedSimOptions(save));
  sim.setWorld(world);
  return sim;
};
const text = (sim: Sim): string =>
  JSON.stringify([sim.getView().whereabouts, sim.getView().settlements]);
const pose = createWalkPose();
const whereIs = (w: Whereabouts, tick: number): SurfacePoint => {
  const { x, y, z } = walkPose(w.walk, tick, pose);
  return { x, y, z };
};
const isThere = (w: Whereabouts, tick: number): boolean => tick >= arrivalTick(w.walk);

/** Share of the people who are at each block of a day what the hour is for. */
function day(lat: number, from: number) {
  const sim = start(lat, from);
  // From local midnight on.
  while (24 * (localDays(sim.getView().tick, 1) % 1) > 0.02) sim.tick();
  const hours = { work: 0, worship: 0, asleep: 0 };
  let changes = 0;
  let samples = 0;
  let last = new Map<number, number>();
  for (let i = 0; i < TICKS_PER_DAY; i += 50) {
    run(sim, 50);
    const { whereabouts, tick } = sim.getView();
    for (const w of whereabouts) {
      if (last.has(w.id) && last.get(w.id) !== w.doing.act) changes++;
      const { act } = w.doing;
      samples++;
      if (act === Act.Work || act === Act.Haul) hours.work++;
      if (act === Act.Worship) hours.worship++;
      if (act === Act.Sleep && isThere(w, tick)) hours.asleep++;
    }
    last = new Map(whereabouts.map((w) => [w.id as number, w.doing.act]));
  }
  const people = sim.getView().whereabouts.length;
  const each = (n: number): number => (24 * n) / samples;
  return {
    work: each(hours.work),
    worship: each(hours.worship),
    asleep: each(hours.asleep),
    changes: changes / people,
  };
}

describe('the people of a settlement', () => {
  it('work longer in summer than in winter, sleep and pray in both, and by the clock at the pole', () => {
    const summer = day(50, SUMMER);
    const winter = day(50, WINTER);
    const night = day(80, WINTER);
    expect(summer.work).toBeGreaterThan(winter.work + 1.5);
    expect(winter.work).toBeGreaterThan(1);
    expect(night.work).toBeGreaterThan(winter.work + 0.7);
    for (const d of [summer, winter, night]) {
      expect(d.asleep).toBeGreaterThan(6);
      expect(d.asleep).toBeLessThan(11);
      expect(d.worship).toBeGreaterThan(0.4);
      // Not a new idea every minute.
      expect(d.changes).toBeLessThan(28);
    }
  });

  it('are in their huts at night, and nobody ever stands in a hut, the store or the fire', () => {
    const sim = start(20, 0);
    let most = 0;
    let least = 1;
    for (let i = 0; i < TICKS_PER_DAY; i += 10) {
      run(sim, 10);
      const { whereabouts, layouts, tick } = sim.getView();
      const [l] = layouts;
      if (!l?.store) throw new Error('no village');
      const inside = whereabouts.filter((w) => isIndoors(w, tick));
      most = Math.max(most, inside.length / whereabouts.length);
      least = Math.min(least, inside.length / whereabouts.length);
      for (const w of whereabouts) {
        const p = whereIs(w, tick);
        expect(metresBetween(p, l.fire)).toBeGreaterThan(l.fireRadiusM - 0.1);
        expect(metresBetween(p, l.store.at)).toBeGreaterThan(l.store.radiusM - 0.1);
        for (const h of l.huts) {
          if (metresBetween(p, h.at) > h.radiusM - 0.1) continue;
          // Going in or coming out by the door, or in there.
          expect(metresBetween(p, h.door)).toBeLessThan(metresBetween(h.inside, h.door) + 0.1);
        }
      }
    }
    expect(most).toBe(1);
    expect(least).toBe(0);
  });

  it('do not all set out at once', () => {
    const sim = start(20, 0);
    // They came at night, and go to bed soon after one another.
    run(sim, 700);
    let most = 0;
    let before = new Map<number, unknown>();
    for (let i = 0; i < TICKS_PER_DAY; i += 50) {
      run(sim, 50);
      const { whereabouts } = sim.getView();
      const off = whereabouts.filter((w) => before.has(w.id) && before.get(w.id) !== w.walk).length;
      most = Math.max(most, off / whereabouts.length);
      before = new Map(whereabouts.map((w) => [w.id as number, w.walk]));
    }
    // In step it would be nearly all of them.
    expect(most).toBeLessThan(0.4);
  });

  it('do the same at every speed and resumed at any moment, to the letter', () => {
    const whole = start(45, 0);
    const from = whole.getView().tick;
    const end = from + 1.2 * TICKS_PER_DAY;
    const fast = start(45, 0);
    fast.enqueue({ type: 'SetTimeSpeed', speed: 100 });
    const stops = [900, 2950, 3517, 5201, 7603, 8850];
    const copies: Sim[] = [];
    let open = 0;
    const acts = new Set<number>();
    const kept: string[] = [];
    while (whole.getView().tick < end) {
      whole.tick();
      if (!stops.includes(whole.getView().tick - from)) continue;
      const save = stored(whole);
      open += save.whereabouts.filter((w) => w.thought).length;
      for (const w of save.whereabouts) acts.add(w.doing.act);
      const copy = resumed(save);
      expect(text(copy)).toBe(text(whole));
      copies.push(copy);
      kept.push(text(whole));
    }
    run(fast, end - fast.getView().tick);
    expect(text(fast)).toBe(text(whole));
    for (const copy of copies) {
      run(copy, end - copy.getView().tick);
      expect(text(copy)).toBe(text(whole));
    }
    expect(open).toBeGreaterThan(5);
    expect(acts.size).toBeGreaterThan(5);
    expect(new Set(kept).size).toBe(stops.length);
  });
});

describe('the ground under the huts', () => {
  it('changes where they stand at once if it must, else nothing moves; nobody is left in a wall', () => {
    const sim = start(20, 0);
    const v = sim.getView();
    let pond: SurfacePoint | null = null;
    const world: SimWorld = {
      ...land(),
      standingWaterAt: (x, y, z) =>
        pond && metresBetween(pond, { x, y, z }) < 9 ? 'lake' : 'none',
    };
    const movement = createMovementSystem({
      seed: 5,
      people: () => v.people,
      settlements: () => v.settlements,
      effigies: () => v.effigies,
      take: (_id, _resource, units) => units,
    });
    let { tick } = v;
    movement.setWorld(world, tick);
    // Until everybody sleeps.
    const inside = (): number => movement.whereabouts.filter((w) => isIndoors(w, tick)).length;
    while (inside() < v.people.persons.length) movement.advance(++tick);
    const before = movement.layouts;
    const [old] = before;
    if (!old) throw new Error('no village');
    // Changes that move nothing keep even the array.
    movement.landChanged(old.home, 80);
    movement.advance(++tick);
    expect(movement.layouts).toBe(before);
    pond = (old.huts[0] as Hut).at;
    movement.landChanged(pond, 9);
    const [now] = movement.layouts;
    if (!now) throw new Error('no village');
    expect(movement.layouts).not.toBe(before);
    expect(now.huts).toHaveLength(old.huts.length);
    for (const h of now.huts) expect(metresBetween(h.at, pond)).toBeGreaterThan(9);
    const until = tick + 700;
    while (tick < until) movement.advance(++tick);
    // They all have found the new huts, and sleep on.
    for (const w of movement.whereabouts) {
      expect(isIndoors(w, tick)).toBe(true);
      const p = whereIs(w, tick);
      expect(now.huts.some((h) => metresBetween(h.inside, p) < 0.1)).toBe(true);
    }
  });
});

describe('whoever', () => {
  const v = start(20, 0).getView();
  const l = v.layouts[0] as VillageLayout;
  const hut = l.huts[0] as Hut;
  const [w] = v.whereabouts as [Whereabouts];
  const system = (walk: Whereabouts['walk'], indoors: boolean) => {
    const movement = createMovementSystem({
      seed: 5,
      people: () => v.people,
      settlements: () => v.settlements,
      effigies: () => v.effigies,
      take: (_id, _resource, units) => units,
      whereabouts: [{ ...w, walk, indoors, thought: null }],
    });
    movement.setWorld(land(), v.tick);
    for (let t = 1; t <= 50; t++) movement.advance(v.tick + t);
    return movement.whereabouts.find((x) => x.id === w.id) as Whereabouts;
  };
  const clear = (walk: Whereabouts['walk'], from: number): void => {
    for (let t = from; t < arrivalTick(walk); t++) {
      const p = whereIs({ ...w, walk }, t);
      expect(metresBetween(p, hut.at)).toBeGreaterThan(hut.radiusM - 0.1);
    }
  };

  it('stands where a hut is now walks out of it (older saves)', () => {
    const { walk } = system({ path: [hut.at], startTick: v.tick, speed: 1 }, false);
    expect(walk.path.length).toBeGreaterThan(1);
    clear(walk, walk.startTick + 60);
  });

  it('walks toward where a hut is now goes round it', () => {
    const p = localPlane(hut.at);
    const old = { path: [p.at(70, 0), p.at(-30, 0)], startTick: v.tick, speed: 1 };
    const { walk } = system(old, false);
    expect(walk.path.length).toBeGreaterThan(2);
    clear(walk, walk.startTick);
    // One that is clear of everything goes on as it is.
    const free = { ...old, path: [p.at(70, 60), p.at(-30, 70)] };
    expect(system(free, false).walk).toEqual(free);
  });

  it('is in a hut that is not there any more leaves it', () => {
    const gone = localPlane(l.home).at(60, 0);
    const { walk } = system({ path: [gone], startTick: v.tick, speed: 1 }, true);
    expect(walk.path[walk.path.length - 1]).not.toEqual(gone);
  });
});

/** A sim that goes on from noon with other needs or stores. */
function changed(
  change: { need?: readonly [Need, number]; stocks?: readonly number[] },
  world = land(),
  hour = 11,
): Sim {
  const sim = start(20, 0, world);
  while (Math.abs(24 * (localDays(sim.getView().tick, 1) % 1) - hour) > 0.1) sim.tick();
  const save = stored(sim, (s) => ({
    ...s,
    settlements: s.settlements.map((x) => ({ ...x, stocks: change.stocks ?? x.stocks })),
    whereabouts: s.whereabouts.map((w) => ({
      ...w,
      needs: w.needs.map((n, i) => (i === change.need?.[0] ? change.need[1] : n)),
    })),
  }));
  return resumed(save, world);
}

describe('an urgent need', () => {
  it.each([
    [Need.Hunger, Act.Eat],
    [Need.Thirst, Act.Drink],
    [Need.Rest, Act.Sleep],
    [Need.Warmth, Act.ByFire],
    [Need.Company, Act.ByFire],
  ] as const)('%i breaks the schedule until it is eased, and the view says why', (need, act) => {
    const { full, eased } = NEEDS[need] as NeedInfo;
    const sim = changed({ need: [need, full - 10] }, land(need === Need.Warmth ? -5 : 18));
    run(sim, 400);
    const hurried = sim.getView().whereabouts.filter((w) => w.doing.why === need);
    expect(hurried.length).toBeGreaterThan(sim.getView().whereabouts.length * 0.7);
    for (const w of hurried) expect(w.doing.act).toBe(act);
    const before = new Map(sim.getView().whereabouts.map((w) => [w.id, w.doing]));
    let turns = 0;
    for (let i = 0; i < 40; i++) {
      run(sim, 50);
      for (const w of sim.getView().whereabouts) {
        const was = before.get(w.id);
        if (was?.why === need && w.doing.why === null) {
          expect(w.needs[need]).toBeLessThanOrEqual(eased + 8);
          turns++;
        }
        before.set(w.id, w.doing);
      }
    }
    if (need !== Need.Rest) expect(turns).toBeGreaterThan(15);
  });

  it('waits when nothing can be done about it, and nobody dies', () => {
    const sim = changed({ need: [Need.Hunger, 280], stocks: [0, 1e6, 0] });
    for (let i = 0; i < 40; i++) {
      run(sim, 50);
      for (const w of sim.getView().whereabouts) {
        expect(w.needs[Need.Hunger]).toBeLessThanOrEqual(288);
      }
    }
    // What is gathered is eaten at once.
    expect(sim.getView().whereabouts.length).toBe(sim.getView().people.persons.length);
  });
});

describe('somebody who must step aside', () => {
  it('while every place at the store is taken eats once there is one again', () => {
    const v = start(20, 0).getView();
    const persons = generateGroup({ seed: 5, tick: v.tick, size: 150 }).people.persons;
    const people = { ...v.people, persons };
    const settlements = v.settlements.map((s) => ({
      ...s,
      members: persons.map((p) => p.id),
      stocks: [1e9, 1e9, 1e9],
    }));
    const [hungry, ...others] = persons as [Person, ...Person[]];
    const ease = { indoors: false, faces: null, thought: null };
    const free = { act: Act.Stroll, block: Block.Free, why: null };
    const system = (crowd: readonly Whereabouts[], at: SurfacePoint) =>
      createMovementSystem({
        seed: 5,
        people: () => people,
        settlements: () => settlements,
        effigies: () => v.effigies,
        take: (_id, _resource, units) => units,
        whereabouts: [
          {
            ...ease,
            id: hungry.id,
            // Where a hut is: they have to leave at once.
            walk: { path: [at], startTick: v.tick, speed: 1 },
            doing: { act: Act.Eat, block: Block.Free, why: Need.Hunger },
            needs: [280, 0, 0, 0, 0],
          },
          ...crowd,
        ],
      });
    const probe = system([], v.settlements[0]?.home as SurfacePoint);
    probe.setWorld(land(), v.tick);
    const village = probe.layouts[0] as VillageLayout;
    const store = village.store as NonNullable<VillageLayout['store']>;
    const { at } = localPlane(store.at);
    const crowd = others.map(({ id }, i): Whereabouts => {
      const [east, north] = [(i % 12) - 5.5, Math.floor(i / 12) - 6];
      return {
        ...ease,
        id,
        walk: { path: [at(1.9 * east, 1.9 * north)], startTick: v.tick, speed: 1 },
        doing: free,
        needs: [0, 0, 0, 0, 0],
      };
    });
    const movement = system(crowd, (village.huts[0] as Hut).at);
    let { tick } = v;
    movement.setWorld(land(), tick);
    const them = (): Whereabouts =>
      movement.whereabouts.find((w) => w.id === hungry.id) as Whereabouts;
    while (tick < v.tick + 50) movement.advance(++tick);
    expect(them().doing).toEqual({ ...free, block: them().doing.block });
    while (tick < v.tick + 3000) movement.advance(++tick);
    expect(them().needs[Need.Hunger]).toBeLessThan(150);
  });
});

describe('a thought', () => {
  it('that nobody waits for any more is forgotten', () => {
    const v = start(20, 0).getView();
    const inner = createThinker();
    const open = new Set<string>();
    const movement = createMovementSystem({
      seed: 5,
      people: () => v.people,
      settlements: () => v.settlements,
      effigies: () => v.effigies,
      take: (_id, _resource, units) => units,
      thinker: {
        ask: (request) => {
          open.add(request.id);
          inner.ask(request);
        },
        answer: (id) => inner.answer(id),
        forget: (id) => {
          open.delete(id);
          inner.forget(id);
        },
      },
    });
    let { tick } = v;
    movement.setWorld(land(), tick);
    let most = 0;
    while (tick < v.tick + 4000) {
      movement.advance(++tick);
      const waiting = movement.whereabouts.flatMap((w) => w.thought?.request.id ?? []);
      most = Math.max(most, waiting.length);
      expect([...open].sort()).toEqual(waiting.sort());
    }
    expect(most).toBeGreaterThan(3);
  });
});

describe('meals', () => {
  it('ease as much as there is, and leave the rest of the hunger', () => {
    const v = start(20, 0).getView();
    const adult = v.people.persons.find((p) => isAdult(p, v.tick)) as Person;
    const each = mealUnits(Resource.Food, true);
    let food = 30 * each + 3;
    const settlements = () =>
      v.settlements.map((s) => ({ ...s, members: [adult.id], stocks: [food, 0, 1e6] }));
    let seen = settlements();
    const movement = createMovementSystem({
      seed: 5,
      people: () => v.people,
      settlements: () => seen,
      effigies: () => v.effigies,
      take: (_id, resource, units) => {
        expect(resource).toBe(Resource.Food);
        food -= units;
        seen = settlements();
        return units;
      },
      whereabouts: v.whereabouts
        .filter((w) => w.id === adult.id)
        .map((w) => ({ ...w, thought: null, needs: [250, 0, 0, 0, 0] })),
    });
    let { tick } = v;
    movement.setWorld(land(), tick);
    while (food > each && tick < v.tick + 2000) movement.advance(++tick);
    expect(food).toBe(3);
    const hunger = movement.whereabouts[0]?.needs[Need.Hunger] as number;
    expect(hunger).toBeGreaterThan(215);
    expect(hunger).toBeLessThan(270);
  });

  it('take from the stores exactly what people went without', () => {
    const sim = start(20, 0);
    const adultOf = (() => {
      const { persons } = sim.getView().people;
      const { tick } = sim.getView();
      return new Map(persons.map((p) => [p.id, isAdult(p, tick)]));
    })();
    let eaten = 0;
    let taken = 0;
    const per = STOCK_UNITS_PER_KG;
    const eatenBy = new Map<number, number>();
    for (let i = 0; i < 1.5 * TICKS_PER_DAY; i++) {
      const a = sim.getView();
      sim.tick();
      const b = sim.getView();
      const [before, after] = [a.settlements[0], b.settlements[0]];
      if (!before || !after) throw new Error('gone');
      const gathered =
        b.tick % 50 === 0 ? ((before.stores[Resource.Food]?.gatheredPerDay ?? 0) * per) / 192 : 0;
      taken +=
        (before.stocks[Resource.Food] as number) +
        gathered -
        (after.stocks[Resource.Food] as number);
      const old = new Map(a.whereabouts.map((w) => [w.id, w.needs[Need.Hunger] as number]));
      for (const w of b.whereabouts) {
        const was = old.get(w.id);
        const now = w.needs[Need.Hunger] as number;
        if (was === undefined || now >= was) continue;
        const units = (was + 1 - now) * mealUnits(Resource.Food, adultOf.get(w.id) ?? true);
        eaten += units;
        eatenBy.set(w.id, (eatenBy.get(w.id) ?? 0) + 1);
        // Where the food is.
        expect(w.doing.act).toBe(Act.Eat);
        expect((ACTS[w.doing.act] as ActInfo).eases).toContain(Need.Hunger);
      }
    }
    expect(eaten).toBeGreaterThan(0);
    expect(taken).toBeCloseTo(eaten, 3);
    // Everybody, two or three times a day.
    expect(eatenBy.size).toBe(sim.getView().whereabouts.length);
    for (const n of eatenBy.values()) expect(n).toBeLessThan(8);
  });
});
