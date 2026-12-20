import { describe, expect, it } from 'vitest';
import { TICKS_PER_DAY, TICKS_PER_YEAR } from '../../src/sim/clock';
import { DEFAULT_START_TICK } from '../../src/sim/sim';
import { clockDisplay, formatTimeOfDay } from '../../src/ui/timeFormat';

describe('time widget text', () => {
  it('formats a time of day as 24 h HH:MM', () => {
    expect(formatTimeOfDay(0)).toBe('00:00');
    expect(formatTimeOfDay(0.5)).toBe('12:00');
    expect(formatTimeOfDay(14.5 / 24)).toBe('14:30');
    expect(formatTimeOfDay(0.99999)).toBe('23:59');
    expect(formatTimeOfDay(1.25)).toBe('06:00');
  });

  it('shows local time, local season and the local date at the view centre', () => {
    // Start: 07:40 at lon 0 on the northern summer solstice (day 3 of year 1).
    expect(clockDisplay(DEFAULT_START_TICK, 0.3, 0)).toEqual({
      time: '07:40',
      season: 'Summer',
      date: 'Day 3 \u00b7 Year 1',
    });
    // 90 degrees east is 6 hours ahead; the southern hemisphere has the opposite season.
    const east = clockDisplay(DEFAULT_START_TICK, -0.5, Math.PI / 2);
    expect(east.time).toBe('13:40');
    expect(east.season).toBe('Winter');
    // Local date rolls over at local midnight: 20:00 at lon 0 is 02:00 the next day at 90 E.
    const evening = 2 * TICKS_PER_DAY + (20 / 24) * TICKS_PER_DAY;
    expect(clockDisplay(evening, 0, 0).date).toBe('Day 3 \u00b7 Year 1');
    expect(clockDisplay(evening, 0, Math.PI / 2).date).toBe('Day 4 \u00b7 Year 1');
    expect(clockDisplay(TICKS_PER_YEAR + 1, 0, 0).date).toBe('Day 1 \u00b7 Year 2');
    expect(clockDisplay(0, 0, -Math.PI / 2).date).toBe('Day 1 \u00b7 Year 1'); // never day 0
  });
});
