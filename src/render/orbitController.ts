/**
 * Maps gesture intents to orbit-camera motion (no DOM): drag rotates, release coasts with
 * inertia, pinch and wheel zoom, double-tap animates back to the home view. Time-based motion
 * (inertia, recenter, hold detection) advances in `update(dt, now)`, called from the frame loop.
 */

import { clamp } from '../shared/math';
import { assertNever } from '../shared/types';
import { GestureTracker, type GestureIntent } from './gestures';
import { Inertia } from './inertia';
import { approachOrbit, type OrbitState } from './orbitCamera';

/** Radians of rotation per dragged pixel at altitude = 1 radius. */
const ROTATE_PER_PIXEL = 0.005;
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
  const k = ROTATE_PER_PIXEL * clamp(altitudeRatio, 0.1, 1);
  return { dYaw: -dx * k, dPitch: dy * k };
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

  pointerDown(id: number, x: number, y: number, t: number): void {
    this.tracker.pointerDown(id, x, y, t);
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
    const { dYaw, dPitch } = dragToRotation(dx, dy, this.orbit.altitudeRatio());
    this.orbit.rotate(dYaw, dPitch);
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
        break;
      default:
        assertNever(intent);
    }
    this.#onIntent?.(intent);
  }
}
