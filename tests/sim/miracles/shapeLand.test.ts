import { describe, expect, it } from 'vitest';
import type { ShapeLandKind } from '../../../src/shared/commands';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import type { GameEvent } from '../../../src/shared/events';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import {
  FAITH_UNITS,
  SHAPE_LAND,
  type SimOptions,
  type SimWorld,
  createFogGrid,
  createSim,
  effigyCost,
} from '../../../src/sim';
import {
  type TerrainEdit,
  createTerrainEditField,
  editMetresAt,
} from '../../../src/world/terrainEdits';

const at = (eastM: number, northM = 0) =>
  latLonToVec3(northM / PLANET_RADIUS_M, eastM / PLANET_RADIUS_M);

/** A flat plain 100 m high with sea from 2 km east on, that can move by 48 m. */
function plain(): SimWorld & { edits: () => readonly TerrainEdit[] } {
  const field = createTerrainEditField();
  const height = (x: number, y: number, z: number, extra = 0): number => {
    field.gatherAt(x, y, z);
    return 100 + field.foldGathered(-48, 48, extra);
  };
  return {
    standingWaterAt: (x, _y, z) => (Math.atan2(x, z) * PLANET_RADIUS_M > 2000 ? 'ocean' : 'none'),
    fertilityAt: () => 0.5,
    freshWaterDistanceM: () => 500,
    slopeAt: () => 0,
    elevationM: (x, y, z) => height(x, y, z),
    elevationAfterEditM: (x, y, z, e) => height(x, y, z, editMetresAt(e, x, y, z)),
    setTerrainEdits: (edits) => field.set(edits),
    edits: () => field.edits,
  };
}

const shape = (miracle: ShapeLandKind, eastM: number, northM = 0) =>
  ({ type: 'CastMiracle', miracle, target: at(eastM, northM) }) as const;

/** A sim whose first effigy stands at the origin. */
function start(options: SimOptions = {}) {
  const world = plain();
  const sim = createSim({
    startTick: 0,
    fog: createFogGrid(),
    faithUnits: 1000 * FAITH_UNITS,
    ...options,
  });
  sim.setWorld(world);
  const events: GameEvent[] = [];
  for (const type of ['TerrainEdited', 'CommandRejected'] as const) {
    sim.on(type, (e) => events.push(e));
  }
  sim.enqueue({ type: 'PlaceEffigy', position: at(0) });
  sim.tick();
  return { sim, world, events };
}

describe('raising and lowering land', () => {
  it('edits the world, tells about it and takes its price', () => {
    const { sim, world, events } = start();
    const before = sim.getView();
    expect(before.terrainEdits).toEqual([]);
    sim.enqueue(shape('raiseLand', 200));
    sim.enqueue(shape('lowerLand', 400));
    sim.tick();
    const { x, y, z } = at(200);
    expect(world.elevationM(x, y, z)).toBeCloseTo(108, 6);
    const view = sim.getView();
    expect(view.terrainEdits.map((e) => e.metres)).toEqual([8, -8]);
    expect(view.terrainEdits).toBe(world.edits());
    expect(before.terrainEdits).toEqual([]);
    expect(before.faith.amount - view.faith.amount).toBeCloseTo(2 * SHAPE_LAND.cost, 0);
    expect(events).toMatchObject([
      { type: 'TerrainEdited', metres: 8, tick: 1 },
      { type: 'TerrainEdited', metres: -8, tick: 1 },
    ]);
    const [first] = events;
    if (first?.type !== 'TerrainEdited') throw new Error('expected TerrainEdited');
    expect(first.center.x).toBeCloseTo(at(200).x, 12);
    expect(first.radius * PLANET_RADIUS_M).toBeCloseTo(SHAPE_LAND.radiusM, 9);
    // The view keeps its list while nothing changes, so readers compare by identity.
    sim.tick();
    expect(sim.getView().terrainEdits).toBe(view.terrainEdits);
  });

  it('works while paused', () => {
    const { sim } = start();
    sim.enqueue({ type: 'SetTimeSpeed', speed: 0 });
    sim.enqueue(shape('raiseLand', 200));
    sim.tick();
    expect(sim.getView().terrainEdits).toHaveLength(1);
  });

  it('dabs close together share one edit; one the other way is an edit of its own', () => {
    const { sim, world } = start();
    for (const east of [200, 210, 220, 300]) sim.enqueue(shape('raiseLand', east));
    sim.tick();
    expect(sim.getView().terrainEdits.map((e) => e.metres)).toEqual([24, 8]);
    sim.enqueue(shape('lowerLand', 300));
    sim.tick();
    expect(sim.getView().terrainEdits.map((e) => e.metres)).toEqual([24, 8, -8]);
    const { x, y, z } = at(300);
    expect(world.elevationM(x, y, z)).toBeCloseTo(100, 3);
  });

  it('changing direction over and over on one spot does not pile up edits', () => {
    const { sim, world } = start();
    for (let i = 0; i < 100; i++) {
      sim.enqueue(shape(i % 2 ? 'lowerLand' : 'raiseLand', 200 + (i % 5)));
      sim.tick();
      expect(sim.getView().terrainEdits.length).toBeLessThanOrEqual(2);
    }
    const { x, y, z } = at(200);
    expect(world.elevationM(x, y, z)).toBeCloseTo(100, 6);
  });

  it.each([
    ['fog', 1900, {}],
    ['occupied', 85, {}],
    ['ocean', 2100, { fog: null }],
    ['faith', 200, { faithUnits: effigyCost(0) * FAITH_UNITS }],
  ] as const)('refuses for %s and changes nothing', (reason, east, options) => {
    const { sim, events } = start(options as SimOptions);
    const faith = sim.getView().faith.amount;
    const command = shape('raiseLand', east);
    expect(sim.check(command)).toBe(reason);
    sim.enqueue(command);
    sim.tick();
    expect(events).toEqual([expect.objectContaining({ type: 'CommandRejected', command, reason })]);
    expect(sim.getView().terrainEdits).toEqual([]);
    expect(sim.getView().faith.amount).toBeGreaterThanOrEqual(faith);
  });

  it('tells nothing from under the fog, and names faith last', () => {
    const { sim } = start({ faithUnits: effigyCost(0) * FAITH_UNITS });
    expect(sim.check(shape('raiseLand', 2100))).toBe('fog'); // the sea, unseen
    expect(sim.check(shape('raiseLand', 85))).toBe('occupied');
  });

  it('needs the world, a direction and a first effigy', () => {
    const sim = createSim({ startTick: 0, fog: null });
    expect(sim.check(shape('raiseLand', 200))).toBe('notReady');
    sim.setWorld(plain());
    expect(sim.check(shape('raiseLand', 200))).toBe('noEffigy');
    expect(
      sim.check({ type: 'CastMiracle', miracle: 'raiseLand', target: { x: 0, y: 0, z: 0 } }),
    ).toBe('invalid');
  });

  it('stops where the land moves no more, but the way back is open', () => {
    const { sim } = start();
    for (let i = 0; i < 10; i++) sim.enqueue(shape('raiseLand', 200));
    sim.tick();
    expect(sim.getView().terrainEdits.map((e) => e.metres)).toEqual([48]);
    expect(sim.check(shape('raiseLand', 200))).toBe('limit');
    expect(sim.check(shape('lowerLand', 200))).toBeNull();
  });

  it('never moves the ground under an effigy, whatever dabs merge', () => {
    const { sim, world } = start();
    for (let east = 80; east < 200; east += 3) sim.enqueue(shape('raiseLand', east, 5));
    sim.tick();
    expect(sim.getView().terrainEdits.length).toBeGreaterThan(1);
    const { x, y, z } = at(0);
    expect(world.elevationM(x, y, z)).toBe(100);
    // The same rule the other way: an effigy may stand on shaped land.
    sim.enqueue({ type: 'PlaceEffigy', position: at(200) });
    sim.tick();
    expect(sim.getView().effigies).toHaveLength(2);
    expect(sim.check(shape('raiseLand', 200))).toBe('occupied');
  });

  it.each(['raiseLand', 'lowerLand'] as const)(
    '%s beside an edit that a later effigy stands close to stays where it was asked',
    (kind) => {
      const { sim } = start({ faithUnits: 1000 * FAITH_UNITS });
      sim.enqueue(shape('raiseLand', 600));
      sim.enqueue({ type: 'PlaceEffigy', position: at(520) });
      sim.tick();
      expect(sim.getView().effigies).toHaveLength(2);
      expect(sim.check(shape(kind, 600))).toBe('occupied');
      // 100 m from the effigy, 20 m from the edit.
      sim.enqueue(shape(kind, 620));
      sim.tick();
      const [, added] = sim.getView().terrainEdits;
      expect(added?.center.x).toBeCloseTo(at(620).x, 12);
      expect(added?.center.z).toBeCloseTo(at(620).z, 12);
    },
  );

  it('holds only so many edits, but can still change those it has', () => {
    const many: TerrainEdit[] = Array.from({ length: SHAPE_LAND.maxEdits }, (_, i) => ({
      center: at(200 + 0.5 * i, 4000),
      radius: SHAPE_LAND.radiusM / PLANET_RADIUS_M,
      metres: 8,
    }));
    many[0] = { ...(many[0] as TerrainEdit), center: at(200) };
    const { sim } = start({ terrainEdits: many });
    expect(sim.check(shape('raiseLand', 300))).toBe('full');
    expect(sim.check(shape('raiseLand', 200))).toBeNull();
    expect(sim.check(shape('lowerLand', 200))).toBe('full');
  });

  it('the same commands give the same list, also continued from a saved one', () => {
    const strokes = Array.from({ length: 60 }, (_, i) =>
      shape(i % 3 ? 'raiseLand' : 'lowerLand', 150 + 70 * Math.sin(i), 70 * Math.cos(i * 1.3)),
    );
    const run = (from: number, to: number, options: SimOptions = {}) => {
      const { sim, world } = start(options);
      for (const s of strokes.slice(from, to)) {
        sim.enqueue(s);
        sim.tick();
      }
      expect(world.edits()).toBe(sim.getView().terrainEdits);
      return sim.getView().terrainEdits;
    };
    const whole = run(0, 60);
    expect(whole.length).toBeGreaterThan(3);
    expect(run(0, 60)).toEqual(whole);
    const saved = JSON.parse(JSON.stringify(run(0, 30))) as TerrainEdit[];
    expect(run(30, 60, { terrainEdits: saved })).toEqual(whole);
  });
});
