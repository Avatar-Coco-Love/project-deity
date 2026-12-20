import { describe, expect, it } from 'vitest';
import { degToRad } from '../../src/shared/math';
import {
  AXIAL_TILT_RAD,
  SEASON_CENTRE_YEAR_FRACTIONS,
  SOLAR_CONSTANT,
  dailyMeanInsolation,
  declinationAt,
  seasonBlendWeights,
  seasonTrendWeights,
  seasonalValue,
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

describe('season blend (M2-08)', () => {
  const sum = (w: ArrayLike<number>): number => Array.from(w).reduce((a, b) => a + b, 0);

  it('is exactly one season at its centre and blends linearly between centres', () => {
    SEASON_CENTRE_YEAR_FRACTIONS.forEach((f, s) => {
      const w = Array.from(seasonBlendWeights(f));
      expect(w).toEqual([0, 1, 2, 3].map((k) => (k === s ? 1 : 0)));
    });
    expect(Array.from(seasonBlendWeights(0.125))).toEqual([0.5, 0.5, 0, 0]);
    expect(Array.from(seasonBlendWeights(0.9375))).toEqual([0.75, 0, 0, 0.25]); // winter -> spring
    expect(Array.from(seasonBlendWeights(-0.0625))).toEqual([0.75, 0, 0, 0.25]); // wraps
    for (let f = 0; f < 1; f += 0.01) {
      const w = seasonBlendWeights(f);
      expect(sum(w)).toBeCloseTo(1, 12);
      expect(Math.min(...Array.from(w))).toBeGreaterThanOrEqual(0);
    }
  });

  it('is continuous through the year (no jumps at season centres or the year wrap)', () => {
    const v = (f: number): number => seasonalValue(2, 14, 8, -6, f);
    for (let f = 0; f <= 1; f += 1 / 512) {
      expect(Math.abs(v(f + 1e-6) - v(f))).toBeLessThan(1e-3);
    }
    expect(v(0)).toBe(2);
    expect(v(0.25)).toBe(14);
    expect(v(0.375)).toBe(11);
    expect(v(1)).toBe(2);
  });

  it('trend weights give the change over the quarter year around now', () => {
    const t = [2, 14, 8, -6];
    const dot = (w: ArrayLike<number>): number =>
      t.reduce((a, x, k) => a + x * (w[k] as number), 0);
    for (let f = 0; f < 1; f += 0.05) {
      const expected =
        seasonalValue(2, 14, 8, -6, f + 0.125) - seasonalValue(2, 14, 8, -6, f - 0.125);
      expect(dot(seasonTrendWeights(f))).toBeCloseTo(expected, 9);
      expect(sum(seasonTrendWeights(f))).toBeCloseTo(0, 12);
    }
    // Cooling through autumn (northern), warming through spring.
    expect(dot(seasonTrendWeights(0.5))).toBeLessThan(0);
    expect(dot(seasonTrendWeights(0))).toBeGreaterThan(0);
  });
});
