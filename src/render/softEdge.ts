/** Edges without a corner (M5-64): pure functions of a value, so a way there and back is the same. */

/**
 * `value`, but never below `least`: from `band` above that on it rises softly instead, and reaches
 * `least` only `band` below it. Smooth in value and slope; unchanged above the band.
 */
export function softFloor(value: number, least: number, band: number): number {
  const over = value - least;
  if (over >= band) return value;
  if (!(over > -band)) return least;
  return least + (over + band) ** 2 / (4 * band);
}

/** How hard {@link softLevel} turns: larger = longer unchanged, then a sharper bend. */
const BEND = 4;

/** `value`, nearly unchanged while small, and never farther from 0 than `most`. */
export function softLevel(value: number, most: number): number {
  if (!(most > 0)) return 0;
  return value / (1 + Math.abs(value / most) ** BEND) ** (1 / BEND);
}

/** The value for which {@link softLevel} gives `level`; for one at the edge or beyond, a large one. */
export function unsoftLevel(level: number, most: number): number {
  if (!(most > 0)) return 0;
  const share = Math.min(Math.abs(level) / most, 0.98);
  return Math.sign(level) * most * (share / (1 - share ** BEND) ** (1 / BEND));
}
