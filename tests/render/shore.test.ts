import { describe, expect, it } from 'vitest';
import {
  FOAM_FAR,
  FOAM_NEAR,
  FOAM_PERIOD_S,
  SHORE_GLSL,
  LAKE_FOAM,
  WAVE_TIME_WRAP_S,
  lakeFoam,
  lakeTint,
  shallowTint,
  shoreFoam,
  waveTime,
} from '../../src/render/shore';

describe('shore water (M3-02)', () => {
  it('draws a swash line at the waterline, nothing without surf, in deep water or from orbit', () => {
    expect(shoreFoam(0.01, 1, 0, 0.01, 0.5, 1.1)).toBeGreaterThan(0.5);
    expect(shoreFoam(0.01, 0, 0, 0.01, 0.5, 1.1)).toBe(0);
    expect(shoreFoam(5, 1, 0, 0.01, 0.5, 1.1)).toBe(0);
    expect(shoreFoam(0.01, 1, 0, 0.01, 0.5, FOAM_FAR)).toBe(0);
    expect(shoreFoam(0.01, 1, 0, 0.01, 0.5, FOAM_NEAR)).toBeGreaterThan(0.5);
    for (let d = 0; d < 3; d += 0.05) {
      for (let t = 0; t < FOAM_PERIOD_S; t += 0.5) {
        const v = shoreFoam(d, 1, t, 0.02, 0.3, 1.1);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });

  it('moves wave crests toward the shore over time', () => {
    // Depth of the crest nearest 1 m at time t (fine scan; resolved pixels, no noise).
    const crest = (t: number): number => {
      let best = 0;
      let bestV = -1;
      for (let d = 0.6; d < 1.2; d += 0.002) {
        const v = shoreFoam(d, 1, t, 0.001, 1, 1.05);
        if (v > bestV) {
          bestV = v;
          best = d;
        }
      }
      return best;
    };
    const a = crest(0);
    const b = crest(0.3);
    expect(b).toBeLessThan(a);
  });

  it('hides the moving bands where a pixel spans too much depth', () => {
    const depths = Array.from({ length: 30 }, (_, k) => 0.9 + k * 0.005);
    const resolved = Math.max(...depths.map((d) => shoreFoam(d, 1, 0, 0.01, 1, 1.05)));
    const coarse = Math.max(...depths.map((d) => shoreFoam(d, 1, 0, 0.5, 1, 1.05)));
    expect(resolved).toBeGreaterThan(0.3);
    expect(coarse).toBe(0);
  });

  it('wraps the wave clock on whole periods and tints shallow water only', () => {
    expect(waveTime(10)).toBe(10);
    expect(waveTime(WAVE_TIME_WRAP_S + 1)).toBeCloseTo(1, 9);
    expect(waveTime(-1)).toBeCloseTo(WAVE_TIME_WRAP_S - 1, 9);
    expect(waveTime(NaN)).toBe(0);
    expect(WAVE_TIME_WRAP_S % FOAM_PERIOD_S).toBe(0);
    expect(shallowTint(0)).toBe(0);
    expect(shallowTint(1)).toBeGreaterThan(0.9);
    expect(shallowTint(20)).toBe(0);
    expect(SHORE_GLSL).toContain('shoreFoam');
  });
});

describe('lake shore water (M3-11)', () => {
  it('tints shallow lake water and draws a calm swash line only (no surf, no moving crests)', () => {
    expect(lakeTint(0)).toBe(0);
    expect(lakeTint(0.2)).toBeGreaterThan(0.9);
    expect(lakeTint(10)).toBe(0);
    // A line at the waterline, never stronger than LAKE_FOAM, gone in deep water, on dry ground
    // and from orbit.
    expect(lakeFoam(0.01, 0.01, 1, 1.1)).toBeGreaterThan(0.8 * LAKE_FOAM);
    expect(lakeFoam(0.01, 0.01, 1, 1.1)).toBeLessThanOrEqual(LAKE_FOAM);
    expect(lakeFoam(1, 0.01, 1, 1.1)).toBe(0);
    expect(lakeFoam(-0.1, 0.01, 1, 1.1)).toBe(0);
    expect(lakeFoam(0.01, 0.01, 1, FOAM_FAR)).toBe(0);
    // Monotone in depth: no wave bands.
    let prev = Infinity;
    for (let d = 0; d < 1; d += 0.01) {
      const v = lakeFoam(d, 0.01, 0, 1.05);
      expect(v).toBeLessThanOrEqual(prev + 1e-12);
      prev = v;
    }
    expect(SHORE_GLSL).toContain('lakeFoam');
    expect(SHORE_GLSL).toContain('lakeTint');
  });
});
