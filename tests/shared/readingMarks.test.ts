import { describe, expect, it } from 'vitest';
import { Reading } from '../../src/shared/chronicle';
import { MARK_GROUND, READING_MARKS, SIGN_MARKS, markPath } from '../../src/shared/readingMarks';
import { markDistance } from '../../src/render/people/signs';

const marks = Object.values(SIGN_MARKS);

const channels = (hex: number): number[] =>
  [16, 8, 0]
    .map((s) => ((hex >> s) & 255) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
const luminance = (hex: number): number => {
  const [r = 0, g = 0, b = 0] = channels(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

describe('the marks of the readings and prayers', () => {
  it('are one for each, readable on their ground', () => {
    expect(Object.values(READING_MARKS)).toHaveLength(Object.values(Reading).length);
    for (const { color, shape } of marks) {
      expect((luminance(color) + 0.05) / (luminance(MARK_GROUND) + 0.05)).toBeGreaterThan(5);
      for (const [x, y] of shape.flat()) expect(Math.max(Math.abs(x), Math.abs(y))).toBeLessThan(1);
      expect(markPath(shape)).toMatch(/^M[-\d. L]+Z(M[-\d. L]+Z)*$/);
    }
  });

  it('differ in shape, so that colours need not be told apart', () => {
    const n = 14;
    const filled = marks.map((mark) =>
      Array.from({ length: n * n }, (_, i) => {
        const [x, y] = [i % n, Math.floor(i / n)].map((k) => (2 * k + 1) / n - 1);
        return markDistance(mark, x as number, y as number) < 0;
      }),
    );
    for (const [i, a] of filled.entries()) {
      const area = a.filter(Boolean).length;
      expect(area).toBeGreaterThan(0.15 * n * n);
      for (const b of filled.slice(i + 1)) {
        const either = a.filter((v, k) => v || b[k]).length;
        const both = a.filter((v, k) => v && b[k]).length;
        // Laid over each other they never cover the same 7 tenths.
        expect(both / either).toBeLessThan(0.7);
      }
    }
  });
});
