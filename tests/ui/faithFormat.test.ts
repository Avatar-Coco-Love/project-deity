import { describe, expect, it } from 'vitest';
import type { TimeSpeed } from '../../src/shared/commands';
import { TICKS_PER_DAY, type WorshipView } from '../../src/sim';
import { FAITH_UNITS } from '../../src/sim/faith';
import {
  faithGoal,
  faithOffer,
  goalPercent,
  faithWait,
  formatFaith,
  formatFaithRate,
  formatWait,
  hasFaithFor,
  nextPrayerText,
  waitSentence,
  worshipText,
} from '../../src/ui/faithFormat';

/** What the readout shows while the god can raise effigies. */
const effigyOffer = (
  f: Parameters<typeof faithOffer>[0] & { effigyCost: number },
  speed: TimeSpeed,
) => faithOffer(f, faithGoal(true, f.effigyCost), speed);
const effigyPercent = (f: { units: number; effigyCost: number }) =>
  goalPercent(f, faithGoal(true, f.effigyCost));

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

describe('where faith comes from (M5-38)', () => {
  const worship = (over: Partial<WorshipView> = {}): { readonly worship: WorshipView } => ({
    worship: {
      ...{ praying: 0, visiting: 0, units: 80 * FAITH_UNITS, isNew: false, hasPrayed: true },
      next: [{ ticks: 4000, units: 80 * FAITH_UNITS, daily: 80 * FAITH_UNITS }],
      ...over,
    },
  });
  const income = (amount: number) => ({
    ...{ units: amount * FAITH_UNITS, perHour: 1 },
    ...worship(),
  });

  it('says who prays and what it brought', () => {
    expect(worshipText(worship({ praying: 31, units: 42.7 * FAITH_UNITS }))).toBe(
      'Worship: 31 pray now, +42 so far',
    );
    expect(worshipText(worship())).toBe('Worship: +80 at the last prayer');
    expect(worshipText(worship({ units: 0, next: [], hasPrayed: false }))).toBe(
      'Worship: nobody prays to you yet',
    );
  });

  it('names a lone believer at the effigy, and no faith where none has come (M5-40)', () => {
    const first = { units: 0, next: [] };
    expect(worshipText(worship({ ...first, visiting: 1 }))).toBe('Worship: 1 prays now');
    expect(worshipText(worship({ ...first, praying: 1 }))).toBe('Worship: 1 prays now');
    expect(worshipText(worship({ praying: 1, visiting: 1, units: 2 * FAITH_UNITS }))).toBe(
      'Worship: 2 pray now, +2 so far',
    );
    // They have gone, and no worship is over yet.
    expect(worshipText(worship(first))).toBe('Worship: nobody is praying right now');
    // Outside the hour the last worship is over.
    expect(worshipText(worship({ visiting: 1 }))).toBe('Worship: 1 prays now');
  });

  it('says when they pray next, only while that is ahead', () => {
    expect(nextPrayerText(worship(), 1)).toMatch(/^Next prayer in about \d+ min$/);
    expect(nextPrayerText(worship(), 0)).toBeNull();
    expect(nextPrayerText(worship({ praying: 3 }), 1)).toBeNull();
    expect(nextPrayerText(worship({ next: [] }), 1)).toBeNull();
  });

  it('counts on the next prayers for the wait, and on the effigies when they are enough', () => {
    // 10 come in with the effigy until the prayer is over, 80 with it.
    expect(faithWait(income(20), 100)).toEqual({ ticks: 4000, about: true });
    expect(faithWait(income(95), 100)).toEqual({ ticks: 2000, about: false });
    // 100 more than one morning gives: the next one.
    expect(faithWait(income(0), 150)).toEqual({ ticks: 4000 + TICKS_PER_DAY, about: true });
    expect(faithWait(income(100), 100)).toEqual({ ticks: 0, about: false });
    // Between two mornings the effigies bring the rest: 5 are missing at 4000.
    expect(faithWait(income(5), 100)).toEqual({ ticks: 6000, about: true });
    expect(waitSentence(income(20), 100, 1)).toBe('Enough in about 7 min.');
  });

  it('names no time while nobody knows what the people will give', () => {
    const fresh = { ...income(60), ...worship({ praying: 24, isNew: true, next: [] }) };
    expect(waitSentence(fresh, 100, 1)).toBe('Too early to say when.');
    expect(effigyOffer({ ...fresh, effigyCost: 100 }, 1).when).toBe('too early to say when');
    expect(effigyOffer({ ...fresh, effigyCost: 60 }, 1).when).toBe('can be raised now');
    expect(effigyOffer({ ...fresh, effigyCost: 100 }, 0).when).toBe('waits while paused');
  });
});

describe('what faith is gathered for (M5-40)', () => {
  it('is a shower while the god can raise no effigy', () => {
    const goal = faithGoal(false, 100);
    const income = { units: 10 * FAITH_UNITS, perHour: 1 };
    expect(faithOffer(income, goal, 1)).toMatchObject({ cost: 'Rain: 20 faith', ready: false });
    expect(goalPercent(income, goal)).toBe(50);
    expect(faithOffer({ ...income, units: 20 * FAITH_UNITS }, goal, 1)).toEqual({
      cost: 'Rain: 20 faith',
      when: 'can fall now',
      ready: true,
    });
  });
});
