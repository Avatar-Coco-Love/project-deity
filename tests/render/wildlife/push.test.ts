/** Animals go round huts and people (M5-68). */
import { describe, expect, it } from 'vitest';
import { stepAside } from '../../../src/render/wildlife/push';

const feet = (...list: [number, number, number][]): Float64Array => Float64Array.from(list.flat());

describe('stepAside', () => {
  it('moves out of a foot and leaves alone who is beside it', () => {
    const p = { a: 1, b: 0 };
    stepAside(p, feet([0, 0, 4]), 1, 1, 1, 0, 1);
    expect(p.a).toBeCloseTo(5, 6);
    expect(p.b).toBe(0);
    const q = { a: 5.5, b: 0 };
    stepAside(q, feet([0, 0, 4]), 1, 1, 5.5, 0, 1);
    expect(q).toEqual({ a: 5.5, b: 0 });
  });

  it('has an answer for the very middle', () => {
    const p = { a: 0, b: 0 };
    stepAside(p, feet([0, 0, 4]), 1, 1, 0, 0, -1);
    expect(Math.hypot(p.a, p.b)).toBeCloseTo(5, 6);
  });

  it('finds the way between two huts and out of a corner of three', () => {
    const list = feet([0, 0, 4.8], [12.6, 0, 4.8], [6.3, 10.9, 4.8]);
    for (let i = 0; i < 400; i++) {
      const p = { a: 25 * Math.cos(i) * Math.sqrt((i % 20) / 20), b: 25 * Math.sin(i * 1.7) };
      stepAside(p, list, 3, 1.2, p.a, p.b, 1);
      for (let k = 0; k < 9; k += 3) {
        const d = Math.hypot(p.a - (list[k] as number), p.b - (list[k + 1] as number));
        // Never in the hut itself, whatever is left of the margin.
        expect(d).toBeGreaterThan(4.8);
      }
    }
  });

  it('walks round a hut to a place behind it, also from dead ahead', () => {
    for (const from of [0, 0.01, -3]) {
      const p = { a: -10, b: from };
      for (let i = 0; i < 400; i++) {
        const before = { ...p };
        const d = Math.hypot(10 - p.a, -p.b);
        const step = Math.min(0.05, d);
        if (d > 0) {
          p.a += ((10 - p.a) / d) * step;
          p.b += (-p.b / d) * step;
        }
        stepAside(p, feet([0, 0, 4]), 1, 1, 10, 0, 1);
        expect(Math.hypot(p.a, p.b)).toBeGreaterThanOrEqual(5 - 1e-9);
        expect(Math.hypot(p.a - before.a, p.b - before.b)).toBeLessThan(0.15);
      }
      for (let i = 0; i < 400; i++) {
        const d = Math.hypot(10 - p.a, -p.b) || 1;
        p.a += ((10 - p.a) / d) * Math.min(0.05, d);
        p.b += (-p.b / d) * Math.min(0.05, d);
        stepAside(p, feet([0, 0, 4]), 1, 1, 10, 0, 1);
      }
      expect(Math.hypot(p.a - 10, p.b)).toBeLessThan(0.1);
    }
  });
});
