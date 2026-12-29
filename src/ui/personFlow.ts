/**
 * Which card of a person is open and how the player got there (M5-35): a tap opens one, the name of
 * a teller leads on, `back` returns step by step. The full sheet (M5-09) is the same step with a tab. Pure state (no DOM), tested. The card is written
 * a few times a second at most, and nothing is done while none is open.
 */

import type { EventId } from '../shared/chronicle';
import type { EntityId } from '../shared/types';
import {
  type CardView,
  type OpenCard,
  type SheetTab,
  type Step,
  openCard,
  stepName,
} from './personCard';
import { type PersonSheet, openSheet } from './personSheet';

/** The open card is written again at most this often (ms). */
export const CARD_REFRESH_MS = 250;

export interface ShownCard {
  readonly card: OpenCard | PersonSheet;
  /** What `back` leads to; null: to where the player came from. */
  readonly back: string | null;
  /** Another card than before, not a new state of the same one. */
  readonly turned: boolean;
}

/** So many cards lead back; older ones are forgotten. */
const MAX_WAY_BACK = 50;

export class PersonFlow {
  readonly #isDeveloper: () => boolean;
  #steps: Step[] = [];
  /** The tab that was open last: the next sheet opens there. */
  #tab: SheetTab = 'now';
  #card: OpenCard | PersonSheet | null = null;
  #turned = false;
  #view: CardView | null = null;
  #writtenAt = -Infinity;

  /** `isDeveloper`: whether the sheet shows bare numbers. */
  constructor(isDeveloper: () => boolean = () => false) {
    this.#isDeveloper = isDeveloper;
  }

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
    return this.#card && this.#card.kind !== 'people' ? this.#card.event : null;
  }

  /** The full sheet is open, not the small card. */
  get isFull(): boolean {
    const step = this.#steps.at(-1);
    return step?.at === 'person' && step.tab !== undefined;
  }

  /** The player tapped somebody. `story`: the one they were seen telling, else what weighs most. */
  openPerson(id: EntityId, story: EventId | null = null): void {
    this.#go([{ at: 'person', id, event: story, via: null }]);
  }

  /** The player asked who lives in a settlement. */
  openPeople(settlement: EntityId): void {
    this.#go([{ at: 'people', settlement }]);
  }

  /** The player asked for the list of whom they have marked. */
  openFavourites(): void {
    this.#go([{ at: 'favourites' }]);
  }

  /** The full sheet of whoever the small card is about, at the tab that was open last. */
  expand(): void {
    if (!this.isFull) this.showTab(this.#tab);
  }

  showTab(tab: SheetTab): void {
    const steps = [...this.#steps];
    const step = steps.pop();
    if (step?.at !== 'person' || step.tab === tab) return;
    this.#tab = tab;
    // The same story, though a heavier one may have come meanwhile.
    const { story } = this;
    const event = this.isFull || story === null ? step.event : story;
    this.#go([...steps, { ...step, event, tab }]);
  }

  /** Back to the small card, and small ones on the way back. */
  collapse(): void {
    const top = this.#steps.at(-1);
    if (top?.at !== 'person' || !top.tab) return;
    this.#tab = top.tab;
    this.#go(
      this.#steps.map((step) => {
        if (step.at !== 'person') return step;
        const { at, id, event, via } = step;
        return { at, id, event, via };
      }),
    );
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
    const left = from.at === 'person' && event !== null ? { ...from, event } : from;
    // From a sheet to a sheet, at the same tab.
    const tab = from.at === 'person' ? from.tab : undefined;
    const way = [...steps, left].slice(-MAX_WAY_BACK);
    this.#go([...way, step.at === 'person' && tab ? { tab, ...step } : step]);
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
    this.#card =
      step.at === 'person' && step.tab
        ? openSheet(step, view, { developer: this.#isDeveloper() })
        : openCard(step, view);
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
