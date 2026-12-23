/**
 * Maps gesture intents to orbit-camera motion (no DOM): drag rotates (M3-06: near the ground a
 * horizontal drag turns the view and a vertical one moves forward / back along the heading),
 * release coasts with inertia, pinch and wheel zoom, double-tap animates back to the home view.
 * Time-based motion (inertia, recenter, hold detection) advances in `update(dt, now)`, called
 * from the frame loop.
 */

import { clamp } from '../shared/math';
import { assertNever } from '../shared/types';
import { GestureTracker, type GestureIntent } from './gestures';
import { Inertia } from './inertia';
import { approachOrbit, type OrbitState } from './orbitCamera';

/** Radians of rotation per dragged pixel at altitude = 1 radius. */
const ROTATE_PER_PIXEL = 0.005;
/**
 * Lowest altitude factor of the drag rate (M3-06; was 0.1): at the ground view (range ~0.01R) a
 * pixel moves the target ~0.4 m.
 */
const MIN_DRAG_ALTITUDE = 0.012;
/** Heading change per horizontally dragged pixel at the ground view (radians, M3-06). */
export const TURN_PER_PIXEL = 0.004;
/**
 * Largest turn (radians) applied in one step while a drag also moves the target (M3-06): larger
 * drags are split, so the path does not depend on how many pointer events delivered them.
 */
const MAX_TURN_STEP = 0.02;
/** Largest move of the target (radians) in one step of a drag in the ground blend (M3-23), same reason. */
const MAX_PAN_STEP = 0.02;
/** Wheel zoom sensitivity: factor = exp(deltaY * WHEEL_ZOOM). */
const WHEEL_ZOOM = 0.001;
/** Time constant (s) of the double-tap recenter animation (~90% of the way in 0.3 s). */
export const RECENTER_TIME_CONSTANT_S = 0.13;
/** Largest frame step (s) fed to animations, so a stalled tab does not jump. */
export const MAX_FRAME_DT_S = 0.1;

/**
 * Rotation (dYaw, dPitch) for a drag of (dx, dy) pixels. Dragging moves the planet with the
 * pointer; slower when close to the surface so the ground tracks the pointer more closely.
 */
export function dragToRotation(
  dx: number,
  dy: number,
  altitudeRatio: number,
): { dYaw: number; dPitch: number } {
  const k = ROTATE_PER_PIXEL * clamp(altitudeRatio, MIN_DRAG_ALTITUDE, 1);
  return { dYaw: -dx * k, dPitch: dy * k };
}

/**
 * Camera motion for a drag of (dx, dy) pixels (M3-06), blending orbit rotation into the ground
 * view by `ground` (0..1, {@link groundBlend}): the vertical part moves the target along the
 * heading (dragging down moves forward, the ground follows the finger), the horizontal part moves
 * it sideways (orbit) or turns the view about the camera (ground: `dHeading`, dragging right turns
 * left, as if pulling the world). With heading 0 and ground 0 this is {@link dragToRotation}. On
 * the ground a yaw step is divided by cos(latitude), taken halfway through the move (so the
 * opposite drag undoes it), so moves have the same length everywhere.
 */
export function dragToMotion(
  dx: number,
  dy: number,
  altitudeRatio: number,
  ground: number,
  heading: number,
  pitch: number,
): { dYaw: number; dPitch: number; dHeading: number } {
  const g = clamp(ground, 0, 1);
  const { dYaw: side, dPitch: fwd } = dragToRotation(dx * (1 - g), dy, altitudeRatio);
  const ch = Math.cos(heading);
  const sh = Math.sin(heading);
  const east = side * ch + fwd * sh;
  const north = -side * sh + fwd * ch;
  const lonScale = g > 0 ? 1 + g * (1 / Math.max(Math.cos(pitch + north / 2), 0.2) - 1) : 1;
  return { dYaw: east * lonScale, dPitch: north, dHeading: -dx * TURN_PER_PIXEL * g };
}

/** Zoom factor for a wheel event's `deltaY` (positive = zoom out). */
export function wheelToZoomFactor(deltaY: number): number {
  return Math.exp(clamp(deltaY, -500, 500) * WHEEL_ZOOM);
}

/** What the controller drives; `OrbitCamera` implements it. */
export interface OrbitTarget {
  state: OrbitState;
  readonly home: OrbitState;
  rotate(dYaw: number, dPitch: number): void;
  zoom(factor: number): void;
  altitudeRatio(): number;
  /** Ground-view blend in [0, 1] (M3-06); absent = 0 (orbit only). */
  groundBlend?(): number;
  /** Turns the view about the camera (M3-06 ground view). */
  turn?(dHeading: number): void;
}

export interface OrbitControllerOptions {
  /** Receives every gesture intent after the camera has handled it (taps/holds for later use). */
  readonly onIntent?: (intent: GestureIntent) => void;
}

export class OrbitController {
  readonly orbit: OrbitTarget;
  readonly tracker: GestureTracker;
  readonly inertia = new Inertia();
  readonly #onIntent: ((intent: GestureIntent) => void) | undefined;
  #recenterTarget: OrbitState | null = null;

  constructor(orbit: OrbitTarget, options: OrbitControllerOptions = {}) {
    this.orbit = orbit;
    this.#onIntent = options.onIntent;
    this.tracker = new GestureTracker((intent) => this.#handle(intent));
  }

  /** True while the recenter animation runs. */
  get recentering(): boolean {
    return this.#recenterTarget !== null;
  }

  pointerDown(id: number, x: number, y: number, t: number, receivedAt = t): void {
    this.tracker.pointerDown(id, x, y, t, receivedAt);
  }
  pointerMove(id: number, x: number, y: number, t: number): void {
    this.tracker.pointerMove(id, x, y, t);
  }
  pointerUp(id: number, x: number, y: number, t: number): void {
    this.tracker.pointerUp(id, x, y, t);
  }
  pointerCancel(id: number, t: number): void {
    this.tracker.pointerCancel(id, t);
  }

  /** Wheel zoom; `deltaY` in pixels (positive = zoom out). */
  wheel(deltaY: number): void {
    this.#recenterTarget = null;
    this.orbit.zoom(wheelToZoomFactor(deltaY));
  }

  /** Starts the animation back to the home pitch and distance, keeping the current yaw. */
  recenter(): void {
    this.inertia.stop();
    this.#recenterTarget = { ...this.orbit.home, yaw: this.orbit.state.yaw };
  }

  /** Advances inertia, the recenter animation and hold detection. `dt` in s, `now` in ms. */
  update(dt: number, now: number): void {
    this.tracker.update(now);
    const step = clamp(dt, 0, MAX_FRAME_DT_S);
    if (this.inertia.active) {
      const { dx, dy } = this.inertia.step(step);
      this.#rotateByPixels(dx, dy);
    }
    if (this.#recenterTarget) {
      const r = approachOrbit(
        this.orbit.state,
        this.#recenterTarget,
        step,
        RECENTER_TIME_CONSTANT_S,
      );
      this.orbit.state = r.state;
      if (r.done) this.#recenterTarget = null;
    }
  }

  #rotateByPixels(dx: number, dy: number): void {
    const o = this.orbit;
    const ground = o.groundBlend?.() ?? 0;
    const altitude = o.altitudeRatio();
    const motion = (sx: number, sy: number): ReturnType<typeof dragToMotion> =>
      dragToMotion(sx, sy, altitude, ground, o.state.heading ?? 0, o.state.pitch);
    const whole = motion(dx, dy);
    const total = o.turn ? whole.dHeading : 0;
    // A turn alone needs no splitting (it is exact in one step), nor does an orbit drag.
    const pan = Math.hypot(whole.dYaw * Math.cos(o.state.pitch), whole.dPitch);
    const n =
      pan > 0 && ground > 0
        ? Math.max(1, Math.ceil(Math.abs(total) / MAX_TURN_STEP), Math.ceil(pan / MAX_PAN_STEP))
        : 1;
    for (let i = 0; i < n; i++) {
      // Half the turn on each side of the move: dragging back retraces the path.
      if (total !== 0) o.turn?.(total / n / 2);
      const { dYaw, dPitch } = motion(dx / n, dy / n);
      o.rotate(dYaw, dPitch);
      if (total !== 0) o.turn?.(total / n / 2);
    }
  }

  #handle(intent: GestureIntent): void {
    switch (intent.type) {
      case 'grab':
        this.inertia.stop();
        this.#recenterTarget = null;
        break;
      case 'drag':
        this.#rotateByPixels(intent.dx, intent.dy);
        break;
      case 'pinch':
        this.orbit.zoom(1 / intent.scale);
        break;
      case 'release':
        this.inertia.start(intent.vx, intent.vy);
        break;
      case 'doubleTap':
        this.recenter();
        break;
      case 'tap':
      case 'hold':
      case 'holdMove':
      case 'holdEnd':
        break;
      default:
        assertNever(intent);
    }
    this.#onIntent?.(intent);
  }
}
