import { describe, expect, it } from 'vitest';
import { localPlane } from '../../../src/shared/localPlane';
import type { SurfacePoint } from '../../../src/shared/types';
import { WATER_WAY, isCutOff, waterBrought, waterWay } from '../../../src/sim';
import { CLOSED, FLAT, STEEP } from '../../../src/sim/movement/ground';
import { WALK_GROUND } from '../../../src/sim/movement/params';

const { cellM } = WALK_GROUND;
const plane = localPlane({ x: 0, y: 0, z: 1 });
const eastOf = (p: SurfacePoint): number => {
  const out = [0, 0];
  plane.locate(p, out);
  return out[0] as number;
};

/** A river `at` cells to the east, and what the ground is before it. */
const ground = (at: number, cell: (east: number, north: number) => number, water = 'river') => ({
  world: {
    standingWaterAt: (x: number, y: number, z: number) =>
      (eastOf({ x, y, z }) >= at * cellM ? water : 'none') as never,
  },
  ground: { plane, cell: (e: number, n: number) => (e >= at ? CLOSED : cell(e, n)) },
});
const wayOver = (...args: Parameters<typeof ground>) => {
  const g = ground(...args);
  return waterWay(g.ground, g.world);
};

describe('the way to the water (M5-40)', () => {
  it('is as long with full jars as without where the ground is gentle', () => {
    const way = wayOver(8, () => FLAT);
    expect(way?.directM).toBeCloseTo(7 * cellM);
    expect(way?.aroundM).toBe(way?.directM);
    expect(way && isCutOff(way)).toBe(false);
    expect(way && waterBrought(way)).toBe(100);
  });

  it('goes around steep ground; a village is cut off if that is far', () => {
    /** A steep bank along the river with a gap `gap` cells to the north. */
    const bank = (gap: number) => wayOver(8, (e, n) => (e === 6 && n < gap ? STEEP : FLAT));
    const near = bank(2);
    expect(near && isCutOff(near)).toBe(false);
    const far = bank(14);
    expect(far?.directM).toBeCloseTo(7 * cellM);
    expect(far?.aroundM).toBeGreaterThan(14 * cellM);
    expect(far && isCutOff(far)).toBe(true);
    expect(far && waterBrought(far)).toBeLessThan(60);
    // The steep place is on the way that they would go.
    expect(far && eastOf(far.at)).toBeCloseTo(6.5 * cellM, 0);
    // No gap at all: some still climb with what they can carry.
    const none = bank(99);
    expect(none?.aroundM).toBe(Infinity);
    expect(none && waterBrought(none)).toBe(Math.round(100 * WATER_WAY.least));
  });

  it('is told in less time where only whether counts', () => {
    const g = ground(8, (e, n) => (e === 6 && n < 14 ? STEEP : FLAT));
    const quick = waterWay(g.ground, g.world, true);
    expect(quick?.aroundM).toBe(Infinity);
    expect(quick && isCutOff(quick)).toBe(true);
  });

  it('is none to the sea or to water out of reach', () => {
    expect(wayOver(8, () => FLAT, 'ocean')).toBeNull();
    expect(wayOver(40, () => FLAT)).toBeNull();
  });
});
