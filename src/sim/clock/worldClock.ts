/**
 * World clock: calendar and sun position as pure functions of the sim tick. No state, no
 * three.js, no DOM. Time speed (pause, fast-forward) changes how fast ticks advance, never these
 * formulas.
 *
 * Model (see docs/ARCHITECTURE.md, "Scale and world clock"):
 * - The planet is fixed in world space; the sun orbits it. Only the sun direction depends on time.
 * - A **solar day** is exactly {@link DAY_LENGTH_S} seconds at 1x ({@link TICKS_PER_DAY} ticks):
 *   the subsolar point returns to the same longitude after exactly one day. There is no separate
 *   sidereal day and no equation of time.
 * - Tick 0 is midnight at longitude 0 on the northern vernal equinox (year fraction 0).
 * - Local solar time at longitude `lon` is `timeOfDay + lon / 2pi` (mod 1): places further east
 *   (larger lon, toward +X from +Z) see noon earlier, i.e. the sun moves westward across the sky.
 * - Subsolar point: lon = 2pi * (0.5 - timeOfDay) wrapped to (-pi, pi]; lat = solar declination
 *   asin(sin(tilt) * sin(2pi * yearFraction)), so 0 at the equinoxes (fractions 0 and 0.5), +tilt
 *   at the northern summer solstice (0.25) and -tilt at the northern winter solstice (0.75). The
 *   sun direction is the unit vector to the subsolar point (the sun is infinitely far away).
 * - Seasons use northern-hemisphere names and are centred on their solstice/equinox: Spring
 *   [0.875, 0.125), Summer [0.125, 0.375), Autumn [0.375, 0.625), Winter [0.625, 0.875). The
 *   southern hemisphere has the opposite season; use {@link seasonAt} with a latitude for that.
 */

import { latLonToVec3 } from '../../shared/cubeSphere';
import { SIM_TICKS_PER_SECOND } from '../../shared/constants';
import type { Vec3 } from '../../shared/math';
import { AXIAL_TILT_RAD, declinationAt } from '../../shared/solar';
import type { Tick } from '../../shared/types';

/** Length of one solar day in seconds at 1x time speed. */
export const DAY_LENGTH_S = 960;

/** Days per year. */
export const YEAR_LENGTH_DAYS = 8;

/** Days per season (a quarter of the year). */
export const SEASON_LENGTH_DAYS = YEAR_LENGTH_DAYS / 4;

/** Axial tilt (re-exported from `shared/solar`, where climate generation can use it too). */
export { AXIAL_TILT_RAD };

/** Sim ticks per solar day (9,600 at 10 ticks/s). */
export const TICKS_PER_DAY = DAY_LENGTH_S * SIM_TICKS_PER_SECOND;

/** Sim ticks per hour of the world clock (400 at 10 ticks/s; 40 s at 1x). */
export const TICKS_PER_HOUR = TICKS_PER_DAY / 24;

/** Sim ticks per year (76,800 at 10 ticks/s). */
export const TICKS_PER_YEAR = TICKS_PER_DAY * YEAR_LENGTH_DAYS;

/** Seasons, northern-hemisphere naming. A `const` object rather than an enum (isolatedModules). */
export const Season = {
  Spring: 0,
  Summer: 1,
  Autumn: 2,
  Winter: 3,
} as const;

/** A season id, 0..3. */
export type Season = (typeof Season)[keyof typeof Season];

/** Season names indexed by {@link Season} id. */
export const SEASON_NAMES: readonly string[] = ['Spring', 'Summer', 'Autumn', 'Winter'];

/** Calendar view of a tick. Every field is a pure function of `tick`. */
export interface WorldClock {
  readonly tick: Tick;
  /** Time of day at longitude 0, in [0, 1): 0 = midnight, 0.5 = noon. */
  readonly timeOfDay: number;
  /** Whole days since tick 0 (0-based). */
  readonly dayIndex: number;
  /** Day within the year, integer in [0, YEAR_LENGTH_DAYS). */
  readonly dayOfYear: number;
  /** Year number (0-based). */
  readonly year: number;
  /** Position in the year in [0, 1): 0 vernal equinox, 0.25 northern summer solstice. */
  readonly yearFraction: number;
  /** Northern-hemisphere season. */
  readonly season: Season;
  /** Progress through the current season in [0, 1). */
  readonly seasonProgress: number;
}

/** Non-negative remainder of a / b. */
function mod(a: number, b: number): number {
  const r = a % b;
  return r < 0 ? r + b : r;
}

/** Time of day at longitude 0, in [0, 1): 0 = midnight, 0.5 = noon. */
export function timeOfDay(tick: Tick): number {
  return mod(tick, TICKS_PER_DAY) / TICKS_PER_DAY;
}

/** Local solar time of day at longitude `lonRad`, in [0, 1). East of lon 0 is ahead. */
export function localTimeOfDay(tick: Tick, lonRad: number): number {
  return mod(timeOfDay(tick) + lonRad / (2 * Math.PI), 1);
}

/** Position in the year in [0, 1): 0 vernal equinox, 0.25 northern summer solstice. */
export function yearFraction(tick: Tick): number {
  return mod(tick, TICKS_PER_YEAR) / TICKS_PER_YEAR;
}

/** Northern-hemisphere season and progress through it for a year fraction. */
function seasonOf(fraction: number): { season: Season; progress: number } {
  const shifted = mod(fraction + 0.125, 1) * 4; // Spring starts at fraction 0.875
  const index = Math.min(3, Math.floor(shifted));
  return { season: index as Season, progress: shifted - index };
}

/** Northern-hemisphere season at `tick`. */
export function season(tick: Tick): Season {
  return seasonOf(yearFraction(tick)).season;
}

/**
 * Local season at a latitude: the northern season for lat >= 0, the opposite season (half a year
 * later) in the southern hemisphere.
 */
export function seasonAt(tick: Tick, latRad: number): Season {
  const s = season(tick);
  return latRad >= 0 ? s : (((s + 2) % 4) as Season);
}

/** The day a tick lies in: whole days since tick 0 (`WorldClock.dayIndex`), below 0 before it. */
export function dayOf(tick: Tick): number {
  return Math.floor(tick / TICKS_PER_DAY);
}

/** Full calendar view of `tick`. */
export function worldClock(tick: Tick): WorldClock {
  const dayIndex = dayOf(tick);
  const fraction = yearFraction(tick);
  const { season: s, progress } = seasonOf(fraction);
  return {
    tick,
    timeOfDay: timeOfDay(tick),
    dayIndex,
    dayOfYear: mod(dayIndex, YEAR_LENGTH_DAYS),
    year: Math.floor(dayIndex / YEAR_LENGTH_DAYS),
    yearFraction: fraction,
    season: s,
    seasonProgress: progress,
  };
}

/** Solar declination (subsolar latitude) in radians at `tick`, in [-tilt, +tilt]. */
export function solarDeclination(tick: Tick): number {
  return declinationAt(yearFraction(tick));
}

/** The point on the surface where the sun is overhead, in radians (lon in (-pi, pi]). */
export function subsolarPoint(tick: Tick): { lat: number; lon: number } {
  // Local noon where timeOfDay + lon / 2pi = 0.5. timeOfDay is in [0, 1), so lon is in (-pi, pi].
  const lon = 2 * Math.PI * (0.5 - timeOfDay(tick));
  return { lat: solarDeclination(tick), lon };
}

/** Unit vector from the planet center toward the sun, in world space (planet fixed). */
export function sunDirection(tick: Tick): Vec3 {
  const { lat, lon } = subsolarPoint(tick);
  return latLonToVec3(lat, lon);
}

/**
 * Sine of the sun's altitude above the horizon for a given sun direction at the surface direction
 * (x, y, z) (need not be unit length; must be non-zero). 1 = overhead, 0 = on the horizon,
 * negative = below it (night). Use this in hot loops with a precomputed {@link sunDirection}.
 */
export function solarElevationFor(sun: Vec3, x: number, y: number, z: number): number {
  const len = Math.hypot(x, y, z);
  return (sun.x * x + sun.y * y + sun.z * z) / len;
}

/** Sine of the sun's altitude above the horizon at surface direction (x, y, z) at `tick`. */
export function solarElevation(tick: Tick, x: number, y: number, z: number): number {
  return solarElevationFor(sunDirection(tick), x, y, z);
}
