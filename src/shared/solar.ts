/**
 * Pure solar geometry shared by the world clock (`sim/clock`) and planet climate
 * (`world/planet/climate`). It lives in `shared` because `world` must not depend on `sim`.
 * No state, no three.js, no DOM. See docs/ARCHITECTURE.md, "Scale and world clock" and "Climate".
 */

import { degToRad } from './math';

/** Axial tilt (obliquity) in degrees. */
export const AXIAL_TILT_DEG = 23.44;

/** Axial tilt in radians. */
export const AXIAL_TILT_RAD = degToRad(AXIAL_TILT_DEG);

/** Solar constant (top-of-atmosphere irradiance at normal incidence), W/m^2. */
export const SOLAR_CONSTANT = 1361;

/**
 * Year fraction at the centre of each season, indexed by the `sim/clock` `Season` id
 * (Spring 0, Summer 1, Autumn 2, Winter 3; northern naming): the vernal equinox, northern summer
 * solstice, autumnal equinox and northern winter solstice.
 */
export const SEASON_CENTRE_YEAR_FRACTIONS: readonly number[] = [0, 0.25, 0.5, 0.75];

/**
 * Solar declination (subsolar latitude, radians) at a year fraction (0 = vernal equinox,
 * 0.25 = northern summer solstice): `asin(sin(tilt) * sin(2pi * f))`. Circular orbit.
 */
export function declinationAt(yearFraction: number, tiltRad: number = AXIAL_TILT_RAD): number {
  return Math.asin(Math.sin(tiltRad) * Math.sin(2 * Math.PI * yearFraction));
}

/**
 * Daily-mean top-of-atmosphere insolation (W/m^2) at latitude `lat` for solar declination `decl`
 * (both radians), circular orbit:
 * `Q = S0 / pi * (h0 sin(lat) sin(decl) + cos(lat) cos(decl) sin(h0))`, with the sunset hour
 * angle `cos(h0) = -tan(lat) tan(decl)` clamped to [-1, 1]: h0 = pi in polar day, 0 in polar night.
 */
export function dailyMeanInsolation(
  lat: number,
  decl: number,
  solarConstant: number = SOLAR_CONSTANT,
): number {
  const sl = Math.sin(lat);
  const cl = Math.cos(lat);
  const sd = Math.sin(decl);
  const cd = Math.cos(decl);
  // -tan(lat) tan(decl) without dividing by cos(lat) (exact at the poles).
  const num = -sl * sd;
  const den = cl * cd;
  let h0: number;
  if (num >= den)
    h0 = 0; // polar night
  else if (num <= -den)
    h0 = Math.PI; // polar day
  else h0 = Math.acos(num / den);
  const q = (solarConstant / Math.PI) * (h0 * sl * sd + cl * cd * Math.sin(h0));
  return q > 0 ? q : 0;
}
