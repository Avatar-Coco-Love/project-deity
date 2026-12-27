/**
 * The ring of powers around a held place, step by step (M5-55): a hold opens it, a tap on a power or a
 * slide onto one and the lift choose it for that very place. Pure state (no DOM), tested;
 * `ringControl.ts` draws it and `main.ts` connects it to the scene and the powers. Generic in the
 * kind of place so it needs no render types.
 */

import { type EffigyPromptView, REFUSAL_MS } from './effigyFlow';
import { type Area, DISC_PX, type Point, ringPlaces } from './fanLayout';
import type { PowerId, PowerOffer } from './powers';

/**
 * A finger that slides onto a power means it once it has rested there this long (ms): one that only
 * passes, or rolls onto it while it lifts, does not.
 */
export const SLIDE_REST_MS = 120;
/** A finger is on a power this far (px) from its middle, and leaves it farther out: it may tremble. */
const ON_PX = DISC_PX / 2 + 4;
const OFF_PX = DISC_PX / 2 + 14;

export interface RingFlowOptions<P> {
  /** What the god can do now. */
  readonly offers: () => readonly PowerOffer[];
  /** Why a power cannot be used at a place, whatever the faith; null: it can. */
  readonly barredAt: (power: PowerId, place: P) => string | null;
  /** What to read where none can be used. */
  readonly nothingAt: (place: P) => string;
  readonly onChoose: (power: PowerId, place: P) => void;
}

/** A power of the open ring. */
export interface RingItem {
  readonly offer: PowerOffer;
  /** Of its middle, from the held place (px). */
  readonly at: Point;
  readonly isBarred: boolean;
  /** The finger is on it. */
  readonly isOver: boolean;
}

interface OpenRing<P> {
  readonly place: P;
  /** Of the finger on the page (px). */
  readonly at: Point;
  readonly powers: readonly {
    readonly id: PowerId;
    readonly at: Point;
    readonly bar: string | null;
  }[];
  /** The power the finger slid onto, and since when. */
  over: { readonly id: PowerId; readonly since: number } | null;
}

export class RingFlow<P> {
  readonly #o: RingFlowOptions<P>;
  #open: OpenRing<P> | null = null;
  #refusal: { readonly text: string; readonly place: P | null; readonly until: number } | null =
    null;

  constructor(options: RingFlowOptions<P>) {
    this.#o = options;
  }

  get isOpen(): boolean {
    return this.#open !== null;
  }

  /** The held place on the page (px) while the ring is open. */
  get at(): Point | null {
    return this.#open?.at ?? null;
  }

  /**
   * The player held `place`, at `at` on the page; `areas`: where the powers may stand, the best
   * first. True if the ring is open now. Where no power can do anything it says why instead.
   */
  open(place: P, at: Point, areas: readonly Area[], nowMs: number): boolean {
    this.close();
    this.#refusal = null;
    const offers = this.#o.offers();
    const bars = offers.map(({ power }) => this.#o.barredAt(power.id, place));
    if (offers.length === 0) return false;
    if (bars.every((b) => b !== null)) {
      const text = this.#o.nothingAt(place);
      this.#refusal = { text, place, until: nowMs + REFUSAL_MS };
      return false;
    }
    const places = ringPlaces(offers.length, at, areas);
    const powers = offers.map(({ power }, i) => ({
      id: power.id,
      at: places[i] as Point,
      bar: bars[i] ?? null,
    }));
    this.#open = { place, at, powers, over: null };
    return true;
  }

  /** The finger that opened it is now at (x, y); `t`: when. */
  slide(x: number, y: number, t: number): void {
    const ring = this.#open;
    if (!ring) return;
    const away = (p: { readonly at: Point }): number =>
      Math.hypot(x - ring.at.x - p.at.x, y - ring.at.y - p.at.y);
    const last = ring.powers.find((p) => p.id === ring.over?.id);
    if (last && away(last) <= OFF_PX) return;
    const on = ring.powers.find((p) => away(p) <= ON_PX);
    ring.over = on ? { id: on.id, since: t } : null;
  }

  /** It lifted at `t`: the power it rested on is chosen, else the ring stays open. */
  lift(t: number, nowMs: number): void {
    const ring = this.#open;
    if (!ring?.over) return;
    if (t - ring.over.since >= SLIDE_REST_MS) this.choose(ring.over.id, nowMs);
    else ring.over = null;
  }

  /** A power was chosen. One that is too dear or cannot be used there says so. */
  choose(id: PowerId, nowMs: number): void {
    const ring = this.#open;
    const power = ring?.powers.find((p) => p.id === id);
    const offer = this.#o.offers().find((o) => o.power.id === id);
    if (!ring || !power || !offer) return;
    this.close();
    const text = power.bar ?? (offer.isAffordable ? null : offer.refusal);
    if (text === null) this.#o.onChoose(id, ring.place);
    else {
      const place = power.bar === null ? null : ring.place;
      this.#refusal = { text, place, until: nowMs + REFUSAL_MS };
    }
  }

  close(): void {
    this.#open = null;
  }

  /** The player went on to something else: what the ring said gives way. */
  used(): void {
    this.#refusal = null;
  }

  /** Call every frame. */
  update(nowMs: number): void {
    if (this.#refusal && nowMs >= this.#refusal.until) this.#refusal = null;
    // The last effigy may be lost.
    const ring = this.#open;
    if (!ring) return;
    const offers = this.#o.offers();
    const isSame =
      offers.length === ring.powers.length &&
      offers.every((o, i) => o.power.id === ring.powers[i]?.id);
    if (!isSame) this.close();
  }

  /** The powers of the open ring as they are now; null while it is closed. */
  get items(): readonly RingItem[] | null {
    const ring = this.#open;
    if (!ring) return null;
    return this.#o.offers().flatMap((offer) => {
      const power = ring.powers.find((p) => p.id === offer.power.id);
      if (!power) return [];
      return [
        { offer, at: power.at, isBarred: power.bar !== null, isOver: ring.over?.id === power.id },
      ];
    });
  }

  /** The place to mark in the world. */
  get mark(): { readonly place: P; readonly refused: boolean } | null {
    if (this.#open) return { place: this.#open.place, refused: false };
    const place = this.#refusal?.place ?? null;
    return place === null ? null : { place, refused: true };
  }

  /** What the prompt shows. */
  get view(): EffigyPromptView {
    return this.#refusal ? { kind: 'refusal', text: this.#refusal.text } : { kind: 'none' };
  }
}
