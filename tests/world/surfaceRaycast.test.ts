import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import { raycastSurface, type SurfaceHit } from '../../src/world/surfaceRaycast';
import { createTerrain } from '../../src/world/terrain';

const R = 1;

function must(hit: SurfaceHit | null): SurfaceHit {
  if (!hit) throw new Error('expected a hit');
  return hit;
}
const H = 0.04;

describe('raycastSurface', () => {
  it('hits a flat sphere exactly (ray at the center)', () => {
    const hit = raycastSurface(0, 0, 3, 0, 0, -1, { radius: R, maxHeight: H, heightFn: () => 0 });
    expect(hit).not.toBeNull();
    expect(hit?.t).toBeCloseTo(2, 12);
    expect(hit?.z).toBeCloseTo(1, 12);
    expect(hit?.dirZ).toBeCloseTo(1, 12);
  });

  it('hits the sea even when rounding puts the ray a hair above it (oblique ray)', () => {
    const hit = raycastSurface(0.3, 0.2, 3, -0.2, -0.05, -1, {
      radius: R,
      maxHeight: H,
      heightFn: () => 0,
    });
    const h = must(hit);
    expect(Math.hypot(h.x, h.y, h.z)).toBeCloseTo(1, 9);
  });

  it('hits a constant-height shell at radius + h', () => {
    const hit = raycastSurface(0, 3, 0, 0, -1, 0, {
      radius: R,
      maxHeight: H,
      heightFn: () => 0.025,
    });
    expect(hit?.y).toBeCloseTo(1.025, 9);
  });

  it('misses when the ray passes beside the planet or points away', () => {
    const opts = { radius: R, maxHeight: H, heightFn: () => 0 };
    expect(raycastSurface(0, 1.5, 3, 0, 0, -1, opts)).toBeNull();
    expect(raycastSurface(0, 0, 3, 0, 0, 1, opts)).toBeNull();
    expect(raycastSurface(0, 0, 3, 0, 0, 0, opts)).toBeNull();
  });

  it('stops at the first terrain crossing (a raised ridge above the sea)', () => {
    // A ridge of height H around the meridian x = 0 in the northern hemisphere.
    const heightFn = (x: number, y: number) => (Math.abs(x) < 0.05 && y > 0.3 ? H : 0);
    // Ray straight down onto the ridge.
    const p = latLonToVec3(0.6, 0);
    const o = { x: p.x * 2, y: p.y * 2, z: p.z * 2 };
    const hit = raycastSurface(o.x, o.y, o.z, -p.x, -p.y, -p.z, {
      radius: R,
      maxHeight: H,
      heightFn,
    });
    const h = must(hit);
    expect(Math.hypot(h.x, h.y, h.z)).toBeCloseTo(R + H, 6);
  });

  it('agrees with the terrain height function along the hit direction', () => {
    const terrain = createTerrain('deity');
    // Picking hits the water surface over the ocean (M1-09): the height clamped at sea level.
    const heightFn = (x: number, y: number, z: number) => Math.max(0, terrain.heightAt(x, y, z));
    for (const [lat, lon] of [
      [0.35, 0.5],
      [-0.8, 2.1],
      [1.2, -1],
      [0.05, 3],
    ] as const) {
      const p = latLonToVec3(lat, lon);
      // Ray from a camera offset to the side, aimed at the point.
      const o = { x: p.x * 2.5 + 0.3, y: p.y * 2.5, z: p.z * 2.5 - 0.2 };
      const hit = raycastSurface(o.x, o.y, o.z, p.x - o.x, p.y - o.y, p.z - o.z, {
        radius: R,
        maxHeight: H,
        heightFn,
      });
      const h = must(hit);
      const r = Math.hypot(h.x, h.y, h.z);
      expect(r - R - heightFn(h.dirX, h.dirY, h.dirZ)).toBeCloseTo(0, 7);
    }
  });

  it('starts at the camera when it is inside the shell', () => {
    const hit = raycastSurface(0, 0, 1.03, 0, 0, -1, {
      radius: R,
      maxHeight: H,
      heightFn: () => 0,
    });
    expect(hit?.t).toBeCloseTo(0.03, 9);
  });
});
