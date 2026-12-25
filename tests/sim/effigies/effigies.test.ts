import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import type { GameEvent } from '../../../src/shared/events';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import {
  EFFIGY_MAX_SLOPE,
  EFFIGY_MIN_SPACING_M,
  FAITH_UNITS,
  createFogGrid,
  createSim,
  createSimDriver,
  effigyRevealRadius,
  type FogGrid,
  type Sim,
  type SimWorld,
} from '../../../src/sim';

/** Flat land, but for a sea, a lake, a river and a mountain at some longitudes (degrees). */
const lonOf = (x: number, z: number): number => Math.round((Math.atan2(x, z) * 180) / Math.PI);
const world: SimWorld = {
  standingWaterAt: (x, _y, z) => {
    const lon = lonOf(x, z);
    return lon === 5 ? 'ocean' : lon === 6 ? 'lake' : lon === 7 ? 'river' : 'none';
  },
  fertilityAt: () => 0.5,
  freshWaterDistanceM: () => 500,
  slopeAt: (x, _y, z) =>
    lonOf(x, z) === 8 ? EFFIGY_MAX_SLOPE + 0.01 : lonOf(x, z) === -5 ? EFFIGY_MAX_SLOPE : 0,
  elevationM: () => 100,
  elevationAfterEditM: () => 100,
  setTerrainEdits: () => undefined,
};
const at = (lonDeg: number) => latLonToVec3(0, (lonDeg * Math.PI) / 180);
const place = (lonDeg: number) => ({ type: 'PlaceEffigy', position: at(lonDeg) }) as const;

/** Enough faith (M4-03) that only the place decides; the cost is tested in tests/sim/faith. */
const faithUnits = 10_000 * FAITH_UNITS;

function start(ready = true): { sim: Sim; fog: FogGrid; log: GameEvent[] } {
  const fog = createFogGrid();
  const sim = createSim({ startTick: 100, fog, faithUnits });
  if (ready) sim.setWorld(world);
  const log: GameEvent[] = [];
  for (const type of ['EffigyBuilt', 'FogRevealed', 'CommandRejected'] as const) {
    sim.on(type, (e) => log.push(e));
  }
  return { sim, fog, log };
}

describe('raising an effigy', () => {
  it('emits EffigyBuilt, then FogRevealed, and reveals exactly the cells in the radius', () => {
    const { sim, log } = start();
    expect(sim.getView().effigies).toEqual([]);
    // Any length of position.
    const p = at(0);
    sim.enqueue({ type: 'PlaceEffigy', position: { x: 3 * p.x, y: 3 * p.y, z: 3 * p.z } });
    expect(sim.getView().effigies).toEqual([]);
    sim.tick();
    const view = sim.getView();
    const radius = effigyRevealRadius(1);
    expect(view.effigies).toEqual([{ id: 1, position: p, level: 1, tick: 100 }]);
    expect(log).toEqual([
      { type: 'EffigyBuilt', effigyId: 1, position: p, tick: 100 },
      { type: 'FogRevealed', center: p, radius, tick: 100 },
    ]);
    const only = createFogGrid();
    expect(only.reveal(p, radius)).toBeGreaterThan(50);
    expect(view.fog?.cells).toEqual(only.view.cells);
    expect(JSON.parse(JSON.stringify(log))).toEqual(log);
  });

  it('the first may stand in the fog, later ones only on revealed ground; they extend it', () => {
    const { sim, fog, log } = start();
    fog.reveal(at(0), 0.05);
    sim.enqueue(place(100));
    sim.tick();
    expect(sim.getView().effigies).toHaveLength(1);
    expect(sim.check(place(120))).toBe('fog');
    expect(sim.check(place(108))).toBeNull();
    sim.enqueue(place(108));
    sim.tick();
    expect(sim.getView().effigies.map((e) => e.id)).toEqual([1, 2]);
    expect(sim.check(place(115))).toBeNull();
    expect(log.map((e) => e.type)).not.toContain('CommandRejected');
  });

  it('two of one tick are judged one after the other', () => {
    const { sim, log } = start();
    sim.enqueue(place(0));
    sim.enqueue(place(0));
    sim.enqueue(place(60));
    sim.tick();
    expect(log.map((e) => (e.type === 'CommandRejected' ? e.reason : e.type))).toEqual([
      'EffigyBuilt',
      'FogRevealed',
      'occupied',
      'fog',
    ]);
  });

  it('reaches farther with its level', () => {
    expect(effigyRevealRadius(1)).toBe(0.16);
    expect(effigyRevealRadius(2)).toBeGreaterThan(effigyRevealRadius(1));
  });
});

describe('refusals', () => {
  it.each([
    ['ocean', place(5)],
    ['lake', place(6)],
    ['river', place(7)],
    ['steep', place(8)],
    ['fog', place(90)],
    ['fog', { type: 'PlaceEffigy', position: { x: 0, y: 5, z: 0 } }],
    ['occupied', place(((0.99 * EFFIGY_MIN_SPACING_M) / PLANET_RADIUS_M) * (180 / Math.PI))],
    ['invalid', { type: 'PlaceEffigy', position: { x: 0, y: 0, z: 0 } }],
    ['invalid', { type: 'PlaceEffigy', position: { x: NaN, y: 0, z: 1 } }],
    ['invalid', { type: 'PlaceEffigy' }],
  ])('%s: says so and changes nothing', (reason, untyped) => {
    const command = untyped as ReturnType<typeof place>;
    const { sim, log } = start();
    sim.enqueue({ type: 'SetTimeSpeed', speed: 0 });
    sim.enqueue(place(0));
    sim.tick();
    log.length = 0;
    const before = sim.getView();
    expect(sim.check(command)).toBe(reason);
    expect(sim.getView()).toBe(before);
    sim.enqueue(command);
    sim.tick();
    expect(log).toEqual([{ type: 'CommandRejected', command, reason, tick: before.tick }]);
    expect(sim.getView()).toBe(before);
    // The next one gets the next id: a refusal used none.
    sim.enqueue(place(2));
    sim.tick();
    expect(sim.getView().effigies.map((e) => e.id)).toEqual([1, 2]);
  });

  it('the fog comes first: a refusal never tells what lies under it', () => {
    const { sim } = start();
    // The sea at longitude 5 is known only once there is an effigy near it.
    sim.enqueue(place(100));
    sim.tick();
    expect(sim.check(place(5))).toBe('fog');
  });

  it('before the planet exists a command is refused, not kept', () => {
    const { sim, log } = start(false);
    sim.enqueue(place(0));
    sim.tick();
    expect(log).toMatchObject([{ type: 'CommandRejected', reason: 'notReady' }]);
    sim.setWorld(world);
    for (let i = 0; i < 5; i++) sim.tick();
    expect(sim.getView().effigies).toEqual([]);
  });

  it('the steepest allowed ground is allowed; without a fog everything is in reach', () => {
    expect(start().sim.check(place(-5))).toBeNull();
    const sim = createSim({ startTick: 0, faithUnits });
    sim.setWorld(world);
    sim.enqueue(place(0));
    sim.enqueue(place(120));
    sim.tick();
    expect(sim.getView().effigies).toHaveLength(2);
    expect(sim.getView().fog).toBeNull();
  });
});

describe('time', () => {
  it('while paused a placement is answered in the next frame and the clock stands still', () => {
    const { sim, log } = start();
    sim.enqueue({ type: 'SetTimeSpeed', speed: 0 });
    const driver = createSimDriver(sim);
    driver.frame(0.1);
    const { tick } = sim.getView();
    expect(sim.getView().paused).toBe(true);
    sim.enqueue(place(0));
    sim.enqueue(place(5));
    expect(driver.frame(1 / 60)).toBe(0);
    expect(log.map((e) => e.type)).toEqual(['EffigyBuilt', 'FogRevealed', 'CommandRejected']);
    expect(log.every((e) => 'tick' in e && e.tick === tick)).toBe(true);
    for (let i = 0; i < 50; i++) driver.frame(1 / 60);
    expect(sim.getView().tick).toBe(tick);
    expect(log).toHaveLength(3);
  });

  it('is deterministic for the same commands, also with a pause of any length in between', () => {
    const run = (pausedFrames: number): unknown => {
      const { sim, log } = start();
      sim.enqueue(place(0));
      for (let i = 0; i < 20; i++) sim.tick();
      sim.enqueue({ type: 'SetTimeSpeed', speed: 0 });
      sim.enqueue(place(4));
      for (let i = 0; i < pausedFrames; i++) sim.tick();
      sim.enqueue(place(5));
      sim.enqueue({ type: 'SetTimeSpeed', speed: 10 });
      for (let i = 0; i < 20; i++) sim.tick();
      const { fog, ...view } = sim.getView();
      return JSON.parse(JSON.stringify({ view, log, cells: Array.from(fog?.cells ?? []) }));
    };
    const a = run(1);
    expect(run(1)).toEqual(a);
    expect(run(40)).toEqual(a);
  });
});
