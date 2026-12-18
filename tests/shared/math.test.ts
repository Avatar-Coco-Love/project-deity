import { describe, expect, it } from 'vitest';
import {
  EPSILON,
  add,
  clamp,
  cross,
  degToRad,
  distance,
  dot,
  inverseLerp,
  length,
  lerp,
  normalize,
  radToDeg,
  scale,
  smoothstep,
  sub,
  vec3,
} from '../../src/shared/math';

describe('scalar helpers', () => {
  it('clamp', () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-5, 0, 1)).toBe(0);
    expect(clamp(0.25, 0, 1)).toBe(0.25);
  });

  it('lerp and inverseLerp are inverses', () => {
    expect(lerp(2, 6, 0)).toBe(2);
    expect(lerp(2, 6, 1)).toBe(6);
    expect(lerp(2, 6, 0.25)).toBe(3);
    expect(inverseLerp(2, 6, 3)).toBe(0.25);
    expect(inverseLerp(2, 6, lerp(2, 6, 0.7))).toBeCloseTo(0.7, 12);
    expect(inverseLerp(3, 3, 10)).toBe(0);
  });

  it('smoothstep', () => {
    expect(smoothstep(0, 1, -1)).toBe(0);
    expect(smoothstep(0, 1, 2)).toBe(1);
    expect(smoothstep(0, 1, 0.5)).toBe(0.5);
    expect(smoothstep(0, 1, 0.25)).toBeCloseTo(0.15625, 12);
  });

  it('degToRad / radToDeg', () => {
    expect(degToRad(180)).toBeCloseTo(Math.PI, 12);
    expect(radToDeg(Math.PI / 2)).toBeCloseTo(90, 12);
    expect(radToDeg(degToRad(37.5))).toBeCloseTo(37.5, 12);
  });

  it('EPSILON is small and positive', () => {
    expect(EPSILON).toBeGreaterThan(0);
    expect(EPSILON).toBeLessThan(1e-6);
  });
});

describe('Vec3 helpers', () => {
  const a = vec3(1, 2, 3);
  const b = vec3(-4, 5, 0.5);

  it('add / sub / scale', () => {
    expect(add(a, b)).toEqual({ x: -3, y: 7, z: 3.5 });
    expect(sub(a, b)).toEqual({ x: 5, y: -3, z: 2.5 });
    expect(scale(a, 2)).toEqual({ x: 2, y: 4, z: 6 });
  });

  it('dot', () => {
    expect(dot(a, b)).toBe(-4 + 10 + 1.5);
  });

  it('cross is right-handed and orthogonal', () => {
    expect(cross(vec3(1, 0, 0), vec3(0, 1, 0))).toEqual({ x: 0, y: 0, z: 1 });
    const c = cross(a, b);
    expect(dot(c, a)).toBeCloseTo(0, 12);
    expect(dot(c, b)).toBeCloseTo(0, 12);
  });

  it('length / distance', () => {
    expect(length(vec3(3, 4, 12))).toBe(13);
    expect(distance(vec3(1, 1, 1), vec3(4, 5, 13))).toBe(13);
  });

  it('normalize', () => {
    const n = normalize(vec3(0, 3, 4));
    expect(n.x).toBe(0);
    expect(n.y).toBeCloseTo(0.6, 12);
    expect(n.z).toBeCloseTo(0.8, 12);
    expect(length(normalize(b))).toBeCloseTo(1, 12);
    expect(normalize(vec3(0, 0, 0))).toEqual({ x: 0, y: 0, z: 0 });
  });
});
