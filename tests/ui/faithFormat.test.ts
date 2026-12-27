import { describe, expect, it } from 'vitest';
import { FAITH_UNITS } from '../../src/sim/faith';
import {
  effigyOffer,
  effigyPercent,
  formatFaith,
  formatFaithRate,
  formatWait,
  hasFaithFor,
  waitSentence,
} from '../../src/ui/faithFormat';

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

describe('the next effigy (M4-08)', () => {
  const faith = (amount: number, perHour = 15, effigyCost = 100) => ({
    units: Math.round(amount * FAITH_UNITS),
    perHour,
    effigyCost,
  });

  it('tells the cost and the wait at the speed that is on', () => {
    // 85 faith at 15 per hour of 40 s: 227 s at 1x.
    expect(effigyOffer(faith(15), 1)).toEqual({
      cost: 'Next effigy: 100 faith',
      when: 'in 4 min',
      ready: false,
    });
    expect(effigyOffer(faith(15), 10).when).toBe('in 30 s');
    expect(effigyOffer(faith(15), 100).when).toBe('in a moment');
  });

  it('says that nothing comes in while paused', () => {
    expect(effigyOffer(faith(15), 0)).toMatchObject({ when: 'waits while paused', ready: false });
    expect(effigyOffer(faith(15, 0), 1).when).toBe('no faith comes in');
  });

  it('says it can be paid exactly from the full price on, also while paused', () => {
    const short = { ...faith(100), units: 100 * FAITH_UNITS - 1 };
    expect(effigyOffer(short, 1)).toMatchObject({ when: 'in a moment', ready: false });
    for (const speed of [0, 1, 100] as const) {
      expect(effigyOffer(faith(100), speed)).toMatchObject({
        when: 'can be raised now',
        ready: true,
      });
    }
    expect(effigyOffer(faith(100, 0, 50), 1).ready).toBe(true);
  });

  it.each([
    [0.1, 'in a moment'],
    [10.1, 'in 20 s'],
    [50, 'in 50 s'],
    [50.1, 'in 1 min'],
    [61, 'in 2 min'],
    [3600, 'in 60 min'],
    [3601, 'in over an hour'],
  ])('a wait of %d s reads %s: never too short', (s, text) => {
    expect(formatWait(s)).toBe(text);
  });
});

describe('what is there, and how long the rest takes (M5-54)', () => {
  const faith = (amount: number, perHour = 15, effigyCost = 100) => ({
    units: Math.round(amount * FAITH_UNITS),
    perHour,
    effigyCost,
  });

  it('the ring is full exactly when the effigy can be paid', () => {
    expect(effigyPercent(faith(0))).toBe(0);
    expect(effigyPercent(faith(50))).toBe(50);
    expect(effigyPercent({ ...faith(100), units: 100 * FAITH_UNITS - 1 })).toBe(99);
    expect(effigyPercent(faith(100))).toBe(100);
    expect(effigyPercent(faith(950))).toBe(100);
    expect(hasFaithFor(faith(5), 5)).toBe(true);
    expect(hasFaithFor({ units: 5 * FAITH_UNITS - 1 }, 5)).toBe(false);
  });

  it('tells the wait as a sentence', () => {
    expect(waitSentence(faith(15), 100, 1)).toBe('Enough in 4 min.');
    expect(waitSentence(faith(15), 100, 0)).toBe('Time stands still.');
    expect(waitSentence(faith(15, 0), 100, 0)).toBe('No faith comes in.');
  });
});
