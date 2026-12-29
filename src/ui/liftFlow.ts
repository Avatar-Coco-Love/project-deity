/**
 * The hand lifts somebody, or a tree (M5-59), and sets them down (M5-58): who is under the finger while it rests, where
 * they hang while it moves, and what is said about it. The sim decides who can be lifted and where one
 * can stand; this only asks it. Pure state (no DOM), tested; `main.ts` connects it.
 */

import type {
  LiftPersonCommand,
  LiftTreeCommand,
  SetDownPersonCommand,
  SetDownTreeCommand,
} from '../shared/commands';
import type { CommandRejectionReason } from '../shared/events';
import type { EntityId, SurfacePoint } from '../shared/types';
import type { Held } from '../sim/hand';
import { type EffigyPromptView, REFUSAL_MS } from './effigyFlow';
import type { Point } from './fanLayout';
import {
  liftRejectionText,
  liftTreeRejectionText,
  setDownRejectionText,
  setDownTreeRejectionText,
} from './rejectionText';

export const LIFT = {
  /** They hang so far over the finger (CSS px), or it would hide them and the place under them. */
  overPx: 56,
  /** They get there while the finger goes so far: whoever only holds still moves nobody. */
  settlesPx: 60,
  /** A finger so near to an edge of the screen moves the camera on that way (px). */
  edgePx: 56,
  /** At the edge itself, px per second. */
  panPxS: 560,
  /** But no faster than this over the ground: so many times the height of the camera, or metres, per second. */
  panRangesS: 0.6,
  panLeastMS: 25,
  /** So near to their village or its sign (px) whoever is lost is meant to go home. */
  signPx: 30,
  /** Not before the finger has gone this share of `settlesPx`. */
  signFrom: 0.3,
  /** The place to let go on that puts them back: half its width, and how far a finger may miss it. */
  cancelPx: 28,
  missPx: 18,
  /** Whether one can stand there is asked again at most this often (ms): it looks for the way home. */
  askMs: 120,
  /** While neither finger nor camera moves; somebody may have walked there. */
  restMs: 1000,
  /** If the sim says nothing of it (ms). */
  patienceMs: 700,
} as const;

/** How far the camera may move on in a frame (metres), from `rangeM` over the ground. */
export const panLimitM = (rangeM: number, dtS: number): number =>
  Math.max(LIFT.panLeastMS, LIFT.panRangesS * rangeM) * Math.min(dtS, 0.1);

/** What can hang in the hand: `SimView.held` with what it is called. A new sort adds its member. */
export type Lifted =
  | { readonly kind: 'person'; readonly id: EntityId; readonly name: string }
  | { readonly kind: 'tree'; readonly id: number; readonly name: string };
/** The name of a tree is that of its kind; in a sentence it is only this. */
const THE_TREE = 'the tree';

type LiftCommand = LiftPersonCommand | LiftTreeCommand | SetDownPersonCommand | SetDownTreeCommand;
const isSame = (held: Held | null, what: Lifted): boolean =>
  held !== null &&
  (held.kind === 'person'
    ? what.kind === 'person' && what.id === held.person
    : what.kind === 'tree' && what.id === held.tree);
const liftOf = (what: Lifted): LiftCommand =>
  what.kind === 'person'
    ? { type: 'LiftPerson', person: what.id }
    : { type: 'LiftTree', tree: what.id };
const setDownAt = ({ kind }: Lifted, position: SurfacePoint | null): LiftCommand => ({
  type: kind === 'person' ? 'SetDownPerson' : 'SetDownTree',
  position,
});

export interface LiftOptions {
  /** Who or what is under the finger and can be lifted, or null. */
  readonly under: (at: Point) => Lifted | null;
  /** Where that is on the page. */
  readonly placeOf: (what: Lifted) => Point | null;
  /** The ground under a point of the page, or the farthest that way; null: there is none. */
  readonly groundAt: (at: Point) => SurfacePoint | null;
  /**
   * Where they belong, if it or the sign of the village is there: home of whoever is lost, the store
   * for a tree; else null.
   */
  readonly homeAt: (what: Lifted, at: Point) => SurfacePoint | null;
  /** Whether to set them down there brings them home, or a tree to the store. */
  readonly isHome: (what: Lifted, at: SurfacePoint) => boolean;
  /** Why they cannot be set down there (`Sim.check`); undefined: not known yet. */
  readonly refusalAt: (what: Lifted, at: SurfacePoint) => CommandRejectionReason | null | undefined;
  readonly send: (command: LiftCommand) => void;
}

/** The page, for the edges and the place to cancel on. */
export interface LiftScreen {
  readonly width: number;
  readonly height: number;
  /** The middle of the place that puts them back. */
  readonly cancel: Point;
}

type Step =
  | { readonly at: 'idle' }
  /** The finger rests on them. */
  | { readonly at: 'aim'; readonly who: Lifted }
  | { readonly at: 'carry'; readonly who: Lifted; readonly from: Point; readonly off: Point }
  /** Let go: the sim has not answered yet. */
  | { readonly at: 'down'; readonly who: Lifted; readonly until: number };

const whyNotLifted = (what: Lifted, reason: CommandRejectionReason): string | null =>
  what.kind === 'tree' ? liftTreeRejectionText(reason) : liftRejectionText(what, reason);
const whyNotDown = (what: Lifted, reason: CommandRejectionReason, isBack: boolean): string =>
  what.kind === 'tree'
    ? setDownTreeRejectionText(reason, isBack)
    : setDownRejectionText(what, reason, isBack);

export class LiftFlow {
  readonly #options: LiftOptions;
  #step: Step = { at: 'idle' };
  /** This press has been looked at. */
  #isPressed = false;
  #finger: Point = { x: 0, y: 0 };
  #screen: LiftScreen = { width: 0, height: 0, cancel: { x: 0, y: 0 } };
  #spot: SurfacePoint | null = null;
  #refusal: CommandRejectionReason | null = null;
  #askedAt = -Infinity;
  /** The place the last answer is about. */
  #askedOf: SurfacePoint | null = null;
  /** The sim has them in its hand. */
  #isTaken = false;
  #news: { readonly text: string; readonly until: number } | null = null;

  constructor(options: LiftOptions) {
    this.#options = options;
  }

  /** Whom the finger rests on, before they rise. */
  get aim(): Lifted | null {
    return this.#step.at === 'aim' ? this.#step.who : null;
  }

  /** Whom the hand holds. */
  get carried(): Lifted | null {
    return this.#step.at === 'carry' ? this.#step.who : null;
  }

  /** The finger is over the place that puts them back. */
  get isOverCancel(): boolean {
    if (this.#step.at !== 'carry') return false;
    const { cancel } = this.#screen;
    const { x, y } = this.#finger;
    return Math.hypot(x - cancel.x, y - cancel.y) <= LIFT.cancelPx + LIFT.missPx;
  }

  /** To let go now brings home whoever was lost. */
  get isHome(): boolean {
    const { landing, carried } = this;
    if (!landing || landing.refused || !carried) return false;
    return this.#options.isHome(carried, landing.at);
  }

  /** Who is drawn elsewhere than the sim has them, and over which ground. */
  get hanging(): { readonly what: Lifted; readonly at: SurfacePoint; isDown: boolean } | null {
    const s = this.#step;
    if ((s.at !== 'carry' && s.at !== 'down') || !this.#spot) return null;
    return { what: s.who, at: this.#spot, isDown: s.at === 'down' };
  }

  /** The ground they would be set down on; null: nobody is carried, or they would go back. */
  get landing(): { readonly at: SurfacePoint; readonly refused: boolean } | null {
    if (this.#step.at !== 'carry' || !this.#spot || this.isOverCancel) return null;
    return { at: this.#spot, refused: this.#refusal !== null };
  }

  /** Every frame: the press that is becoming a hold, or null; `isFree`: nothing else has the finger. */
  press(at: Point | null, isFree: boolean): void {
    if (at === null || !isFree) {
      if (at === null) this.#isPressed = false;
      if (this.#step.at === 'aim') this.#step = { at: 'idle' };
      return;
    }
    if (this.#isPressed) return;
    this.#isPressed = true;
    this.#news = null;
    // Once for a press: whoever walks by later was not meant.
    const who = this.#options.under(at);
    if (who && this.#step.at === 'idle') this.#step = { at: 'aim', who };
  }

  /** The finger has rested long enough. Returns whether somebody rises. */
  lift(at: Point): boolean {
    // A slow frame may have shown no press at all.
    if (!this.#isPressed) this.press(at, true);
    const s = this.#step;
    if (s.at !== 'aim') return false;
    const place = this.#options.placeOf(s.who) ?? at;
    this.#step = {
      ...{ at: 'carry', who: s.who, from: at },
      off: { x: place.x - at.x, y: place.y - at.y },
    };
    this.#finger = at;
    this.#spot = null;
    this.#refusal = null;
    this.#isTaken = false;
    this.#askedAt = -Infinity;
    this.#askedOf = null;
    this.#options.send(liftOf(s.who));
    return true;
  }

  move(at: Point): void {
    if (this.#step.at === 'carry') this.#finger = at;
  }

  /** The finger lets go: they are set down under it, or put back. */
  release(nowMs: number): void {
    if (this.#step.at !== 'carry') return;
    if (this.isOverCancel) return this.cancel();
    this.#look();
    this.#end(this.#spot, nowMs);
  }

  /** They are put back where they were. */
  cancel(): void {
    if (this.#step.at === 'aim') this.#step = { at: 'idle' };
    if (this.#step.at !== 'carry') return;
    this.#options.send(setDownAt(this.#step.who, null));
    this.#step = { at: 'idle' };
    this.#spot = null;
  }

  /** The sim refused one of the two commands: they are where they were. */
  refused(isLift: boolean, reason: CommandRejectionReason, nowMs: number): void {
    const s = this.#step;
    if (s.at !== 'carry' && s.at !== 'down') return;
    const text = isLift ? whyNotLifted(s.who, reason) : whyNotDown(s.who, reason, true);
    if (text !== null) this.#news = { text, until: nowMs + REFUSAL_MS };
    this.#step = { at: 'idle' };
    this.#spot = null;
  }

  /**
   * Every frame. `held`: `SimView.held`. Returns how far the camera is to move on (px), because the
   * finger is at an edge; null: not at all.
   */
  update(nowMs: number, dtS: number, held: Held | null, screen: LiftScreen): Point | null {
    this.#screen = screen;
    if (this.#news && nowMs >= this.#news.until) this.#news = null;
    const s = this.#step;
    if (s.at !== 'carry' && s.at !== 'down') return null;
    const isHeld = isSame(held, s.who);
    if (this.#isTaken && !isHeld) {
      // Set down, or gone.
      this.#step = { at: 'idle' };
      this.#spot = null;
      return null;
    }
    this.#isTaken ||= isHeld;
    if (s.at === 'down') {
      if (nowMs >= s.until) this.#step = { at: 'idle' };
      return null;
    }
    this.#look();
    // The sim answers only for whom it holds.
    const waitMs = this.#spot === this.#askedOf ? LIFT.restMs : LIFT.askMs;
    if (this.#spot && isHeld && nowMs - this.#askedAt >= waitMs) {
      const answer = this.#options.refusalAt(s.who, this.#spot);
      // Else in the next frame again.
      if (answer !== undefined) {
        this.#refusal = answer;
        this.#askedAt = nowMs;
        this.#askedOf = this.#spot;
      }
    }
    return this.#pan(dtS);
  }

  /** What is said about it now. */
  get view(): EffigyPromptView {
    if (this.#news) return { kind: 'refusal', text: this.#news.text };
    const who = this.carried;
    if (!who) return { kind: 'none' };
    if (this.isOverCancel) {
      return {
        kind: 'hint',
        text: `Let go to put ${who.kind === 'tree' ? THE_TREE : who.name} back where you took hold.`,
      };
    }
    if (this.isHome) {
      const text =
        who.kind === 'tree' ? 'Let go: firewood for their store.' : `Let go: ${who.name} is home.`;
      return { kind: 'hint', text };
    }
    if (this.#refusal === null) return { kind: 'none' };
    return { kind: 'refusal', text: whyNotDown(who, this.#refusal, false) };
  }

  #end(spot: SurfacePoint | null, nowMs: number): void {
    const s = this.#step;
    if (s.at !== 'carry') return;
    this.#options.send(setDownAt(s.who, spot));
    this.#step = { at: 'down', who: s.who, until: nowMs + LIFT.patienceMs };
  }

  /** The ground under them: from where they stood to over the finger as it goes on. */
  #look(): void {
    const s = this.#step;
    if (s.at !== 'carry') return;
    const { x, y } = this.#finger;
    const gone = Math.hypot(x - s.from.x, y - s.from.y) / LIFT.settlesPx;
    const share = Math.min(1, gone);
    const at = {
      x: x + s.off.x * (1 - share),
      y: y + s.off.y * (1 - share) - LIFT.overPx * share,
    };
    // A village far away is small: its sign counts, under the finger or under them.
    const { homeAt, groundAt } = this.#options;
    const home = gone < LIFT.signFrom ? null : (homeAt(s.who, this.#finger) ?? homeAt(s.who, at));
    this.#spot = home ?? groundAt(at) ?? this.#spot;
  }

  #pan(dtS: number): Point | null {
    const { x, y } = this.#finger;
    const { width, height, cancel } = this.#screen;
    // On the way to the place that puts them back nothing moves.
    if (Math.hypot(x - cancel.x, y - cancel.y) <= 2.5 * LIFT.cancelPx) return null;
    const near = (px: number): number => Math.min(1, Math.max(0, 1 - px / LIFT.edgePx));
    // They hang over the finger, and are at the top edge before it is.
    const dx = near(x) - near(width - x);
    const dy = near(y - LIFT.overPx) - near(height - y);
    if (dx === 0 && dy === 0) return null;
    const way = LIFT.panPxS * Math.min(dtS, 0.1);
    return { x: dx * way, y: dy * way };
  }
}
