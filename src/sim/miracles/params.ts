/** The tuning of the miracles (M4-04, M5-37). */

import { TICKS_PER_YEAR } from '../clock';

/** Raising and lowering land: one dab of the brush. */
export const SHAPE_LAND = {
  /** Radius of the brush (metres, great circle). */
  radiusM: 80,
  /** Height of one dab at its centre (metres). */
  stepM: 8,
  /** Whole faith per dab. */
  cost: 5,
  /** A dab this near an earlier edit moves onto its centre, to be added to it or folded (metres). */
  mergeM: 27,
  /** Most edits kept: enough to reshape ~1.5 km^2 completely, at 40 bytes each. */
  maxEdits: 2048,
  /** A dab that would move the ground at its target by less than this (metres) is refused. */
  minEffectM: 1,
  /** The rim of the brush stays this far (metres) from the middle of an effigy: its foot. */
  effigyFootM: 12,
} as const;

/** A shower (M5-37). */
export const RAIN = {
  /** Whole faith: the 50 a new god has left after the first effigy pay for two, which end a dry spell. */
  cost: 20,
  /** Metres from its middle to its edge, along the ground. */
  radiusM: 300,
  /**
   * It ends with the fourth report of an hour after it began (3 to 4 h), so every shower wets the
   * ground alike, and the settlement knows that it is over in the tick in which it is.
   */
  reports: 4,
  /** What it adds to each of them, in percent of the normal rain: together ~0.2 of `Sky.wetness`. */
  percent: 220,
  /** Most at a time: far more than anyone pays for. */
  most: 32,
} as const;

/** Lightning, of the god and of storms (M5-37). */
export const LIGHTNING = {
  /** Whole faith: half a shower. */
  cost: 10,
  /** It seeks the hut that stands nearer than this to where it was sent (metres from its foot). */
  seeksM: 3,
  /** Within this of the middle of a settlement it strikes there, for the story (metres). */
  villageM: 250,
  /** How long the ground and a hut are black: a year. */
  blackTicks: TICKS_PER_YEAR,
  /** Most black places kept; the oldest give way. */
  most: 32,
  storm: {
    /** Chance of a bolt near a settlement in an hour of storm: a storm lasts 12, so most have one. */
    perHour: 0.08,
    /** Share of those that hit a hut. */
    huts: 0.35,
    /** Else it strikes so far from the middle of the settlement (metres, from and to). */
    awayM: [45, 200],
  },
} as const;
