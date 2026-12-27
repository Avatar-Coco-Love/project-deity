/**
 * Raising an effigy, step by step (M4-02): choose it in the ring around a held place (M5-55), or tap a
 * place with the effigy in the hand (M5-54), confirm, and it stands; or read why not. Pure state (no DOM), tested; `effigyPrompt.ts`
 * draws it and `main.ts` connects it to the scene and the sim. Generic in the kind of place so it
 * needs no render types.
 */

import type { CommandRejectionReason } from '../shared/events';
import { formatFaith } from './faithFormat';
import { rejectionText } from './rejectionText';

/** How long a refusal stays (ms). */
export const REFUSAL_MS = 4000;
export const HINT_TEXT = 'Hold on land to raise your first effigy';

/** What the prompt shows. */
export type EffigyPromptView =
  | { readonly kind: 'none' }
  | { readonly kind: 'hint'; readonly text: string }
  | { readonly kind: 'confirm'; readonly text: string }
  | { readonly kind: 'refusal'; readonly text: string };

type Step<P> =
  | { readonly at: 'idle' }
  /** Waiting for the player's answer, or (sent) for the sim's. */
  | { readonly at: 'confirm' | 'sent'; readonly place: P; readonly text: string }
  | { readonly at: 'refused'; readonly place: P | null; readonly text: string; until: number };

export class EffigyFlow<P> {
  #step: Step<P> = { at: 'idle' };
  readonly #cost: () => number;

  /** `cost`: what the next effigy costs now, in faith (`SimView.faith.effigyCost`). */
  constructor(cost: () => number) {
    this.#cost = cost;
  }

  /** The player held on or chose `place` (null = off the planet); `refusal`: what `Sim.check` says of it. */
  hold(place: P | null, refusal: CommandRejectionReason | null, nowMs: number): void {
    if (this.#step.at === 'sent') return;
    if (place === null) this.#step = { at: 'idle' };
    else if (refusal) this.#refuse(place, refusal, nowMs);
    else {
      const text = `Raise an effigy here for ${formatFaith(this.#cost())} faith?`;
      this.#step = { at: 'confirm', place, text };
    }
  }

  /** The player tapped the world; true if that only closed the question. */
  tap(): boolean {
    const asked = this.#step.at === 'confirm';
    if (asked || this.#step.at === 'refused') this.#step = { at: 'idle' };
    return asked;
  }

  cancel(): void {
    if (this.#step.at === 'confirm') this.#step = { at: 'idle' };
  }

  /** The player confirmed: the place to send to the sim (once), or null. */
  confirm(): P | null {
    if (this.#step.at !== 'confirm') return null;
    const { place, text } = this.#step;
    this.#step = { at: 'sent', place, text };
    return place;
  }

  /** The sim answered `PlaceEffigy`: `EffigyBuilt` (null) or `CommandRejected`. */
  answered(refusal: CommandRejectionReason | null, nowMs: number): void {
    const place = this.#step.at === 'sent' ? this.#step.place : null;
    if (refusal) this.#refuse(place, refusal, nowMs);
    else if (this.#step.at === 'sent') this.#step = { at: 'idle' };
  }

  /** Ends a refusal that was up long enough; call every frame. */
  update(nowMs: number): void {
    if (this.#step.at === 'refused' && nowMs >= this.#step.until) this.#step = { at: 'idle' };
  }

  /** The place to mark in the world. */
  get mark(): { readonly place: P; readonly refused: boolean } | null {
    const s = this.#step;
    if (s.at === 'idle' || s.place === null) return null;
    return { place: s.place, refused: s.at === 'refused' };
  }

  /** `hint`: the player has no effigy yet and nothing else is in the way. */
  view(hint: boolean): EffigyPromptView {
    const s = this.#step;
    if (s.at === 'confirm') return { kind: 'confirm', text: s.text };
    if (s.at === 'refused') return { kind: 'refusal', text: s.text };
    return hint && s.at === 'idle' ? { kind: 'hint', text: HINT_TEXT } : { kind: 'none' };
  }

  #refuse(place: P | null, reason: CommandRejectionReason, nowMs: number): void {
    this.#step = {
      at: 'refused',
      place,
      text: rejectionText(reason, this.#cost()),
      until: nowMs + REFUSAL_MS,
    };
  }
}
