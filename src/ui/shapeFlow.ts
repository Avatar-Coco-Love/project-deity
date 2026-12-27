/**
 * Shaping land with a finger (M4-04): with a power on, a finger that stays down draws a
 * stroke that casts one dab after another until it lifts; a tap casts one. Pure state (no DOM),
 * tested; `handFlow.ts` says which power is on and `main.ts` connects it to the scene and the sim.
 * Generic in the kind of place so it needs no render types.
 *
 * One dab is out at a time: the next waits for the sim's answer, then for {@link DAB_MS}, then (at
 * most {@link SETTLE_MS} longer) until the last one is on screen. So nothing piles up on a slow
 * phone, and the land is seen to change under a finger that is still down.
 */

import type { ShapeLandKind } from '../shared/commands';
import type { CommandRejectionReason } from '../shared/events';
import { type EffigyPromptView, REFUSAL_MS } from './effigyFlow';
import { shapeRejectionText } from './rejectionText';

/** Shortest time between two dabs (ms). */
export const DAB_MS = 250;
/** Longest a dab waits for the ground of the one before to be drawn (ms). */
export const SETTLE_MS = 1000;

export interface ShapeFlowOptions<P> {
  /** Whole faith per dab. */
  readonly cost: number;
  /** The place under the finger, or null off the planet. */
  readonly pick: (x: number, y: number) => P | null;
  /** What `Sim.check` says of a dab there. */
  readonly check: (kind: ShapeLandKind, place: P) => CommandRejectionReason | null;
  /** Sends the dab; {@link ShapeFlow.answered} must follow. */
  readonly cast: (kind: ShapeLandKind, place: P) => void;
}

export class ShapeFlow<P> {
  readonly #o: ShapeFlowOptions<P>;
  #power: ShapeLandKind | null = null;
  /** The player has seen what the power does, so the hint goes. */
  #used = false;
  #finger: { x: number; y: number; moved: boolean } | null = null;
  #place: P | null = null;
  /** A tapped place that waits for its dab. */
  #tapped: P | null = null;
  #waiting = false;
  #nextAt = 0;
  #refusal: { readonly text: string; until: number } | null = null;
  /** The brush is on ground the sim refuses. */
  #refused = false;

  constructor(options: ShapeFlowOptions<P>) {
    this.#o = options;
  }

  get power(): ShapeLandKind | null {
    return this.#power;
  }

  /** Turns `power` on instead of the one before, or none. */
  use(power: ShapeLandKind | null): void {
    this.#power = power;
    this.#tapped = null;
    this.#used = false;
    this.#refusal = null;
    this.end();
  }

  /** A finger begins to draw at client (x, y). */
  start(x: number, y: number, nowMs: number): void {
    if (!this.#power) return;
    this.#finger = { x, y, moved: true };
    this.#place = null;
    this.#refused = false;
    this.#refusal = null;
    this.#nextAt = Math.max(this.#nextAt, nowMs);
  }

  /** A tap at client (x, y): one dab. Of taps faster than dabs can follow the last one counts. */
  tap(x: number, y: number): void {
    if (this.#power) this.#tapped = this.#o.pick(x, y);
  }

  /** One dab at a place that is already chosen (the ring, M5-55). */
  dab(place: P): void {
    if (this.#power) this.#tapped = place;
  }

  move(x: number, y: number): void {
    if (this.#finger) this.#finger = { x, y, moved: true };
  }

  end(): void {
    this.#finger = null;
    this.#place = null;
    this.#refused = false;
  }

  /** Call every frame. `settled`: the ground is drawn as the sim has it. */
  update(nowMs: number, settled: boolean): void {
    if (this.#refusal && nowMs >= this.#refusal.until) this.#refusal = null;
    const f = this.#finger;
    const power = this.#power;
    if (!power) return;
    // A still finger stays on its place, though the ground under it rises toward the eye.
    if (f?.moved) {
      f.moved = false;
      this.#place = this.#o.pick(f.x, f.y);
    }
    const place = this.#tapped ?? this.#place;
    if (this.#waiting || nowMs < this.#nextAt || place === null) return;
    if (!settled && nowMs < this.#nextAt + SETTLE_MS) return;
    this.#nextAt = nowMs + DAB_MS;
    this.#tapped = null;
    const reason = this.#o.check(power, place);
    if (reason) {
      this.#refuse(power, reason, nowMs);
      return;
    }
    this.#waiting = true;
    this.#o.cast(power, place);
  }

  /** The sim answered the dab: `TerrainEdited` (null) or `CommandRejected`. */
  answered(kind: ShapeLandKind, reason: CommandRejectionReason | null, nowMs: number): void {
    this.#waiting = false;
    if (reason) {
      this.#refuse(kind, reason, nowMs);
      return;
    }
    this.#used = true;
    this.#refused = false;
    this.#refusal = null;
  }

  /** The brush in the world while the finger is down. */
  get brush(): {
    readonly place: P;
    readonly kind: ShapeLandKind;
    readonly refused: boolean;
  } | null {
    if (this.#place === null || !this.#power) return null;
    return { place: this.#place, kind: this.#power, refused: this.#refused };
  }

  /** Client y of the finger, or null. */
  get fingerY(): number | null {
    return this.#finger?.y ?? null;
  }

  /** What the prompt shows; `hint`: nothing else is in the way of one. */
  view(hint: boolean): EffigyPromptView {
    if (this.#refusal) return { kind: 'refusal', text: this.#refusal.text };
    if (!hint || !this.#power || this.#used || this.#finger) return { kind: 'none' };
    const verb = this.#power === 'raiseLand' ? 'raise' : 'lower';
    return {
      kind: 'hint',
      text: `Tap land to ${verb} it, or draw with one finger. Two fingers move the view.`,
    };
  }

  /** The same text while a stroke goes on; it stays a while after the last refusal. */
  #refuse(kind: ShapeLandKind, reason: CommandRejectionReason, nowMs: number): void {
    this.#refused = this.#finger !== null;
    this.#refusal = {
      text: shapeRejectionText(kind, reason, this.#o.cost),
      until: nowMs + REFUSAL_MS,
    };
  }
}
