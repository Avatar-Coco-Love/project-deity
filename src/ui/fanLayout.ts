/** Where the powers stand around the hand (M5-54). Pure, tested. */

/** Diameter of a power in the fan (CSS px). */
export const DISC_PX = 72;
/** Least distance from the middle of the hand to the middle of a power, and between two of them. */
const NEAREST_PX = 112;
const APART_PX = DISC_PX + 6;

/**
 * Middles of `count` powers from the middle of the hand (CSS px, x right, y down): a quarter circle
 * from straight above to the left of it, around a thumb in the corner. More powers, a wider arc.
 */
export function fanPlaces(count: number): readonly { readonly x: number; readonly y: number }[] {
  // One alone stands between the two ends.
  if (count === 1) return [place(NEAREST_PX, Math.PI / 4)];
  const step = Math.PI / 2 / (count - 1);
  const radius = Math.max(NEAREST_PX, APART_PX / (2 * Math.sin(step / 2)));
  return Array.from({ length: count }, (_, i) => place(radius, i * step));
}

const place = (radius: number, angle: number) => ({
  x: -Math.round(radius * Math.sin(angle)),
  y: -Math.round(radius * Math.cos(angle)),
});
