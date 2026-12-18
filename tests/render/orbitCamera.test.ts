import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  DEFAULT_MAX_PITCH,
  OrbitCamera,
  clampOrbitState,
  orbitLimitsForRadius,
  orbitPosition,
  rotateOrbit,
  wrapAngle,
  zoomOrbit,
  type OrbitState,
} from '../../src/render/orbitCamera';
import { dragToRotation, wheelToZoomFactor } from '../../src/render/orbitController';

const limits = orbitLimitsForRadius(2);

describe('orbit camera math', () => {
  it('derives distance limits from the planet radius', () => {
    expect(limits.minDistance).toBeCloseTo(2.4);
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
    expect(cam.far).toBeGreaterThan(orbit.limits.maxDistance + 1);
  });
});
