import { describe, expect, it } from 'vitest';
import { SIM_TICKS_PER_SECOND } from '../../../src/shared/constants';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import { degToRad, dot, length } from '../../../src/shared/math';
import {
  AXIAL_TILT_RAD,
  DAY_LENGTH_S,
  SEASON_LENGTH_DAYS,
  Season,
  TICKS_PER_DAY,
  TICKS_PER_YEAR,
  YEAR_LENGTH_DAYS,
  localTimeOfDay,
  season,
  seasonAt,
  solarDeclination,
  solarElevation,
  solarElevationFor,
  subsolarPoint,
  sunDirection,
  timeOfDay,
  worldClock,
} from '../../../src/sim/clock';

/** Tick at a given year fraction (exact for multiples of 1/TICKS_PER_YEAR). */
const atYear = (f: number): number => Math.round(f * TICKS_PER_YEAR);
const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

describe('world clock constants', () => {
  it('match the design decisions', () => {
    expect(DAY_LENGTH_S).toBe(960);
    expect(YEAR_LENGTH_DAYS).toBe(8);
    expect(SEASON_LENGTH_DAYS).toBe(2);
    expect(AXIAL_TILT_RAD).toBeCloseTo(degToRad(23.44), 15);
    expect(TICKS_PER_DAY).toBe(DAY_LENGTH_S * SIM_TICKS_PER_SECOND);
    expect(TICKS_PER_YEAR).toBe(TICKS_PER_DAY * YEAR_LENGTH_DAYS);
  });
});

describe('calendar', () => {
  it('starts at midnight, day 0, year 0, on the vernal equinox', () => {
    const c = worldClock(0);
    expect(c).toMatchObject({ tick: 0, timeOfDay: 0, dayIndex: 0, dayOfYear: 0, year: 0 });
    expect(c.yearFraction).toBe(0);
    expect(c.season).toBe(Season.Spring);
  });

  it('time of day is a fraction of the day at longitude 0', () => {
    expect(timeOfDay(TICKS_PER_DAY / 2)).toBe(0.5);
    expect(timeOfDay(TICKS_PER_DAY / 4)).toBe(0.25);
    expect(timeOfDay(TICKS_PER_DAY)).toBe(0);
    expect(timeOfDay(TICKS_PER_DAY - 1)).toBeLessThan(1);
    expect(timeOfDay(37 * TICKS_PER_DAY + 2400)).toBe(0.25);
  });

  it('counts days, day of year and years', () => {
    const t = 3 * TICKS_PER_YEAR + 5 * TICKS_PER_DAY + 123;
    const c = worldClock(t);
    expect(c.dayIndex).toBe(3 * YEAR_LENGTH_DAYS + 5);
    expect(c.dayOfYear).toBe(5);
    expect(c.year).toBe(3);
    expect(c.yearFraction).toBeCloseTo((5 * TICKS_PER_DAY + 123) / TICKS_PER_YEAR, 15);
    expect(worldClock(TICKS_PER_YEAR - 1).year).toBe(0);
    expect(worldClock(TICKS_PER_YEAR - 1).dayOfYear).toBe(YEAR_LENGTH_DAYS - 1);
    expect(worldClock(TICKS_PER_YEAR).year).toBe(1);
  });

  it('seasons are centred on solstices and equinoxes (northern naming)', () => {
    expect(season(atYear(0))).toBe(Season.Spring);
    expect(season(atYear(0.124))).toBe(Season.Spring);
    expect(season(atYear(0.125))).toBe(Season.Summer);
    expect(season(atYear(0.25))).toBe(Season.Summer);
    expect(season(atYear(0.375))).toBe(Season.Autumn);
    expect(season(atYear(0.5))).toBe(Season.Autumn);
    expect(season(atYear(0.625))).toBe(Season.Winter);
    expect(season(atYear(0.75))).toBe(Season.Winter);
    expect(season(atYear(0.875))).toBe(Season.Spring);
    expect(season(TICKS_PER_YEAR - 1)).toBe(Season.Spring);
    expect(worldClock(atYear(0.25)).seasonProgress).toBeCloseTo(0.5, 12);
    expect(worldClock(atYear(0.125)).seasonProgress).toBe(0);
  });

  it('each season lasts SEASON_LENGTH_DAYS', () => {
    const counts = [0, 0, 0, 0];
    for (let t = 0; t < TICKS_PER_YEAR; t += 60) counts[season(t)] = (counts[season(t)] ?? 0) + 60;
    for (const c of counts) expect(c).toBe(SEASON_LENGTH_DAYS * TICKS_PER_DAY);
  });

  it('southern hemisphere has the opposite season', () => {
    const t = atYear(0.25);
    expect(seasonAt(t, 0.5)).toBe(Season.Summer);
    expect(seasonAt(t, -0.5)).toBe(Season.Winter);
    expect(seasonAt(atYear(0), -0.1)).toBe(Season.Autumn);
  });
});

describe('sun', () => {
  it('subsolar latitude is 0 at the equinoxes and +-tilt at the solstices', () => {
    expect(subsolarPoint(atYear(0)).lat).toBeCloseTo(0, 12);
    expect(subsolarPoint(atYear(0.5)).lat).toBeCloseTo(0, 12);
    expect(subsolarPoint(atYear(0.25)).lat).toBeCloseTo(AXIAL_TILT_RAD, 12);
    expect(subsolarPoint(atYear(0.75)).lat).toBeCloseTo(-AXIAL_TILT_RAD, 12);
    for (let t = 0; t < TICKS_PER_YEAR; t += 997) {
      expect(Math.abs(solarDeclination(t))).toBeLessThanOrEqual(AXIAL_TILT_RAD + 1e-12);
    }
  });

  it('sun direction is a unit vector toward the subsolar point', () => {
    for (let t = 0; t < 2 * TICKS_PER_YEAR; t += 4321) {
      const s = sunDirection(t);
      const p = subsolarPoint(t);
      expect(length(s)).toBeCloseTo(1, 12);
      expect(dot(s, latLonToVec3(p.lat, p.lon))).toBeCloseTo(1, 12);
      expect(p.lon).toBeGreaterThan(-Math.PI);
      expect(p.lon).toBeLessThanOrEqual(Math.PI);
    }
  });

  it('local noon puts the sun overhead at the subsolar latitude', () => {
    const base = atYear(0.3);
    for (const lonDeg of [-170, -90, -12.5, 0, 45, 90, 179]) {
      const lon = degToRad(lonDeg);
      // Tick of local noon on this day at this longitude.
      const tod = (((0.5 - lon / (2 * Math.PI)) % 1) + 1) % 1;
      const t = base - (base % TICKS_PER_DAY) + tod * TICKS_PER_DAY; // fractional tick is fine
      expect(localTimeOfDay(t, lon)).toBeCloseTo(0.5, 9);
      const p = subsolarPoint(t);
      expect(wrapAngle(p.lon - lon)).toBeCloseTo(0, 9);
      const overhead = latLonToVec3(p.lat, lon);
      expect(solarElevation(t, overhead.x, overhead.y, overhead.z)).toBeCloseTo(1, 9);
    }
  });

  it('local midnight at the equator on an equinox puts the sun at the nadir', () => {
    const p = latLonToVec3(0, 0);
    expect(solarElevation(0, p.x, p.y, p.z)).toBeCloseTo(-1, 12);
  });

  it('sunrise and sunset at the equator on an equinox are at 0.25 and 0.75', () => {
    const p = latLonToVec3(0, 0);
    expect(solarElevation(TICKS_PER_DAY / 4, p.x, p.y, p.z)).toBeCloseTo(0, 12);
    expect(solarElevation((3 * TICKS_PER_DAY) / 4, p.x, p.y, p.z)).toBeCloseTo(0, 12);
    expect(solarElevation(TICKS_PER_DAY / 4 + 10, p.x, p.y, p.z)).toBeGreaterThan(0);
    expect(solarElevation(TICKS_PER_DAY / 4 - 10, p.x, p.y, p.z)).toBeLessThan(0);
  });

  it('day length is exact: the sun returns to the same longitude after one day', () => {
    for (const t of [0, 1234, atYear(0.4) + 77]) {
      const a = subsolarPoint(t).lon;
      const b = subsolarPoint(t + DAY_LENGTH_S * SIM_TICKS_PER_SECOND).lon;
      expect(wrapAngle(b - a)).toBeCloseTo(0, 12);
    }
  });

  it('places further east see noon earlier (the sun moves westward)', () => {
    const t = 1000;
    expect(localTimeOfDay(t, degToRad(90))).toBeCloseTo(timeOfDay(t) + 0.25, 12);
    const a = subsolarPoint(t).lon;
    const b = subsolarPoint(t + 100).lon;
    expect(wrapAngle(b - a)).toBeLessThan(0); // subsolar longitude decreases (moves west)
    // Seen from lon +90 (east), noon arrives a quarter day before it does at lon 0.
    const noonAt0 = TICKS_PER_DAY / 2;
    const noonAtEast = noonAt0 - TICKS_PER_DAY / 4;
    expect(wrapAngle(subsolarPoint(noonAtEast).lon - degToRad(90))).toBeCloseTo(0, 12);
    expect(subsolarPoint(noonAt0).lon).toBeCloseTo(0, 12);
  });

  it('northern summer: high latitudes have more daylight than in winter', () => {
    const p = latLonToVec3(degToRad(60), degToRad(30));
    const daylight = (yearF: number): number => {
      let lit = 0;
      const start = atYear(yearF) - (atYear(yearF) % TICKS_PER_DAY);
      for (let i = 0; i < TICKS_PER_DAY; i += 10) {
        if (solarElevation(start + i, p.x, p.y, p.z) > 0) lit++;
      }
      return lit;
    };
    expect(daylight(0.25)).toBeGreaterThan(daylight(0.75) * 2);
  });

  it('solarElevationFor accepts non-unit directions', () => {
    const s = sunDirection(5000);
    expect(solarElevationFor(s, s.x * 3, s.y * 3, s.z * 3)).toBeCloseTo(1, 12);
  });

  it('is a pure function of the tick', () => {
    const ticks = [0, 1, 9599, 9600, 76799, 76800, 1e7 + 3];
    const first = ticks.map((t) => [worldClock(t), sunDirection(t), subsolarPoint(t)]);
    const shuffled = [...ticks]
      .reverse()
      .map((t) => [worldClock(t), sunDirection(t), subsolarPoint(t)]);
    expect(shuffled.reverse()).toEqual(first);
    // Periodic: one full year later the sun is in the same place.
    for (const t of ticks) {
      const a = sunDirection(t);
      const b = sunDirection(t + TICKS_PER_YEAR);
      expect(b.x).toBeCloseTo(a.x, 9);
      expect(b.y).toBeCloseTo(a.y, 9);
      expect(b.z).toBeCloseTo(a.z, 9);
    }
  });
});
