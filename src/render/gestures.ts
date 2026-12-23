/**
 * Pure pointer-gesture recognizer (no DOM, no three.js).
 *
 * Fed with pointer down/move/up/cancel events (id, CSS-pixel position, millisecond timestamp) and
 * a periodic `update(now)`, it emits {@link GestureIntent}s: drags, pinches, releases with a fling
 * velocity, taps, double-taps and holds (with `holdDrags`, also what the finger does after one). Mouse and touch pointers are handled identically, so a
 * mouse double-click is a double-tap. Game logic never lives here; consumers map intents to camera
 * moves or (later) commands.
 */

/** Max movement (CSS px) from the press position for a press to still count as a tap or hold. */
export const TAP_SLOP_PX = 10;
/** Max press duration (ms) for a tap. */
export const TAP_MAX_DURATION_MS = 300;
/** Max time (ms) from the first tap's release to the second tap's press for a double-tap. */
export const DOUBLE_TAP_INTERVAL_MS = 300;
/** Max distance (CSS px) between the two taps of a double-tap. */
export const DOUBLE_TAP_SLOP_PX = 40;
/** Press duration (ms) without moving after which a hold fires. */
export const HOLD_MS = 500;
/** Only pointer samples from the last this-many ms before release count toward fling velocity. */
export const VELOCITY_WINDOW_MS = 100;
/**
 * A pointer that has not moved for this long (ms) before lift-off counts as stopped: no fling.
 * pointermove is frame-aligned, so this also tolerates main-thread frames of up to ~60 ms.
 */
export const POINTER_STOPPED_MS = 60;
/** Release speeds (px/s) below this give no fling. */
export const FLING_MIN_SPEED = 60;
/** Fling speeds are capped to this (px/s) to tame noisy samples. */
export const FLING_MAX_SPEED = 6000;
/** Pinches with fingers closer than this (px) are ignored (scale would be unstable). */
const MIN_PINCH_DISTANCE_PX = 4;

/** What the recognizer reports. Positions and deltas are CSS pixels; velocities are px/s. */
export type GestureIntent =
  /** First pointer went down: stop any camera animation. */
  | { readonly type: 'grab'; readonly x: number; readonly y: number }
  /** Single pointer moved, or the midpoint of two pointers moved. */
  | { readonly type: 'drag'; readonly dx: number; readonly dy: number }
  /** Two-pointer distance changed by `scale` (new / previous; > 1 = fingers apart = zoom in). */
  | { readonly type: 'pinch'; readonly scale: number; readonly x: number; readonly y: number }
  /** Last pointer lifted. Velocity is zero unless the pointer was flung. */
  | { readonly type: 'release'; readonly vx: number; readonly vy: number }
  | { readonly type: 'tap'; readonly x: number; readonly y: number }
  /** Second tap of a double-tap (fires instead of a second `tap`). */
  | { readonly type: 'doubleTap'; readonly x: number; readonly y: number }
  | { readonly type: 'hold'; readonly x: number; readonly y: number }
  /** The held pointer moved (instead of `drag`; only with {@link GestureTracker.holdDrags}). */
  | { readonly type: 'holdMove'; readonly x: number; readonly y: number }
  /** That hold is over: lifted, cancelled, or a second pointer came down (a pinch may follow). */
  | { readonly type: 'holdEnd' };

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
 * Release velocity (px/s) from recent move samples: displacement between the oldest sample within
 * `windowMs` of `now` (or, when only the newest is that recent, the one before it if within
 * `2 * windowMs`) and the newest, over their time span. Zero when the newest sample is older than
 * `stoppedMs` (the pointer paused before lift-off) or there is no usable pair. Capped to
 * `maxSpeed`.
 */
export function estimateVelocity(
  samples: readonly PointerSample[],
  now: number,
  windowMs = VELOCITY_WINDOW_MS,
  stoppedMs = POINTER_STOPPED_MS,
  maxSpeed = FLING_MAX_SPEED,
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
 * ignored. One pointer drags (with fling velocity on release); two pointers pinch and drag their
 * midpoint. Every change in pointer count re-baselines, so going 2 -> 1 fingers never jumps.
 */
export class GestureTracker {
  readonly #emit: (intent: GestureIntent) => void;
  readonly #pointers = new Map<number, TrackedPointer>();
  /** Single-pointer samples for velocity; cleared whenever the pointer count changes. */
  #samples: PointerSample[] = [];
  /** Previous two-pointer distance and midpoint. */
  #pinchDist = 0;
  #midX = 0;
  #midY = 0;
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
   * Whether a hold that fires from now on takes over its pointer until it ends (M4-04): moves are
   * `holdMove`, not `drag`, and the lift is no fling. Off: the world can still be dragged on.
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
    this.#endHold();
    if (this.#pointers.size === 0) {
      this.#gestureStart = t;
      this.#holdStart = Math.max(t, receivedAt);
      this.#maxPointers = 0;
      this.#moved = false;
      this.#holdFired = false;
      if (this.#lastTap) {
        const far =
          t - this.#lastTap.t > DOUBLE_TAP_INTERVAL_MS ||
          Math.hypot(x - this.#lastTap.x, y - this.#lastTap.y) > DOUBLE_TAP_SLOP_PX;
        if (far) this.#lastTap = null;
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
    const dx = x - p.x;
    const dy = y - p.y;
    p.x = x;
    p.y = y;
    if (Math.hypot(x - p.startX, y - p.startY) > TAP_SLOP_PX) this.#moved = true;

    if (this.#holding) {
      if (dx !== 0 || dy !== 0) this.#emit({ type: 'holdMove', x, y });
      return;
    }
    if (this.#pointers.size === 1) {
      this.#samples.push({ t, x, y });
      // Keep only what the velocity window can use (plus slack for the release sample).
      const cutoff = t - 2 * VELOCITY_WINDOW_MS;
      while (this.#samples.length > 2 && (this.#samples[0]?.t ?? t) < cutoff) {
        this.#samples.shift();
      }
      if (dx !== 0 || dy !== 0) this.#emit({ type: 'drag', dx, dy });
      return;
    }

    const [a, b] = this.#pair();
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const mdx = midX - this.#midX;
    const mdy = midY - this.#midY;
    if (mdx !== 0 || mdy !== 0) this.#emit({ type: 'drag', dx: mdx, dy: mdy });
    if (this.#pinchDist >= MIN_PINCH_DISTANCE_PX && dist >= MIN_PINCH_DISTANCE_PX) {
      const scale = dist / this.#pinchDist;
      if (scale !== 1) this.#emit({ type: 'pinch', scale, x: midX, y: midY });
    }
    this.#pinchDist = dist;
    this.#midX = midX;
    this.#midY = midY;
  }

  pointerUp(id: number, x: number, y: number, t: number): void {
    const p = this.#pointers.get(id);
    if (!p) return;
    if (x !== p.x || y !== p.y) this.pointerMove(id, x, y, t);
    const wasSingle = this.#pointers.size === 1;
    // Velocity must be computed before the samples are cleared by the count change.
    const velocity =
      wasSingle && this.#moved && !this.#holding
        ? estimateVelocity(this.#samples, t)
        : { vx: 0, vy: 0 };
    this.#pointers.delete(id);
    this.#endHold();
    if (!wasSingle) {
      this.#rebaseline(t);
      return;
    }

    const fling = Math.hypot(velocity.vx, velocity.vy) >= FLING_MIN_SPEED;
    this.#emit(fling ? { type: 'release', ...velocity } : { type: 'release', vx: 0, vy: 0 });
    this.#samples = [];

    const isTap =
      this.#maxPointers === 1 &&
      !this.#moved &&
      !this.#holdFired &&
      t - this.#gestureStart <= TAP_MAX_DURATION_MS;
    if (!isTap) {
      this.#lastTap = null;
    } else if (this.#lastTap) {
      this.#lastTap = null;
      this.#emit({ type: 'doubleTap', x: p.startX, y: p.startY });
    } else {
      this.#lastTap = { t, x: p.startX, y: p.startY };
      this.#emit({ type: 'tap', x: p.startX, y: p.startY });
    }
  }

  /** Pointer lost (browser cancel, lost capture): no tap, no fling. */
  pointerCancel(id: number, t: number): void {
    if (!this.#pointers.delete(id)) return;
    this.#endHold();
    this.#moved = true; // disqualify tap/hold for the rest of this gesture
    this.#lastTap = null;
    if (this.#pointers.size === 0) {
      this.#samples = [];
      this.#emit({ type: 'release', vx: 0, vy: 0 });
    } else {
      this.#rebaseline(t);
    }
  }

  /** Call regularly (e.g. every frame) with the current time; fires holds. */
  update(now: number): void {
    if (this.#canHold() && now - this.#holdStart >= HOLD_MS) {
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
   * already fired).
   */
  press(now: number): { readonly x: number; readonly y: number; readonly progress: number } | null {
    if (!this.#canHold()) return null;
    const p = this.#pointers.values().next().value as TrackedPointer;
    const progress = Math.min(1, Math.max(0, (now - this.#holdStart) / HOLD_MS));
    return { x: p.x, y: p.y, progress };
  }

  #canHold(): boolean {
    return this.#pointers.size === 1 && this.#maxPointers === 1 && !this.#moved && !this.#holdFired;
  }

  /** Drops all pointers silently (e.g. on detach or window blur). */
  reset(): void {
    this.#pointers.clear();
    this.#samples = [];
    this.#lastTap = null;
    this.#holding = false;
  }

  #endHold(): void {
    if (!this.#holding) return;
    this.#holding = false;
    this.#emit({ type: 'holdEnd' });
  }

  #pair(): [TrackedPointer, TrackedPointer] {
    const it = this.#pointers.values();
    return [it.next().value as TrackedPointer, it.next().value as TrackedPointer];
  }

  /** Resets per-segment baselines after the pointer count changed. */
  #rebaseline(t: number): void {
    this.#samples = [];
    if (this.#pointers.size === 1) {
      const p = this.#pointers.values().next().value as TrackedPointer;
      this.#samples.push({ t, x: p.x, y: p.y });
    } else if (this.#pointers.size === 2) {
      const [a, b] = this.#pair();
      this.#pinchDist = Math.hypot(b.x - a.x, b.y - a.y);
      this.#midX = (a.x + b.x) / 2;
      this.#midY = (a.y + b.y) / 2;
    }
  }
}
