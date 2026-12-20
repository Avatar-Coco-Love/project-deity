import { describe, expect, it } from 'vitest';
import { degToRad } from '../../src/shared/math';
import {
  AXIAL_TILT_RAD,
  SEASON_CENTRE_YEAR_FRACTIONS,
  SOLAR_CONSTANT,
  dailyMeanInsolation,
  declinationAt,
} from '../../src/shared/solar';
import { Season, TICKS_PER_YEAR, season, solarDeclination } from '../../src/sim/clock';

describe('solar geometry', () => {
  it('declination is 0 at the equinoxes and +-tilt at the solstices', () => {
    expect(declinationAt(0)).toBeCloseTo(0, 15);
    expect(declinationAt(0.5)).toBeCloseTo(0, 12);
    expect(declinationAt(0.25)).toBeCloseTo(AXIAL_TILT_RAD, 15);
    expect(declinationAt(0.75)).toBeCloseTo(-AXIAL_TILT_RAD, 15);
  });

  it('matches the world clock', () => {
    for (const f of [0, 0.1, 0.25, 0.4, 0.75, 0.9]) {
      const tick = Math.round(f * TICKS_PER_YEAR);
      expect(solarDeclination(tick)).toBe(declinationAt(tick / TICKS_PER_YEAR));
    }
  });

  it('season centres are in the matching sim/clock season', () => {
    const ids = [Season.Spring, Season.Summer, Season.Autumn, Season.Winter];
    ids.forEach((id, i) => {
      const f = SEASON_CENTRE_YEAR_FRACTIONS[i] as number;
      expect(season(Math.round(f * TICKS_PER_YEAR))).toBe(id);
    });
  });

  it('daily-mean insolation matches known values', () => {
    // Equator at an equinox: S0 / pi.
    expect(dailyMeanInsolation(0, 0)).toBeCloseTo(SOLAR_CONSTANT / Math.PI, 9);
    // Pole in polar day: sun at constant altitude decl -> S0 sin(decl).
    expect(dailyMeanInsolation(Math.PI / 2, AXIAL_TILT_RAD)).toBeCloseTo(
      SOLAR_CONSTANT * Math.sin(AXIAL_TILT_RAD),
      9,
    );
    // Polar night.
    expect(dailyMeanInsolation(Math.PI / 2, -AXIAL_TILT_RAD)).toBe(0);
    expect(dailyMeanInsolation(degToRad(80), -AXIAL_TILT_RAD)).toBe(0);
    // Hemisphere symmetry.
    expect(dailyMeanInsolation(degToRad(40), 0.3)).toBeCloseTo(
      dailyMeanInsolation(degToRad(-40), -0.3),
      12,
    );
    // Summer pole gets more daily insolation than the equator at the solstice.
    expect(dailyMeanInsolation(Math.PI / 2, AXIAL_TILT_RAD)).toBeGreaterThan(
      dailyMeanInsolation(0, AXIAL_TILT_RAD),
    );
  });

  it('is continuous across the polar day/night boundary', () => {
    const d = AXIAL_TILT_RAD;
    const edge = Math.PI / 2 - d; // polar night starts here in the winter hemisphere
    const a = dailyMeanInsolation(-(edge - 1e-7), d);
    const b = dailyMeanInsolation(-(edge + 1e-7), d);
    expect(Math.abs(a - b)).toBeLessThan(1e-3);
    const c = dailyMeanInsolation(edge - 1e-7, d);
    const e = dailyMeanInsolation(edge + 1e-7, d);
    expect(Math.abs(c - e)).toBeLessThan(1e-3);
  });
});
