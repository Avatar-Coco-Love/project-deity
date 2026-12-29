/** Herds that rest, sleep and keep clear of villages (M5-68). */
import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import { localPlane } from '../../../src/shared/localPlane';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import type { Vec3 } from '../../../src/shared/math';
import type { Tick } from '../../../src/shared/types';
import { createSim } from '../../../src/sim';
import { TICKS_PER_DAY, solarElevation, sunDirection } from '../../../src/sim/clock';
import {
  type Herd,
  HerdState,
  SPECIES,
  type SpeciesInfo,
  VILLAGE_CLEAR_M,
  type WildlifeModel,
  type WildlifeSystem,
  createInProcessWildlife,
  createKeepOut,
  createWildlifeModel,
  herdSnapshotOf,
  isAsleep,
  populationsOf,
  travelMps,
  SLEEP_SHARE,
} from '../../../src/sim/wildlife';
import { TEST_PARAMS, modelOf, planetInputs, syntheticInputs } from './helpers';

const STEPS_PER_DAY = TICKS_PER_DAY / TEST_PARAMS.stepTicks;
const synthetic = syntheticInputs();
const deity = planetInputs('deity');

const speciesOf = (h: Herd): SpeciesInfo => SPECIES[h.species] as SpeciesInfo;
const isLand = (h: Herd): boolean => speciesOf(h).medium === 'land';
const metres = (a: Vec3, b: Vec3): number =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) * PLANET_RADIUS_M;
const placeOf = ({ x, y, z }: Vec3): Vec3 => ({ x, y, z });
const state = (m: WildlifeModel) => ({ populations: populationsOf(m), herds: herdSnapshotOf(m) });

describe('rest and sleep', () => {
  it('land animals stand still for stretches; flocks and shoals keep moving', () => {
    const m = modelOf(deity);
    const awake = { all: 0, resting: 0 };
    const before = new Map<number, { at: Vec3; state: HerdState }>();
    const stretches: number[] = [];
    const open = new Map<number, number>();
    for (let k = 0; k < 3 * STEPS_PER_DAY; k++) {
      m.advance();
      for (const h of m.herds()) {
        if (!isLand(h)) {
          expect(h.state).toBe(HerdState.Moving);
          continue;
        }
        const old = before.get(h.id);
        if (old && h.state !== HerdState.Moving) expect(metres(old.at, h)).toBe(0);
        if (h.state !== HerdState.Sleeping) awake.all++;
        if (h.state === HerdState.Resting) {
          awake.resting++;
          open.set(h.id, (open.get(h.id) ?? 0) + 1);
        } else if (open.has(h.id)) {
          stretches.push(open.get(h.id) as number);
          open.delete(h.id);
        }
        before.set(h.id, { at: placeOf(h), state: h.state });
      }
    }
    const share = awake.resting / awake.all;
    expect(share).toBeGreaterThan(0.2);
    expect(share).toBeLessThan(0.6);
    // Minutes at a time, not a twitch.
    expect(stretches.length).toBeGreaterThan(100);
    expect(stretches.reduce((a, b) => a + b, 0) / stretches.length).toBeGreaterThan(5);
  });

  it('day animals sleep in the middle of the night, hunters at noon', () => {
    const m = modelOf(deity);
    let nights = 0;
    let noons = 0;
    for (let k = 0; k < 2 * STEPS_PER_DAY; k++) {
      // A group founded at the end of the step has done nothing yet.
      const known = new Set(m.herds().map((h) => h.id));
      m.advance();
      const sun = sunDirection(m.tick);
      for (const h of m.herds().filter((x) => isLand(x) && known.has(x.id))) {
        const up = solarElevation(m.tick, h.x, h.y, h.z);
        const reach = Math.hypot(sun.x, sun.z) * Math.hypot(h.x, h.z);
        const hour = (sun.x * h.x + sun.z * h.z) / reach;
        const byNight = speciesOf(h).sleeps === 'night';
        if (hour < -0.77 && up < 0) {
          expect(h.state === HerdState.Sleeping).toBe(byNight);
          nights++;
        } else if (hour > 0.77 && up > 0) {
          expect(h.state === HerdState.Sleeping).toBe(!byNight);
          noons++;
        }
      }
    }
    expect(Math.min(nights, noons)).toBeGreaterThan(300);
  });

  it('nobody sleeps through the polar night, nor under the midnight sun', () => {
    const share = (lat: number, tick: Tick): number => {
      let asleep = 0;
      for (let k = 0; k < STEPS_PER_DAY; k++) {
        const sun = sunDirection(tick + k * TEST_PARAMS.stepTicks);
        if (isAsleep('night', 0.5, sun, latLonToVec3(lat, 1))) asleep++;
      }
      return asleep / STEPS_PER_DAY;
    };
    const summer = 2 * TICKS_PER_DAY;
    const winter = 6 * TICKS_PER_DAY;
    expect(share(1.4, winter)).toBeGreaterThan(0.2);
    expect(share(1.4, winter)).toBeLessThan(0.35);
    expect(share(1.4, summer)).toBe(0);
    expect(share(0.6, summer)).toBeGreaterThan(0.2);
  });

  it('they sleep as much as `meanTravelMps` allows for', () => {
    const m = modelOf(deity);
    let asleep = 0;
    let all = 0;
    for (let k = 0; k < 8 * STEPS_PER_DAY; k++) {
      m.advance();
      for (const h of m.herds().filter(isLand)) {
        all++;
        if (h.state === HerdState.Sleeping) asleep++;
      }
    }
    expect(Math.abs(asleep / all - SLEEP_SHARE)).toBeLessThan(0.02);
  });
});

describe('herds and villages', () => {
  /** Villages right where herds are, on two planets. */
  const settled = (planet: typeof deity): { m: WildlifeModel; homes: Vec3[]; inside: Herd[] } => {
    const m = modelOf(planet);
    for (let k = 0; k < 40; k++) m.advance();
    const homes: Vec3[] = [];
    for (const h of m.herds().filter(isLand)) {
      if (homes.length < 12 && homes.every((o) => metres(o, h) > 400)) homes.push(placeOf(h));
    }
    m.setVillages({ step: m.step + 1, homes });
    const inside = m
      .herds()
      .filter((h) => isLand(h) && homes.some((o) => metres(o, h) < VILLAGE_CLEAR_M));
    return { m, homes, inside };
  };

  it.each([
    ['deity', deity],
    ['a made-up planet', synthetic],
  ])('a herd that is inside walks out, and none comes in for days: %s', (_, planet) => {
    const { m, homes, inside } = settled(planet);
    expect(inside.length).toBeGreaterThanOrEqual(5);
    const last = new Map(m.herds().map((h) => [h.id, placeOf(h)]));
    const out = new Set<number>();
    // The slowest walks 6 m a step, and the way may lead round a lake: 60 steps are plenty.
    for (let k = 0; k < 5 * STEPS_PER_DAY; k++) {
      m.advance();
      for (const h of m.herds().filter(isLand)) {
        const old = last.get(h.id);
        if (old) {
          expect(metres(old, h)).toBeLessThanOrEqual(travelMps(speciesOf(h)) * 10 * 1.01);
        }
        last.set(h.id, placeOf(h));
        const isIn = homes.some((o) => metres(o, h) < VILLAGE_CLEAR_M);
        if (!isIn) out.add(h.id);
        // Who is out, or came later, stays out.
        else if (out.has(h.id) || !old || k > 60) {
          throw new Error(`${speciesOf(h).key} ${h.id} is in a village at step ${m.step}`);
        }
        if (isIn) continue;
        const [x, y, z] = h.way as unknown as [number, number, number];
        const goesIn = homes.some((o) => metres(o, { x, y, z }) < VILLAGE_CLEAR_M);
        expect(goesIn).toBe(false);
      }
    }
    // They still go about: nobody is stuck at a fence.
    const far = m
      .herds()
      .filter((h) => inside.some((i) => i.id === h.id))
      .map((h) => Math.min(...homes.map((o) => metres(o, h))));
    expect(Math.max(...far)).toBeGreaterThan(2 * VILLAGE_CLEAR_M);
  });

  it('there from the start, no herd begins inside', () => {
    const first = modelOf(deity);
    const homes = first
      .herds()
      .filter(isLand)
      .filter((_, i) => i % 6 === 0)
      .map(placeOf);
    const m = createWildlifeModel({
      ...{ seed: 'deity', planet: deity, startStep: first.step, params: TEST_PARAMS },
      villages: [{ step: 0, homes }],
    });
    const near = m.herds().filter(isLand);
    expect(near.length).toBeGreaterThan(10);
    for (const h of near) {
      for (const o of homes) expect(metres(o, h)).toBeGreaterThanOrEqual(VILLAGE_CLEAR_M);
    }
  });

  it('the state depends on the step of a change, not on when it was told', () => {
    const homes = [placeOf(modelOf(deity).herds().find(isLand) as Herd)];
    const at = (told: number, step: number): WildlifeModel => {
      const m = modelOf(deity);
      const start = m.step;
      for (let k = 0; k < 400; k++) {
        if (k === told) m.setVillages({ step: start + step, homes });
        m.advance();
      }
      return m;
    };
    const early = state(at(0, 101));
    expect(state(at(100, 101))).toEqual(early);
    expect(state(at(0, 150)).herds).not.toEqual(early.herds);
  });

  it('a gone village is walked over again', () => {
    const { m, homes } = settled(deity);
    for (let k = 0; k < 100; k++) m.advance();
    m.setVillages({ step: 0, homes: [] });
    let visits = 0;
    for (let k = 0; k < 6 * STEPS_PER_DAY; k++) {
      m.advance();
      for (const h of m.herds().filter(isLand)) {
        if (homes.some((o) => metres(o, h) < VILLAGE_CLEAR_M)) visits++;
      }
    }
    expect(visits).toBeGreaterThan(0);
  });
});

describe('the way out', () => {
  const home = latLonToVec3(0.3, 1);
  const plane = localPlane(home);
  const spot = (at: Vec3): [number, number] => {
    const out: [number, number] = [0, 0];
    plane.locate(at, out);
    return out;
  };
  /** Metres walked until out, or null; every place on the way is checked. */
  const leave = (
    canStand: (east: number, north: number) => boolean,
    from: [number, number],
    step = 22,
  ): number | null => {
    const keep = createKeepOut((x, y, z) => canStand(...spot({ x, y, z })));
    keep.setHomes([home]);
    const walker = { ...plane.at(...from) };
    for (let k = 0; k < 100; k++) {
      if (keep.at(walker.x, walker.y, walker.z) < 0) return k * step;
      const before = placeOf(walker);
      if (!keep.leave(0, walker, step)) return null;
      expect(canStand(...spot(walker))).toBe(true);
      expect(metres(before, walker)).toBeLessThanOrEqual(step * 1.001);
    }
    throw new Error('it never gets out');
  };

  it('is short over open ground, from the very middle too, at any pace', () => {
    for (const from of [
      [0, 0],
      [30, -40],
      [-100, 60],
    ] as [number, number][]) {
      expect(leave(() => true, from)).toBeLessThan(200);
      expect(leave(() => true, from, 4)).toBeLessThan(200);
    }
  });

  it('leads from the tip of a headland through the village, and round it where there is room', () => {
    // Sea on three sides: land is a strip to the west.
    expect(leave((e, n) => e < 90 && Math.abs(n) < 25, [80, 0])).toBeLessThan(300);
    let nearest = Infinity;
    const wide = (e: number, n: number): boolean => e < 90 && Math.abs(n) < 95;
    const keep = createKeepOut((x, y, z) => wide(...spot({ x, y, z })));
    keep.setHomes([home]);
    const walker = { ...plane.at(80, 0) };
    while (keep.at(walker.x, walker.y, walker.z) >= 0) {
      expect(keep.leave(0, walker, 10)).toBe(true);
      nearest = Math.min(nearest, Math.hypot(...spot(walker)));
    }
    expect(nearest).toBeGreaterThan(40);
  });

  it('does not exist on an island that is all village', () => {
    expect(leave((e, n) => Math.hypot(e, n) < 90, [40, 0])).toBeNull();
  });
});

describe('the sim tells the wildlife where people live', () => {
  it('once per change, with the tick', () => {
    const told: [Tick, number][] = [];
    const inner = createInProcessWildlife(modelOf(synthetic, 'deity', 0));
    const wildlife: WildlifeSystem = {
      ...{ advanceTo: inner.advanceTo, getView: inner.getView, stats: inner.stats },
      dispose: () => undefined,
      setVillages(tick, homes) {
        told.push([tick, homes.length]);
      },
    };
    const sim = createSim({ startTick: 0, wildlife, faithUnits: 1e9 });
    sim.setWorld({
      standingWaterAt: () => 'none',
      slopeAt: () => 0,
      elevationM: () => 100,
      elevationAfterEditM: () => 108,
      setTerrainEdits: () => undefined,
      fertilityAt: () => 0.5,
      freshWaterDistanceM: () => 500,
      temperatureC: () => 18,
    });
    sim.enqueue({ type: 'PlaceEffigy', position: latLonToVec3(0.35, 1) });
    for (let k = 0; k < 1000; k++) sim.tick();
    expect(sim.getView().settlements.filter((s) => s.home)).toHaveLength(1);
    expect(told).toEqual([[expect.any(Number), 1]]);
  });
});
