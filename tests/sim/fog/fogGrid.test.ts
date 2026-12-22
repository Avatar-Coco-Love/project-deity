import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import type { Vec3 } from '../../../src/shared/math';
import { createSim } from '../../../src/sim';
import {
  FOG_GRID_N,
  FOG_HIDDEN,
  FOG_REVEALED,
  createFogGrid,
  fogGeometry,
  isRevealedIn,
} from '../../../src/sim/fog';

/** Cells whose centre is within `radius` of `c`, by angle. */
function expected(n: number, c: Vec3, radius: number): Uint8Array {
  const { centers, cellCount } = fogGeometry(n);
  return Uint8Array.from({ length: cellCount }, (_, i) => {
    const [x, y, z] = centers.subarray(3 * i, 3 * i + 3) as unknown as [number, number, number];
    const cross = Math.hypot(c.y * z - c.z * y, c.z * x - c.x * z, c.x * y - c.y * x);
    return Math.atan2(cross, c.x * x + c.y * y + c.z * z) <= radius ? FOG_REVEALED : FOG_HIDDEN;
  });
}
const s3 = Math.sqrt(1 / 3);
const s2 = Math.SQRT1_2;

describe('fog grid', () => {
  it('starts hidden, 6 n^2 cells', () => {
    const fog = createFogGrid();
    expect(fog.view.n).toBe(FOG_GRID_N);
    expect(fog.view.cells).toHaveLength(6 * 64 * 64);
    expect(fog.view.cells.every((v) => v === FOG_HIDDEN)).toBe(true);
    expect(fog.view.version).toBe(0);
    expect(fog.revealedFraction()).toBe(0);
  });

  it.each([
    ['inside a face', latLonToVec3(0.1, 0.2), 0.12],
    ['across a face edge', { x: s2, y: 0, z: s2 }, 0.2],
    ['around a cube corner', { x: s3, y: s3, z: -s3 }, 0.15],
    ['at the north pole', { x: 0, y: 1, z: 0 }, 0.3],
    ['at the south pole', { x: 0, y: -1, z: 0 }, 0.05],
    ['more than half the planet', latLonToVec3(-0.7, 2), 2],
  ])('reveals exactly the cells with their centre in the radius: %s', (_, center, radius) => {
    const fog = createFogGrid();
    const want = expected(64, center, radius);
    const count = want.reduce((a, v) => a + (v ? 1 : 0), 0);
    expect(count).toBeGreaterThan(5);
    expect(fog.reveal(center, radius)).toBe(count);
    expect(fog.view.cells).toEqual(want);
    // The area of the cap, to about a ring of half cells.
    const cap = (1 - Math.cos(radius)) / 2;
    expect(Math.abs(fog.revealedFraction() - cap)).toBeLessThan(0.004);
  });

  it('includes a cell centre exactly at the radius and takes any length of center', () => {
    const { centers } = fogGeometry(64);
    const at = (c: number): Vec3 => ({
      x: centers[3 * c] as number,
      y: centers[3 * c + 1] as number,
      z: centers[3 * c + 2] as number,
    });
    const cell = 64 * 30 + 30;
    const a = at(cell);
    const b = at(cell + 1);
    const angle = 2 * Math.asin(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) / 2);
    const fog = createFogGrid();
    expect(fog.reveal(a, 0)).toBe(1);
    expect(fog.isRevealed(b.x, b.y, b.z)).toBe(false);
    fog.reveal({ x: 5 * a.x, y: 5 * a.y, z: 5 * a.z }, angle * (1 + 1e-9));
    expect(fog.isRevealed(b.x, b.y, b.z)).toBe(true);
    const shorter = createFogGrid();
    shorter.reveal(a, angle * (1 - 1e-9));
    expect(shorter.isRevealed(b.x, b.y, b.z)).toBe(false);
  });

  it('is idempotent; the version and the snapshot change only with the cells', () => {
    const fog = createFogGrid();
    const before = fog.view;
    const p = latLonToVec3(0.5, 1);
    expect(fog.reveal(p, 0.2)).toBeGreaterThan(0);
    const first = fog.view;
    expect(first.version).toBe(1);
    expect(before.cells.every((v) => v === FOG_HIDDEN)).toBe(true);
    expect(fog.reveal(p, 0.2)).toBe(0);
    expect(fog.reveal(p, 0.1)).toBe(0);
    expect(fog.view).toBe(first);
    expect(fog.reveal(p, 0.25)).toBeGreaterThan(0);
    expect(fog.view.version).toBe(2);
  });

  it('reveals nothing for a nonsense radius or center', () => {
    const fog = createFogGrid(8);
    expect(fog.reveal({ x: 0, y: 1, z: 0 }, -1)).toBe(0);
    expect(fog.reveal({ x: 0, y: 1, z: 0 }, NaN)).toBe(0);
    expect(fog.reveal({ x: 0, y: 0, z: 0 }, 1)).toBe(0);
    expect(fog.view.version).toBe(0);
  });

  it('weighs the revealed share by the area of the cells', () => {
    const { areas, centers } = fogGeometry(64);
    // The middle of a face and a cube corner.
    const shares = [64 * 32 + 32, 0].map((c) => {
      const fog = createFogGrid();
      const [x, y, z] = centers.subarray(3 * c, 3 * c + 3) as unknown as [number, number, number];
      expect(fog.reveal({ x, y, z }, 1e-6)).toBe(1);
      expect(fog.revealedFraction() / ((areas[c] as number) / (4 * Math.PI))).toBeCloseTo(1, 4);
      return fog.revealedFraction();
    }) as [number, number];
    expect(Math.max(...shares) / Math.min(...shares)).toBeGreaterThan(1.1);
  });

  it('a full reveal covers the area exactly', () => {
    const fog = createFogGrid();
    expect(fog.reveal({ x: 0.3, y: -0.2, z: 0.9 }, Math.PI)).toBe(6 * 64 * 64);
    expect(fog.revealedFraction()).toBe(1);
  });

  it('is deterministic and does not depend on the order of reveals', () => {
    const reveals: [number, number, number][] = [
      [0.6, 0.7, 0.15],
      [-1.5, 0, 0.3],
      [0.62, 0.9, 0.12],
    ];
    const run = (list: typeof reveals): Uint8Array => {
      const fog = createFogGrid();
      for (const [lat, lon, r] of list) fog.reveal(latLonToVec3(lat, lon), r);
      return fog.view.cells;
    };
    expect(run(reveals)).toEqual(run(reveals));
    expect(run([...reveals].reverse())).toEqual(run(reveals));
  });

  it('comes back from its saved cells', () => {
    const fog = createFogGrid();
    fog.reveal(latLonToVec3(0.2, -2), 0.3);
    const saved = fog.view.cells.slice();
    const back = createFogGrid(64, saved);
    expect(back.view.cells).toEqual(fog.view.cells);
    saved.fill(0);
    expect(back.revealedFraction()).toBe(fog.revealedFraction());
    expect(() => createFogGrid(32, fog.view.cells)).toThrow(RangeError);
  });

  it('is read through SimView: the view changes with the fog, null without one', () => {
    const fog = createFogGrid(16);
    const sim = createSim({ fog });
    const before = sim.getView();
    expect(before.fog).toBe(fog.view);
    expect(sim.getView()).toBe(before);
    const p = latLonToVec3(0, 0);
    expect(isRevealedIn(before.fog, p.x, p.y, p.z)).toBe(false);
    fog.reveal(p, 0.3);
    expect(sim.getView().fog).toBe(fog.view);
    expect(isRevealedIn(sim.getView().fog, p.x, p.y, p.z)).toBe(true);
    // The old snapshot is what it was.
    expect(isRevealedIn(before.fog, p.x, p.y, p.z)).toBe(false);
    expect(createSim().getView().fog).toBeNull();
    expect(isRevealedIn(null, p.x, p.y, p.z)).toBe(true);
  });
});
