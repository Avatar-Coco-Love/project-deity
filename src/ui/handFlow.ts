/**
 * The one hand button, step by step (M5-54): it opens the fan of powers, one is chosen and stays on
 * until it is put away. Pure state (no DOM), tested; `handControl.ts` draws it and `main.ts` connects
 * the powers. What a power then does with a place is told by its own flow (`shapeFlow.ts`,
 * `effigyFlow.ts`).
 */

import { type EffigyPromptView, REFUSAL_MS } from './effigyFlow';
import type { Power, PowerId, PowerOffer } from './powers';

export interface HandFlowOptions {
  /** What the god can do now. */
  readonly offers: () => readonly PowerOffer[];
  /** Another power is on, or none. */
  readonly onPower: (power: Power | null) => void;
}

export class HandFlow {
  readonly #o: HandFlowOptions;
  #open = false;
  #power: Power | null = null;
  #refusal: { readonly text: string; readonly until: number } | null = null;

  constructor(options: HandFlowOptions) {
    this.#o = options;
  }

  /** The fan is open. */
  get isOpen(): boolean {
    return this.#open;
  }

  /** The powers of the open fan; null while it is closed. */
  get offers(): readonly PowerOffer[] | null {
    return this.#open ? this.#o.offers() : null;
  }

  /** The power that is on. */
  get power(): PowerId | null {
    return this.#power?.id ?? null;
  }

  /** The button was tapped: the fan opens, or closes. A power that is on stays on. */
  press(): void {
    this.#open = !this.#open;
    this.#refusal = null;
  }

  close(): void {
    this.#open = false;
  }

  /** A power of the fan was tapped. The one that is on is put away; one too dear says so. */
  choose(id: PowerId, nowMs: number): void {
    if (!this.#open) return;
    const offer = this.#o.offers().find((o) => o.power.id === id);
    if (!offer) return;
    this.#open = false;
    if (id === this.power) this.putAway();
    else if (offer.isAffordable) this.#set(offer.power);
    else this.#refusal = { text: offer.refusal, until: nowMs + REFUSAL_MS };
  }

  /** Turns a power on that was chosen elsewhere: in the ring around a held place (M5-55). */
  take(id: PowerId): void {
    this.#open = false;
    const offer = this.#o.offers().find((o) => o.power.id === id);
    if (offer) this.#set(offer.power);
  }

  /** The player went on to use the world: what the hand said gives way to what comes of that. */
  used(): void {
    this.#refusal = null;
  }

  /** The hand is empty again. */
  putAway(): void {
    this.#refusal = null;
    this.#set(null);
  }

  /** Call every frame. */
  update(nowMs: number): void {
    if (this.#refusal && nowMs >= this.#refusal.until) this.#refusal = null;
    // The last effigy may be lost.
    if (this.#power && !this.#o.offers().some((o) => o.power.id === this.power)) this.putAway();
  }

  /** What the prompt shows; `hint`: nothing else is in the way of one. */
  view(hint: boolean): EffigyPromptView {
    if (this.#refusal) return { kind: 'refusal', text: this.#refusal.text };
    const text = this.#power?.hint;
    return hint && text && !this.#open ? { kind: 'hint', text } : { kind: 'none' };
  }

  #set(power: Power | null): void {
    if (power === this.#power) return;
    this.#power = power;
    this.#o.onPower(power);
  }
}
