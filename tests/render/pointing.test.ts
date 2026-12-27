import { describe, expect, it } from 'vitest';
import {
  type PointingOptions,
  createPointing,
  isClearOfGround,
  meansPerson,
  meansSettlement,
} from '../../src/render/pointing';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import type { SurfaceHit } from '../../src/world/surfaceRaycast';
import type { WaterKind } from '../../src/world/waterFlow';

const M = PLANET_RADIUS_M;
/** A hit `east` metres from (0, 0, 1). */
function hitAt(east: number): SurfaceHit {
  const l = Math.hypot(east / M, 1);
  const [x, z] = [east / M / l, 1 / l];
  return { t: 1, x, y: 0, z, dirX: x, dirY: 0, dirZ: z };
}
const eastOf = (hit: SurfaceHit | null): number => ((hit?.dirX ?? NaN) / (hit?.dirZ ?? 1)) * M;

/** Rivers running north at 0 and -100 m, 10 m wide and painted 60 m wide. */
const RIVERS = [0, -100];
const pointing = (options: Partial<PointingOptions> = {}) =>
  createPointing({
    terrain: () => ({
      waterKindAt: (x, _y, z) =>
        RIVERS.some((r) => Math.abs((x / z) * M - r) < 5) ? 'river' : 'none',
      nearestRiver: (x, _y, z, maxM, accept) => {
        const from = (x / z) * M;
        const near = [...RIVERS].sort((a, b) => Math.abs(a - from) - Math.abs(b - from));
        for (const r of near) {
          const { dirX, dirY, dirZ } = hitAt(r);
          const p = { x: dirX, y: dirY, z: dirZ };
          if (Math.abs(r - from) <= maxM && (accept?.(p) ?? true)) return p;
        }
        return null;
      },
    }),
    drawnAt: (x, _y, z): WaterKind =>
      RIVERS.some((r) => Math.abs((x / z) * M - r) < 30) ? 'river' : 'none',
    isRevealed: () => true,
    snap: (hit) => ({ ...hit, t: 2 }),
    ...options,
  });
/** The fog hides everything west of `east` metres. */
const fogWestOf =
  (east: number) =>
  (x: number, _y: number, z: number): boolean =>
    (x / z) * M > east;

describe('pointing at drawn water (M3-30)', () => {
  it('a tap or hold on the paint beside a river means the river', () => {
    const p = pointing();
    expect(eastOf(p.tap(hitAt(20)))).toBeCloseTo(0, 6);
    expect(p.tap(hitAt(20))?.t).toBe(2);
    expect(eastOf(p.hold(hitAt(20)).hit)).toBeCloseTo(0, 6);
    expect(p.hold(hitAt(20)).onWater).toBeNull();
  });

  it('leaves dry-looking ground, real water, and a miss as they are', () => {
    const p = pointing();
    for (const hit of [hitAt(40), hitAt(3), null]) {
      expect(p.tap(hit)).toBe(hit);
      expect(p.hold(hit)).toEqual({ hit, onWater: null });
    }
  });

  it('never answers with a place under the fog', () => {
    // The river at 0 is hidden, its paint at 20 m is not; no other water is in sight.
    const p = pointing({ isRevealed: fogWestOf(10) });
    const hit = hitAt(20);
    expect(p.tap(hit)).toBe(hit);
    // The hold cannot be granted either: it looks like water.
    expect(p.hold(hit)).toEqual({ hit, onWater: 'river' });
    // Under the fog itself nothing is told, not even that.
    expect(p.hold(hitAt(5))).toEqual({ hit: hitAt(5), onWater: null });
    expect(p.hold(hitAt(-20))).toEqual({ hit: hitAt(-20), onWater: null });
  });

  it('prefers water in sight over nearer water under the fog', () => {
    const p = pointing({ isRevealed: (x, _y, z) => (x / z) * M > 10 || (x / z) * M < -50 });
    expect(eastOf(p.tap(hitAt(20)))).toBeCloseTo(-100, 6);
  });

  it('does nothing while no water is drawn', () => {
    const hit = hitAt(20);
    expect(pointing({ terrain: () => null }).hold(hit)).toEqual({ hit, onWater: null });
  });
});

describe('a tap near the sign of a settlement (M5-03)', () => {
  const means = (sign: number | null, herd: number | null) => meansSettlement(sign, herd, 15, 22);

  it('means it on the sign, whatever stands around', () => {
    expect(means(0, null)).toBe(true);
    expect(means(15, 0)).toBe(true);
    expect(means(5, -30)).toBe(true);
  });

  it('beside the sign it means what is nearer', () => {
    expect(means(18, null)).toBe(true);
    expect(means(18, 20)).toBe(true);
    expect(means(18, 6)).toBe(false);
    expect(means(18, -3)).toBe(false);
  });

  it('is about something else out of reach of a finger, or without a sign', () => {
    expect(means(23, null)).toBe(false);
    expect(means(23, 24)).toBe(false);
    expect(means(null, null)).toBe(false);
    expect(means(null, 3)).toBe(false);
  });
});

describe('a tap near a person', () => {
  it('means them before the ground, but not on the sign or on an animal that is nearer', () => {
    expect(meansPerson(20, null, null, 15)).toBe(true);
    expect(meansPerson(-3, 16, 5, 15)).toBe(true);
    expect(meansPerson(null, null, null, 15)).toBe(false);
    expect(meansPerson(-3, 15, null, 15)).toBe(false);
    expect(meansPerson(10, null, 4, 15)).toBe(false);
    expect(meansPerson(4, null, 4, 15)).toBe(true);
    // The sign over somebody who talks lies on top of the others.
    expect(meansPerson(-3, 15, -9, 15, true)).toBe(true);
    expect(meansPerson(null, 15, null, 15, true)).toBe(false);
  });
});

describe('a person behind a hill', () => {
  /** On a planet of radius 1: a ridge 40 m high from 90 to 110 m east of (0, 0, 1). */
  const ground = {
    radius: 1,
    maxHeight: 60 / M,
    heightFn: (x: number, _y: number, z: number): number => {
      const east = (x / z) * M;
      return (east > 90 && east < 110 ? 40 : 1) / M;
    },
  };
  /** Somebody `east` metres off, their middle 2 m up, seen from `up` metres above (0, 0, 1). */
  const isSeen = (east: number, up: number): boolean => {
    const { dirX, dirZ } = hitAt(east);
    const [x, z] = [dirX * (M + 2), dirZ * (M + 2)];
    const from = { x, y: 0, z: z - (M + up) };
    return isClearOfGround(from, { x: 0, y: 0, z: 1 + up / M }, ground);
  };

  it('is out of sight, but not before the hill or from high above', () => {
    expect(isSeen(150, 10)).toBe(false);
    expect(isSeen(70, 10)).toBe(true);
    expect(isSeen(150, 400)).toBe(true);
  });

  it('is in sight though the drawn ground is a little above their feet', () => {
    const { dirX, dirZ } = hitAt(60);
    const from = { x: dirX * (M - 1), y: 0, z: dirZ * (M - 1) - (M + 40) };
    expect(isClearOfGround(from, { x: 0, y: 0, z: 1 + 40 / M }, ground)).toBe(true);
  });
});
