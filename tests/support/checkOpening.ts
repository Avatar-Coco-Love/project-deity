import { expect } from 'vitest';
import { EventKind, Reading } from '../../src/shared/chronicle';
import type { MiracleKind } from '../../src/shared/commands';
import type { SurfacePoint } from '../../src/shared/types';
import {
  Act,
  EFFIGY_MAX_SLOPE,
  type OpeningPlan,
  Plea,
  STRAW_LEVEL,
  type Sim,
  TICKS_PER_HOUR,
  DEFAULT_START_TICK,
  sunDirection,
  effigyRevealRadius,
  groundRefusal,
  isAdult,
  isCutOff,
  waterWay,
} from '../../src/sim';
import { closeKin } from '../../src/sim/people';
import { createWalkGround } from '../../src/sim/movement/ground';
import { findPath, pathRequest } from '../../src/sim/movement/path';
import { normalize } from '../../src/shared/math';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import type { World } from '../../src/world/worldQuery';
import { begun, planOf } from './openingWorld';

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

/** Everything a world of the lone believer must have (M5-40), up to the first help. */
export function checkOpening(world: World, seed: number): OpeningPlan {
  const plan = planOf(world, seed);
  const { effigy, place, group, believer: planned, plea } = plan;
  const at = effigy.position;
  const tick0 = DEFAULT_START_TICK;
  // The effigy stands on ground that can bear one, outside the village and in reach of its people.
  expect(groundRefusal(world, at)).toBeNull();
  expect(world.slopeAt(at.x, at.y, at.z)).toBeLessThanOrEqual(EFFIGY_MAX_SLOPE);
  // It is day at the first look, and an hour later (sine of the height of the sun).
  for (const t of [tick0, tick0 + TICKS_PER_HOUR]) {
    const s = sunDirection(t);
    expect(at.x * s.x + at.y * s.y + at.z * s.z).toBeGreaterThan(0.2);
  }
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
