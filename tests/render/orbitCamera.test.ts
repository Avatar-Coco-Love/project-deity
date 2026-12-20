import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  DEFAULT_MAX_PITCH,
  MIN_DISTANCE_FACTOR,
  OrbitCamera,
  clipPlanesForDistance,
  clampOrbitState,
  orbitLimitsForRadius,
  orbitPosition,
  rotateOrbit,
  wrapAngle,
  zoomOrbit,
  type OrbitState,
  parseViewParam,
} from '../../src/render/orbitCamera';
import { dragToRotation, wheelToZoomFactor } from '../../src/render/orbitController';

const limits = orbitLimitsForRadius(2);

describe('orbit camera math', () => {
  it('derives distance limits from the planet radius', () => {
    expect(limits.minDistance).toBeCloseTo(2.14);
    expect(limits.maxDistance).toBeCloseTo(12);
    expect(limits.maxPitch).toBeLessThan(Math.PI / 2);
  });

  it('wraps yaw to (-pi, pi]', () => {
    expect(wrapAngle(0)).toBe(0);
    expect(wrapAngle(Math.PI)).toBeCloseTo(Math.PI);
    expect(wrapAngle(-Math.PI)).toBeCloseTo(Math.PI);
    expect(wrapAngle(3 * Math.PI + 0.5)).toBeCloseTo(-Math.PI + 0.5);
    expect(wrapAngle(-0.25 - 4 * Math.PI)).toBeCloseTo(-0.25);
  });

  it('clamps pitch short of the poles and distance to the limits', () => {
    const s = clampOrbitState({ yaw: 7, pitch: 3, distance: 100 }, limits);
    expect(s.pitch).toBe(DEFAULT_MAX_PITCH);
    expect(s.distance).toBe(limits.maxDistance);
    expect(s.yaw).toBeCloseTo(7 - 2 * Math.PI);
    const t = clampOrbitState({ yaw: 0, pitch: -3, distance: 0 }, limits);
    expect(t.pitch).toBe(-DEFAULT_MAX_PITCH);
    expect(t.distance).toBe(limits.minDistance);
  });

  it('falls back on non-finite values', () => {
    const s = clampOrbitState({ yaw: NaN, pitch: Infinity, distance: NaN }, limits);
    expect(s).toEqual({ yaw: 0, pitch: 0, distance: limits.maxDistance });
  });

  it('rotates and zooms within limits', () => {
    let s: OrbitState = { yaw: 0, pitch: 0, distance: 6 };
    s = rotateOrbit(s, 0.3, 10, limits);
    expect(s.yaw).toBeCloseTo(0.3);
    expect(s.pitch).toBe(DEFAULT_MAX_PITCH);
    s = zoomOrbit(s, 0.5, limits);
    expect(s.distance).toBeCloseTo(3);
    s = zoomOrbit(s, 0.01, limits);
    expect(s.distance).toBe(limits.minDistance);
    expect(zoomOrbit(s, -1, limits)).toBe(s);
    expect(zoomOrbit(s, 0, limits)).toBe(s);
  });

  it('converts spherical state to cartesian (lat/lon conventions)', () => {
    const p0 = orbitPosition({ yaw: 0, pitch: 0, distance: 3 });
    expect(p0.x).toBeCloseTo(0);
    expect(p0.y).toBeCloseTo(0);
    expect(p0.z).toBeCloseTo(3);
    const p1 = orbitPosition({ yaw: Math.PI / 2, pitch: 0, distance: 3 });
    expect(p1.x).toBeCloseTo(3);
    expect(p1.z).toBeCloseTo(0);
    const p2 = orbitPosition({ yaw: 1.1, pitch: 0.7, distance: 4 });
    expect(Math.hypot(p2.x, p2.y, p2.z)).toBeCloseTo(4);
    expect(p2.y).toBeCloseTo(4 * Math.sin(0.7));
  });

  it('maps drags and wheel to rotations and zoom factors', () => {
    const r = dragToRotation(10, -20, 1);
    expect(r.dYaw).toBeLessThan(0);
    expect(r.dPitch).toBeLessThan(0);
    const near = dragToRotation(10, 0, 0.01);
    expect(Math.abs(near.dYaw)).toBeLessThan(Math.abs(r.dYaw));
    expect(wheelToZoomFactor(100)).toBeGreaterThan(1);
    expect(wheelToZoomFactor(-100)).toBeLessThan(1);
    expect(wheelToZoomFactor(0)).toBe(1);
  });
});

describe('clip planes', () => {
  it('keeps the near plane in front of the highest terrain and scales it with altitude', () => {
    const h = 0.04;
    let prevNear = 0;
    for (const d of [MIN_DISTANCE_FACTOR, 1.1, 1.5, 3, 6]) {
      const { near, far } = clipPlanesForDistance(d, 1, h);
      expect(near).toBeGreaterThan(0);
      expect(near).toBeLessThan(d - 1 - h); // highest possible terrain is never clipped
      expect(near).toBeGreaterThan(prevNear);
      expect(far).toBeGreaterThanOrEqual(d); // the whole visible hemisphere is in range
      expect(far / near).toBeLessThan(200); // depth precision
      prevNear = near;
    }
    // The min distance stays above the highest terrain (land relief 0.04 R).
    expect(MIN_DISTANCE_FACTOR - 1).toBeGreaterThan(h);
    // Degenerate: inside the terrain band, near stays positive.
    expect(clipPlanesForDistance(1.01, 1, h).near).toBeGreaterThan(0);
  });
});

describe('OrbitCamera', () => {
  it('drives a PerspectiveCamera looking at the planet center', () => {
    const cam = new THREE.PerspectiveCamera();
    const orbit = new OrbitCamera(cam, 1, { yaw: 0, pitch: 0, distance: 3 });
    expect(cam.position.z).toBeCloseTo(3);
    const dir = new THREE.Vector3();
    cam.getWorldDirection(dir);
    expect(dir.z).toBeCloseTo(-1);
    orbit.zoom(100);
    expect(cam.position.length()).toBeCloseTo(orbit.limits.maxDistance);
    orbit.rotate(0, 10);
    expect(orbit.state.pitch).toBe(DEFAULT_MAX_PITCH);
    expect(cam.near).toBeGreaterThan(0);
    expect(cam.far).toBeGreaterThan(orbit.limits.maxDistance + 0.5);
    // Clip planes follow the distance.
    const farNear = cam.near;
    orbit.zoom(0.01);
    expect(cam.near).toBeLessThan(farNear);
    expect(cam.near).toBeLessThan(orbit.state.distance - 1 - orbit.maxSurfaceHeight);
    expect(cam.projectionMatrix.elements[10]).toBeCloseTo(
      new THREE.PerspectiveCamera(cam.fov, cam.aspect, cam.near, cam.far).projectionMatrix
        .elements[10] as number,
    );
  });
});

describe('parseViewParam', () => {
  it('parses ?view=lat,lon[,distance] in degrees and planet radii', () => {
    const v = parseViewParam('?seed=x&view=10,-40,2.5', 2);
    expect(v?.pitch).toBeCloseTo((10 * Math.PI) / 180, 12);
    expect(v?.yaw).toBeCloseTo((-40 * Math.PI) / 180, 12);
    expect(v?.distance).toBe(5);
    const noDist = parseViewParam('?view=1,2', 1);
    expect(noDist).not.toBeNull();
    expect(noDist && 'distance' in noDist).toBe(false);
  });

  it('ignores a missing or malformed parameter', () => {
    expect(parseViewParam('', 1)).toBeNull();
    expect(parseViewParam('?view=', 1)).toBeNull();
    expect(parseViewParam('?view=1', 1)).toBeNull();
    expect(parseViewParam('?view=a,b', 1)).toBeNull();
    expect(parseViewParam('?view=1,2,3,4', 1)).toBeNull();
  });
});
