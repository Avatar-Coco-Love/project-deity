import { describe, expect, it } from 'vitest';
import { formatFaith, formatFaithRate } from '../../src/ui/faithFormat';

describe('faith text', () => {
  it.each([
    [0, '0'],
    [49.9975, '49'],
    [999.99, '999'],
    [1000, '1,000'],
    [9999.9, '9,999'],
    [10_000, '10.0k'],
    [12_399, '12.3k'],
    [99_999, '99.9k'],
    [100_000, '100k'],
    [999_999, '999k'],
    [1_000_000, '1.0M'],
    [123_456_789, '123M'],
  ])('%d reads %s: never more than there is', (amount, text) => {
    expect(formatFaith(amount)).toBe(text);
  });

  it('the rate is per hour of the world clock', () => {
    expect(formatFaithRate({ perHour: 0 })).toBe('+0 / hour');
    expect(formatFaithRate({ perHour: 1500 })).toBe('+1,500 / hour');
  });
});
