/** Numbers of worship and prayers (M5-38), for tuning. See docs/systems/god-powers.md, "Faith". */

import { TICKS_PER_DAY, TICKS_PER_HOUR } from '../clock';

/** What worship brings. */
export const WORSHIP = {
  /**
   * What a point of worship is worth, in `FAITH_UNITS`ths of a faith, by how many there have been
   * that day in the settlement. Somebody at prayer adds their devotion (0-100) once in 50 ticks, 8
   * times in an hour of worship, so the first 800 points are one believer's whole day: 20 faith, one
   * rain or two bolts. Every further one adds less, or a village would bring a flood.
   */
  shares: [
    { upTo: 800, units: 10 },
    { upTo: 8_000, units: 2 },
    { upTo: Infinity, units: 1 },
  ],
  /** After so long without anybody at prayer the next worship is that of another day. */
  restTicks: TICKS_PER_DAY / 2,
  /**
   * Newcomers give thanks as soon as they come, and are tired: so long after their arrival worship
   * counts only so much. With the morning after it the first day brings what others do.
   */
  thanksTicks: 3 * TICKS_PER_HOUR,
  thanks: 0.15,
} as const;

/** Prayers for something. */
export const PRAYER = {
  /** Answered within so long, or not at all. */
  openTicks: TICKS_PER_DAY,
  /** Most open at a time in a settlement: voices one can know, not a list. */
  most: 2,
  /** Nobody asks for the same thing again so soon. */
  againTicks: 3 * TICKS_PER_DAY,
  /** While the village does not believe (M5-40) whoever does asks again every morning. */
  aloneTicks: 0.75 * TICKS_PER_DAY,
  /** After a prayer went unanswered nobody there asks for the same for so long. */
  quietTicks: TICKS_PER_DAY,
  /** Who feels less for the god than this (devotion) asks for nothing. */
  devotion: 20,
  /** In a dry spell they pray for rain while there is less water in the store than for so many days. */
  waterDays: 1,
} as const;
