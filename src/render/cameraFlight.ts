/**
 * A flight of the camera to another place, height or heading (M5-53): double tap, compass,
 * following. Pure: a function of the time since the start. The way over the ground goes in step
 * with the height, so that the place aimed at does not swing about on the screen.
 */

import { latLonToVec3 } from '../shared/cubeSphere';
import { clamp, type Vec3 } from '../shared/math';
import { FLIGHT } from './cameraFeel';
import { tiltOf, withTilt, wrapAngle, type OrbitState } from './orbitCamera';

export interface FlightGoal {
  /** The place to look at (unit direction); absent: where the camera looks now. */
  readonly at?: Vec3;
  /** Range from there (world units); absent: as now. */
  readonly range?: number;
  readonly heading?: number;
  /** Tilt there (radians from straight down); absent: the camera's own numbers stay as they are. */
  readonly tilt?: number;
}

/** The unit direction `share` of the way from `a` to `b`, the short way round. */
export function between(a: Vec3, b: Vec3, share: number): Vec3 {
  const cos = clamp(a.x * b.x + a.y * b.y + a.z * b.z, -1, 1);
  const x = b.x - a.x * cos;
  const y = b.y - a.y * cos;
  const z = b.z - a.z * cos;
  const sin = Math.hypot(x, y, z);
  // The same place, or the one opposite, to which no way is the short one.
  if (sin < 1e-12) return share < 1 ? a : b;
  const angle = Math.atan2(sin, cos) * share;
  const s = Math.sin(angle) / sin;
  const c = Math.cos(angle);
  return { x: a.x * c + x * s, y: a.y * c + y * s, z: a.z * c + z * s };
}

/** `state` looking at the unit direction `at`. */
export function lookingAt(state: OrbitState, at: Vec3): OrbitState {
  return { ...state, yaw: Math.atan2(at.x, at.z), pitch: Math.atan2(at.y, Math.hypot(at.x, at.z)) };
}

export class CameraFlight {
  readonly duration: number;
  /** Moves over the ground only: range, heading and tilt stay as they are, whoever changes them. */
  readonly isPlaceOnly: boolean;
  readonly #from: OrbitState;
  readonly #start: Vec3;
  readonly #goal: FlightGoal;
  readonly #radius: number;
  readonly #r0: number;
  readonly #r1: number;
  readonly #tilt: number;
  #time = 0;

  constructor(from: OrbitState, radius: number, goal: FlightGoal, isPlaceOnly = false) {
    this.#from = from;
    this.isPlaceOnly = isPlaceOnly;
    this.#radius = radius;
    this.#goal = goal;
    this.#tilt = tiltOf(from, radius);
    this.#start = latLonToVec3(from.pitch, from.yaw);
    this.#r0 = from.distance - radius;
    this.#r1 = goal.range ?? this.#r0;
    const at = goal.at;
    const s = this.#start;
    const way = at ? Math.hypot(at.x - s.x, at.y - s.y, at.z - s.z) * radius : 0;
    this.duration = Math.min(
      FLIGHT.maxS,
      FLIGHT.minS +
        FLIGHT.perZoomS * Math.abs(Math.log(this.#r1 / this.#r0)) +
        FLIGHT.perWayS * Math.log1p(way / Math.min(this.#r0, this.#r1)),
    );
  }

  get done(): boolean {
    return this.#time >= this.duration;
  }

  /** The state `dt` seconds on. `at`: the place aimed at, if it moves; `now`: the state as it is. */
  step(dt: number, at = this.#goal.at, now = this.#from): OrbitState {
    this.#time = Math.min(this.duration, this.#time + Math.max(0, dt));
    const t = this.#time / this.duration;
    const e = t * t * (3 - 2 * t);
    if (this.isPlaceOnly) {
      return at ? lookingAt(now, between(this.#start, at, t < 1 ? e : 1)) : now;
    }
    const range = this.#r0 * Math.exp(Math.log(this.#r1 / this.#r0) * e);
    const climb = this.#r1 - this.#r0;
    const share = Math.abs(climb) > 1e-3 * this.#r0 ? (range - this.#r0) / climb : e;
    const h0 = this.#from.heading ?? 0;
    const h1 = this.#goal.heading ?? h0;
    const turned = h1 === h0 ? h0 : wrapAngle(h0 + wrapAngle(h1 - h0) * e);
    const state: OrbitState = {
      ...this.#from,
      distance: this.#radius + (t < 1 ? range : this.#r1),
      ...(this.#from.heading !== undefined || h1 !== 0 ? { heading: t < 1 ? turned : h1 } : {}),
    };
    const { tilt } = this.#goal;
    const t0 = this.#tilt;
    const view =
      tilt === undefined
        ? state
        : withTilt(state, this.#radius, t < 1 ? t0 + (tilt - t0) * e : tilt);
    return at ? lookingAt(view, between(this.#start, at, t < 1 ? share : 1)) : view;
  }
}
