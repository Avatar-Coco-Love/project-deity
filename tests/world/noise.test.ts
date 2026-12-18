import { describe, expect, it } from 'vitest';
import { createFbm, createRidged, createSimplex3 } from '../../src/world/noise';

/** Deterministic pseudo-random sample points (no Math.random in tests either). */
function points(n: number, spread: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i < n; i++) {
    out.push([
      Math.sin(i * 12.9898) * spread,
      Math.sin(i * 78.233 + 1) * spread,
      Math.sin(i * 37.719 + 2) * spread,
    ]);
  }
  return out;
}

const PTS = points(20000, 20);

describe('createSimplex3', () => {
  it('matches golden values (fails if the algorithm or seeding changes)', () => {
    const n = createSimplex3(1337);
    expect(n(0.1, 0.2, 0.3)).toBeCloseTo(0.48390633666666666, 12);
    expect(n(1.5, -2.25, 3.75)).toBeCloseTo(-0.5938720703124996, 12);
    expect(n(-7.1, 4.4, 0.05)).toBeCloseTo(-0.5729755662408371, 12);
  });

  it('is deterministic per seed and differs between seeds', () => {
    const a = createSimplex3(7);
    const b = createSimplex3(7);
    const c = createSimplex3(8);
    const s = createSimplex3('seven');
    let diff = 0;
    for (const [x, y, z] of PTS.slice(0, 500)) {
      expect(a(x, y, z)).toBe(b(x, y, z));
      if (a(x, y, z) !== c(x, y, z)) diff++;
      expect(Number.isFinite(s(x, y, z))).toBe(true);
    }
    expect(diff).toBeGreaterThan(450);
  });

  it('stays in [-1, 1], has ~zero mean and uses most of its range', () => {
    const n = createSimplex3(3);
    let sum = 0;
    let max = 0;
    for (const [x, y, z] of PTS) {
      const v = n(x, y, z);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(1);
      sum += v;
      max = Math.max(max, Math.abs(v));
    }
    expect(Math.abs(sum / PTS.length)).toBeLessThan(0.02);
    expect(max).toBeGreaterThan(0.7);
  });

  it('is continuous: nearby points have nearby values', () => {
    const n = createSimplex3(11);
    const h = 1e-4;
    for (const [x, y, z] of PTS.slice(0, 2000)) {
      const v = n(x, y, z);
      expect(Math.abs(n(x + h, y, z) - v)).toBeLessThan(0.01);
      expect(Math.abs(n(x, y - h, z) - v)).toBeLessThan(0.01);
      expect(Math.abs(n(x, y, z + h) - v)).toBeLessThan(0.01);
    }
  });

  it('is zero at lattice points', () => {
    const n = createSimplex3(5);
    expect(n(0, 0, 0)).toBe(0);
    expect(n(3, -2, 7)).toBe(0);
  });
});

describe('createFbm / createRidged', () => {
  const base = createSimplex3(99);

  it('fbm stays in [-1, 1] and is deterministic', () => {
    const f = createFbm(base, { octaves: 5, frequency: 1.3 });
    const g = createFbm(createSimplex3(99), { octaves: 5, frequency: 1.3 });
    for (const [x, y, z] of PTS.slice(0, 3000)) {
      const v = f(x, y, z);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(1);
      expect(g(x, y, z)).toBe(v);
    }
  });

  it('one-octave fbm equals the scaled base noise plus the octave offset', () => {
    const f = createFbm(base, { octaves: 1, frequency: 2 });
    const off = 7.31;
    expect(f(0.3, 0.4, 0.5)).toBe(base(0.6 + off, 0.8 - off, 1.0 + off));
  });

  it('ridged stays in [0, 1]', () => {
    const r = createRidged(base, { octaves: 5, frequency: 2 });
    let max = 0;
    for (const [x, y, z] of PTS.slice(0, 3000)) {
      const v = r(x, y, z);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      max = Math.max(max, v);
    }
    expect(max).toBeGreaterThan(0.5);
  });

  it('rejects invalid parameters', () => {
    expect(() => createFbm(base, { octaves: 0, frequency: 1 })).toThrow(RangeError);
    expect(() => createFbm(base, { octaves: 2.5, frequency: 1 })).toThrow(RangeError);
    expect(() => createRidged(base, { octaves: 2, frequency: 0 })).toThrow(RangeError);
  });
});
