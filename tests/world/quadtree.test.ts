import { describe, expect, it } from 'vitest';
import { chunkKey, chunkUvBounds, type ChunkId } from '../../src/shared/chunk';
import {
  FACES,
  faceUvToSphere,
  latLonToVec3,
  localEastNorth,
  sphereToFaceUv,
} from '../../src/shared/cubeSphere';
import type { Vec3 } from '../../src/shared/math';
import { createRng } from '../../src/shared/rng';
import {
  LodSelector,
  aboveHorizon,
  childIds,
  distanceToShellCap,
  nodeBounds,
  parentId,
  rootIds,
  type LodOptions,
  type LodView,
} from '../../src/world/quadtree';

const OPTIONS: LodOptions = {
  radius: 1,
  maxHeight: 0.04,
  resolution: 33,
  maxLod: 6,
  splitErrorPx: 10,
  mergeErrorPx: 7,
  maxLeaves: 64,
};

const BASE_FOV = (50 * Math.PI) / 180;

/** Orbit-style view: camera at (pitch, yaw, distance) looking at the center, scene FOV rules. */
function orbitView(
  pitch: number,
  yaw: number,
  distance: number,
  viewportHeight = 800,
  aspect = 0.5,
  lookAtCenter = true,
): LodView {
  const d = latLonToVec3(pitch, yaw);
  const fovY = aspect >= 1 ? BASE_FOV : 2 * Math.atan(Math.tan(BASE_FOV / 2) / aspect);
  const base = {
    x: d.x * distance,
    y: d.y * distance,
    z: d.z * distance,
    fovY,
    aspect,
    viewportHeight,
  };
  return lookAtCenter ? { ...base, dirX: -d.x, dirY: -d.y, dirZ: -d.z } : base;
}

/**
 * Ground view (M3-06): camera `heightR` radii above the sea at (pitch, yaw), looking along
 * `heading` (0 north) at `elevation` radians (negative = down). Returns the view and its basis.
 */
function groundView(
  pitch: number,
  yaw: number,
  heightR: number,
  heading: number,
  elevation: number,
  viewportHeight: number,
  aspect: number,
  maxLeaves?: number,
): { view: LodView; f: Vec3; right: Vec3; up: Vec3 } {
  const d = latLonToVec3(pitch, yaw);
  const en = [0, 0, 0, 0, 0, 0];
  localEastNorth(d.x, d.y, d.z, en);
  const [ex, ey, ez, nx, ny, nz] = en as [number, number, number, number, number, number];
  const hx = nx * Math.cos(heading) + ex * Math.sin(heading);
  const hy = ny * Math.cos(heading) + ey * Math.sin(heading);
  const hz = nz * Math.cos(heading) + ez * Math.sin(heading);
  const ce = Math.cos(elevation);
  const se = Math.sin(elevation);
  const f = { x: hx * ce + d.x * se, y: hy * ce + d.y * se, z: hz * ce + d.z * se };
  const up = { x: -hx * se + d.x * ce, y: -hy * se + d.y * ce, z: -hz * se + d.z * ce };
  const right = {
    x: f.y * up.z - f.z * up.y,
    y: f.z * up.x - f.x * up.z,
    z: f.x * up.y - f.y * up.x,
  };
  const fovY = aspect >= 1 ? BASE_FOV : 2 * Math.atan(Math.tan(BASE_FOV / 2) / aspect);
  const r = 1 + heightR;
  return {
    view: {
      x: d.x * r,
      y: d.y * r,
      z: d.z * r,
      dirX: f.x,
      dirY: f.y,
      dirZ: f.z,
      fovY,
      aspect,
      viewportHeight,
      ...(maxLeaves !== undefined ? { maxLeaves } : {}),
    },
    f,
    right,
    up,
  };
}

/** The leaf containing a unit direction, if any. */
function leafAt(
  leaves: readonly ChunkId[],
  p: { x: number; y: number; z: number },
): ChunkId | undefined {
  const { face, u, v } = sphereToFaceUv(p);
  return leaves.find((l) => {
    if (l.face !== face) return false;
    const b = chunkUvBounds(l);
    return u >= b.uMin && u <= b.uMax && v >= b.vMin && v <= b.vMax;
  });
}

function overlaps(a: ChunkId, b: ChunkId): boolean {
  if (a.face !== b.face) return false;
  const [hi, lo] = a.lod >= b.lod ? [a, b] : [b, a];
  const shift = hi.lod - lo.lod;
  return hi.x >> shift === lo.x && hi.y >> shift === lo.y;
}

describe('quadtree helpers', () => {
  it('has 6 roots and consistent parent/child links', () => {
    expect(rootIds()).toHaveLength(6);
    const id: ChunkId = { face: FACES[3] as ChunkId['face'], lod: 3, x: 5, y: 2 };
    const kids = childIds(id);
    expect(kids).toHaveLength(4);
    for (const k of kids) expect(parentId(k)).toEqual(id);
    expect(parentId(rootIds()[0] as ChunkId)).toBeUndefined();
  });

  it('nodeBounds contains every point of the chunk', () => {
    const rng = createRng('bounds');
    for (const lod of [0, 1, 3, 6]) {
      for (let t = 0; t < 20; t++) {
        const n = 2 ** lod;
        const id: ChunkId = {
          face: FACES[rng.int(0, 5)] as ChunkId['face'],
          lod,
          x: rng.int(0, n - 1),
          y: rng.int(0, n - 1),
        };
        const b = nodeBounds(id);
        const ub = chunkUvBounds(id);
        for (let s = 0; s < 30; s++) {
          const p = faceUvToSphere(
            id.face,
            rng.float(ub.uMin, ub.uMax),
            rng.float(ub.vMin, ub.vMax),
          );
          const ang = Math.acos(Math.min(1, p.x * b.cx + p.y * b.cy + p.z * b.cz));
          expect(ang).toBeLessThanOrEqual(b.angle);
        }
      }
    }
  });

  it('distanceToShellCap is exact for simple cases', () => {
    // Directly above the cap: distance to its top.
    expect(distanceToShellCap(0, 2, 1, 0.1)).toBeCloseTo(0.9);
    // Inside the shell height range: 0.
    expect(distanceToShellCap(0, 1.05, 1, 0.1)).toBeCloseTo(0);
    // At 90 degrees, nearest point is at r = R: sqrt(D^2 + R^2).
    expect(distanceToShellCap(Math.PI / 2, 2, 1, 0.1)).toBeCloseTo(Math.sqrt(5));
    // With a sea floor (minHeight < 0) the cap reaches lower: at 90 degrees r = R + minHeight.
    expect(distanceToShellCap(Math.PI / 2, 2, 1, 0.1, -0.04)).toBeCloseTo(Math.hypot(2, 0.96));
    // Straight down nothing changes (the top is nearest).
    expect(distanceToShellCap(0, 2, 1, 0.1, -0.04)).toBeCloseTo(0.9);
  });

  it('aboveHorizon culls the far side and keeps the near side', () => {
    const near = nodeBounds({ face: 4, lod: 2, x: 1, y: 1 }); // PZ, around +Z
    const far = nodeBounds({ face: 5, lod: 2, x: 1, y: 1 }); // NZ
    expect(aboveHorizon(near, 0, 0, 1, 3, 1, 0.04)).toBe(true);
    expect(aboveHorizon(far, 0, 0, 1, 3, 1, 0.04)).toBe(false);
  });
});

describe('LodSelector', () => {
  it('validates options', () => {
    expect(() => new LodSelector({ ...OPTIONS, mergeErrorPx: 20 })).toThrow(RangeError);
    expect(() => new LodSelector({ ...OPTIONS, maxLeaves: 3 })).toThrow(RangeError);
  });

  it('refines near the camera and stays coarse far away', () => {
    const far = new LodSelector(OPTIONS).select(orbitView(0.3, 0.2, 6));
    const close = new LodSelector(OPTIONS).select(orbitView(0.3, 0.2, 1.08));
    const maxLod = (s: { leaves: readonly ChunkId[] }) => Math.max(...s.leaves.map((l) => l.lod));
    expect(maxLod(far)).toBeLessThanOrEqual(2);
    expect(maxLod(close)).toBe(OPTIONS.maxLod);
    // The leaf under the camera is the finest one.
    const under = leafAt(close.leaves, latLonToVec3(0.3, 0.2));
    expect(under?.lod).toBe(OPTIONS.maxLod);
  });

  it('never selects chunks behind the horizon (no view cone)', () => {
    const sel = new LodSelector(OPTIONS).select(orbitView(0, 0, 3, 800, 1, false));
    // Camera over +Z: the NZ face is entirely hidden.
    expect(sel.leaves.some((l) => l.face === 5)).toBe(false);
    for (const l of sel.leaves) {
      const b = nodeBounds(l);
      expect(aboveHorizon(b, 0, 0, 1, 3, 1, 0.04)).toBe(true);
    }
  });

  it('culling is conservative: every visible surface point is covered by a leaf', () => {
    const rng = createRng('cover');
    // Sea level (0) and, with the sea floor in the bounds (M1-09), points 0.04 R below it that
    // are within the sea-level horizon (beyond it they are only seen through the sea).
    for (let t = 0; t < 24; t++) {
      const floor = t >= 12 ? -0.04 : 0;
      const options: LodOptions = { ...OPTIONS, minHeight: floor };
      const rs = 1 + floor;
      const pitch = rng.float(-1.4, 1.4);
      const yaw = rng.float(-Math.PI, Math.PI);
      const dist = Math.exp(rng.float(Math.log(1.07), Math.log(6)));
      const aspect = rng.float(0.45, 2.2);
      const view = orbitView(pitch, yaw, dist, 800, aspect);
      const sel = new LodSelector(options).select(view);
      const cam = { x: view.x, y: view.y, z: view.z };
      const horizonCos = 1 / dist;
      const tanY = Math.tan(view.fovY / 2);
      const tanX = tanY * aspect;
      // View basis (camera looks at the center; up = +Y projected).
      const f = { x: view.dirX as number, y: view.dirY as number, z: view.dirZ as number };
      // right = f x (0, 1, 0) up to sign (the sign does not matter for symmetric sampling).
      const rx = -f.z;
      const rz = f.x;
      const rl = Math.hypot(rx, rz);
      const right = { x: rx / rl, y: 0, z: rz / rl };
      const up = {
        x: right.y * f.z - right.z * f.y,
        y: right.z * f.x - right.x * f.z,
        z: right.x * f.y - right.y * f.x,
      };
      let checked = 0;
      for (let s = 0; s < 400; s++) {
        // Random ray through the screen rectangle; hit the unit sphere.
        const sx = rng.float(-1, 1) * tanX;
        const sy = rng.float(-1, 1) * tanY;
        const dx = f.x + sx * right.x + sy * up.x;
        const dy = f.y + sx * right.y + sy * up.y;
        const dz = f.z + sx * right.z + sy * up.z;
        const dl = Math.hypot(dx, dy, dz);
        const ux = dx / dl;
        const uy = dy / dl;
        const uz = dz / dl;
        const bq = cam.x * ux + cam.y * uy + cam.z * uz;
        const c = cam.x * cam.x + cam.y * cam.y + cam.z * cam.z - rs * rs;
        const disc = bq * bq - c;
        if (disc < 0) continue;
        const tHit = -bq - Math.sqrt(disc);
        const p = { x: cam.x + tHit * ux, y: cam.y + tHit * uy, z: cam.z + tHit * uz };
        const cosToCam = (p.x * cam.x + p.y * cam.y + p.z * cam.z) / (rs * dist);
        if (cosToCam < horizonCos) continue;
        const dir = { x: p.x / rs, y: p.y / rs, z: p.z / rs };
        expect(leafAt(sel.leaves, dir), `pitch ${pitch} yaw ${yaw} dist ${dist}`).toBeDefined();
        checked++;
      }
      expect(checked).toBeGreaterThan(0);
    }
  });

  it('selects non-overlapping leaves within maxLod', () => {
    const sel = new LodSelector(OPTIONS).select(orbitView(0.5, 1, 1.3));
    for (let i = 0; i < sel.leaves.length; i++) {
      const a = sel.leaves[i] as ChunkId;
      expect(a.lod).toBeLessThanOrEqual(OPTIONS.maxLod);
      for (let j = i + 1; j < sel.leaves.length; j++) {
        expect(overlaps(a, sel.leaves[j] as ChunkId)).toBe(false);
      }
    }
  });

  it('respects the leaf cap, largest errors first', () => {
    const small = new LodSelector({ ...OPTIONS, maxLeaves: 10 });
    const sel = small.select(orbitView(0.2, 0.4, 1.2, 1600, 1.5));
    expect(sel.leaves.length).toBeLessThanOrEqual(10);
    expect(sel.capped).toBe(true);
  });

  it('has hysteresis: no flicker when oscillating around a split threshold', () => {
    // Find a distance where a fresh selection changes, then oscillate +-2% around it.
    let threshold = 0;
    let prev = new LodSelector(OPTIONS).select(orbitView(0.1, 0.1, 6, 800, 1, false)).leaves.length;
    for (let d = 6; d > 1.5; d *= 0.995) {
      const n = new LodSelector(OPTIONS).select(orbitView(0.1, 0.1, d, 800, 1, false)).leaves
        .length;
      if (n !== prev) {
        threshold = d;
        break;
      }
      prev = n;
    }
    expect(threshold).toBeGreaterThan(0);
    const sel = new LodSelector(OPTIONS);
    const keysAt = (d: number) =>
      [...sel.select(orbitView(0.1, 0.1, d, 800, 1, false)).leafKeys].sort().join(',');
    keysAt(threshold * 0.98); // refine first
    const first = keysAt(threshold * 1.02);
    for (let i = 0; i < 10; i++) {
      expect(keysAt(threshold * 0.98)).toBe(first);
      expect(keysAt(threshold * 1.02)).toBe(first);
    }
    // Without state (fresh selector each time) the two distances differ.
    const fresh = (d: number) =>
      [...new LodSelector(OPTIONS).select(orbitView(0.1, 0.1, d, 800, 1, false)).leafKeys]
        .sort()
        .join(',');
    expect(fresh(threshold * 0.98)).not.toBe(fresh(threshold * 1.02));
    // Far enough out, it merges.
    expect(keysAt(threshold * 1.6)).not.toBe(first);
    sel.reset();
  });

  it('stays within the triangle and draw-call budgets at every sampled camera state', () => {
    const TRIS_PER_CHUNK = 2304; // 33x33 grid + skirt
    // With the sea floor in the bounds (M1-09); the cap is what holds the budget either way.
    const sel = new LodSelector({ ...OPTIONS, minHeight: -0.04 });
    let maxLeaves = 0;
    for (const vh of [400, 800, 1200, 2000]) {
      for (const aspect of [0.45, 1, 2.2]) {
        for (let di = 0; di <= 12; di++) {
          const dist = 1.07 * (6 / 1.07) ** (di / 12);
          for (const pitch of [-1.48, -0.7, 0, 0.35, 1.0, 1.48]) {
            for (const yaw of [-2.5, -1, 0, 0.8, 2]) {
              const s = sel.select(orbitView(pitch, yaw, dist, vh, aspect));
              maxLeaves = Math.max(maxLeaves, s.leaves.length);
              expect(s.leaves.length * TRIS_PER_CHUNK).toBeLessThanOrEqual(150_000);
              expect(s.leaves.length).toBeLessThanOrEqual(150);
            }
          }
        }
      }
    }
    expect(maxLeaves).toBeLessThanOrEqual(OPTIONS.maxLeaves);
  });

  it('ground views (M3-06): the view leaf cap holds and culling stays conservative', () => {
    const TRIS_PER_CHUNK = 2304;
    const rng = createRng('ground-views');
    const sel = new LodSelector({ ...OPTIONS, minHeight: -0.04 });
    for (let t = 0; t < 40; t++) {
      const pitch = rng.float(-1.4, 1.4);
      const yaw = rng.float(-Math.PI, Math.PI);
      const heightR = Math.exp(rng.float(Math.log(0.0015), Math.log(0.05)));
      const heading = rng.float(-Math.PI, Math.PI);
      const elevation = rng.float(-0.5, 0.15);
      const aspect = t % 2 ? 0.46 : 1.6;
      const vh = t % 3 === 0 ? 1200 : 800;
      const cap = 40 + (t % 5) * 6;
      const { view, f, right, up } = groundView(
        pitch,
        yaw,
        heightR,
        heading,
        elevation,
        vh,
        aspect,
        cap,
      );
      const s = sel.select(view);
      expect(s.leaves.length).toBeLessThanOrEqual(cap);
      expect(s.leaves.length * TRIS_PER_CHUNK).toBeLessThanOrEqual(150_000);
      // Every visible sea-level point in the frustum is covered by a leaf.
      const tanY = Math.tan(view.fovY / 2);
      const tanX = tanY * aspect;
      const dist = 1 + heightR;
      let checked = 0;
      for (let k = 0; k < 300; k++) {
        const sx = rng.float(-1, 1) * tanX;
        const sy = rng.float(-1, 1) * tanY;
        const dx = f.x + sx * right.x + sy * up.x;
        const dy = f.y + sx * right.y + sy * up.y;
        const dz = f.z + sx * right.z + sy * up.z;
        const dl = Math.hypot(dx, dy, dz);
        const bq = (view.x * dx + view.y * dy + view.z * dz) / dl;
        const disc = bq * bq - (dist * dist - 1);
        if (disc < 0) continue;
        const tHit = -bq - Math.sqrt(disc);
        if (tHit <= 0) continue;
        const p = {
          x: view.x + (tHit * dx) / dl,
          y: view.y + (tHit * dy) / dl,
          z: view.z + (tHit * dz) / dl,
        };
        expect(leafAt(s.leaves, p), `t ${t}`).toBeDefined();
        checked++;
      }
      if (elevation < -0.2) expect(checked).toBeGreaterThan(0);
    }
    // A lower view cap coarsens the selection (finest chunks kept nearest).
    const g = groundView(0.3, 0.2, 0.003, 1, -0.25, 800, 1.6);
    const full = new LodSelector(OPTIONS).select(g.view);
    const low = new LodSelector(OPTIONS).select({ ...g.view, maxLeaves: 30 });
    expect(full.leaves.length).toBeGreaterThan(30);
    expect(low.leaves.length).toBeLessThanOrEqual(30);
    expect(low.capped).toBe(true);
    // The cap never exceeds the selector's own.
    expect(
      new LodSelector(OPTIONS).select({ ...g.view, maxLeaves: 500 }).leaves.length,
    ).toBeLessThanOrEqual(OPTIONS.maxLeaves);
  });

  it('cullScale widens culling only: a superset of the leaves (M3-19 build-ahead)', () => {
    for (const [pitch, dist] of [
      [0.35, 1.5],
      [0.17, 1.08],
      [1.47, 1.3],
    ] as const) {
      const v = orbitView(pitch, 0.4, dist);
      const narrow = new LodSelector({ ...OPTIONS, maxLeaves: 1000 }).select(v);
      const wide = new LodSelector({ ...OPTIONS, maxLeaves: 1000 }).select({
        ...v,
        cullScale: 1.2,
      });
      // Without the cap, errors are unchanged: every narrow leaf is a wide leaf, and there is more.
      for (const k of narrow.leafKeys) expect(wide.leafKeys.has(k)).toBe(true);
      expect(wide.leaves.length).toBeGreaterThan(narrow.leaves.length);
    }
  });

  it('is deterministic', () => {
    const a = new LodSelector(OPTIONS).select(orbitView(0.3, -1, 1.5));
    const b = new LodSelector(OPTIONS).select(orbitView(0.3, -1, 1.5));
    expect(a.leaves.map(chunkKey)).toEqual(b.leaves.map(chunkKey));
  });
});
