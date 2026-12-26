import { describe, expect, it } from 'vitest';
import { fastExpect } from './fastExpect';

const VALUES = [0, -0, 1, 1.004, 1.006, -3, NaN, Infinity, -Infinity, '1', true, null, undefined];
const MATCHERS = [
  'toBe',
  'toBeLessThan',
  'toBeLessThanOrEqual',
  'toBeGreaterThan',
  'toBeGreaterThanOrEqual',
  'toBeCloseTo',
] as const;

/** The message of the failure, or null when the check holds. */
function failure(check: () => void): string | null {
  try {
    check();
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

describe('fastExpect', () => {
  it.each(MATCHERS)('%s passes, fails and reports exactly like expect', (matcher) => {
    let failed = 0;
    for (const a of VALUES) {
      for (const b of VALUES) {
        const real = failure(() => expect(a, 'why')[matcher](b as never, 2));
        expect(failure(() => fastExpect(a, 'why')[matcher](b as never, 2))).toBe(real);
        if (real !== null) failed++;
      }
    }
    expect(failed).toBeGreaterThan(20);
    expect(failed).toBeLessThan(VALUES.length ** 2);
  });
});
