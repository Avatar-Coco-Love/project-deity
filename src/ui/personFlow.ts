/**
 * Which card of a person is open and how the player got there (M5-35): a tap opens one, the name of
 * a teller leads on, `back` returns step by step. Pure state (no DOM), tested. The card is written
 * a few times a second at most, and nothing is done while none is open.
 */

import type { EventId } from '../shared/chronicle';
import type { EntityId } from '../shared/types';
import { type CardView, type OpenCard, type Step, openCard, stepName } from './personCard';

/** The open card is written again at most this often (ms). */
export const CARD_REFRESH_MS = 250;

export interface ShownCard {
  readonly card: OpenCard;
  /** What `back` leads to; null: to where the player came from. */
  readonly back: string | null;
  /** Another card than before, not a new state of the same one. */
  readonly turned: boolean;
}

export class PersonFlow {
  #steps: Step[] = [];
  #card: OpenCard | null = null;
  #turned = false;
  #view: CardView | null = null;
  #writtenAt = -Infinity;

  get isOpen(): boolean {
    return this.#steps.length > 0;
  }

  /** Whose card is open, if it is the card of a person. */
  get person(): EntityId | null {
    const step = this.#steps.at(-1);
    return step?.at === 'person' ? step.id : null;
  }

  /** The story on the open card of a person, once it is written. */
  get story(): EventId | null {
    return this.#card?.kind === 'person' ? this.#card.event : null;
  }

  /** The player tapped somebody. `story`: the one they were seen telling, else what weighs most. */
  openPerson(id: EntityId, story: EventId | null = null): void {
    this.#go([{ at: 'person', id, event: story, via: null }]);
  }

  /** The player asked who lives in a settlement. */
  openPeople(settlement: EntityId): void {
    this.#go([{ at: 'people', settlement }]);
  }

  /**
   * On from the open card, which stays with the story it shows. Only from a card that is written:
   * a second tap before the next one is shown does nothing.
   */
  follow(step: Step): void {
    const steps = [...this.#steps];
    const from = steps.pop();
    if (!from || !this.#card) return;
    const event = this.#card.kind === 'person' ? this.#card.event : null;
    this.#go([...steps, from.at === 'person' && event !== null ? { ...from, event } : from, step]);
  }

  /** One step back; false if that closed the card. */
  back(): boolean {
    this.#go(this.#steps.slice(0, -1));
    return this.isOpen;
  }

  close(): void {
    this.#go([]);
  }

  /**
   * What to show now: null if it is what is shown already. `closed`: whoever it was about is not
   * known any more. Call every frame.
   */
  update(view: CardView, nowMs: number): ShownCard | 'closed' | null {
    const step = this.#steps.at(-1);
    if (!step) return null;
    const isDue = nowMs - this.#writtenAt >= CARD_REFRESH_MS && view !== this.#view;
    if (!this.#turned && !isDue) return null;
    const turned = this.#turned;
    this.#turned = false;
    this.#view = view;
    this.#writtenAt = nowMs;
    this.#card = openCard(step, view);
    if (!this.#card) {
      this.close();
      return 'closed';
    }
    const before = this.#steps.at(-2);
    return { card: this.#card, back: before ? stepName(before, view) : null, turned };
  }

  #go(steps: Step[]): void {
    this.#steps = steps;
    this.#turned = steps.length > 0;
    this.#card = null;
    this.#view = null;
  }
}
