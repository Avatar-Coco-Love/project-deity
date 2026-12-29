import { describe, expect, it } from 'vitest';
import { Author, EventKind, Reading } from '../../../src/shared/chronicle';
import type { CommandRejectionReason } from '../../../src/shared/events';
import { localPlane } from '../../../src/shared/localPlane';
import type { EntityId, SurfacePoint } from '../../../src/shared/types';
import {
  Act,
  HAND,
  PATH,
  Plea,
  type Sim,
  type SimWorld,
  TICKS_PER_DAY,
  TICKS_PER_HOUR,
  ageAt,
  createSim,
  isAdult,
  metresBetween,
  walkPose,
  createWalkPose,
} from '../../../src/sim';
import { captureSave, readSave, savedSimOptions } from '../../../src/sim/save';
import type { World } from '../../../src/world/worldQuery';
import { begun, planOf, worldOf } from '../../support/openingWorld';
import { normalize } from '../../../src/shared/math';
import { PLACES } from '../../../src/sim/daily/params';

/** In seed 8 somebody is lost at the start (M5-58). */
const SEED = 8;
const world = worldOf(SEED, 64);
const plan = planOf(world, SEED);
const start = (on: SimWorld = world): Sim => {
  const sim = begun(on as World, SEED, plan);
  const { reasons } = noted(sim);
  told.set(sim, reasons);
  return sim;
};
const told = new WeakMap<Sim, CommandRejectionReason[]>();
const noted = (sim: Sim) => {
  const reasons: CommandRejectionReason[] = [];
  sim.on('CommandRejected', ({ reason }) => reasons.push(reason));
  return { reasons };
};
const refusals = (sim: Sim) => told.get(sim) ?? [];

const { home } = plan.place;
const from = localPlane(home);
const where = (sim: Sim, id: EntityId): SurfacePoint => {
  const w = sim.getView().whereabouts.find((x) => x.id === id);
  if (!w) throw new Error('nobody there');
  const { x, y, z } = walkPose(w.walk, sim.getView().tick, createWalkPose());
  return { x, y, z };
};
const lift = (sim: Sim, person: EntityId): void => {
  sim.enqueue({ type: 'LiftPerson', person });
  sim.tick();
};
const setDown = (sim: Sim, position: SurfacePoint | null): void => {
  sim.enqueue({ type: 'SetDownPerson', position });
  sim.tick();
};
const runFor = (sim: Sim, ticks: number): void => {
  for (let i = 0; i < ticks; i++) sim.tick();
};
/** Somebody of that kind who can be lifted, not the believer nor whoever is lost. */
const someone = (sim: Sim, isGrown = true): EntityId => {
  const { people, tick, believer, settlements } = sim.getView();
  const found = people.persons.find(
    (p) =>
      isAdult(p, tick) === isGrown &&
      ageAt(p, tick) >= 2 &&
      p.id !== believer &&
      p.id !== settlements[0]?.lost?.person &&
      sim.check({ type: 'LiftPerson', person: p.id }) === null,
  );
  if (!found) throw new Error('nobody is out');
  return found.id;
};
const eventsOf = (sim: Sim, kind: EventKind) =>
  sim.getView().chronicle.events.filter((e) => e.kind === kind);
const lostIn = (sim: Sim) => {
  const lost = sim.getView().settlements[0]?.lost;
  if (!lost) throw new Error('nobody is lost');
  return lost;
};
/** The first place around the village that is refused for `reason`. */
const refusedFor = (sim: Sim, reason: CommandRejectionReason, far = 200): SurfacePoint => {
  for (let m = 5; m < far; m += 5) {
    for (let a = 0; a < 6.28; a += 0.2) {
      const p = from.at(m * Math.cos(a), m * Math.sin(a));
      if (sim.check({ type: 'SetDownPerson', position: p }) === reason) return p;
    }
  }
  throw new Error(`nowhere ${reason}`);
};
/** The same world with other ground around a place. */
const changed = (at: SurfacePoint, metres: number, how: Partial<SimWorld>): SimWorld => {
  const isThere = (x: number, y: number, z: number) => metresBetween({ x, y, z }, at) < metres;
  const own = (name: 'standingWaterAt' | 'elevationM') =>
    ((x: number, y: number, z: number) =>
      (isThere(x, y, z) && how[name] ? how : world)[name]?.(x, y, z)) as never;
  return {
    ...world,
    // They would remember the ground as it was.
    rememberGround: undefined as never,
    dryElevationM: undefined as never,
    standingWaterAt: own('standingWaterAt'),
    elevationM: own('elevationM'),
  };
};

describe('the hand (M5-58)', () => {
  it.each([
    ['a grown one', true],
    ['a child', false],
  ])('lifts %s and sets them down elsewhere: one event, and no harm', (_, isGrown) => {
    const sim = start();
    const who = someone(sim, isGrown);
    const before = sim.getView();
    const at = where(sim, who);
    lift(sim, who);
    expect(sim.getView().held).toEqual({ kind: 'person', person: who });
    // They hang there: nothing grows, nobody hears of it yet.
    const needs = sim.getView().whereabouts.find((w) => w.id === who)?.needs;
    runFor(sim, 3 * TICKS_PER_HOUR);
    const hanging = sim.getView().whereabouts.find((w) => w.id === who);
    expect(hanging).toMatchObject({ needs, thought: null, indoors: false });
    expect(metresBetween(where(sim, who), at)).toBeLessThan(2);
    expect(eventsOf(sim, EventKind.Carried)).toEqual([]);

    const to = from.at(34, -28);
    setDown(sim, to);
    const view = sim.getView();
    expect(view.held).toBeNull();
    expect(refusals(sim)).toEqual([]);
    expect(metresBetween(where(sim, who), to)).toBeLessThan(10);
    const [event, ...others] = eventsOf(sim, EventKind.Carried);
    expect(others).toEqual([]);
    expect(event).toMatchObject({ by: Author.God, who: [who] });
    expect(view.people.persons).toHaveLength(before.people.persons.length);
    expect(view.faith.amount).toBeGreaterThanOrEqual(before.faith.amount);
    // They go on with their day.
    runFor(sim, 2 * TICKS_PER_HOUR);
    expect(metresBetween(where(sim, who), to)).toBeGreaterThan(3);
  });

  it('is seen by those around, who make of it what they are; the same twice counts as one story', () => {
    const sim = start();
    const who = someone(sim);
    lift(sim, who);
    setDown(sim, from.at(20, 20));
    runFor(sim, 20);
    const id = eventsOf(sim, EventKind.Carried)[0]?.id;
    const readings = sim
      .getView()
      .people.persons.flatMap((p) => p.beliefs.filter((b) => b.event === id))
      .map((b) => b.reading);
    expect(readings.length).toBeGreaterThan(3);
    expect(readings.some((r) => r === Reading.Wonder || r === Reading.Wrath)).toBe(true);
    lift(sim, who);
    setDown(sim, from.at(-20, 20));
    expect(eventsOf(sim, EventKind.Carried)).toHaveLength(1);
  });

  it('puts them back as if nothing had been: on cancel, and where they were let go at once', () => {
    const sim = start();
    const who = someone(sim);
    const at = where(sim, who);
    for (const to of [null, at]) {
      lift(sim, who);
      setDown(sim, to);
      expect(sim.getView().held).toBeNull();
    }
    expect(refusals(sim)).toEqual([]);
    expect(eventsOf(sim, EventKind.Carried)).toEqual([]);
    expect(metresBetween(where(sim, who), at)).toBeLessThan(5);
    // Nothing is held: letting go of nobody is no mistake.
    setDown(sim, null);
    expect(refusals(sim)).toEqual([]);
  });

  it('holds one at a time, and nobody who is not there or in the hut', () => {
    const sim = start();
    const who = someone(sim);
    const other = sim.getView().believer as EntityId;
    lift(sim, who);
    lift(sim, other);
    expect(sim.getView().held).toEqual({ kind: 'person', person: who });
    setDown(sim, null);
    lift(sim, 99999 as EntityId);
    // At night they are in their huts.
    runFor(sim, TICKS_PER_DAY / 2);
    const { whereabouts, tick } = sim.getView();
    const inside = whereabouts.find((w) => w.indoors && w.walk.startTick < tick - 400);
    expect(inside).toBeDefined();
    lift(sim, inside?.id as EntityId);
    expect(refusals(sim)).toEqual(['occupied', 'gone', 'gone']);
    expect(sim.getView().held).toBeNull();
  });

  it('does not set down in water, on steep ground, in the fog or too far away', () => {
    const wet = from.at(60, 60);
    const steep = from.at(-70, 60);
    const cases: [CommandRejectionReason, SimWorld, (sim: Sim) => SurfacePoint][] = [
      ['lake', changed(wet, 12, { standingWaterAt: () => 'lake' }), () => wet],
      ['steep', changed(steep, 15, { elevationM: (x) => 100 + ((x * 4e7) % 50) }), () => steep],
      ['fog', world, () => from.at(900, 0)],
      ['invalid', world, () => ({ x: 0, y: 0, z: 0 })],
    ];
    for (const [reason, on, place] of cases) {
      const sim = start(on);
      const who = someone(sim);
      const at = where(sim, who);
      lift(sim, who);
      const to = place(sim);
      expect(sim.check({ type: 'SetDownPerson', position: to }), reason).toBe(reason);
      setDown(sim, to);
      expect(refusals(sim)).toEqual([reason]);
      expect(sim.getView().held).toBeNull();
      expect(metresBetween(where(sim, who), at)).toBeLessThan(5);
      expect(eventsOf(sim, EventKind.Carried)).toEqual([]);
    }
    expect(PATH.maxM).toBeGreaterThan(900);
  });

  it('does not set down on a hut: beside it, if there is room', () => {
    const sim = start();
    lift(sim, someone(sim));
    const hut = sim.getView().layouts[0]?.huts[0];
    if (!hut) throw new Error('no hut');
    const { held } = sim.getView();
    if (held?.kind !== 'person') throw new Error('nobody held');
    const who = held.person;
    expect(sim.check({ type: 'SetDownPerson', position: hut.at })).toBeNull();
    setDown(sim, hut.at);
    expect(metresBetween(where(sim, who), hut.at)).toBeGreaterThan(hut.radiusM);
  });

  it('does not set down where nobody finds home from: an islet', () => {
    const middle = from.at(100, 0);
    const isAt = (x: number, y: number, z: number) => metresBetween({ x, y, z }, middle);
    const moat = changed(middle, 40, {
      elevationM: () => 100,
      standingWaterAt: (x, y, z) => (isAt(x, y, z) > 20 ? 'lake' : 'none'),
    });
    const sim = start(moat);
    lift(sim, someone(sim));
    expect(sim.check({ type: 'SetDownPerson', position: middle })).toBe('cutOff');
    expect(refusedFor(sim, 'lake')).toBeDefined();
  });

  it('works while the world stands still, and at four times the speed', () => {
    for (const speed of [0, 4] as const) {
      const sim = start();
      sim.enqueue({ type: 'SetTimeSpeed', speed });
      const who = someone(sim);
      lift(sim, who);
      expect(sim.getView().held).toEqual({ kind: 'person', person: who });
      runFor(sim, 50);
      setDown(sim, from.at(25, -25));
      expect(sim.getView().held).toBeNull();
      expect(eventsOf(sim, EventKind.Carried)).toHaveLength(1);
      expect(metresBetween(where(sim, who), from.at(25, -25))).toBeLessThan(10);
    }
  });

  it('a save while somebody is held has them where they were, and they go on from there', () => {
    const sim = start();
    const who = someone(sim);
    const at = where(sim, who);
    lift(sim, who);
    runFor(sim, 100);
    const camera = { lat: 0, lon: 0, distance: 1.02, heading: 0 };
    const reading = readSave(structuredClone(captureSave({ view: sim.getView(), camera })));
    if (reading.kind !== 'ok') throw new Error('unreadable');
    const again = createSim(savedSimOptions(reading.save));
    again.setWorld(world);
    expect(again.getView().held).toBeNull();
    expect(metresBetween(where(again, who), at)).toBeLessThan(2);
    expect(eventsOf(again, EventKind.Carried)).toEqual([]);
    runFor(again, 2 * TICKS_PER_HOUR);
    expect(metresBetween(where(again, who), at)).toBeGreaterThan(2);
    // As if the player had cancelled.
    setDown(sim, null);
    expect(eventsOf(sim, EventKind.Carried)).toEqual([]);
  });

  it('is the same every time', () => {
    const [a, b] = [0, 1].map(() => {
      const sim = start();
      const who = someone(sim);
      lift(sim, who);
      runFor(sim, 40);
      setDown(sim, from.at(40, 10));
      runFor(sim, 3000);
      return sim.getView();
    });
    expect(a?.people).toEqual(b?.people);
    expect(a?.whereabouts).toEqual(b?.whereabouts);
    expect(a?.chronicle).toEqual(b?.chronicle);
  });
});

describe('someone lost (M5-58)', () => {
  it('is what they pray for, near one place in the wild and safe there', () => {
    const sim = start();
    expect(plan.plea).toBe(Plea.Lost);
    const { person, at } = lostIn(sim);
    const needs = sim.getView().whereabouts.find((w) => w.id === person)?.needs;
    for (let i = 0; i < 12; i++) {
      runFor(sim, TICKS_PER_HOUR);
      const w = sim.getView().whereabouts.find((x) => x.id === person);
      expect(w?.doing.act).toBe(Act.Astray);
      expect(w?.needs).toEqual(needs);
      expect(metresBetween(where(sim, person), at)).toBeLessThan(15);
    }
  });

  it('is answered by carrying them home', () => {
    const sim = start();
    const { person } = lostIn(sim);
    const [prayer] = sim.getView().prayers;
    lift(sim, person);
    setDown(sim, from.at(15, 0));
    const [event] = eventsOf(sim, EventKind.BroughtHome);
    expect(event).toMatchObject({ by: Author.God, cause: prayer?.event });
    expect(event?.who).toEqual([sim.getView().settlements[0]?.id, person]);
    // One thing happened, not two.
    expect(eventsOf(sim, EventKind.Carried)).toEqual([]);
    expect(sim.getView().prayers).toEqual([]);
    expect(sim.getView().settlements[0]?.lost).toBeNull();
    runFor(sim, TICKS_PER_HOUR);
    const believer = sim.getView().people.persons.find((p) => p.id === sim.getView().believer);
    expect(believer?.beliefs.find((b) => b.event === event?.id)?.reading).toBe(Reading.Mercy);
    expect(sim.getView().whereabouts.find((w) => w.id === person)?.doing.act).not.toBe(Act.Astray);
  });

  it('goes on where they are set down on the way, and they can be lifted again', () => {
    const sim = start();
    const { person, at } = lostIn(sim);
    const half = {
      x: (at.x + home.x) / 2,
      y: (at.y + home.y) / 2,
      z: (at.z + home.z) / 2,
    };
    expect(metresBetween(at, home) / 2).toBeGreaterThan(HAND.homeM);
    lift(sim, person);
    setDown(sim, half);
    expect(refusals(sim)).toEqual([]);
    expect(metresBetween(lostIn(sim).at, half)).toBeLessThan(10);
    expect(sim.getView().prayers).toHaveLength(1);
    expect(eventsOf(sim, EventKind.Carried)).toHaveLength(1);
    runFor(sim, TICKS_PER_HOUR);
    expect(metresBetween(where(sim, person), half)).toBeLessThan(15);
    lift(sim, person);
    setDown(sim, home);
    expect(eventsOf(sim, EventKind.BroughtHome)).toHaveLength(1);
  });

  it('is the doing of the hand near home, and never becomes that of nature just short of it', () => {
    for (const m of [44, 47, 50, 53, 56, 60]) {
      const sim = start();
      const { person, at, until } = lostIn(sim);
      // On the way from home to where they are.
      const far = metresBetween(home, at);
      const k = m / far;
      const spot = normalize({
        x: home.x + (at.x - home.x) * k,
        y: home.y + (at.y - home.y) * k,
        z: home.z + (at.z - home.z) * k,
      });
      expect(metresBetween(home, spot)).toBeCloseTo(m, 0);
      lift(sim, person);
      setDown(sim, spot);
      expect(refusals(sim)).toEqual([]);
      const isHome = m < HAND.homeM;
      expect(eventsOf(sim, EventKind.BroughtHome)).toHaveLength(isHome ? 1 : 0);
      if (!isHome) {
        const end = Math.min(until - 1, sim.getView().tick + 5 * TICKS_PER_HOUR);
        while (sim.getView().tick < end) sim.tick();
        expect(sim.getView().settlements[0]?.lost).not.toBeNull();
      }
      expect(eventsOf(sim, EventKind.FoundHome)).toEqual([]);
    }
    // Whoever looks around there never comes near enough to be home, wherever they are set down.
    const [, most] = PLACES.astray;
    expect(HAND.homeM - most).toBeGreaterThan(HAND.foundM);
  });

  it('ends by itself: the prayer goes unanswered, they find home, and nobody says it was the god', () => {
    const sim = start();
    const { person, until } = lostIn(sim);
    while (sim.getView().tick < until) sim.tick();
    expect(sim.getView().settlements[0]?.lost).not.toBeNull();
    runFor(sim, 4 * TICKS_PER_HOUR);
    expect(sim.getView().settlements[0]?.lost).toBeNull();
    const [found] = eventsOf(sim, EventKind.FoundHome);
    expect(found).toMatchObject({ by: Author.People });
    expect(found?.who[1]).toBe(person);
    expect(metresBetween(where(sim, person), home)).toBeLessThan(HAND.homeM + 20);
    expect(eventsOf(sim, EventKind.PrayerUnanswered)).toHaveLength(1);
    expect(eventsOf(sim, EventKind.BroughtHome)).toEqual([]);
  });

  it('is saved, and refused where it makes no sense', () => {
    const sim = start();
    runFor(sim, 100);
    const camera = { lat: 0, lon: 0, distance: 1.02, heading: 0 };
    const save = captureSave({ view: sim.getView(), camera });
    const [village] = save.settlements;
    const withLost = (lost: unknown) =>
      readSave(structuredClone({ ...save, settlements: [{ ...village, lost }] }));
    const good = withLost(village?.lost);
    if (good.kind !== 'ok') throw new Error('unreadable');
    expect(good.save.settlements[0]?.lost).toEqual(village?.lost);
    for (const bad of [
      undefined,
      7,
      { ...village?.lost, person: 99999 },
      { ...village?.lost, at: null },
      { ...village?.lost, since: 1e9 },
      { ...village?.lost, until: 0 },
    ]) {
      expect(withLost(bad).kind).toBe('unreadable');
    }
  });
});
