import { describe, expect, it } from 'vitest';
import { softFloor, softLevel, unsoftLevel } from '../../src/render/softEdge';

describe('soft edges (M5-64)', () => {
  it('a floor is never passed, is not felt above the band, and has no corner', () => {
    const [least, band] = [6, 8];
    let [last, slope] = [softFloor(-30, least, band), 0];
    for (let v = -30 + 0.1; v < 40; v += 0.1) {
      const now = softFloor(v, least, band);
      expect(now).toBeGreaterThanOrEqual(Math.max(least, v) - 1e-9);
      if (v > least + band) expect(now).toBe(v);
      const next = (now - last) / 0.1;
      expect(Math.abs(next - slope)).toBeLessThan(0.02);
      [last, slope] = [now, next];
    }
    expect(softFloor(-100, least, band)).toBe(least);
  });

  it('a level keeps small values, stays within the edge, and can be undone', () => {
    expect(softLevel(0.3, 1)).toBeCloseTo(0.3, 2);
    for (const v of [-50, -1.5, -0.2, 0, 0.7, 1.2, 50]) {
      const level = softLevel(v, 1);
      expect(Math.abs(level)).toBeLessThan(1);
      expect(Math.sign(level)).toBe(Math.sign(v));
      if (Math.abs(v) < 2) expect(unsoftLevel(level, 1)).toBeCloseTo(v, 6);
    }
    expect([softLevel(3, 0), unsoftLevel(3, 0)]).toEqual([0, 0]);
    expect(unsoftLevel(5, 1)).toBeGreaterThan(1);
  });
});
