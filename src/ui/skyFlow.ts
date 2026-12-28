/**
 * Sending rain and lightning (M5-37): with one of them in the hand every tap sends it, from the ring
 * it is sent once to the held place. Nothing is asked: the price is small and on the button, and a
 * question would take the fright out of lightning. Pure state (no DOM), tested; `main.ts` connects it.
 */

import type { SkyMiracleKind } from '../shared/commands';
import type { CommandRejectionReason } from '../shared/events';
import { type EffigyPromptView, REFUSAL_MS } from './effigyFlow';
import { skyRejectionText } from './rejectionText';

export interface SkyFlowOptions<P> {
  /** `Sim.check`. */
  readonly check: (kind: SkyMiracleKind, place: P) => CommandRejectionReason | null;
  /** Sends it to the sim, which decides again. */
  readonly cast: (kind: SkyMiracleKind, place: P) => void;
}

export class SkyFlow<P> {
  readonly #o: SkyFlowOptions<P>;
  #refusal: { readonly text: string; readonly place: P | null; readonly until: number } | null =
    null;

  constructor(options: SkyFlowOptions<P>) {
    this.#o = options;
  }

  /** The player chose `place` (null: off the planet, which says nothing). */
  send(kind: SkyMiracleKind, place: P | null, nowMs: number): void {
    this.#refusal = null;
    if (place === null) return;
    const reason = this.#o.check(kind, place);
    if (reason === null) this.#o.cast(kind, place);
    else this.#refuse(kind, reason, place, nowMs);
  }

  /** The sim refused after all. */
  refused(kind: SkyMiracleKind, reason: CommandRejectionReason, nowMs: number): void {
    this.#refuse(kind, reason, null, nowMs);
  }

  /** The player went on to something else. */
  used(): void {
    this.#refusal = null;
  }

  /** Call every frame. */
  update(nowMs: number): void {
    if (this.#refusal && nowMs >= this.#refusal.until) this.#refusal = null;
  }

  /** The refused place, to mark it in the world. */
  get mark(): { readonly place: P; readonly refused: true } | null {
    const place = this.#refusal?.place ?? null;
    return place === null ? null : { place, refused: true };
  }

  get view(): EffigyPromptView {
    return this.#refusal ? { kind: 'refusal', text: this.#refusal.text } : { kind: 'none' };
  }

  #refuse(
    kind: SkyMiracleKind,
    reason: CommandRejectionReason,
    place: P | null,
    now: number,
  ): void {
    this.#refusal = { text: skyRejectionText(kind, reason), place, until: now + REFUSAL_MS };
  }
}
