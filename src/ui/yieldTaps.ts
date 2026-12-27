/**
 * A tap on the world opens its card at once, and the card may cover the very place. The second tap
 * of a double tap is still meant for the world (M5-53), so a card lets taps through until that time
 * is over. It is seen as fast as before, and nobody presses a button of it that soon.
 */

import { TAP } from '../render/cameraFeel';

const waiting = new WeakMap<HTMLElement, number>();

export function yieldTaps(card: HTMLElement, forMs: number = TAP.doubleMs): void {
  window.clearTimeout(waiting.get(card));
  card.style.pointerEvents = 'none';
  waiting.set(
    card,
    window.setTimeout(() => {
      card.style.pointerEvents = 'auto';
    }, forMs),
  );
}
