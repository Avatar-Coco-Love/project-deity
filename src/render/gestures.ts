/**
 * Pure pointer-gesture recognizer (no DOM, no three.js).
 *
 * Fed with pointer down/move/up/cancel events (id, CSS-pixel position, millisecond timestamp) and
 * a periodic `update(now)`, it emits {@link GestureIntent}s: drags, what two fingers mean (pinch,
 * twist, tilt, slide), releases with a fling velocity, taps, double-taps, the slide after a double
 * tap, and holds (and what the finger does after one, with `holdDrags` or `keepHold`). Mouse and touch pointers are
 * handled identically, so a mouse double-click is a double-tap. Game logic never lives here;
 * consumers map intents to camera moves or commands. Every threshold is in `cameraFeel.ts`.
 */

import { GLIDE, TAP, TWO_FINGERS } from './cameraFeel';

/** Fingers closer than this (px) are not measured against each other (scale and angle would jump). */
const MIN_APART_PX = 4;

/** What the recognizer reports. Positions and deltas are CSS pixels; velocities are px/s. */
export type GestureIntent =
  /** First pointer went down: stop any camera animation. */
  | { readonly type: 'grab'; readonly x: number; readonly y: number }
  /**
   * Single pointer moved to (x, y) by (dx, dy). `isClear`: it has left the place it was pressed at,
   * so this is no trembling tap.
   */
  | {
      readonly type: 'drag';
      readonly x: number;
      readonly y: number;
      readonly dx: number;
      readonly dy: number;
      readonly isClear: boolean;
    }
  /**
   * Two pointers moved. (x, y) is the middle between them, which went by (dx, dy). Of what they do
   * only that is told which they clearly mean; the rest keeps its neutral value.
   */
  | {
      readonly type: 'fingers';
      readonly x: number;
      readonly y: number;
      readonly dx: number;
      readonly dy: number;
      /** New / previous distance; > 1 = apart = zoom in. */
      readonly scale: number;
      /** Radians, + = clockwise on the screen. */
      readonly twist: number;
      /** Px up (+) or down that both went, to tilt. */
      readonly tilt: number;
      /** The ground is to move with (dx, dy): anything but a tilt is on. */
      readonly carries: boolean;
      /** Both went sideways: moving the ground is what they mean. */
      readonly slides: boolean;
    }
  /** Tapped at (x, y) and pressed again: the pointer went by `dy` since, to zoom with one thumb. */
  | { readonly type: 'slideZoom'; readonly x: number; readonly y: number; readonly dy: number }
  /** Last pointer lifted at (x, y). Velocity is zero unless the pointer was flung. */
  | {
      readonly type: 'release';
      readonly x: number;
      readonly y: number;
      readonly vx: number;
      readonly vy: number;
    }
  | { readonly type: 'tap'; readonly x: number; readonly y: number }
  /** Second tap of a double-tap (fires instead of a second `tap`). */
  | { readonly type: 'doubleTap'; readonly x: number; readonly y: number }
  | { readonly type: 'hold'; readonly x: number; readonly y: number }
  /**
   * The held pointer moved, at time `t` (instead of `drag`; only with {@link GestureTracker.holdDrags}
   * or after {@link GestureTracker.keepHold}).
   */
  | { readonly type: 'holdMove'; readonly x: number; readonly y: number; readonly t: number }
  /**
   * That hold is over. `isLift`: the pointer was lifted; else it was cancelled, or a second one came
   * down (a pinch may follow).
   */
  | { readonly type: 'holdEnd'; readonly t: number; readonly isLift: boolean };

export type GestureIntentType = GestureIntent['type'];

/** A timestamped pointer position. */
export interface PointerSample {
  readonly t: number;
  readonly x: number;
  readonly y: number;
}

interface TrackedPointer {
  x: number;
  y: number;
  readonly startX: number;
  readonly startY: number;
}

/**
 * What two fingers can mean. Pinch, twist and slide may go on together if each is clear; a tilt is
 * alone (M5-64).
 */
type Meaning = 'pinch' | 'twist' | 'tilt' | 'slide';

/** Two fingers since they came down. */
interface Pair {
  /** Where each was then. */
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  /** Angle of the line between them since then, whole turns included. */
  turn: number;
  /** As of the last look at them. */
  x: number;
  y: number;
  apart: number;
  angle: number;
  readonly on: Set<Meaning>;
}

/**
 * Release velocity (px/s) from recent move samples: displacement between the oldest sample within
 * `windowMs` of `now` (or, when only the newest is that recent, the one before it if within
 * `2 * windowMs`) and the newest, over their time span. Zero when the newest sample is older than
 * `stoppedMs` (the pointer paused before lift-off) or there is no usable pair. Capped to
 * `maxSpeed`.
 */
export function estimateVelocity(
  samples: readonly PointerSample[],
  now: number,
  windowMs: number = GLIDE.windowMs,
  stoppedMs: number = GLIDE.restMs,
  maxSpeed: number = GLIDE.maxPxPerS,
): { vx: number; vy: number } {
  const last = samples[samples.length - 1];
  if (!last || now - last.t > stoppedMs) return { vx: 0, vy: 0 };
  // Oldest sample inside the window; if only the newest is inside (slow frames), the one before
  // it, provided that is within twice the window.
  let i = samples.findIndex((s) => now - s.t <= windowMs);
  if (i === samples.length - 1) i--;
  const first = samples[i];
  if (!first || first === last || now - first.t > 2 * windowMs) return { vx: 0, vy: 0 };
  const dt = (last.t - first.t) / 1000;
  if (!(dt > 0)) return { vx: 0, vy: 0 };
  let vx = (last.x - first.x) / dt;
  let vy = (last.y - first.y) / dt;
  const speed = Math.hypot(vx, vy);
  if (speed > maxSpeed) {
    vx *= maxSpeed / speed;
    vy *= maxSpeed / speed;
  }
  return { vx, vy };
}

/**
 * Multi-pointer gesture state machine. At most two pointers are tracked; extra pointers are
 * ignored. One pointer drags (with fling velocity on release); two pointers pinch, twist, tilt or
 * slide. Every change in pointer count re-baselines, so going 2 -> 1 fingers never jumps.
 */
export class GestureTracker {
  readonly #emit: (intent: GestureIntent) => void;
  readonly #pointers = new Map<number, TrackedPointer>();
  /** Single-pointer samples for velocity; cleared whenever the pointer count changes. */
  #samples: PointerSample[] = [];
  #pair: Pair | null = null;
  /**
   * Time of the moves of two pointers that were not looked at yet. The browser tells of one finger
   * after the other: between the two the picture is wrong, and a slide would look like a pinch.
   */
  #pairMoved: number | null = null;
  /** This press may be the second tap of a double-tap, or begin a slide to zoom. */
  #isSecond = false;
  #isSliding = false;
  /** When one of two pointers left. */
  #wasTwoAt = -Infinity;
  // Per-gesture (first down to last up) bookkeeping for tap / hold.
  #gestureStart = 0;
  /** When the press was received: holds count from here (see {@link pointerDown}). */
  #holdStart = 0;
  #maxPointers = 0;
  #moved = false;
  #holdFired = false;
  /** A hold owns the single pointer (see {@link holdDrags}). */
  #holding = false;
  /**
   * One finger works on the land and never moves the camera (M4-04, M5-54): a press becomes a hold
   * after `TAP.drawMs`, moved or not, and keeps its pointer until it ends: moves are `holdMove`, not
   * `drag`, and the lift is no fling. Every tap is a `tap`. Two fingers do what they always do. Off: a
   * hold rests on its place, and the world can still be dragged on, unless {@link keepHold} is called.
   */
  holdDrags = false;
  /** Last tap (release time, position), for double-tap; null after a double-tap or a non-tap. */
  #lastTap: PointerSample | null = null;

  constructor(emit: (intent: GestureIntent) => void) {
    this.#emit = emit;
  }

  /** Number of pointers currently down. */
  get pointerCount(): number {
    return this.#pointers.size;
  }

  /**
   * `t`: time of the event; `receivedAt`: when the page got it. On a slow frame that can be much
   * later, with the move or lift that ends the press still in the queue: a hold counted from `t`
   * would fire before they arrive.
   */
  pointerDown(id: number, x: number, y: number, t: number, receivedAt = t): void {
    if (this.#pointers.has(id) || this.#pointers.size >= 2) return;
    this.#endHold(t, false);
    this.#isSecond = this.#isSliding = false;
    if (this.#pointers.size === 0) {
      this.#gestureStart = t;
      this.#holdStart = Math.max(t, receivedAt);
      this.#maxPointers = 0;
      this.#moved = false;
      this.#holdFired = false;
      if (this.#lastTap) {
        const far =
          t - this.#lastTap.t > TAP.doubleMs ||
          Math.hypot(x - this.#lastTap.x, y - this.#lastTap.y) > TAP.doublePx;
        if (far) this.#lastTap = null;
        this.#isSecond = !far && !this.holdDrags;
      }
      this.#emit({ type: 'grab', x, y });
    }
    this.#pointers.set(id, { x, y, startX: x, startY: y });
    this.#maxPointers = Math.max(this.#maxPointers, this.#pointers.size);
    this.#rebaseline(t);
  }

  pointerMove(id: number, x: number, y: number, t: number): void {
    const p = this.#pointers.get(id);
    if (!p) return;
    if (this.#pairMoved !== null && this.#pairMoved !== t) this.#lookAtPair();
    const dx = x - p.x;
    const dy = y - p.y;
    p.x = x;
    p.y = y;
    const wasClear = this.#moved;
    if (Math.hypot(x - p.startX, y - p.startY) > TAP.slopPx) this.#moved = true;

    if (this.#pointers.size === 2) {
      this.#pairMoved = t;
      return;
    }
    if (dx === 0 && dy === 0) return;
    if (this.#holding) {
      this.#emit({ type: 'holdMove', x, y, t });
      return;
    }
    // Not known yet whether it draws or a second finger comes.
    if (this.#canDraw()) return;
    if (this.#isSecond) {
      // Still a tap, or the first move of a slide, which begins here.
      if (!this.#moved) return;
      this.#isSliding ||= !wasClear;
      if (this.#isSliding) {
        this.#emit({
          type: 'slideZoom',
          x: p.startX,
          y: p.startY,
          dy: wasClear ? dy : 0,
        });
        return;
      }
    }
    this.#samples.push({ t, x, y });
    // Keep only what the velocity window can use (plus slack for the release sample).
    const cutoff = t - 2 * GLIDE.windowMs;
    while (this.#samples.length > 2 && (this.#samples[0]?.t ?? t) < cutoff) {
      this.#samples.shift();
    }
    this.#emit({ type: 'drag', x, y, dx, dy, isClear: this.#moved });
  }

  pointerUp(id: number, x: number, y: number, t: number): void {
    const p = this.#pointers.get(id);
    if (!p) return;
    if (x !== p.x || y !== p.y) this.pointerMove(id, x, y, t);
    this.#lookAtPair();
    const wasSingle = this.#pointers.size === 1;
    // Velocity must be computed before the samples are cleared by the count change.
    const velocity =
      wasSingle &&
      this.#moved &&
      !this.#holding &&
      !this.#isSliding &&
      t - this.#wasTwoAt >= GLIDE.afterTwoMs
        ? estimateVelocity(this.#samples, t)
        : { vx: 0, vy: 0 };
    this.#pointers.delete(id);
    this.#endHold(t, true);
    if (!wasSingle) {
      this.#wasTwoAt = t;
      this.#rebaseline(t);
      return;
    }

    const fling = Math.hypot(velocity.vx, velocity.vy) >= GLIDE.minPxPerS;
    this.#emit({ type: 'release', x: p.x, y: p.y, ...(fling ? velocity : { vx: 0, vy: 0 }) });
    this.#samples = [];

    const isTap =
      this.#maxPointers === 1 &&
      !this.#moved &&
      !this.#holdFired &&
      t - this.#gestureStart <= TAP.maxMs;
    if (!isTap) {
      this.#lastTap = null;
    } else if (this.#lastTap && !this.holdDrags) {
      this.#lastTap = null;
      this.#emit({ type: 'doubleTap', x: p.startX, y: p.startY });
    } else {
      this.#lastTap = { t, x: p.startX, y: p.startY };
      this.#emit({ type: 'tap', x: p.startX, y: p.startY });
    }
  }

  /** Pointer lost (browser cancel, lost capture): no tap, no fling. */
  pointerCancel(id: number, t: number): void {
    const p = this.#pointers.get(id);
    if (!p) return;
    this.#lookAtPair();
    this.#pointers.delete(id);
    this.#endHold(t, false);
    this.#isSecond = this.#isSliding = false;
    this.#moved = true; // disqualify tap/hold for the rest of this gesture
    this.#lastTap = null;
    if (this.#pointers.size === 0) {
      this.#samples = [];
      this.#emit({ type: 'release', x: p.x, y: p.y, vx: 0, vy: 0 });
    } else {
      this.#wasTwoAt = t;
      this.#rebaseline(t);
    }
  }

  /** Call regularly (e.g. every frame) with the current time; fires holds, looks at two fingers. */
  update(now: number): void {
    this.#lookAtPair();
    const isHold = this.holdDrags
      ? this.#canDraw() && now - this.#holdStart >= TAP.drawMs
      : this.#canHold() && now - this.#holdStart >= TAP.holdMs;
    if (isHold) {
      this.#holdFired = true;
      this.#holding = this.holdDrags;
      this.#lastTap = null;
      const p = this.#pointers.values().next().value as TrackedPointer;
      // Where the finger is now: the ground followed its small moves (up to the slop).
      this.#emit({ type: 'hold', x: p.x, y: p.y });
    }
  }

  /**
   * The press that is becoming a hold (M4-02 feedback): its position and how far it has come,
   * 0..1; null when nothing is pressed or the press can no longer be a hold (moved, second finger,
   * already fired, or about to draw).
   */
  press(now: number): { readonly x: number; readonly y: number; readonly progress: number } | null {
    if (this.holdDrags || !this.#canHold()) return null;
    const p = this.#pointers.values().next().value as TrackedPointer;
    const progress = Math.min(1, Math.max(0, (now - this.#holdStart) / TAP.holdMs));
    return { x: p.x, y: p.y, progress };
  }

  /** One finger with a power on that has not begun to draw. */
  #canDraw(): boolean {
    if (!this.holdDrags || this.#isSecond || this.#holdFired) return false;
    return this.#pointers.size === 1 && this.#maxPointers === 1;
  }

  #canHold(): boolean {
    // The second press of a double tap may rest before it slides to zoom: it is never a hold.
    if (this.#isSecond || this.#moved || this.#holdFired) return false;
    return this.#pointers.size === 1 && this.#maxPointers === 1;
  }

  /**
   * Whoever is told of a `hold` keeps its pointer until it ends, as with {@link holdDrags}: what
   * follows is `holdMove`, not `drag`, and the lift is no fling (M5-55). Call it while told.
   */
  keepHold(): void {
    if (this.#holdFired && this.#pointers.size === 1) this.#holding = true;
  }

  /** Drops all pointers silently (e.g. on detach or window blur). */
  reset(): void {
    this.#pointers.clear();
    this.#samples = [];
    this.#lastTap = null;
    this.#holding = false;
    this.#pair = null;
    this.#pairMoved = null;
    this.#isSecond = this.#isSliding = false;
  }

  #endHold(t: number, isLift: boolean): void {
    if (!this.#holding) return;
    this.#holding = false;
    this.#emit({ type: 'holdEnd', t, isLift });
  }

  /** Tells what two pointers did since the last look. */
  #lookAtPair(): void {
    const pair = this.#pair;
    if (this.#pairMoved === null || !pair) return;
    this.#pairMoved = null;
    const [a, b] = [...this.#pointers.values()] as [TrackedPointer, TrackedPointer];
    const x = (a.x + b.x) / 2;
    const y = (a.y + b.y) / 2;
    const [dx, dy] = [x - pair.x, y - pair.y];
    const apart = Math.hypot(b.x - a.x, b.y - a.y);
    const canMeasure = apart >= MIN_APART_PX && pair.apart >= MIN_APART_PX;
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const twist = canMeasure ? Math.atan2(...sinCos(angle - pair.angle)) : 0;
    const scale = canMeasure ? apart / pair.apart : 1;
    pair.turn += twist;
    [pair.x, pair.y, pair.apart, pair.angle] = [x, y, apart, angle];
    const { on } = pair;
    const before = new Set(on);
    this.#decide(pair, a, b);
    // What begins now begins from here.
    const isOn = (m: Meaning): boolean => before.has(m);
    const tilts = isOn('tilt');
    const carries = !tilts && before.size > 0;
    if (before.size === 0) return;
    this.#emit({
      type: 'fingers',
      x,
      y,
      dx,
      dy,
      scale: isOn('pinch') ? scale : 1,
      twist: isOn('twist') ? twist : 0,
      tilt: tilts ? -dy : 0,
      carries,
      slides: isOn('slide'),
    });
  }

  /**
   * Which gestures the fingers have gone far enough for ({@link TWO_FINGERS}). The first clear one
   * settles until a finger lifts whether they tilt; while none is clear nothing begins.
   */
  #decide(pair: Pair, a: TrackedPointer, b: TrackedPointer): void {
    const { on } = pair;
    if (on.has('tilt')) return;
    const start = Math.hypot(pair.bx - pair.ax, pair.by - pair.ay);
    const spread = Math.abs(pair.apart - start);
    const turn = Math.abs(pair.turn);
    // Both the same way: how far the one went that went less.
    const both = (p: number, q: number): number =>
      p * q > 0 ? Math.min(Math.abs(p), Math.abs(q)) : 0;
    const across = both(a.x - pair.ax, b.x - pair.bx);
    const along = both(a.y - pair.ay, b.y - pair.by);
    const f = TWO_FINGERS;
    if (on.size === 0) {
      // Their middle went (mx, my), the one finger `differ` farther than the other.
      const [ux, uy, vx, vy] = [a.x - pair.ax, a.y - pair.ay, b.x - pair.bx, b.y - pair.by];
      const [mx, my] = [Math.abs(ux + vx) / 2, Math.abs(uy + vy) / 2];
      const differ = Math.hypot(ux - vx, uy - vy);
      // Up and down or sideways, not both; and no tilt is meant by fingers that part or turn.
      if (along >= across && along - differ > f.tiltPx) {
        on.add('tilt');
        return;
      }
      // Perhaps a tilt that one finger began before the other: wait.
      const isApart = differ - Math.min(f.tiltFirst * my, f.tiltFirstPx) > f.pinchPx;
      const isAside = mx > f.slideClear * my;
      if (!isApart && !isAside) return;
    }
    const reached: [Meaning, number][] = [
      ['pinch', start >= MIN_APART_PX ? spread / f.pinchPx : 0],
      ['twist', Math.min((turn * 180) / Math.PI / f.twistDeg, (turn * pair.apart) / 2 / f.twistPx)],
      // No slide is meant by fingers that part or turn.
      ['slide', across >= along ? (across - spread / 2) / f.slidePx : 0],
    ];
    reached.sort((p, q) => q[1] - p[1]);
    for (const [meaning, share] of reached) {
      if (share > (on.size > 0 ? f.laterFactor : 1)) on.add(meaning);
    }
  }

  /** Resets per-segment baselines after the pointer count changed. */
  #rebaseline(t: number): void {
    this.#samples = [];
    this.#pair = null;
    this.#pairMoved = null;
    const [a, b] = [...this.#pointers.values()];
    if (a && b) {
      this.#pair = {
        ...{ ax: a.x, ay: a.y, bx: b.x, by: b.y },
        turn: 0,
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
        apart: Math.hypot(b.x - a.x, b.y - a.y),
        angle: Math.atan2(b.y - a.y, b.x - a.x),
        on: new Set(),
      };
    } else if (a) this.#samples.push({ t, x: a.x, y: a.y });
  }
}

const sinCos = (angle: number): [number, number] => [Math.sin(angle), Math.cos(angle)];
