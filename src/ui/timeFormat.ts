/**
 * Time widget text (M2-08), pure and tested: the clock as the player reads it at the view centre
 * (the point under the camera). Time of day is local solar time at that longitude (24 h, a
 * sundial: rotating the planet changes it), the date is the local day (it rolls over at local
 * midnight), and the season is the local one (opposite in the southern hemisphere). See
 * docs/ARCHITECTURE.md, "Day/night and seasons".
 */

import {
  SEASON_NAMES,
  TICKS_PER_DAY,
  YEAR_LENGTH_DAYS,
  localTimeOfDay,
  seasonAt,
} from '../sim/clock';

/** What the time widget shows. */
export interface ClockDisplay {
  /** Local solar time, `HH:MM` (24 h). */
  readonly time: string;
  /** Local season name. */
  readonly season: string;
  /** `Day D · Year Y` (1-based day of the year and year). */
  readonly date: string;
}

const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n));

/** Local `HH:MM` for a time of day in [0, 1) (minutes rounded down, so 23:59 never shows 24:00). */
export function formatTimeOfDay(fraction: number): string {
  const minutes = Math.floor((((fraction % 1) + 1) % 1) * 1440 + 1e-6) % 1440;
  return `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
}

/** The widget text at (possibly fractional) `tick` for a viewer at `lat`, `lon` (radians). */
export function clockDisplay(tick: number, lat: number, lon: number): ClockDisplay {
  const localDay = Math.max(0, Math.floor(tick / TICKS_PER_DAY + lon / (2 * Math.PI)));
  const dayOfYear = localDay % YEAR_LENGTH_DAYS;
  const year = Math.floor(localDay / YEAR_LENGTH_DAYS);
  return {
    time: formatTimeOfDay(localTimeOfDay(tick, lon)),
    season: SEASON_NAMES[seasonAt(tick, lat)] as string,
    date: `Day ${dayOfYear + 1} \u00b7 Year ${year + 1}`,
  };
}
