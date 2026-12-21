import { describe, expect, it } from 'vitest';
import {
  DETAIL_BASE_M,
  detailAmplitude,
  FACET_FAR,
  FACET_NEAR,
  FACET_STRENGTH,
  RELIEF_GLSL,
  facetAmount,
  RELIEF_FAR,
  RELIEF_NEAR,
  RELIEF_ORBIT_TILT,
  reliefTilt,
  slopeRock,
  tiltNormal,
} from '../../src/render/relief';

describe('relief accent (M3-01a)', () => {
  it('leaves near-surface lighting alone and exaggerates it from orbit, monotonically', () => {
    expect(reliefTilt(1.05)).toBe(1);
    expect(reliefTilt(RELIEF_NEAR)).toBe(1);
    expect(reliefTilt(RELIEF_FAR)).toBe(RELIEF_ORBIT_TILT);
    expect(reliefTilt(6)).toBe(RELIEF_ORBIT_TILT);
    // Faded out toward the limb.
    expect(reliefTilt(6, 0.1)).toBe(1);
    expect(reliefTilt(6, 0.3)).toBeGreaterThan(1);
    expect(reliefTilt(6, 0.3)).toBeLessThan(RELIEF_ORBIT_TILT);
    let last = 1;
    for (let d = 1; d <= 4; d += 0.05) {
      expect(reliefTilt(d)).toBeGreaterThanOrEqual(last);
      last = reliefTilt(d);
    }
  });

  it('tilts the normal away from up, keeping it unit and above the horizon', () => {
    const up: [number, number, number] = [0, 1, 0];
    const s = Math.sin(0.2);
    const n: [number, number, number] = [s, Math.cos(0.2), 0];
    const t = tiltNormal(n, up, 3);
    expect(Math.hypot(...t)).toBeCloseTo(1, 9);
    expect(t[1]).toBeGreaterThan(0);
    expect(t[1]).toBeLessThan(n[1]);
    expect(Math.atan2(t[0], t[1])).toBeCloseTo(Math.atan(3 * Math.tan(0.2)), 9);
    expect(tiltNormal(up, up, 3)).toEqual(up);
    expect(tiltNormal(n, up, 1)[0]).toBeCloseTo(n[0], 12);
  });

  it('puts rock on steep slopes only', () => {
    expect(slopeRock(1)).toBe(0);
    expect(slopeRock(0.97)).toBe(0);
    expect(slopeRock(0.5)).toBeGreaterThan(0.5);
    expect(slopeRock(0.85)).toBeGreaterThan(slopeRock(0.9));
  });

  it('leans toward flat facets near the surface only (M3-10)', () => {
    expect(facetAmount(1.07)).toBeCloseTo(FACET_STRENGTH, 12);
    expect(facetAmount(FACET_NEAR)).toBeCloseTo(FACET_STRENGTH, 12);
    expect(facetAmount(FACET_FAR)).toBe(0);
    expect(facetAmount(3)).toBe(0);
    let prev = Infinity;
    for (let d = 1.07; d < 2.5; d += 0.01) {
      const a = facetAmount(d);
      expect(a).toBeLessThanOrEqual(prev + 1e-12);
      prev = a;
    }
    expect(RELIEF_GLSL).toContain('mediump float facetAmount(highp float distance)');
    expect(RELIEF_GLSL).toContain('groundGrain(');
  });
});

describe('ground detail by biome (M3-06)', () => {
  it('rock and sparse ground are rougher than meadows; the GLSL has the detail term', () => {
    const meadow = detailAmplitude(1, 0, 0);
    const forest = detailAmplitude(0.9, 1, 0);
    const desert = detailAmplitude(0.05, 0, 0);
    const rock = detailAmplitude(0.3, 0, 1);
    expect(meadow).toBeCloseTo(DETAIL_BASE_M, 12);
    expect(forest).toBeGreaterThan(meadow);
    expect(desert).toBeGreaterThan(forest);
    expect(rock).toBeGreaterThan(desert);
    expect(detailAmplitude(2, 2, 2)).toBeLessThanOrEqual(detailAmplitude(1, 1, 1) + 1e-12);
    expect(RELIEF_GLSL).toContain('highp vec4 grainNoiseD(highp vec3 p)');
    expect(RELIEF_GLSL).toContain('mediump vec3 groundDetail(');
    expect(RELIEF_GLSL).not.toMatch(/NaN|undefined/);
  });
});
