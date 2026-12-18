/**
 * Hand-written orbit camera around the planet center.
 *
 * State is plain data (`OrbitState`); all math lives in pure, unit-tested functions so input
 * input (`orbitController.ts`) only calls `rotate(dYaw, dPitch)`, `zoom(factor)` and sets
 * `state` (recenter animation). Orientation reuses the lat/lon conventions of `shared/cubeSphere.ts`:
 * `pitch` is the camera's latitude (+ = above the north pole side, +Y) and `yaw` its longitude
 * (0 along +Z, increasing toward +X).
 */

import type { PerspectiveCamera } from 'three';
import { latLonToVec3 } from '../shared/cubeSphere';
import { clamp, degToRad, type Vec3 } from '../shared/math';

/** Camera position in spherical coordinates around the target (the planet center). */
export interface OrbitState {
  /** Longitude in radians, wrapped to (-pi, pi]. */
  readonly yaw: number;
  /** Latitude in radians, clamped to [-maxPitch, maxPitch]. */
  readonly pitch: number;
  /** Distance from the planet center, world units. */
  readonly distance: number;
}

/** Limits applied to every {@link OrbitState} change. */
export interface OrbitLimits {
  readonly minDistance: number;
  readonly maxDistance: number;
  /** Max |pitch|, strictly less than pi/2 so the camera never reaches a pole (no lookAt flip). */
  readonly maxPitch: number;
}

/** Default min distance as a multiple of the planet radius. */
export const MIN_DISTANCE_FACTOR = 1.2;
/** Default max distance as a multiple of the planet radius. */
export const MAX_DISTANCE_FACTOR = 6;
/** Default pitch limit: 85 degrees. */
export const DEFAULT_MAX_PITCH = degToRad(85);

/** Home (initial and recenter) camera pitch: 20 degrees above the equator. */
export const HOME_PITCH = degToRad(20);
/** Home (initial and recenter) camera distance as a multiple of the planet radius. */
export const HOME_DISTANCE_FACTOR = 3;

/** Default limits for a planet of `radius`: distance in [1.2R, 6R], pitch within +-85 degrees. */
export function orbitLimitsForRadius(radius: number): OrbitLimits {
  return {
    minDistance: radius * MIN_DISTANCE_FACTOR,
    maxDistance: radius * MAX_DISTANCE_FACTOR,
    maxPitch: DEFAULT_MAX_PITCH,
  };
}

/** Wraps an angle to (-pi, pi]. */
export function wrapAngle(a: number): number {
  const twoPi = 2 * Math.PI;
  const w = a - twoPi * Math.floor((a + Math.PI) / twoPi); // [-pi, pi)
  return w === -Math.PI ? Math.PI : w;
}

/** Returns `state` with yaw wrapped, pitch and distance clamped. Non-finite values fall back. */
export function clampOrbitState(state: OrbitState, limits: OrbitLimits): OrbitState {
  const yaw = Number.isFinite(state.yaw) ? wrapAngle(state.yaw) : 0;
  const pitch = Number.isFinite(state.pitch)
    ? clamp(state.pitch, -limits.maxPitch, limits.maxPitch)
    : 0;
  const distance = Number.isFinite(state.distance)
    ? clamp(state.distance, limits.minDistance, limits.maxDistance)
    : limits.maxDistance;
  return { yaw, pitch, distance };
}

/** Adds yaw/pitch deltas (radians), then clamps. */
export function rotateOrbit(
  state: OrbitState,
  dYaw: number,
  dPitch: number,
  limits: OrbitLimits,
): OrbitState {
  return clampOrbitState({ ...state, yaw: state.yaw + dYaw, pitch: state.pitch + dPitch }, limits);
}

/** Multiplies distance by `factor` (< 1 zooms in), then clamps. Ignores non-positive factors. */
export function zoomOrbit(state: OrbitState, factor: number, limits: OrbitLimits): OrbitState {
  if (!(factor > 0) || !Number.isFinite(factor)) return state;
  return clampOrbitState({ ...state, distance: state.distance * factor }, limits);
}

/**
 * Moves `state` toward `target` by an exponential approach with time constant `tau` seconds,
 * frame-rate independent: each call covers the fraction `1 - exp(-dt / tau)` of the remaining
 * way. Yaw takes the shortest way around; distance is interpolated in log space so zooming feels
 * uniform. Returns exactly `target` (and `done`) once within `epsilon` (radians / log-distance).
 */
export function approachOrbit(
  state: OrbitState,
  target: OrbitState,
  dt: number,
  tau: number,
  epsilon = 1e-3,
): { state: OrbitState; done: boolean } {
  const dYaw = wrapAngle(target.yaw - state.yaw);
  const dPitch = target.pitch - state.pitch;
  const dLogDist = Math.log(target.distance / state.distance);
  const k = dt > 0 ? 1 - Math.exp(-dt / tau) : 0;
  const next = {
    yaw: wrapAngle(state.yaw + dYaw * k),
    pitch: state.pitch + dPitch * k,
    distance: state.distance * Math.exp(dLogDist * k),
  };
  const r = 1 - k;
  if (
    Math.abs(dYaw * r) < epsilon &&
    Math.abs(dPitch * r) < epsilon &&
    Math.abs(dLogDist * r) < epsilon
  ) {
    return { state: target, done: true };
  }
  return { state: next, done: false };
}

/** Cartesian camera position for `state`, orbiting the origin. */
export function orbitPosition(state: OrbitState): Vec3 {
  const d = latLonToVec3(state.pitch, state.yaw);
  return { x: d.x * state.distance, y: d.y * state.distance, z: d.z * state.distance };
}

/**
 * Drives a three.js PerspectiveCamera from an {@link OrbitState}. Always looks at the origin.
 * Input code calls `rotate` / `zoom`; `apply` writes the state into the camera.
 */
export class OrbitCamera {
  readonly camera: PerspectiveCamera;
  readonly radius: number;
  readonly limits: OrbitLimits;
  /** Default view: {@link HOME_PITCH}, {@link HOME_DISTANCE_FACTOR} x radius, yaw 0. */
  readonly home: OrbitState;
  #state: OrbitState;

  constructor(camera: PerspectiveCamera, radius: number, initial?: Partial<OrbitState>) {
    this.camera = camera;
    this.radius = radius;
    this.limits = orbitLimitsForRadius(radius);
    this.home = clampOrbitState(
      { yaw: 0, pitch: HOME_PITCH, distance: radius * HOME_DISTANCE_FACTOR },
      this.limits,
    );
    this.#state = clampOrbitState({ ...this.home, ...initial }, this.limits);
    this.camera.near = radius * 0.01;
    this.camera.far = this.limits.maxDistance + radius * 2;
    this.camera.updateProjectionMatrix();
    this.apply();
  }

  get state(): OrbitState {
    return this.#state;
  }

  set state(next: OrbitState) {
    this.#state = clampOrbitState(next, this.limits);
    this.apply();
  }

  /** Rotates by yaw/pitch deltas in radians. */
  rotate(dYaw: number, dPitch: number): void {
    this.#state = rotateOrbit(this.#state, dYaw, dPitch, this.limits);
    this.apply();
  }

  /** Scales the distance by `factor` (< 1 zooms in). */
  zoom(factor: number): void {
    this.#state = zoomOrbit(this.#state, factor, this.limits);
    this.apply();
  }

  /** Height above the (flat) surface, as a fraction of the radius. Useful to scale input. */
  altitudeRatio(): number {
    return (this.#state.distance - this.radius) / this.radius;
  }

  /** Writes the current state into the camera transform. */
  apply(): void {
    const p = orbitPosition(this.#state);
    this.camera.position.set(p.x, p.y, p.z);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(0, 0, 0);
  }
}
