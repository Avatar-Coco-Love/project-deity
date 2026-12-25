import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import type { GameEvent } from '../../../src/shared/events';
import {
  FAITH_PARAMS,
  FAITH_UNITS,
  TICKS_PER_DAY,
  TICKS_PER_HOUR,
  createFaithStore,
  createFogGrid,
  createSim,
  createSimDriver,
  effigyCost,
  effigyFaithPerHour,
  ticksUntilAffordable,
  type SimOptions,
  type SimWorld,
} from '../../../src/sim';

/** Flat land, with sea at longitude 5 (degrees). */
const world: SimWorld = {
  standingWaterAt: (x, _y, z) =>
    Math.round((Math.atan2(x, z) * 180) / Math.PI) === 5 ? 'ocean' : 'none',
  fertilityAt: () => 0.5,
  freshWaterDistanceM: () => 500,
  slopeAt: () => 0,
  elevationM: () => 100,
  elevationAfterEditM: () => 100,
  setTerrainEdits: () => undefined,
};
const place = (lonDeg: number) =>
  ({ type: 'PlaceEffigy', position: latLonToVec3(0, (lonDeg * Math.PI) / 180) }) as const;

function start(options: SimOptions = {}) {
  const sim = createSim({ startTick: 0, fog: createFogGrid(), ...options });
  sim.setWorld(world);
  const log: GameEvent[] = [];
  sim.on('EffigyBuilt', (e) => log.push(e));
  sim.on('CommandRejected', (e) => log.push(e));
  const run = (ticks: number): void => {
    for (let i = 0; i < ticks; i++) sim.tick();
  };
  return { sim, log, run, faith: () => sim.getView().faith };
}

describe('faith store', () => {
  it('spends what it can afford, to the last unit, and nothing otherwise', () => {
    const store = createFaithStore(50 * FAITH_UNITS - 1);
    expect(store.canAfford(50)).toBe(false);
    expect(store.spend(50)).toBe(false);
    expect(store.units).toBe(50 * FAITH_UNITS - 1);
    store.accrue(1);
    expect(store.spend(50)).toBe(true);
    expect(store.units).toBe(0);
    expect(store.canAfford(0)).toBe(true);
  });

  it('refuses costs and amounts that would break the exact count', () => {
    const store = createFaithStore();
    for (const cost of [-1, 0.5, NaN, Infinity]) expect(() => store.spend(cost)).toThrow();
    expect(store.units).toBe(FAITH_PARAMS.start * FAITH_UNITS);
    for (const units of [-1, 0.5, NaN]) expect(() => createFaithStore(units)).toThrow();
  });

  it('the first effigy is affordable; costs and income rise with the count', () => {
    expect([0, 1, 2].map(effigyCost)).toEqual([50, 100, 150]);
    expect([0, 1, 2].map(effigyFaithPerHour)).toEqual([0, 15, 30]);
    expect(effigyCost(0)).toBeLessThanOrEqual(FAITH_PARAMS.start);
  });
});

describe('faith in the sim', () => {
  it('starts at the documented amount and stands still without effigies', () => {
    const { faith, run } = start();
    const first = { units: 100 * FAITH_UNITS, amount: 100, perHour: 0, effigyCost: 50 };
    expect(faith()).toEqual(first);
    expect(Object.isFrozen(faith())).toBe(true);
    run(1000);
    expect(faith()).toEqual(first);
  });

  it('an effigy costs faith and yields from the very step it is raised in', () => {
    const { sim, faith, run } = start();
    sim.enqueue(place(0));
    run(1);
    expect(faith()).toEqual({
      units: 50 * FAITH_UNITS + 15,
      amount: 50 + 15 / TICKS_PER_HOUR,
      perHour: 15,
      effigyCost: 100,
    });
    run(TICKS_PER_HOUR - 1);
    expect(faith().amount).toBe(65);
  });

  it('accrues exactly over days, for every effigy', () => {
    const { sim, faith, run } = start({ faithUnits: 150 * FAITH_UNITS });
    sim.enqueue(place(0));
    sim.enqueue(place(3));
    run(3 * TICKS_PER_DAY);
    expect(faith().amount).toBe(3 * 24 * 30);
  });

  it('does not depend on the frame rate or the time speed', () => {
    const at = (speed: 1 | 10 | 100, dt: number): number => {
      const { sim, faith } = start({ timeSpeed: speed });
      const driver = createSimDriver(sim);
      sim.enqueue(place(0));
      while (sim.getView().tick < 4000) driver.frame(dt);
      expect(sim.getView().tick).toBe(4000);
      return faith().units;
    };
    const expected = 50 * FAITH_UNITS + 4000 * 15;
    expect(at(1, 1 / 60)).toBe(expected);
    expect(at(10, 1 / 30)).toBe(expected);
    expect(at(100, 0.1)).toBe(expected);
  });

  it('refuses an effigy that costs too much, takes nothing, and allows it once affordable', () => {
    const { sim, log, faith, run } = start();
    sim.enqueue(place(0));
    // Judged after the first one is paid.
    sim.enqueue(place(3));
    run(1);
    expect(log).toMatchObject([
      { type: 'EffigyBuilt' },
      { type: 'CommandRejected', command: place(3), reason: 'faith', tick: 0 },
    ]);
    expect(faith().units).toBe(50 * FAITH_UNITS + 15);
    expect(sim.getView().effigies).toHaveLength(1);
    // 50 faith more at 15 per hour: 1333.3 ticks, one of which has run.
    run(1332);
    expect(sim.check(place(3))).toBe('faith');
    run(1);
    expect(sim.check(place(3))).toBeNull();
    sim.enqueue(place(3));
    run(1);
    expect(sim.getView().effigies).toHaveLength(2);
    expect(faith()).toMatchObject({ units: 1334 * 15 - 50 * FAITH_UNITS + 30, perHour: 30 });
  });

  it('names what is wrong with the place first, and never what the fog hides', () => {
    const { sim, log, faith, run } = start({ faithUnits: 0 });
    expect(sim.check(place(5))).toBe('ocean');
    expect(sim.check(place(0))).toBe('faith');
    const { sim: later, run: runLater } = start();
    later.enqueue(place(0));
    runLater(1);
    expect(later.check(place(0))).toBe('occupied');
    expect(later.check(place(90))).toBe('fog');
    sim.enqueue(place(5));
    sim.enqueue(place(0));
    run(1);
    expect(log.map((e) => e.type === 'CommandRejected' && e.reason)).toEqual(['ocean', 'faith']);
    expect(faith().units).toBe(0);
  });

  it('while paused an effigy is paid for but nothing accrues', () => {
    const { sim, faith, run } = start({ timeSpeed: 0 });
    sim.enqueue(place(0));
    run(500);
    expect(faith()).toMatchObject({ amount: 50, perHour: 15 });
    sim.enqueue({ type: 'SetTimeSpeed', speed: 1 });
    run(2);
    expect(faith().units).toBe(50 * FAITH_UNITS + 2 * 15);
  });

  it('continues exactly from a saved amount', () => {
    const { sim, faith, run } = start({ faithUnits: 12_345 });
    expect(faith().units).toBe(12_345);
    expect(JSON.parse(JSON.stringify(sim.getView().faith))).toEqual(faith());
    run(10);
    expect(faith().units).toBe(12_345);
  });
});

describe('ticksUntilAffordable (M4-08)', () => {
  it('is the tick at which the store can pay, not one sooner', () => {
    for (const [units, perHour, cost] of [
      [15 * FAITH_UNITS, 15, 100],
      [7, 45, 200],
      [100 * FAITH_UNITS - 1, 30, 100],
    ] as const) {
      const store = createFaithStore(units);
      const ticks = ticksUntilAffordable(units, perHour, cost);
      for (let t = 1; t < ticks; t++) store.accrue(perHour);
      expect(store.canAfford(cost)).toBe(false);
      store.accrue(perHour);
      expect(store.canAfford(cost)).toBe(true);
    }
  });

  it('is 0 when it can be paid now and Infinity without income', () => {
    expect(ticksUntilAffordable(50 * FAITH_UNITS, 0, 50)).toBe(0);
    expect(ticksUntilAffordable(0, 0, 50)).toBe(Infinity);
  });
});
