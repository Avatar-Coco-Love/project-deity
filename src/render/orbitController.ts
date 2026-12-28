/**
 * Maps gesture intents to camera motion (no DOM). One finger moves the ground, or turns the view
 * near the ground (a setting); two pinch, twist and tilt; a double tap flies to the place and
 * closer; the compass flies to a height or to north; the camera can follow somebody. Time-based
 * motion (glide, flights, following, hold detection) advances in `update(dt, now)`, called from the
 * frame loop. The numbers are in `cameraFeel.ts`.
 */

import { clamp, type Vec3 } from '../shared/math';
import { assertNever } from '../shared/types';
import { PLANET_RADIUS_M } from '../shared/scale';
import { latLonToVec3 } from '../shared/cubeSphere';
import {
  type CameraSettings,
  DEFAULT_CAMERA_SETTINGS,
  FLIGHT,
  FOLLOW,
  GLIDE,
  TURN_VIEW,
  TWO_FINGERS,
  ZOOM,
} from './cameraFeel';
import { CameraFlight, type FlightGoal, between, lookingAt } from './cameraFlight';
import { GestureTracker, type GestureIntent } from './gestures';
import { Inertia } from './inertia';
import { type OrbitLimits, type OrbitState, autoTilt, tiltOf } from './orbitCamera';

/**
 * Lowest altitude factor of the drag rate (M3-06; was 0.1): at the ground view (range ~0.01R) a
 * pixel moves the target ~0.4 m.
 */
const MIN_DRAG_ALTITUDE = 0.012;
/**
 * Largest turn (radians) applied in one step while a drag also moves the target (M3-06): larger
 * drags are split, so the path does not depend on how many pointer events delivered them.
 */
const MAX_TURN_STEP = 0.02;
/** Largest move of the target (radians) in one step of a drag in the ground blend (M3-23), same reason. */
const MAX_PAN_STEP = 0.02;
/** After the wheel or another mouse button the way down under the limit waits so long (s). */
const YIELD_S = 0.3;
/** Largest frame step (s) fed to animations, so a stalled tab does not jump. */
const MAX_FRAME_DT_S = 0.1;

/**
 * Rotation (dYaw, dPitch) for a drag of (dx, dy) pixels. Dragging moves the planet with the
 * pointer; slower when close to the surface so the ground tracks the pointer more closely.
 */
export function dragToRotation(
  dx: number,
  dy: number,
  altitudeRatio: number,
): { dYaw: number; dPitch: number } {
  const k = TURN_VIEW.orbitPerPx * clamp(altitudeRatio, MIN_DRAG_ALTITUDE, 1);
  return { dYaw: -dx * k, dPitch: dy * k };
}

/**
 * Camera motion for a drag of (dx, dy) pixels with "One finger: turns" (M3-06), blending orbit rotation into the ground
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
  return { dYaw: east * lonScale, dPitch: north, dHeading: -dx * TURN_VIEW.perPx * g };
}

/** Zoom factor for a wheel event's `deltaY` (positive = zoom out). */
export function wheelToZoomFactor(deltaY: number): number {
  return Math.exp(clamp(deltaY, -500, 500) * ZOOM.wheelPerPx);
}

/** What the controller drives; `OrbitCamera` implements it. Screen places are -1..1, y up. */
export interface OrbitTarget {
  state: OrbitState;
  readonly radius: number;
  readonly limits: OrbitLimits;
  /** The highest range by the god's rank (world units). */
  rangeLimit: number;
  altitudeRatio(): number;
  /** Ground-view blend in [0, 1] (M3-06). */
  groundBlend(): number;
  rotate(dYaw: number, dPitch: number): void;
  zoom(factor: number): void;
  /** Turns the view about the camera, and about the place it looks at. */
  turn(dHeading: number): void;
  twist(dHeading: number): void;
  /** Tilts it (radians, + = toward the horizon). */
  lean(dTilt: number): void;
  /** Takes hold of the ground at a place on the screen, and moves that ground to another. */
  grab(nx: number, ny: number, isStroke?: boolean, again?: boolean): void;
  readonly isGrabbing: boolean;
  carry(nx: number, ny: number): void;
  groundAngle(ax: number, ay: number, bx: number, by: number): number;
  /** Whether it looks at somebody who has to stay in sight. */
  watch(on: boolean): void;
  /** On the way to them: nothing is kept clear until it arrives. */
  isUnderway: boolean;
}

/** A rectangle of the page (CSS px). */
export interface ScreenRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface OrbitControllerOptions {
  /** Receives every gesture intent after the camera has handled it (taps, holds). */
  readonly onIntent?: (intent: GestureIntent) => void;
  /** Where the world is drawn; asked at every press. */
  readonly screen: () => ScreenRect;
  /** The place on the planet under a point of the page (unit direction), or null: the sky. */
  readonly placeAt?: (x: number, y: number) => Vec3 | null;
}

export class OrbitController {
  readonly orbit: OrbitTarget;
  readonly tracker: GestureTracker;
  readonly inertia = new Inertia();
  settings: CameraSettings = DEFAULT_CAMERA_SETTINGS;
  /** The camera goes nowhere by itself: a glide, a flight and following wait (M5-55). */
  isStill = false;
  readonly #options: OrbitControllerOptions;
  #screen: ScreenRect;
  /**
   * The fingers of this gesture hold the ground at (#heldX, #heldY), and nothing else has moved the
   * camera since. A new gesture never takes over the hold of the last one.
   */
  #isHeld = false;
  /** Held for the strokes of one finger, which are even (M5-64); else exactly. */
  #isStroke = false;
  /** Where the ground is held, or where a glide goes on (CSS px). */
  #heldX = 0;
  #heldY = 0;
  #flight: CameraFlight | null = null;
  #followed: (() => Vec3 | null) | null = null;
  /** The view came to whom it follows; what flies then (a turn, another height) stays with them. */
  #isWithThem = false;
  /**
   * The way down to a new limit: where to, besides the height. It is kept until the camera has
   * arrived, whatever touch stops the flight, so that nobody is left over the fog somewhere else.
   */
  #comeDown: Omit<FlightGoal, 'range'> | null = null;
  /** The flight on that way. */
  #descent: CameraFlight | null = null;
  /** So long (s) the mouse has the camera, which tells of no release. */
  #yieldS = 0;

  constructor(orbit: OrbitTarget, options: OrbitControllerOptions) {
    this.orbit = orbit;
    this.#options = options;
    this.#screen = options.screen();
    this.tracker = new GestureTracker((intent) => this.#handle(intent));
  }

  get flying(): boolean {
    return this.#flight !== null;
  }

  get following(): boolean {
    return this.#followed !== null;
  }

  pointerDown(id: number, x: number, y: number, t: number, receivedAt = t): void {
    this.#screen = this.#options.screen();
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
    this.#yieldFlight();
    this.#yieldS = YIELD_S;
    this.#isHeld = false;
    this.orbit.zoom(wheelToZoomFactor(deltaY));
  }

  /** The right mouse button: sideways turns the view about the camera, up and down tilts it. */
  look(dx: number, dy: number): void {
    this.stop();
    this.#yieldS = YIELD_S;
    if (dx !== 0) this.orbit.turn(-dx * TURN_VIEW.perPx);
    this.#tilt(-dy);
  }

  /** The middle mouse button: moves the ground, also with a power on, when the left one draws. */
  pan(x: number, y: number, dx: number, dy: number): void {
    this.inertia.stop();
    this.#screen = this.#options.screen();
    this.stopFollowing();
    this.#flight = null;
    this.#yieldS = YIELD_S;
    this.#hold(x - dx, y - dy, true);
    this.#carry(x, y);
  }

  /**
   * Flies to another place, range or heading, until the player moves the camera; to another range
   * with the automatic tilt there, if none is named (M5-64). Whoever is followed stays so if no
   * place is named.
   */
  flyTo(goal: FlightGoal): void {
    if (goal.at) {
      this.#letGo();
      this.#comeDown = null;
    }
    this.#fly(goal);
  }

  /**
   * The camera can rise no higher than to `range` (world units; M5-39). If it is above, it flies down
   * as soon as no finger is on the world, and to `toward`, if that is given; a touch only delays
   * that. `atOnce`: it is there.
   */
  limitRange(range: number, toward: Omit<FlightGoal, 'range'> = {}, atOnce = false): void {
    const { orbit } = this;
    orbit.rangeLimit = range;
    if (range === Infinity || atOnce) {
      if (this.#descent !== null && this.#flight === this.#descent) this.#flight = null;
      this.#comeDown = null;
      if (!this.#isTooHigh()) return;
      this.stop();
      orbit.state = { ...orbit.state, distance: orbit.radius + range };
    } else if (this.#isTooHigh()) this.#comeDown = { ...this.#comeDown, ...toward };
  }

  #isTooHigh(): boolean {
    const { state, radius, rangeLimit } = this.orbit;
    return state.distance - radius > rangeLimit * (1 + 1e-9);
  }

  /**
   * Keeps whoever is at `place` in the middle of the screen, until the player moves the ground or
   * `place` is null; from afar the camera comes nearer first. Zooming, turning and tilting go on
   * about them.
   */
  follow(place: () => Vec3 | null): void {
    const at = place();
    if (!at) return;
    this.#followed = place;
    this.#isWithThem = false;
    this.#comeDown = null;
    this.orbit.watch(true);
    const toM = this.#rangeM() > FOLLOW.fromM ? FOLLOW.toM : this.#rangeM();
    this.#fly({ at, range: (toM / PLANET_RADIUS_M) * this.orbit.radius });
  }

  stopFollowing(): void {
    if (!this.#followed) return;
    this.#letGo();
    this.#flight = null;
  }

  #letGo(): void {
    this.#followed = null;
    this.orbit.watch(false);
  }

  /** The camera was put elsewhere: nothing goes on that was going on. */
  stop(): void {
    this.inertia.stop();
    this.#isHeld = false;
    this.#letGo();
    this.#flight = null;
  }

  /** Advances glide, flight, following and hold detection. `dt` in s, `now` in ms. */
  update(dt: number, now: number): void {
    this.tracker.update(now);
    if (this.isStill) return;
    const step = clamp(dt, 0, MAX_FRAME_DT_S);
    this.#yieldS = Math.max(0, this.#yieldS - step);
    this.#goDown();
    if (this.inertia.active) this.#glide(step);
    const at = this.#followed?.() ?? null;
    if (this.#followed && !at) this.stopFollowing();
    if (this.#flight) {
      this.orbit.state = this.#flight.step(step, at ?? undefined, this.orbit.state);
      if (this.#flight.done) {
        if (this.#flight === this.#descent) this.#comeDown = null;
        this.#flight = null;
      }
    } else if (at) this.#goWith(at, step);
    if (!this.#flight) this.#isWithThem = true;
    this.orbit.isUnderway = this.#followed !== null && !this.#isWithThem;
  }

  /** Begins or goes on with the way down under the limit, if nobody else moves the camera. */
  #goDown(): void {
    if (this.#flight || this.tracker.pointerCount > 0 || this.#yieldS > 0) return;
    if (!this.#comeDown && !this.#isTooHigh()) return;
    const goal = { ...this.#comeDown, range: this.orbit.rangeLimit };
    if (goal.at) this.#letGo();
    this.#fly(goal);
    this.#descent = this.#flight;
  }

  #rangeM(): number {
    return this.orbit.altitudeRatio() * PLANET_RADIUS_M;
  }

  #fly(goal: FlightGoal): void {
    this.inertia.stop();
    this.#isHeld = false;
    const { radius, limits, state } = this.orbit;
    const range = clamp(
      goal.range ?? state.distance - radius,
      limits.minDistance - radius,
      Math.min(limits.maxDistance - radius, this.orbit.rangeLimit),
    );
    const tilt = goal.range === undefined ? goal.tilt : (goal.tilt ?? autoTilt(range / radius));
    this.#flight = new CameraFlight(state, radius, {
      ...{ ...goal, range },
      ...(tilt === undefined ? {} : { tilt }),
    });
  }

  /**
   * The player changes the height, heading or tilt: a flight ends. One that brings the camera to
   * whom it follows goes on over the ground alone, and leaves the rest to the player.
   */
  #yieldFlight(): void {
    if (!this.#flight || this.#flight.isPlaceOnly) return;
    const at = this.#followed?.();
    const { state, radius } = this.orbit;
    this.#flight = at ? new CameraFlight(state, radius, { at }, true) : null;
  }

  #goWith(at: Vec3, dt: number): void {
    const { state } = this.orbit;
    const from = latLonToVec3(state.pitch, state.yaw);
    const off = Math.hypot(at.x - from.x, at.y - from.y, at.z - from.z);
    if (off < 1e-9) return;
    const leash = FOLLOW.leash * this.orbit.altitudeRatio();
    const left = Math.min(off * Math.exp(-dt / FOLLOW.tauS), leash);
    this.orbit.state = lookingAt(state, between(from, at, 1 - left / off));
  }

  #glide(dt: number): void {
    const { dx, dy } = this.inertia.step(dt);
    if (this.settings.oneFinger === 'turns') {
      this.#turnByPixels(dx, dy);
      return;
    }
    // As a finger would that goes on from where it left, always at the same speed there.
    const [x, y] = [this.#heldX, this.#heldY];
    this.orbit.grab(...this.#onScreen(x, y), true, true);
    this.orbit.carry(...this.#onScreen(x + dx, y + dy));
  }

  #startGlide(x: number, y: number, vx: number, vy: number): void {
    const speed = Math.hypot(vx, vy);
    if (!this.settings.glide || speed === 0) return;
    // From orbit a flick mostly ends past the rim of the planet, where the ground hardly moves: it
    // counts as one in the middle.
    const { left, top, width, height } = this.#screen;
    const near = this.orbit.groundBlend();
    this.#heldX = x = left + width / 2 + (x - left - width / 2) * near;
    this.#heldY = y = top + height / 2 + (y - top - height / 2) * near;
    let share = 1;
    if (this.settings.oneFinger === 'moves') {
      // What counts is the speed over the ground.
      const step = this.orbit.groundAngle(
        ...this.#onScreen(x, y),
        ...this.#onScreen(x + vx / speed, y + vy / speed),
      );
      const most = GLIDE.maxRangesPerS * Math.min(1, this.orbit.altitudeRatio());
      share = Math.min(1, most / (step * speed || 1));
    }
    this.inertia.start(vx * share, vy * share);
  }

  #onScreen(x: number, y: number): [nx: number, ny: number] {
    const { left, top, width, height } = this.#screen;
    return [(2 * (x - left)) / Math.max(1, width) - 1, 1 - (2 * (y - top)) / Math.max(1, height)];
  }

  /** Holds the ground at a point of the page, if it is not that ground already. */
  #hold(x: number, y: number, isStroke = false): void {
    const same =
      isStroke === this.#isStroke &&
      Math.abs(x - this.#heldX) < 0.01 &&
      Math.abs(y - this.#heldY) < 0.01;
    if (this.#isHeld && this.orbit.isGrabbing && same) return;
    this.orbit.grab(...this.#onScreen(x, y), isStroke);
    this.#isHeld = true;
    this.#isStroke = isStroke;
  }

  #carry(x: number, y: number): void {
    this.orbit.carry(...this.#onScreen(x, y));
    this.#heldX = x;
    this.#heldY = y;
  }

  #tilt(px: number): void {
    if (px === 0) return;
    const sign = this.settings.tiltUp === 'horizon' ? 1 : -1;
    this.orbit.lean(sign * px * TWO_FINGERS.tiltPerPx);
  }

  /** A drag with "One finger: turns", as before M5-53. */
  #turnByPixels(dx: number, dy: number): void {
    const o = this.orbit;
    const ground = o.groundBlend();
    const altitude = o.altitudeRatio();
    const motion = (sx: number, sy: number): ReturnType<typeof dragToMotion> =>
      dragToMotion(sx, sy, altitude, ground, o.state.heading ?? 0, o.state.pitch);
    const whole = motion(dx, dy);
    const total = whole.dHeading;
    // A turn alone needs no splitting (it is exact in one step), nor does an orbit drag.
    const pan = Math.hypot(whole.dYaw * Math.cos(o.state.pitch), whole.dPitch);
    const n =
      pan > 0 && ground > 0
        ? Math.max(1, Math.ceil(Math.abs(total) / MAX_TURN_STEP), Math.ceil(pan / MAX_PAN_STEP))
        : 1;
    for (let i = 0; i < n; i++) {
      // Half the turn on each side of the move: dragging back retraces the path.
      if (total !== 0) o.turn(total / n / 2);
      const { dYaw, dPitch } = motion(dx / n, dy / n);
      o.rotate(dYaw, dPitch);
      if (total !== 0) o.turn(total / n / 2);
    }
  }

  /** Two fingers: the ground between them stays there, or the middle of the view if they tilt. */
  #twoFingers(i: Extract<GestureIntent, { type: 'fingers' }>): void {
    if (i.slides) this.stopFollowing();
    if (i.scale !== 1 || i.twist !== 0 || i.tilt !== 0) this.#yieldFlight();
    // Whoever is followed stays in the middle.
    const carries = i.carries && !this.#followed;
    if (carries) this.#hold(i.x - i.dx, i.y - i.dy);
    else this.#isHeld = false;
    if (i.scale !== 1) this.orbit.zoom(1 / i.scale);
    // The ground turns with the fingers, so the view turns the other way.
    if (i.twist !== 0) this.orbit.twist(-i.twist * TWO_FINGERS.twistRate);
    this.#tilt(i.tilt);
    if (carries) this.#carry(i.x, i.y);
  }

  #handle(intent: GestureIntent): void {
    switch (intent.type) {
      case 'grab':
        this.inertia.stop();
        this.#isHeld = false;
        // The way to whom the camera follows goes on: this may be a tap.
        if (!this.#followed) this.#flight = null;
        break;
      case 'drag':
        // The trembling of a tap does not let go of whom the camera follows.
        if (this.#followed && !intent.isClear) break;
        this.stopFollowing();
        if (this.settings.oneFinger === 'turns') this.#turnByPixels(intent.dx, intent.dy);
        else {
          this.#hold(intent.x - intent.dx, intent.y - intent.dy, true);
          this.#carry(intent.x, intent.y);
        }
        break;
      case 'fingers':
        this.#twoFingers(intent);
        break;
      case 'slideZoom': {
        // About the place that was tapped.
        const carries = !this.#followed;
        if (intent.dy !== 0) this.#yieldFlight();
        if (carries) this.#hold(intent.x, intent.y);
        this.orbit.zoom(Math.exp(-intent.dy * ZOOM.slidePerPx));
        if (carries) this.#carry(intent.x, intent.y);
        break;
      }
      case 'release':
        this.#isHeld = false;
        this.#startGlide(intent.x, intent.y, intent.vx, intent.vy);
        break;
      case 'doubleTap': {
        const at = this.#options.placeAt?.(intent.x, intent.y);
        const { state, radius } = this.orbit;
        const range = (state.distance - radius) * FLIGHT.tapCloser;
        // As tilted as the height has it, but a view tilted farther is not flattened.
        const tilt = Math.max(tiltOf(state, radius), autoTilt(range / radius));
        // On the way down it is a touch like any other.
        if (at && !this.#comeDown) this.flyTo({ at, range, tilt });
        break;
      }
      case 'tap':
      case 'hold':
      case 'holdMove':
      case 'holdEnd':
        break;
      default:
        assertNever(intent);
    }
    this.#options.onIntent?.(intent);
  }
}
