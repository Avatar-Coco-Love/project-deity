/**
 * What a finger that moves up or down on the card of a person wants (M5-09): the full sheet, the
 * small card, or none of them. Inside the text a finger scrolls first: only from its end a swipe goes
 * on. Pure, tested.
 */

export interface SwipeStart {
  readonly x: number;
  readonly y: number;
  /** The full sheet is open, not the small card. */
  readonly isFull: boolean;
  /** On the title and its buttons, which do not scroll. */
  readonly onHead: boolean;
  /** In the text, which was scrolled to its top or its end when the finger came down. */
  readonly isAtTop: boolean;
  readonly isAtEnd: boolean;
}

/** A shorter way is a tap or a change of mind (CSS px). */
export const SWIPE_PX = 48;
/** The card follows the finger by this share of its way, as something that resists. */
const FOLLOWS = 0.4;
const MOST_PX = 90;

type Point = Pick<SwipeStart, 'x' | 'y'>;

/** Which way leads on from there, for a finger that went `dy` down. */
function goalOf(
  { isFull, onHead, isAtTop, isAtEnd }: SwipeStart,
  dy: number,
): 'expand' | 'collapse' | 'close' | null {
  if (dy < 0) return !isFull && (onHead || isAtEnd) ? 'expand' : null;
  if (isFull) return onHead || isAtTop ? 'collapse' : null;
  // From the text of the small card nothing is closed: whoever reads scrolls back too far.
  return onHead ? 'close' : null;
}

/** What the finger wanted that is lifted at `to`; null: nothing. */
export function swipeOf(from: SwipeStart, to: Point): 'expand' | 'collapse' | 'close' | null {
  const dy = to.y - from.y;
  if (Math.abs(dy) < SWIPE_PX || Math.abs(dy) < 1.2 * Math.abs(to.x - from.x)) return null;
  return goalOf(from, dy);
}

/** How far the card is drawn from its place meanwhile (CSS px, down). */
export function dragOf(from: SwipeStart, to: Point): number {
  const dy = to.y - from.y;
  if (goalOf(from, dy) === null) return 0;
  return Math.max(-MOST_PX, Math.min(MOST_PX, Math.round(FOLLOWS * dy)));
}
