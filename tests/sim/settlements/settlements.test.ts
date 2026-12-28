import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import type { GameEvent } from '../../../src/shared/events';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import {
  ACTS,
  ADULT_AGE,
  type ActInfo,
  FAITH_UNITS,
  NEEDS,
  Need,
  type NeedInfo,
  RESOURCES,
  Resource,
  type ResourceInfo,
  SETTLEMENT_PARAMS,
  SHAPE_LAND,
  SITE_PARAMS,
  STOCK_UNITS_PER_KG,
  type Sim,
  type SimOptions,
  type SimWorld,
  type SiteSearch,
  TICKS_PER_DAY,
  TICKS_PER_YEAR,
  broughtStocks,
  createFogGrid,
  createSim,
  createSimDriver,
  effigyFaithPerHour,
  effigyRevealRadius,
  findSite,
  findStartSite,
  flowOf,
  generateGroup,
  isHomeDry,
  isSite,
  moveGroup,
  readPeople,
} from '../../../src/sim';
import { createPlanetView } from '../../../src/world/planet';
import { createPlanetTerrain, planetDetailFor } from '../../../src/world/planetTerrain';
import { createTerrain } from '../../../src/world/terrain';
import { createWorld } from '../../../src/world/worldQuery';
import { sharedPlanet } from '../../support/sharedPlanet';

const at = (eastM: number, northM = 0) =>
  latLonToVec3(northM / PLANET_RADIUS_M, eastM / PLANET_RADIUS_M);
const eastOf = (x: number, z: number): number => Math.atan2(x, z) * PLANET_RADIUS_M;
const northOf = (y: number): number => Math.asin(y) * PLANET_RADIUS_M;
const metres = (a: { x: number; y: number; z: number }, b: typeof a): number =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) * PLANET_RADIUS_M;

/** Flat, equally good land everywhere. */
const plain = (over: Partial<SimWorld> = {}): SimWorld => ({
  standingWaterAt: () => 'none',
  slopeAt: () => 0,
  elevationM: () => 100,
  elevationAfterEditM: () => 108,
  setTerrainEdits: () => undefined,
  fertilityAt: () => 0.5,
  freshWaterDistanceM: () => 500,
  ...over,
});
/** Land only in a disc around the origin. */
const island = (radiusM: number): SimWorld =>
  plain({
    standingWaterAt: (x, y, z) => (metres({ x, y, z }, at(0)) < radiusM ? 'none' : 'ocean'),
  });
const place = (eastM: number, northM = 0) =>
  ({ type: 'PlaceEffigy', position: at(eastM, northM) }) as const;
const run = (sim: Sim, ticks: number): void => {
  for (let i = 0; i < ticks; i++) sim.tick();
};

function start(world = plain(), options: SimOptions = {}) {
  const sim = createSim({
    seed: 3,
    startTick: 0,
    fog: createFogGrid(),
    faithUnits: 10_000 * FAITH_UNITS,
    ...options,
  });
  sim.setWorld(world);
  const log: GameEvent[] = [];
  for (const type of ['PeopleSettled', 'CommandRejected'] as const)
    sim.on(type, (e) => log.push(e));
  return { sim, log };
}

/** With the first group already there. */
function settled(world = plain()) {
  const { sim, log } = start(world);
  sim.enqueue(place(0));
  run(sim, 120);
  const [settlement] = sim.getView().settlements;
  if (!settlement?.home) throw new Error('nobody came');
  return { sim, log, settlement, home: settlement.home };
}

describe('the first group', () => {
  it('comes to the first effigy, everyone with a record, and stays the only one', () => {
    const { sim, log } = start();
    run(sim, 500);
    expect(sim.getView()).toMatchObject({ settlements: [], settling: null });
    expect(sim.getView().people.persons).toEqual([]);
    sim.enqueue(place(0));
    sim.tick();
    expect(sim.getView()).toMatchObject({ settlements: [], settling: 'coming' });
    run(sim, 98);
    expect(sim.getView().settlements).toEqual([]);
    sim.tick();
    const { settlements, people, chronicle, settling, tick } = sim.getView();
    expect(tick).toBe(500 + SETTLEMENT_PARAMS.arrivalTicks);
    expect(settling).toBeNull();
    const [s] = settlements;
    expect(s).toMatchObject({ id: 1, stage: 0, founded: tick, controlled: true });
    expect(s?.members).toEqual(people.persons.map((p) => p.id));
    expect(s?.members.length).toBeGreaterThanOrEqual(30);
    expect(() => readPeople(people, tick, chronicle)).not.toThrow();
    expect(log).toEqual([
      {
        type: 'PeopleSettled',
        settlementId: 1,
        position: s?.home,
        count: s?.members.length,
        newcomers: true,
        tick,
      },
    ]);
    expect(JSON.parse(JSON.stringify(log))).toEqual(log);
    // Effigies stay the source of faith.
    expect(sim.getView().faith.perHour).toBe(effigyFaithPerHour(1));
    sim.enqueue(place(600));
    run(sim, 1000);
    expect(sim.getView().settlements).toHaveLength(1);
    expect(sim.getView().people).toBe(people);
  });

  it('is the same at every speed, prepared or not', () => {
    const end = 2000;
    const views = ([1, 2, 4, 10, 100] as const).map((speed) => {
      const { sim } = start();
      if (speed === 10) sim.prepareArrival();
      sim.enqueue(place(0));
      sim.enqueue({ type: 'SetTimeSpeed', speed });
      sim.tick();
      if (speed === 100) sim.prepareArrival();
      const driver = createSimDriver(sim);
      while (sim.getView().tick < end - 200) driver.frame(speed === 100 ? 0.1 : 1 / 30);
      while (sim.getView().tick < end) sim.tick();
      expect(sim.getView().tick).toBe(end);
      return { ...sim.getView(), timeSpeed: 1 };
    });
    for (const view of views.slice(1)) expect(view).toEqual(views[0]);
  });

  it('does not come while the world is paused, nor before there is a planet', () => {
    const { sim } = start();
    sim.enqueue(place(0));
    sim.enqueue({ type: 'SetTimeSpeed', speed: 0 });
    run(sim, 1000);
    expect(sim.getView()).toMatchObject({ settlements: [], settling: 'coming' });
    const effigies = sim.getView().effigies;
    const early = createSim({ startTick: 5000, effigies });
    run(early, 500);
    expect(early.getView().settlements).toEqual([]);
    early.setWorld(plain());
    run(early, 50);
    expect(early.getView().settlements).toHaveLength(1);
  });

  it('waits where there is no place, and comes once another effigy shows one', () => {
    // A strip too narrow, and wide land from 1,100 m east on, still in the fog.
    const world = plain({
      standingWaterAt: (x, _y, z) => {
        const e = eastOf(x, z);
        return Math.abs(e) < 40 || e > 1100 || Math.abs(e - 950) < 40 ? 'none' : 'ocean';
      },
    });
    const { sim, log } = start(world);
    sim.enqueue(place(0));
    run(sim, 300);
    expect(sim.getView()).toMatchObject({ settling: 'noSite', settlements: [] });
    sim.enqueue(place(950));
    run(sim, 200);
    const home = sim.getView().settlements[0]?.home;
    expect(home && eastOf(home.x, home.z)).toBeGreaterThan(1145);
    expect(log.filter((e) => e.type === 'PeopleSettled')).toHaveLength(1);
  });

  it('gives up on a tiny island without looking again until something changes', () => {
    let asked = 0;
    const small = island(80);
    const { sim } = start({
      ...small,
      freshWaterDistanceM: () => {
        asked++;
        return 500;
      },
    });
    sim.enqueue(place(0));
    run(sim, 100);
    expect(sim.getView().settling).toBe('noSite');
    const before = asked;
    expect(before).toBeGreaterThan(100);
    run(sim, 1000);
    expect(asked).toBe(before);
    sim.enqueue({ type: 'CastMiracle', miracle: 'raiseLand', target: at(0, 40) });
    run(sim, 50);
    expect(asked).toBe(before);
  });

  it('looks again when the fog lifts or the land changes', () => {
    const effigies = [{ id: 1 as never, position: at(0), level: 1, tick: 0 }];
    const fog = createFogGrid();
    const { sim } = start(plain(), { fog, effigies });
    run(sim, 300);
    expect(sim.getView().settling).toBe('noSite');
    fog.reveal(at(0), 0.16);
    run(sim, 50);
    expect(sim.getView().settlements).toHaveLength(1);

    let shaped = false;
    const { sim: steep } = start(
      plain({
        slopeAt: () => (shaped ? 0 : 0.35),
        setTerrainEdits: (edits) => void (shaped = edits.length > 0),
      }),
    );
    steep.enqueue(place(0));
    run(steep, 300);
    expect(steep.getView().settling).toBe('noSite');
    steep.enqueue({ type: 'CastMiracle', miracle: 'lowerLand', target: at(300) });
    run(steep, 50);
    expect(steep.getView().settlements).toHaveLength(1);
  });

  it('lives near another effigy if there is no room at the first', () => {
    const world = plain({
      standingWaterAt: (x, _y, z) => (eastOf(x, z) < 2000 && eastOf(x, z) > 60 ? 'ocean' : 'none'),
      slopeAt: (x, _y, z) => (eastOf(x, z) < 1000 ? 0.35 : 0),
    });
    const effigies = [0, 100, 2500].map((e, i) => ({
      id: (i + 1) as never,
      position: at(i === 1 ? 0 : e, i === 1 ? 200 : 0),
      level: 1,
      tick: 0,
    }));
    const { sim } = start(world, { fog: null, effigies });
    run(sim, 300);
    const home = sim.getView().settlements[0]?.home;
    expect(home && metres(home, at(2500))).toBeLessThan(1000);
  });
});

describe('a site', () => {
  const search = (world: SimWorld, over: Partial<SiteSearch> = {}): SiteSearch => ({
    world,
    isRevealed: () => true,
    effigies: [at(0)],
    homes: [],
    ...over,
  });

  it('is revealed, clear of effigies and of other homes', () => {
    const { effigyClearM, spacingM, radiusM } = SITE_PARAMS;
    expect(isSite(search(plain()), at(effigyClearM + 1))).toBe(true);
    expect(isSite(search(plain()), at(effigyClearM - 1))).toBe(false);
    const homes = [at(1000)];
    expect(isSite(search(plain(), { homes }), at(1000 - spacingM + 1))).toBe(false);
    expect(isSite(search(plain(), { homes }), at(1000 - spacingM - 1))).toBe(true);
    // The whole ground, not only the middle.
    const isRevealed = (x: number, _y: number, z: number) => eastOf(x, z) < 500;
    expect(isSite(search(plain(), { isRevealed }), at(500 - radiusM - 1))).toBe(true);
    expect(isSite(search(plain(), { isRevealed }), at(500 - radiusM + 1))).toBe(false);
  });

  it('is dry with a margin, down to a stream 5 m wide', () => {
    const { radiusM, dryMarginM } = SITE_PARAMS;
    const stream = plain({
      standingWaterAt: (x, _y, z) => (Math.abs(eastOf(x, z) - 300) < 2.5 ? 'river' : 'none'),
    });
    const least = radiusM + dryMarginM + 2.5;
    for (const off of [0, 10, 30, least - 2.5]) {
      expect(isSite(search(stream), at(300 + off)), `${off}`).toBe(false);
    }
    expect(isSite(search(stream), at(300 + least + 1))).toBe(true);
    // The margin is asked for once, not kept.
    expect(isHomeDry(stream, at(300 + least - 5))).toBe(true);
    expect(isHomeDry(stream, at(300 + radiusM - 5))).toBe(false);
  });

  it('is gentle and has no step in it', () => {
    const steep = plain({ slopeAt: () => SITE_PARAMS.maxSlope + 0.01 });
    expect(isSite(search(steep), at(300))).toBe(false);
    expect(isSite(search(plain({ slopeAt: () => NaN })), at(300))).toBe(false);
    const cliff = plain({ elevationM: (x, _y, z) => (eastOf(x, z) > 330 ? 115 : 100) });
    expect(isSite(search(cliff), at(300))).toBe(false);
    expect(isSite(search(cliff), at(270))).toBe(true);
  });

  it('prefers fertile land by fresh water, near', () => {
    const north = (y: number) => northOf(y) > 100;
    const fertile = plain({ fertilityAt: (_x, y) => (north(y) ? 1 : 0.1) });
    expect(northOf(findSite(search(fertile), at(0))?.y ?? 0)).toBeGreaterThan(100);
    const wet = plain({ freshWaterDistanceM: (_x, y) => (north(y) ? 50 : 2000) });
    expect(northOf(findSite(search(wet), at(0))?.y ?? 0)).toBeGreaterThan(100);
    // Farther land must be better by a quarter, distance counted: 14% is not enough, 42% is.
    const better = (fertility: number) => {
      const fertilityAt = (x: number, y: number, z: number) =>
        metres({ x, y, z }, at(0)) > 150 ? fertility : 0.5;
      const site = findSite(search(plain({ fertilityAt })), at(0));
      return site ? Math.round(metres(site, at(0))) : null;
    };
    expect([better(0.7), better(0.9)]).toEqual([120, 180]);
    const p = findSite(search(plain()), at(0));
    expect(p && metres(p, at(0))).toBeCloseTo(SITE_PARAMS.bands[0][0], 0);
    expect(findSite(search(plain()), at(0))).toEqual(p);
    expect(findSite(search(island(100)), at(0))).toBeNull();
  });

  it('is found around effigies on real planets', () => {
    for (const seed of ['deity', 7]) {
      const view = createPlanetView(sharedPlanet(seed, 48));
      const base = createTerrain(seed);
      const detail = planetDetailFor(view.grid, view.data.fields as never, base, seed);
      if (!detail) throw new Error('no detail');
      const world = createWorld(view, { terrain: createPlanetTerrain(base, detail) });
      const position = findStartSite(world);
      if (!position) throw new Error('no start');
      const { sim } = start(world);
      sim.enqueue({ type: 'PlaceEffigy', position });
      run(sim, 150);
      const home = sim.getView().settlements[0]?.home;
      if (!home) throw new Error('nobody came');
      const distance = metres(home, position);
      expect(distance).toBeGreaterThan(SITE_PARAMS.effigyClearM);
      expect(distance).toBeLessThan(effigyRevealRadius(1) * PLANET_RADIUS_M);
      expect(world.slopeAt(home.x, home.y, home.z)).toBeLessThanOrEqual(SITE_PARAMS.maxSlope);
      expect(isHomeDry(world, home)).toBe(true);
    }
  }, 30_000);
});

describe('the ground of a settlement', () => {
  it('under water sends the people to the nearest good place, however near the old one', () => {
    const { sim, settlement, home } = settled();
    sim.setWorld(
      plain({ standingWaterAt: (x, y, z) => (metres({ x, y, z }, home) < 20 ? 'lake' : 'none') }),
    );
    const [moved] = sim.recheckSettlements();
    expect(moved?.home && metres(moved.home, home)).toBeCloseTo(SITE_PARAMS.bands[0][0], 0);
    expect(moved?.members).toEqual(settlement.members);
  });

  it('takes no effigy and is not shaped', () => {
    const { sim, home } = settled();
    const [e, n] = [eastOf(home.x, home.z), northOf(home.y)];
    const out = Math.hypot(e, n);
    /** `m` metres farther from the effigy than the middle of the settlement. */
    const beyond = (m: number) => at(e * (1 + m / out), n * (1 + m / out));
    const { effigyClearM, radiusM } = SITE_PARAMS;
    const raise = (m: number) =>
      sim.check({ type: 'CastMiracle', miracle: 'raiseLand', target: beyond(m) });
    const effigy = (m: number) => sim.check({ type: 'PlaceEffigy', position: beyond(m) });
    expect(effigy(0)).toBe('occupied');
    expect(effigy(effigyClearM - 1)).toBe('occupied');
    expect(effigy(effigyClearM + 1)).toBeNull();
    expect(raise(0)).toBe('occupied');
    expect(raise(SHAPE_LAND.radiusM + radiusM - 1)).toBe('occupied');
    expect(raise(SHAPE_LAND.radiusM + radiusM + 1)).toBeNull();
  });
});

describe('stocks', () => {
  it('are conserved, whole and never negative, whatever is there', () => {
    for (const info of RESOURCES) {
      for (const hands of [
        { adults: 0, children: 0 },
        { adults: 0, children: 7 },
        { adults: 20, children: 16 },
        { adults: 150, children: 0 },
      ]) {
        for (const from of [0, 1, 7, 12_345, 1e9]) {
          let stock = from;
          for (let i = 0; i < 50; i++) {
            const { need, gathered, used, room } = flowOf(info, stock, hands);
            // Food and water go with the meals.
            const wanted = info.meals ? 0 : need;
            const next = stock + gathered - used;
            expect([need, gathered, used, next].every((x) => Number.isInteger(x) && x >= 0)).toBe(
              true,
            );
            expect(used).toBe(Math.min(wanted, stock + gathered));
            expect(next).toBeLessThanOrEqual(Math.max(stock, room));
            stock = next;
          }
        }
      }
    }
  });

  it('per day are exactly those of the registry', () => {
    const steps = TICKS_PER_DAY / SETTLEMENT_PARAMS.stepTicks;
    for (const info of RESOURCES) {
      const a = flowOf(info, 0, { adults: 1, children: 0 });
      const c = flowOf(info, 0, { adults: 0, children: 1 });
      expect((a.need * steps) / STOCK_UNITS_PER_KG).toBe(info.adult);
      expect((a.gathered * steps) / STOCK_UNITS_PER_KG).toBe(info.gathered);
      expect((c.need * steps) / STOCK_UNITS_PER_KG).toBeCloseTo(info.child, 12);
      // A third of them grown-up is enough to keep everyone.
      expect(0.35 * info.gathered).toBeGreaterThan(0.35 * info.adult + 0.65 * info.child);
    }
  });

  it('fill up within days and keep the group for years without any help', () => {
    const { sim, settlement } = settled();
    expect(settlement.stores.map((s) => s.days)).toEqual(RESOURCES.map((r) => r.broughtDays));
    let before = settlement;
    /** Taken from the stores so far (units). */
    const eaten = [0, 0, 0];
    /** Moments at which somebody has gone without for as long as can be, of all. */
    let [starved, moments] = [0, 0];
    for (let step = 0; step < 6 * 192; step++) {
      run(sim, SETTLEMENT_PARAMS.stepTicks);
      const [now] = sim.getView().settlements;
      if (!now) throw new Error('gone');
      now.stocks.forEach((stock, i) => {
        eaten[i] = (eaten[i] as number) - stock + (before.stocks[i] as number);
        eaten[i] += Math.round(
          ((before.stores[i]?.gatheredPerDay ?? 0) * STOCK_UNITS_PER_KG) / 192,
        );
      });
      sim.getView().whereabouts.forEach((w) => {
        for (const need of [Need.Hunger, Need.Thirst]) {
          moments++;
          if (w.needs[need] === (NEEDS[need] as NeedInfo).full) starved++;
        }
      });
      before = now;
    }
    // By chance somebody goes to bed without supper, and drinks as soon as they wake.
    expect(starved / moments).toBeLessThan(0.001);
    // Meals come to what everybody needs in the time; who has not eaten yet makes the difference.
    before.stores.forEach((store, i) => {
      const daily = store.needPerDay * STOCK_UNITS_PER_KG;
      expect(Math.abs((eaten[i] as number) / daily - 6)).toBeLessThan(1);
      expect(store.days).toBeGreaterThan(0.6 * (RESOURCES[i] as ResourceInfo).roomDays);
    });
    expect(before.stores[Resource.Wood]?.days).toBe(RESOURCES[Resource.Wood]?.roomDays);
    run(sim, 2 * TICKS_PER_YEAR);
    // Children grew up, so they need more and there is room for more.
    expect(sim.getView().settlements[0]?.stores.every((s) => s.days > 1)).toBe(true);
    expect(sim.getView().settlements[0]?.members).toEqual(settlement.members);
  });

  it('move only at steps while nobody eats, so the view stays the same between them', () => {
    const { sim } = settled();
    const busy = (): boolean =>
      sim.getView().whereabouts.some((w) => (ACTS[w.doing.act] as ActInfo).eases.length > 0);
    while (busy() || sim.getView().tick % SETTLEMENT_PARAMS.stepTicks !== 0) sim.tick();
    const { settlements } = sim.getView();
    while ((sim.getView().tick + 1) % SETTLEMENT_PARAMS.stepTicks !== 0) sim.tick();
    expect(sim.getView().settlements).toBe(settlements);
    sim.tick();
    expect(sim.getView().settlements).not.toBe(settlements);
    expect(sim.getView().settlements[0]?.home).toBe(settlements[0]?.home);
  });
});

describe('people moved in time', () => {
  it('are the group that lived later', () => {
    const later = moveGroup(generateGroup({ seed: 3, tick: 0 }), { ticks: 12_345 });
    expect(later).toEqual(generateGroup({ seed: 3, tick: 12_345 }));
    expect(broughtStocks({ adults: 1, children: 0 })[0]).toBe(5 * STOCK_UNITS_PER_KG);
    expect(ADULT_AGE).toBe(16);
  });
});
