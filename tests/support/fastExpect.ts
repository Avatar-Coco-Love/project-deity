import { expect } from 'vitest';

/**
 * `expect` for checks that run tens of thousands of times in a loop: Vitest's own takes ~4 us a
 * call, which was a tenth of the suite. A check that plainly holds returns at once; anything else
 * goes to the real `expect`, which decides and reports. So it can never pass where `expect` fails.
 */
export function fastExpect(actual: unknown, message?: string): FastAssertion {
  return new FastAssertion(actual, message);
}

const numbers = (a: unknown, b: unknown): boolean => typeof a === 'number' && typeof b === 'number';

class FastAssertion {
  constructor(
    private readonly actual: unknown,
    private readonly message: string | undefined,
  ) {}

  toBe(expected: unknown): void {
    if (!Object.is(this.actual, expected)) expect(this.actual, this.message).toBe(expected);
  }

  toBeLessThan(expected: number): void {
    if (!(numbers(this.actual, expected) && (this.actual as number) < expected))
      expect(this.actual, this.message).toBeLessThan(expected);
  }

  toBeLessThanOrEqual(expected: number): void {
    if (!(numbers(this.actual, expected) && (this.actual as number) <= expected))
      expect(this.actual, this.message).toBeLessThanOrEqual(expected);
  }

  toBeGreaterThan(expected: number): void {
    if (!(numbers(this.actual, expected) && (this.actual as number) > expected))
      expect(this.actual, this.message).toBeGreaterThan(expected);
  }

  toBeGreaterThanOrEqual(expected: number): void {
    if (!(numbers(this.actual, expected) && (this.actual as number) >= expected))
      expect(this.actual, this.message).toBeGreaterThanOrEqual(expected);
  }

  toBeCloseTo(expected: number, digits: number): void {
    // Half the tolerance of the real one, so rounding cannot matter.
    const close = numbers(this.actual, expected)
      ? Math.abs((this.actual as number) - expected) < 10 ** -digits / 4
      : false;
    if (!close) expect(this.actual, this.message).toBeCloseTo(expected, digits);
  }
}
