import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import type { SurfacePoint } from '../../../src/shared/types';
import {
  FAITH_UNITS,
  FLAT,
  PATH,
  STEEP,
  type SaveData,
  type Sim,
  type SimOptions,
  type SimView,
  type SimWorld,
  THINK,
  type Thinker,
  type ThoughtAnswer,
  WALK_GROUND,
  PLACES,
  type Walk,
  type Whereabouts,
  arrivalTick,
  captureSave,
  createFogGrid,
  createSim,
  createMovementSystem,
  createThinker,
  createWalkGround,
  createWalkPose,
  findPath,
  hasPath,
  windowOf,
  findStartSite,
  isIndoors,
  isOpenCell,
  isStepOf,
  metresBetween,
  pathRequest,
  readSave,
  savedSimOptions,
  think,
  walkLengthM,
  walkPose,
} from '../../../src/sim';
import { createPlanetView } from '../../../src/world/planet';
import { createPlanetTerrain, planetDetailFor } from '../../../src/world/planetTerrain';
import { createTerrain } from '../../../src/world/terrain';
import { createTerrainEditField, editMetresAt } from '../../../src/world/terrainEdits';
import { createWorld } from '../../../src/world/worldQuery';
import { fastExpect } from '../../support/fastExpect';
import { sharedPlanet } from '../../support/sharedPlanet';

/** Where the world begins half an hour before people get up. */
const LON = (5 / 12) * Math.PI;
const at = (eastM: number, northM = 0): SurfacePoint =>
  latLonToVec3(northM / PLANET_RADIUS_M, LON + eastM / PLANET_RADIUS_M);
const eastOf = ({ x, z }: SurfacePoint): number => (Math.atan2(x, z) - LON) * PLANET_RADIUS_M;
const northOf = ({ y }: SurfacePoint): number => Math.asin(y) * PLANET_RADIUS_M;

/** Flat land that the god can change; `wet` and `height` by metres east and north. */
function land(
  wet: (east: number, north: number) => boolean = () => false,
  height: (east: number, north: number) => number = () => 0,
): SimWorld {
  const field = createTerrainEditField();
  const elevation = (x: number, y: number, z: number, extra = 0): number => {
    field.gatherAt(x, y, z);
    const p = { x, y, z };
    return 100 + height(eastOf(p), northOf(p)) + field.foldGathered(-48, 48, extra);
  };
  return {
    standingWaterAt: (x, y, z) =>
      wet(eastOf({ x, y, z }), northOf({ x, y, z })) ? 'river' : 'none',
    slopeAt: () => 0,
    elevationM: (x, y, z) => elevation(x, y, z),
    elevationAfterEditM: (x, y, z, e) => elevation(x, y, z, editMetresAt(e, x, y, z)),
    setTerrainEdits: (edits) => field.set(edits),
    fertilityAt: () => 0.5,
    freshWaterDistanceM: () => 500,
  };
}

const pose = createWalkPose();
const whereIs = (walk: Walk, tick: number): SurfacePoint => {
  const { x, y, z } = walkPose(walk, tick, pose);
  return { x, y, z };
};

function start(world = land(), options: SimOptions = {}): Sim {
  const sim = createSim({
    seed: 3,
    startTick: 0,
    fog: createFogGrid(),
    faithUnits: 10_000 * FAITH_UNITS,
    ...options,
  });
  sim.setWorld(world);
  sim.enqueue({ type: 'PlaceEffigy', position: at(0) });
  return sim;
}
const run = (sim: Sim, ticks: number): void => {
  for (let i = 0; i < ticks; i++) sim.tick();
};
const state = (v: SimView) => ({ ...v, fog: { ...v.fog, version: 0 } });
const homeOf = (sim: Sim): SurfacePoint => {
  const home = sim.getView().settlements[0]?.home;
  if (!home) throw new Error('nobody lives there');
  return home;
};
function stored(sim: Sim): SaveData {
  const reading = readSave(structuredClone(captureSave({ view: sim.getView(), camera: null })));
  if (reading.kind !== 'ok') throw new Error(JSON.stringify(reading));
  return reading.save;
}
const hashOf = (v: SimView): string => JSON.stringify(v.whereabouts);

describe('a walk', () => {
  const walk: Walk = { path: [at(0), at(30), at(30, 40)], startTick: 100, speed: 2 };

  it('gives the place at any moment, also between ticks', () => {
    expect(walkLengthM(walk)).toBeCloseTo(70, 2);
    expect(arrivalTick(walk)).toBe(100 + 350);
    expect(walkPose(walk, 50, pose)).toMatchObject({ ...at(0), moving: false, walked: 0 });
    expect(eastOf(whereIs(walk, 175.5))).toBeCloseTo(15.1, 3);
    expect(pose).toMatchObject({ moving: true });
    expect(pose.walked).toBeCloseTo(15.1, 3);
    // Heading east.
    expect(pose.hx * Math.cos(LON) - pose.hz * Math.sin(LON)).toBeCloseTo(1, 4);
    expect(northOf(whereIs(walk, 350))).toBeCloseTo(20, 2);
    expect(pose.hy).toBeCloseTo(1, 4);
    expect(metresBetween(whereIs(walk, 1e6), at(30, 40))).toBeLessThan(1e-6);
    expect(pose.moving).toBe(false);
    // Whoever has arrived still looks the way they came.
    expect(pose.hy).toBeCloseTo(1, 4);
  });

  it('of one point is somebody who stands', () => {
    const stand: Walk = { path: [at(5)], startTick: 7, speed: 1 };
    expect(arrivalTick(stand)).toBe(7);
    expect(walkPose(stand, 99, pose)).toMatchObject({ moving: false, hx: 0, hy: 0, hz: 0 });
  });
});

describe('paths', () => {
  const wayOver = (world: SimWorld, from: SurfacePoint, to: SurfacePoint) => {
    const ground = createWalkGround(world, at(0));
    const request = pathRequest('1@1', ground, from, to);
    return request && findPath(request);
  };
  const pathOver = (...args: Parameters<typeof wayOver>) => wayOver(...args)?.path ?? null;
  /** Every point of the way, half a metre apart. */
  const along = (path: readonly SurfacePoint[]): SurfacePoint[] => {
    const walk = { path, startTick: 0, speed: 5 };
    return Array.from({ length: arrivalTick(walk) + 1 }, (_, t) => whereIs(walk, t));
  };

  it('are straight over open land', () => {
    expect(pathOver(land(), at(-40, 3), at(90, 50))).toEqual([at(-40, 3), at(90, 50)]);
    expect(pathOver(land(), at(1), at(2))).toEqual([at(1), at(2)]);
  });

  it('go around water, also around a river of 5 m, and never touch it', () => {
    // A river from the south up to 60 m north.
    for (const width of [5, 40]) {
      for (let shift = 0; shift < 16; shift += 1.7) {
        const wet = (e: number, n: number): boolean =>
          Math.abs(e - shift - 20) < width / 2 && n < 60;
        const path = pathOver(land(wet), at(-40), at(90)) ?? [];
        expect(path.length).toBeGreaterThan(2);
        for (const p of along(path)) expect(wet(eastOf(p), northOf(p))).toBe(false);
        expect(walkLengthM({ path, startTick: 0, speed: 1 })).toBeLessThan(245);
      }
    }
  });

  it('go around steep ground and rather not up a hill', () => {
    // A ridge 40 m high from the south up to 45 m north, 60 m wide.
    const ridge = (slope: number) => (e: number, n: number) =>
      n > 45 ? 0 : Math.max(0, 30 * slope - slope * Math.abs(e - 20));
    const steep = pathOver(land(undefined, ridge(1.2)), at(-40), at(90)) ?? [];
    expect(Math.max(...along(steep).map(northOf))).toBeGreaterThan(45);
    const gentle = pathOver(land(undefined, ridge(0.1)), at(-40), at(90)) ?? [];
    expect(Math.max(...along(gentle).map(northOf))).toBeLessThan(45);
  });

  it('do not exist to water, across it or to the other end of the world', () => {
    const wet = (e: number): boolean => Math.abs(e - 20) < 3;
    expect(pathOver(land(wet), at(-40), at(20))).toBeNull();
    expect(pathOver(land(wet), at(-40), at(90))).toBeNull();
    expect(pathOver(land(), at(0), at(PATH.maxM + 5))).toBeNull();
  });

  it('lead out of water by the shortest way', () => {
    const path =
      pathOver(
        land((e) => e > 30),
        at(60),
        at(-40),
      ) ?? [];
    expect(path[0]).toEqual(at(60));
    expect(path[path.length - 1]).toEqual(at(-40));
    const [, out] = path;
    expect(eastOf(out as SurfacePoint)).toBeLessThan(30);
    expect(eastOf(out as SurfacePoint)).toBeGreaterThan(0);
  });

  it('never cut the corner of a closed cell', () => {
    // From middle to middle of two cells that touch at a corner, beside a wet one.
    const wet = (e: number, n: number): boolean => e > 16.5 && e < 31.5 && n < 15.5;
    const { plane } = createWalkGround(land(), at(0));
    const [a, b] = [plane.at(8, 8), plane.at(24, 24)];
    expect(pathOver(land(wet), a, b)).toHaveLength(3);
    expect(pathOver(land(), a, b)).toHaveLength(2);
  });

  it('climb out of steep ground if there is no other way, but not into it', () => {
    /** A hill with a flat top of a few cells. */
    const hill = (e: number, n: number): number =>
      40 * Math.min(1, Math.max(0, (60 - Math.hypot(e - 8, n - 8)) / 40));
    const world = land(undefined, hill);
    const ground = createWalkGround(world, at(0));
    expect(ground.at(at(8, 8))).toBe(FLAT);
    expect(ground.at(at(48, 8))).toBe(STEEP);
    const way = wayOver(world, at(8, 8), at(120, 8));
    expect(way).toMatchObject({ by: 'climb' });
    expect(way?.path[way.path.length - 1]).toEqual(at(120, 8));
    expect(wayOver(world, at(120, 8), at(8, 8))).toBeNull();
    // Someone on the slope itself also gets away.
    expect(wayOver(world, at(48, 8), at(120, 8))).toMatchObject({ by: 'climb' });
    // Water is never climbed through.
    const moat = land((e, n) => Math.hypot(e - 8, n - 8) > 85, hill);
    expect(wayOver(moat, at(8, 8), at(140, 8))).toBeNull();
  });

  it('out of water lead to land from which the goal can be reached, not to an islet', () => {
    // A strip of water with a dry spot of one cell in it, next to where they stand.
    const islet = (e: number, n: number): boolean => e > 47.9 && e < 64.1 && n > -0.1 && n < 16.1;
    const wet = (e: number, n: number): boolean => e > 17 && e < 79 && !islet(e, n);
    const world = land(wet);
    const ground = createWalkGround(world, at(0));
    expect(ground.at(at(56, 8))).toBe(FLAT);
    for (const [goal, side] of [
      [at(-40, 8), -1],
      [at(130, 8), 1],
    ] as const) {
      const way = wayOver(world, at(44, 8), goal);
      expect(way).toMatchObject({ by: 'escape' });
      const [, out] = way?.path ?? [];
      expect(Math.sign(eastOf(out as SurfacePoint) - 44)).toBe(side);
      expect(wet(eastOf(out as SurfacePoint), 8)).toBe(false);
      expect(islet(eastOf(out as SurfacePoint), 8)).toBe(false);
    }
    expect(wayOver(world, at(44, 8), at(56, 8))).toBeNull();
  });

  it('are there if and only if `hasPath` says so, for whoever stands on open ground (M5-58)', () => {
    const found = { yes: 0, no: 0 };
    for (const wave of [0.05, 0.085, 0.12]) {
      // Hills, pits and hilltops cut off by steep ground, and winding water.
      const hills = (e: number, n: number) => 14 * Math.sin(e * wave) * Math.sin(n * wave * 0.9);
      const wet = (e: number, n: number) => Math.sin(e * 0.03 + n * 0.017) > 0.96;
      const ground = createWalkGround(land(wet, hills), at(0));
      const [a, b] = [at(8, 8), at(-120, 40)];
      for (const goal of [a, b]) {
        for (let e = -200; e <= 200; e += 40) {
          for (let n = -200; n <= 200; n += 40) {
            const from = at(e + 5, n + 7);
            if (!ground.isOpen(from)) continue;
            // The ground can be looked at bit by bit first.
            const part = windowOf(ground, from, goal);
            if (part) while (!ground.prepareWindow(...part, 50));
            const request = pathRequest('1@1', ground, from, goal);
            const is = request !== null && findPath(request) !== null;
            expect(request !== null && hasPath(request)).toBe(is);
            found[is ? 'yes' : 'no']++;
          }
        }
      }
    }
    expect(found.yes).toBeGreaterThan(20);
    expect(found.no).toBeGreaterThan(20);
  });

  it('are a pure function of a request of plain data', () => {
    const ground = createWalkGround(
      land((e, n) => Math.abs(e - 20) < 9 && n < 60),
      at(0),
    );
    const request = pathRequest('1@1', ground, at(-40), at(90));
    if (!request) throw new Error('no request');
    expect(think(structuredClone(request))).toEqual(think(request));
  });
});

describe('the ground', () => {
  it('is looked at once, forgotten where it changes, and the same whenever it is looked at', () => {
    let asked = 0;
    let wall = Infinity;
    const world = {
      ...land(),
      elevationM: (x: number, y: number, z: number) => (
        asked++,
        eastOf({ x, y, z }) > wall ? 180 : 100
      ),
    };
    const ground = createWalkGround(world, at(0));
    expect(ground.cell(3, 2)).toBe(FLAT);
    const once = asked;
    expect(once).toBe(WALK_GROUND.probes ** 2);
    expect(ground.cell(3, 2)).toBe(FLAT);
    expect(asked).toBe(once);
    while (ground.prepare(WALK_GROUND.readyPerTick));
    expect(ground.cell(-4, 3)).toBe(FLAT);
    wall = 53;
    ground.changed(at(56, 40), 5);
    expect(ground.cell(3, 2)).toBe(STEEP);
    // Too far from the change to be looked at again.
    expect(ground.cell(3, 9)).toBe(FLAT);
    expect(ground.isOpen(at(56, 40))).toBe(false);
    expect(ground.isOpen(at(-56, 40))).toBe(true);
  });

  it('is closed where an effigy stands', () => {
    const ground = createWalkGround(land(), at(0), () => [at(40, 40)]);
    expect(ground.isOpen(at(40, 40))).toBe(false);
    expect(ground.isOpen(at(40 + WALK_GROUND.effigyM - 1, 40))).toBe(false);
    expect(ground.isOpen(at(80, 40))).toBe(true);
  });
});

describe('the people of a settlement', () => {
  it('all have a place of their own, walk and stand, and keep apart', () => {
    const sim = start();
    run(sim, 100);
    const { whereabouts, people } = sim.getView();
    expect(whereabouts.map((w) => w.id)).toEqual(people.persons.map((p) => p.id));
    const home = homeOf(sim);
    const share: number[] = [];
    const seen = new Set<number>();
    for (let i = 0; i < 12_000; i++) {
      sim.tick();
      if (i % 20 !== 0) continue;
      const { whereabouts: now, tick } = sim.getView();
      let walking = 0;
      const stand: SurfacePoint[] = [];
      for (const { id, walk, ...w } of now) {
        if (isIndoors({ id, walk, ...w }, tick)) continue;
        const p = whereIs(walk, tick);
        expect(metresBetween(p, home)).toBeLessThan(PLACES.out[1] + 60);
        if (pose.moving) {
          walking++;
          seen.add(id);
        } else if (tick > walk.startTick) stand.push(p);
      }
      share.push(walking / now.length);
      for (const p of stand) {
        expect(stand.filter((q) => metresBetween(p, q) < PLACES.apartM - 0.1)).toHaveLength(1);
      }
    }
    expect(seen.size).toBe(people.persons.length);
    // Never in step, also when everybody goes to bed.
    expect(Math.max(...share)).toBeLessThan(0.95);
    const mean = share.reduce((a, b) => a + b, 0) / share.length;
    expect(mean).toBeGreaterThan(0.15);
    expect(mean).toBeLessThan(0.5);
  });

  it('never jump: from tick to tick nobody moves more than they can walk', () => {
    const sim = start(land((e, n) => Math.abs(e - n) < 4 && e > 60));
    run(sim, 100);
    sim.enqueue({ type: 'CastMiracle', miracle: 'raiseLand', target: at(300) });
    let last = new Map<number, SurfacePoint>();
    for (let i = 0; i < 4000; i++) {
      sim.tick();
      const { whereabouts, tick } = sim.getView();
      const now = new Map(whereabouts.map((w) => [w.id as number, whereIs(w.walk, tick)]));
      for (const [id, p] of last) {
        expect(metresBetween(p, now.get(id) as SurfacePoint)).toBeLessThan(0.15);
      }
      last = now;
    }
  });

  it('are stepped at their own ticks, and think ahead', () => {
    const sim = start();
    run(sim, 100);
    let before = new Map<number, Whereabouts>();
    let thoughts = 0;
    for (let i = 0; i < 3000; i++) {
      sim.tick();
      const { whereabouts, tick } = sim.getView();
      for (const w of whereabouts) {
        const b = before.get(w.id);
        if (b && b !== w) expect(isStepOf(w.id, tick)).toBe(true);
        if (w.thought && w.thought !== b?.thought) {
          thoughts++;
          expect(w.thought.due - tick).toBeGreaterThanOrEqual(THINK.leadTicks);
        }
        if (b?.thought && !w.thought) expect(tick).toBe(b.thought.due);
      }
      before = new Map(whereabouts.map((w) => [w.id as number, w]));
    }
    expect(thoughts).toBeGreaterThan(50);
  });

  it('do the same at every speed, prepared or not, and saved at any moment', () => {
    const end = 3000;
    const whole = start();
    run(whole, end);
    for (const speed of [10, 100] as const) {
      const sim = start();
      sim.enqueue({ type: 'SetTimeSpeed', speed });
      if (speed === 10) sim.prepareArrival();
      run(sim, 1500);
      sim.prepareArrival();
      run(sim, end - 1500);
      expect(hashOf(sim.getView()), `${speed}`).toBe(hashOf(whole.getView()));
    }
    let midWalk = 0;
    let open = 0;
    const first = start();
    for (const stop of [100, 317, 701, 1203, 1950, 2222]) {
      run(first, stop - first.getView().tick);
      const save = stored(first);
      midWalk += save.whereabouts.filter((w) => arrivalTick(w.walk) > stop).length;
      open += save.whereabouts.filter((w) => w.thought).length;
      const second = createSim(savedSimOptions(save));
      second.setWorld(land());
      expect(state(second.getView()), `${stop}`).toEqual(state(first.getView()));
      run(second, end - stop);
      expect(state(second.getView()), `${stop}`).toEqual(state(whole.getView()));
    }
    expect(midWalk).toBeGreaterThan(10);
    expect(open).toBeGreaterThan(5);
  });

  it('do the same however long thinking takes: the clock waits', () => {
    const whole = start();
    run(whole, 2000);
    /** Answers only at the `patience`th question. */
    const slow = (patience: number): Thinker => {
      const inner = createThinker();
      const left = new Map<string, number>();
      return {
        ...inner,
        ask: (r) => (left.set(r.id, patience), inner.ask(r)),
        answer: (id): ThoughtAnswer | undefined => {
          const n = (left.get(id) ?? 0) - 1;
          left.set(id, n);
          return n > 0 ? undefined : inner.answer(id);
        },
      };
    };
    const sim = start(land(), { thinker: slow(5) });
    let steps = 0;
    let paused = false;
    for (; sim.getView().tick < 2000; steps++) {
      const { tick } = sim.getView();
      sim.tick();
      // Commands still act while it waits.
      if (sim.getView().tick === tick && !paused) {
        paused = true;
        sim.enqueue({ type: 'SetTimeSpeed', speed: 0 });
        sim.tick();
        expect(sim.getView().paused).toBe(true);
        sim.enqueue({ type: 'SetTimeSpeed', speed: 1 });
      }
    }
    expect(steps).toBeGreaterThan(2050);
    expect(hashOf(sim.getView())).toBe(hashOf(whole.getView()));
  });
});

describe('a resumed game', () => {
  it('waits for a late answer also before its world is there', () => {
    const whole = start();
    run(whole, 700);
    const save = stored(whole);
    const due = Math.min(...save.whereabouts.flatMap((w) => w.thought?.due ?? []));
    expect(due).toBeLessThan(Infinity);
    const silent: Thinker = { ask: () => {}, answer: () => undefined, forget: () => {} };
    const sim = createSim({ ...savedSimOptions(save), thinker: silent });
    run(sim, 300);
    expect(sim.getView().tick).toBe(due - 1);
  });
});

describe('when the land changes', () => {
  it('a walk under way goes around ground that became steep', () => {
    let wall: (east: number, north: number) => number = () => 0;
    const world = land(undefined, (e, n) => wall(e, n));
    const sim = start(world);
    run(sim, 100);
    const v = sim.getView();
    const movement = createMovementSystem({
      seed: 3,
      people: () => v.people,
      settlements: () => v.settlements,
      effigies: () => v.effigies,
      take: () => 0,
    });
    movement.setWorld(world, 100);
    let tick = 100;
    let long: Whereabouts | undefined;
    while (!long) {
      movement.advance(++tick);
      long = movement.whereabouts.find((w) => arrivalTick(w.walk) - tick > 450);
    }
    const { id, walk } = long;
    const block = whereIs(walk, tick + 250);
    wall = (e, n) => (Math.hypot(e - eastOf(block), n - northOf(block)) < 9 ? 60 : 0);
    movement.landChanged(block, 9);
    const ground = createWalkGround(world, homeOf(sim));
    expect(ground.isOpen(block)).toBe(false);
    const goal = walk.path[walk.path.length - 1] as SurfacePoint;
    let last = walk;
    while (last === walk) {
      movement.advance(++tick);
      last = movement.whereabouts.find((w) => w.id === id)?.walk ?? last;
    }
    for (; tick < arrivalTick(last); tick++) {
      expect(isOpenCell(ground.at(whereIs(last, tick)))).toBe(true);
    }
    expect(last).not.toBe(walk);
    expect(last.path.length).toBeGreaterThan(2);
    expect(last.path[last.path.length - 1]).toEqual(goal);
  });

  it('the hills of the god are walked around', () => {
    const world = land();
    const sim = start(world);
    run(sim, 100);
    const home = homeOf(sim);
    const { plane } = createWalkGround(world, home);
    const targets = [plane.at(118, 0), plane.at(0, 118), plane.at(-118, 0)];
    for (let i = 0; i < 6; i++) {
      for (const target of targets)
        sim.enqueue({ type: 'CastMiracle', miracle: 'raiseLand', target });
      run(sim, 100);
    }
    const ground = createWalkGround(world, home, () =>
      sim.getView().effigies.map((e) => e.position),
    );
    let closed = 0;
    for (let i = -10; i < 10; i++) {
      for (let j = -10; j < 10; j++) if (!isOpenCell(ground.cell(i, j))) closed++;
    }
    expect(closed).toBeGreaterThan(10);
    run(sim, 300);
    for (let i = 0; i < 4000; i++) {
      sim.tick();
      const { whereabouts, tick } = sim.getView();
      for (const { walk } of whereabouts) {
        // Only who was cut off among them climbs.
        const value = ground.at(whereIs(walk, tick));
        expect(isOpenCell(value) || (walk.by === 'climb' && value === STEEP)).toBe(true);
      }
    }
  });

  it.each(['raiseLand', 'lowerLand'] as const)(
    'nobody is cut off for good by %s under their feet, also over a save',
    (miracle) => {
      const world = land();
      const sim = start(world);
      run(sim, 1500);
      const free = (w: Whereabouts): boolean => {
        const target = whereIs(w.walk, sim.getView().tick);
        return !pose.moving && !sim.check({ type: 'CastMiracle', miracle, target });
      };
      let victim: Whereabouts | undefined;
      while (!(victim = sim.getView().whereabouts.find(free))) run(sim, 20);
      const target = whereIs(victim.walk, sim.getView().tick);
      for (let i = 0; i < 8; i++) sim.enqueue({ type: 'CastMiracle', miracle, target });
      sim.tick();
      expect(sim.getView().terrainEdits[0]?.metres).toBe(miracle === 'raiseLand' ? 48 : -48);
      const ground = createWalkGround(world, homeOf(sim));
      // Cut off: nowhere to go but over steep ground.
      const [e, n] = [ground.plane.at(0, 0), target].map((p) => [eastOf(p), northOf(p)]) as [
        number[],
        number[],
      ];
      expect(Math.hypot(...n.map((v, i) => v - (e[i] as number)))).toBeGreaterThan(20);
      let resumed: Sim | null = null;
      let climbed = 0;
      for (let i = 0; i < 6000; i++) {
        sim.tick();
        resumed?.tick();
        const { whereabouts, tick } = sim.getView();
        for (const { walk } of whereabouts) if (walk.by === 'climb') climbed++;
        if (
          climbed > 0 &&
          !resumed &&
          whereabouts.some((w) => w.walk.by && arrivalTick(w.walk) > tick)
        ) {
          resumed = createSim(savedSimOptions(stored(sim)));
          resumed.setWorld(world);
          // To the letter.
          expect(hashOf(resumed.getView())).toBe(hashOf(sim.getView()));
        }
      }
      expect(climbed).toBeGreaterThan(0);
      expect(resumed && hashOf(resumed.getView())).toBe(hashOf(sim.getView()));
      const { whereabouts, tick } = sim.getView();
      const now = whereabouts.find((w) => w.id === victim.id) as Whereabouts;
      expect(metresBetween(whereIs(now.walk, tick), target)).toBeGreaterThan(30);
    },
  );

  it('people whose ground becomes water leave it for the nearest land; walks end before it', () => {
    let sea = Infinity;
    const world = land((e) => e > sea);
    const sim = start(world);
    run(sim, 1200);
    const save = stored(sim);
    const home = homeOf(sim);
    // The same world on a remade planet: the sea reaches almost to the middle.
    sea = eastOf(home) + 6;
    const later = createSim(savedSimOptions(save));
    later.setWorld(world);
    const wet = (): number => {
      const { whereabouts, tick } = later.getView();
      return whereabouts.filter((w) => eastOf(whereIs(w.walk, tick)) > sea).length;
    };
    expect(wet()).toBeGreaterThan(3);
    for (let i = 0; i < 2500 && wet() > 0; i++) later.tick();
    expect(wet()).toBe(0);
    for (let i = 0; i < 3000; i++) {
      later.tick();
      expect(wet()).toBe(0);
    }
    expect(later.getView().whereabouts).toHaveLength(save.people.persons.length);
  });

  it('nobody is to be seen while the group has no home; then all have places at the new one', () => {
    let sea = Infinity;
    const world = land((e) => e > sea);
    const sim = start(world);
    run(sim, 700);
    const count = sim.getView().whereabouts.length;
    sea = eastOf(homeOf(sim)) + 5;
    sim.setWorld(world);
    expect(sim.recheckSettlements()).toHaveLength(1);
    const { whereabouts } = sim.getView();
    expect(whereabouts).toHaveLength(count);
    const home = homeOf(sim);
    for (const { walk } of whereabouts) {
      expect(metresBetween(whereIs(walk, 700), home)).toBeLessThan(35);
    }
    sea = -Infinity;
    sim.setWorld(world);
    sim.recheckSettlements();
    expect(sim.getView().whereabouts).toEqual([]);
    run(sim, 200);
    expect(stored(sim).whereabouts).toEqual([]);
    sea = Infinity;
    sim.setWorld(world);
    run(sim, 100);
    expect(sim.getView().whereabouts).toHaveLength(count);
  });

  it('an effigy raised on their way is walked around', () => {
    const sim = start();
    run(sim, 1500);
    const { plane } = createWalkGround(land(), homeOf(sim));
    for (const [e, n] of [
      [90, 0],
      [-90, 20],
      [0, 95],
      [10, -80],
    ] as const) {
      sim.enqueue({ type: 'PlaceEffigy', position: plane.at(e, n) });
    }
    run(sim, 200);
    const { effigies } = sim.getView();
    expect(effigies.length).toBeGreaterThan(1);
    for (let i = 0; i < 3000; i++) {
      sim.tick();
      const { whereabouts, tick } = sim.getView();
      for (const { walk } of whereabouts) {
        const p = whereIs(walk, tick);
        for (const e of effigies) {
          expect(metresBetween(p, e.position)).toBeGreaterThan(WALK_GROUND.effigyM - 0.5);
        }
      }
    }
  });
});

describe('on a real planet', () => {
  it('nobody ever stands or walks in water, also right after the land is shaped', () => {
    const view = createPlanetView(sharedPlanet('deity', 48));
    const base = createTerrain('deity');
    const detail = planetDetailFor(view.grid, view.data.fields as never, base, 'deity');
    if (!detail) throw new Error('no detail');
    const world = createWorld(view, { terrain: createPlanetTerrain(base, detail) });
    const site = findStartSite(world);
    if (!site) throw new Error('no site');
    const fog = createFogGrid();
    const sim = createSim({ seed: 'deity', startTick: 0, fog, faithUnits: 1e5 * FAITH_UNITS });
    sim.setWorld(world);
    fog.reveal(site, 0.09);
    sim.enqueue({ type: 'PlaceEffigy', position: site });
    run(sim, 200);
    const home = homeOf(sim);
    const ground = createWalkGround(world, home);
    while (ground.prepare(100));
    let dabs = 0;
    sim.on('TerrainEdited', ({ center, radius }) => {
      dabs++;
      // What is remembered under the edits gives the same ground as looking at everything anew.
      ground.changed(center, radius * PLANET_RADIUS_M);
      const fresh = createWalkGround(
        { standingWaterAt: world.standingWaterAt, elevationM: world.elevationM },
        home,
      );
      for (let i = -14; i < 14; i++) {
        for (let j = -14; j < 14; j++) fastExpect(ground.cell(i, j)).toBe(fresh.cell(i, j));
      }
    });
    for (let i = 0; i < 6000; i++) {
      if (i % 600 === 300) {
        const angle = i / 700;
        const target = ground.plane.at(130 * Math.cos(angle), 130 * Math.sin(angle));
        sim.enqueue({ type: 'CastMiracle', miracle: 'raiseLand', target });
      }
      sim.tick();
      if (i % 7 !== 0) continue;
      const { whereabouts, tick } = sim.getView();
      for (const { walk } of whereabouts) {
        const { x, y, z } = whereIs(walk, tick);
        expect(world.standingWaterAt(x, y, z)).toBe('none');
      }
    }
    expect(dabs).toBeGreaterThan(5);
  });
});
