/** Which tree a finger is on (M5-59): pure, tested. */

/** A tree on the page, CSS px. */
export interface TreeOnPage {
  readonly footX: number;
  readonly footY: number;
  readonly topX: number;
  readonly topY: number;
  /** Half the width of its crown. */
  readonly wide: number;
}

/** Smaller ones nobody can mean (px). */
export const TREE_LEAST_PX = 12;
/** A thin tree is as wide as this on each side for a finger (px). */
export const TREE_TOUCH_PX = 9;

/** How far (px) the finger is from the middle of the tree, foot to top; Infinity: it is not on it. */
export function treeUnder({ footX, footY, topX, topY, wide }: TreeOnPage, x: number, y: number) {
  const [dx, dy] = [topX - footX, topY - footY];
  const tall = Math.hypot(dx, dy);
  // Seen from above it is only its crown.
  if (Math.max(tall, 2 * wide) < TREE_LEAST_PX) return Infinity;
  const along = tall > 0 ? ((x - footX) * dx + (y - footY) * dy) / (tall * tall) : 0;
  const t = Math.min(1, Math.max(0, along));
  const px = Math.hypot(x - footX - t * dx, y - footY - t * dy);
  return px <= Math.max(wide, TREE_TOUCH_PX) ? px : Infinity;
}
