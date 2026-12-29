/**
 * Says why the camera rises no higher (M5-45) when the player pushes against the limit of the rank
 * (M5-39), and not again for a while. Pure, tested.
 */

import type { Rank } from '../sim/rank';
import type { EffigyPromptView } from './effigyFlow';
import { LIMIT_TEXT } from './guideText';

export const LIMIT_NOTE = {
  /** Only who wanted this much more in one go (steps of e: 0.25 = a quarter higher) hears of it. */
  push: 0.25,
  /** Pushes further apart than this (ms) do not add up. */
  restMs: 1500,
  showMs: 5000,
  /** Not again for so long after it began (ms). */
  againMs: 60_000,
} as const;

export class LimitNote {
  #seen = 0;
  #pushed = 0;
  #pushedAt = -Infinity;
  #toldAt = -Infinity;

  /** `heldBack`: `PlanetScene.heldBack`. Call every frame. */
  update(heldBack: number, nowMs: number): void {
    const more = heldBack - this.#seen;
    if (more <= 0) return;
    this.#seen = heldBack;
    this.#pushed = nowMs - this.#pushedAt > LIMIT_NOTE.restMs ? more : this.#pushed + more;
    this.#pushedAt = nowMs;
    if (this.#pushed < LIMIT_NOTE.push || nowMs - this.#toldAt < LIMIT_NOTE.againMs) return;
    this.#toldAt = nowMs;
  }

  view(rank: Rank, nowMs: number): EffigyPromptView {
    return nowMs - this.#toldAt < LIMIT_NOTE.showMs
      ? { kind: 'hint', text: LIMIT_TEXT[rank] }
      : { kind: 'none' };
  }
}
