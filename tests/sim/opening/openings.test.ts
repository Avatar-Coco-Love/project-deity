import { describe, expect, it } from 'vitest';
import { EventKind, Reading } from '../../../src/shared/chronicle';
import type { MiracleKind } from '../../../src/shared/commands';
import type { SurfacePoint } from '../../../src/shared/types';
import {
  Act,
  DEFAULT_START_TICK,
  EFFIGY_MAX_SLOPE,
  FAITH_UNITS,
  OPENINGS,
  type OpeningPlan,
  Plea,
  START_NEEDS,
  STRAW_LEVEL,
  type Sim,
  TICKS_PER_DAY,
  TICKS_PER_HOUR,
  captureSave,
  createFogGrid,
  createSim,
  effigyRevealRadius,
  groundRefusal,
  isAdult,
  isCutOff,
  needsInOrder,
  planOpening,
  readSave,
  savedSimOptions,
  waterWay,
} from '../../../src/sim';
import { closeKin } from '../../../src/sim/people';
import { createWalkGround } from '../../../src/sim/movement/ground';
import { findPath, pathRequest } from '../../../src/sim/movement/path';
import { createRng } from '../../../src/shared/rng';
import { normalize } from '../../../src/shared/math';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import type { World } from '../../../src/world/worldQuery';
import { begun, planOf, worldOf } from '../../support/openingWorld';

const between = (a: SurfacePoint, b: SurfacePoint, share: number): SurfacePoint =>
  normalize({
    x: a.x + (b.x - a.x) * share,
    y: a.y + (b.y - a.y) * share,
    z: a.z + (b.z - a.z) * share,
  });
const metres = (a: SurfacePoint, b: SurfacePoint): number =>
  PLANET_RADIUS_M * Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** What a player who reads the prayer does; null: nothing in reach that can be paid. */
function help(sim: Sim, { place }: OpeningPlan): MiracleKind | null {
  const { dab, home } = place;
  const miracle = !dab ? 'rain' : dab.metres < 0 ? 'lowerLand' : 'raiseLand';
  const command = { type: 'CastMiracle', miracle, target: dab?.center ?? home } as const;
  if (sim.check(command) !== null) return null;
  sim.enqueue(command);
  sim.tick();
  return miracle;
}

function checkOpening(world: World, seed: number): OpeningPlan {
  const plan = planOf(world, seed);
  const { effigy, place, group, believer: planned, plea } = plan;
  const at = effigy.position;
  // The effigy stands on ground that can bear one, outside the village and in reach of its people.
  expect(groundRefusal(world, at)).toBeNull();
  expect(world.slopeAt(at.x, at.y, at.z)).toBeLessThanOrEqual(EFFIGY_MAX_SLOPE);
  const away = metres(at, place.home);
  expect(away).toBeGreaterThan(75);
  expect(away).toBeLessThan(155);
  // One can walk to where they stand to pray, some 19 m before it, without climbing.
  const stand = between(at, place.home, 19 / away);
  const request = pathRequest('test', createWalkGround(world, place.home), place.home, stand);
  expect(request && findPath(request)).toBeTruthy();
  expect(away / PLANET_RADIUS_M).toBeLessThan(effigyRevealRadius(STRAW_LEVEL));

  const sim = begun(world, seed, plan);
  const view = sim.getView();
  const { people, settlements, feelings, tick } = view;
  expect(view.effigies).toMatchObject([{ level: STRAW_LEVEL, position: at }]);
  expect(view).toMatchObject({ rank: 'whisper', canRaiseEffigies: false });
  expect(settlements).toHaveLength(1);
  expect(settlements[0]).toMatchObject({ controlled: false, won: null });
  const { persons } = people;
  expect(persons).toHaveLength(group.people.persons.length);
  expect(persons.length).toBeGreaterThanOrEqual(30);
  expect(persons.length).toBeLessThanOrEqual(42);
  expect(settlements[0]?.members).toHaveLength(persons.length);
  // Everyone is somebody and thinks something of the rescue, and nearly nobody has a god.
  expect(planned).toBeGreaterThan(0);
  const one = persons.find((p) => p.id === view.believer);
  if (!one) throw new Error('nobody believes');
  for (const p of persons) {
    expect(p.name).not.toBe('');
    if (isAdult(p, tick)) expect(p.beliefs.length).toBeGreaterThan(0);
    const devotion = feelings.find((f) => f.id === p.id)?.devotion ?? NaN;
    if (p === one) expect(devotion).toBeGreaterThan(60);
    else expect(devotion).toBeLessThan(15);
  }
  // The rescue: mercy to one, chance to the others.
  expect(isAdult(one, tick)).toBe(true);
  const find = (id: number) => persons.find((p) => p.id === id);
  const isKin = persons.some((p) => p !== one && closeKin(one.id, p.id, find));
  expect(isKin || one.spouse !== null).toBe(true);
  const rescue = view.chronicle.events.find((e) => e.id === one.beliefs[0]?.event);
  expect(rescue).toMatchObject({ kind: EventKind.SavedLife });
  expect(rescue?.who).toContain(one.id);
  for (const { beliefs, id } of persons) {
    for (const b of beliefs) {
      expect(b.reading).toBe(id === one.id ? Reading.Mercy : Reading.Chance);
    }
  }
  // They pray at the effigy for what a power in hand gives, and it does.
  expect(view.prayers).toMatchObject([{ person: one.id, need: plea }]);
  const doing = view.whereabouts.find((w) => w.id === one.id)?.doing;
  expect(doing?.act).toBe(Act.Visit);
  const [before] = settlements;
  expect(help(sim, plan)).not.toBeNull();
  const answer = sim.getView().chronicle.events.at(-1);
  expect(answer?.cause).toBe(view.prayers[0]?.event);
  expect(sim.getView().prayers).toEqual([]);
  if (plea === Plea.Way) {
    // A dab takes effect at once, on the ground they really walk on.
    expect(before?.cutOff).not.toBeNull();
    for (let i = 0; i < 2; i++) sim.tick();
    expect(sim.getView().settlements[0]?.cutOff).toBeNull();
    const way = waterWay(createWalkGround(world, place.home), world);
    expect(way && isCutOff(way)).toBe(false);
  } else {
    expect(before?.sky.dry).not.toBeNull();
    // The shower is the same everywhere: to see it fall three hours long at some is enough.
    if (seed % 10 !== 1) return plan;
    for (let i = 0; i < 3 * TICKS_PER_HOUR; i++) sim.tick();
    const [after] = sim.getView().settlements;
    expect(after?.sky.wetness).toBeGreaterThan((before?.sky.wetness ?? 1) + 0.1);
  }
  return plan;
}

describe('the lone believer (M5-40)', () => {
  it('is what a new world begins with', () => {
    expect(OPENINGS[0]?.id).toBe('loneBeliever');
    expect(START_NEEDS.length).toBeGreaterThanOrEqual(2);
  });

  // Small planets: the ground at the village has all its detail, only the lie of the land is coarse.
  const TEN = Array.from({ length: 10 }, (_, i) => 10 * i + 1);
  it.each(TEN)(
    'seeds %i and the nine after it: all there, and a need that can be eased',
    (from) => {
      for (let seed = from; seed < from + 10; seed++) checkOpening(worldOf(seed, 16), seed);
    },
  );

  it('every need comes first for some seed, and is there on a planet as large as the game’s', () => {
    const first = new Set(
      Array.from(
        { length: 40 },
        (_, s) => needsInOrder(createRng(s).fork('opening').fork('need'))[0],
      ),
    );
    expect(first.size).toBe(START_NEEDS.length);
    const [way, dry] = [8, 2].map((seed) => checkOpening(worldOf(seed, 128), seed).plea);
    expect([dry, way].sort()).toEqual(START_NEEDS.map((n) => n.plea).sort());
  });

  it('is the same for the same seed, and so is what follows', () => {
    const [a, b] = [worldOf(3, 24), worldOf(3, 24)];
    expect(planOf(a, 3)).toEqual(planOf(b, 3));
    expect(planOf(a, 4)).not.toEqual(planOf(a, 3));
    const [one, two] = [begun(a, 3), begun(b, 3)];
    for (let i = 0; i < 6000; i++) {
      one.tick();
      two.tick();
    }
    expect(one.getView().people).toEqual(two.getView().people);
    expect(one.getView().chronicle).toEqual(two.getView().chronicle);
  });

  it('goes on from a save as if it had never been closed', () => {
    const world = worldOf(3, 24);
    const sim = begun(world, 3);
    for (let i = 0; i < 2000; i++) sim.tick();
    const file = structuredClone(captureSave({ view: sim.getView(), camera: null }));
    const read = readSave(file);
    if (read.kind !== 'ok') throw new Error(read.kind);
    const again = createSim(savedSimOptions(read.save));
    again.setWorld(world);
    expect(again.getView().believer).toBe(sim.getView().believer);
    expect(again.getView().settlements).toEqual(sim.getView().settlements);
    for (let i = 0; i < 3000; i++) {
      sim.tick();
      again.tick();
    }
    const [a, b] = [sim, again].map((s) => ({ ...s.getView(), fog: null }));
    expect(b).toEqual(a);
  });

  it('begins only in an empty world whose planet is there', () => {
    const world = worldOf(1, 24);
    const plan = planOf(world, 1);
    const sim = createSim({ seed: 1, fog: createFogGrid() });
    expect(() => sim.begin(plan)).toThrow('empty world');
    sim.setWorld(world);
    sim.begin(plan);
    expect(() => sim.begin(plan)).toThrow('empty world');
    expect(sim.getView().faith.units).toBe(plan.faith * FAITH_UNITS);
  });

  it('has no plan for a planet without a place', () => {
    const real = worldOf(1, 24);
    const sea: World = { ...real, standingWaterAt: () => 'ocean', waterAt: () => 'ocean' };
    expect(planOpening({ world: sea, seed: 1, tick: DEFAULT_START_TICK })).toBeNull();
  });
});

describe('nobody helps', () => {
  it('the prayer stays unanswered, and the one who believes goes on praying', () => {
    const sim = begun(worldOf(1, 24), 1);
    for (let i = 0; i < 3 * TICKS_PER_DAY; i++) sim.tick();
    const { chronicle, settlements, rank, feelings, believer } = sim.getView();
    const kinds = chronicle.events.map((e) => e.kind);
    expect(kinds).toContain(EventKind.PrayerUnanswered);
    expect(kinds.filter((k) => k === EventKind.Prayed).length).toBeGreaterThan(1);
    expect(settlements).toMatchObject([{ controlled: false }]);
    expect(rank).toBe('whisper');
    expect(feelings.filter((f) => f.id !== believer).every((f) => f.devotion < 60)).toBe(true);
  });

  it('is no dead end: once nobody believes, whoever doubts least visits the effigy', () => {
    const world = worldOf(1, 24);
    const plan = planOf(world, 1);
    const { people, events } = plan.group;
    const persons = people.persons.map((p) => ({
      ...p,
      feelings: { love: p.id === 5 ? 1 : 0, fear: 0, awe: 0 },
      beliefs: [],
    }));
    const lost = { ...plan, group: { events, people: { ...people, persons } } };
    const sim = begun(world, 1, lost);
    expect(sim.getView().feelings.every((f) => f.devotion < 20)).toBe(true);
    const visitors = new Set<number>();
    for (let i = 0; i < 1.5 * TICKS_PER_DAY; i++) {
      sim.tick();
      if (i % 50 > 0) continue;
      for (const { id, doing } of sim.getView().whereabouts) {
        if (doing.act === Act.Visit) visitors.add(id);
      }
    }
    expect(visitors.size).toBeGreaterThan(0);
    expect(visitors.size).toBeLessThan(5);
    // There is somebody to help again.
    expect(sim.getView().chronicle.events.some((e) => e.kind === EventKind.Prayed)).toBe(true);
  });
});
