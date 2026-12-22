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
import { latLonToVec3, localEastNorth } from '../shared/cubeSphere';
import { clamp, degToRad, type Vec3 } from '../shared/math';
import { PLANET_RADIUS_M } from '../shared/scale';

/**
 * Camera state (M1-05, M3-06). `yaw` / `pitch` are the longitude / latitude of the view target on
 * the planet (the point at the screen centre; with no tilt it is straight under the camera, as
 * before M3-06), `distance` is the planet radius plus the camera's range to that target. Near the
 * ground the camera tilts toward the horizon ({@link autoTilt}) and turns by `heading`.
 */
export interface OrbitState {
  /** Longitude in radians, wrapped to (-pi, pi]. */
  readonly yaw: number;
  /** Latitude in radians, clamped to [-maxPitch, maxPitch]. */
  readonly pitch: number;
  /** Planet radius + the camera's range to the target, world units. */
  readonly distance: number;
  /**
   * View heading (M3-06), radians, 0 = north (as before M3-06: north is up on screen), increasing
   * toward east; wrapped to (-pi, pi]. Absent = 0.
   */
  readonly heading?: number;
  /**
   * Tilt override (M3-06, debug and screenshots), radians from looking straight down, clamped to
   * [0, {@link MAX_TILT}]. Absent = automatic ({@link autoTilt} of the range).
   */
  readonly tilt?: number;
}

/** Limits applied to every {@link OrbitState} change. */
export interface OrbitLimits {
  readonly minDistance: number;
  readonly maxDistance: number;
  /** Max |pitch|, strictly less than pi/2 so the camera never reaches a pole (no lookAt flip). */
  readonly maxPitch: number;
  /**
   * Planet radius (M3-06): with it, zooming below {@link ZOOM_KNEE_FACTOR} x radius scales the
   * range to the ground rather than the distance to the centre (see {@link zoomOrbit}).
   */
  readonly radius?: number;
}

/**
 * Lowest range from the camera to its target, metres (M3-06 ground view): with the full tilt the
 * eye is ~15 m above the target's ground and ~58 m behind it.
 */
export const MIN_RANGE_M = 60;
/**
 * Default min distance as a multiple of the planet radius: the radius plus {@link MIN_RANGE_M}
 * (M3-06; was 1.07R, 0.03R above the highest terrain, while the camera looked straight down).
 * The camera itself is kept {@link GROUND_CLEARANCE_M} above the ground under it.
 */
export const MIN_DISTANCE_FACTOR = 1 + MIN_RANGE_M / PLANET_RADIUS_M;
/** Default max distance as a multiple of the planet radius. */
export const MAX_DISTANCE_FACTOR = 6;
/** Default pitch limit: 85 degrees. */
export const DEFAULT_MAX_PITCH = degToRad(85);

/** Home (initial and recenter) camera pitch: 20 degrees above the equator. */
export const HOME_PITCH = degToRad(20);
/** Home (initial and recenter) camera distance as a multiple of the planet radius. */
export const HOME_DISTANCE_FACTOR = 3;

/** Default highest terrain above the radius, as a multiple of it (terrain `landRelief`). */
export const DEFAULT_MAX_SURFACE_HEIGHT_FACTOR = 0.04;
/** Near plane = this fraction of the camera's height above the highest possible terrain. */
export const NEAR_PLANE_FRACTION = 0.8;

/**
 * Ground view (M3-06). The camera looks straight down at ranges >= {@link TILT_START_RANGE} radii
 * (1.5R: orbit views are unchanged) and tilts toward the horizon as it descends, smoothly in log
 * range, up to {@link MAX_TILT} at {@link TILT_FULL_RANGE} radii and below.
 */
export const TILT_START_RANGE = 0.5;
export const TILT_FULL_RANGE = 0.012;
/** Largest tilt from looking straight down (76 degrees: the horizon in the upper fifth). */
export const MAX_TILT = degToRad(76);
/** Least height of the camera above the ground or water under it and around it (metres). */
export const GROUND_CLEARANCE_M = 6;
/** Near plane = this fraction of the camera's height above the local ground (ground view). */
export const GROUND_NEAR_FRACTION = 0.4;
/** Smallest near plane, metres (depth precision near the ground; plants closer are clipped). */
export const MIN_NEAR_M = 0.3;
/** Time constant (s) with which the view target follows the ground height (no jolts). */
export const TARGET_HEIGHT_TAU_S = 0.12;
/**
 * How fast the height held while turning (see `OrbitCamera.turn`) returns to the ground per
 * e-fold of zoom; by moving, it falls by a factor e per camera range travelled.
 */
const HELD_HEIGHT_PER_ZOOM = 2;
/**
 * Zoom (M3-06): above this distance (radii) a zoom factor scales the distance to the centre (as
 * before); below it, a power of the range to the ground, continuous in slope at the knee, so the
 * descent from orbit to a few tens of metres takes a few pinches.
 */
export const ZOOM_KNEE_FACTOR = 2;

/**
 * Ground blend in [0, 1] for a camera range of `range` planet radii: 0 at and above
 * {@link TILT_START_RANGE}, 1 at and below {@link TILT_FULL_RANGE}, smoothstep in log range. Drives
 * the tilt, the target's lift onto the ground and the terrain / vegetation budget split.
 */
export function groundBlend(range: number): number {
  if (!(range > 0)) return 1;
  const t =
    (Math.log(TILT_START_RANGE) - Math.log(range)) /
    (Math.log(TILT_START_RANGE) - Math.log(TILT_FULL_RANGE));
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
}

/** Automatic tilt (radians from straight down) for a range of `range` planet radii. */
export function autoTilt(range: number): number {
  return MAX_TILT * groundBlend(range);
}

/** Default limits for a planet of `radius`: distance in [R + 60 m, 6R], pitch within +-85 degrees. */
export function orbitLimitsForRadius(radius: number): OrbitLimits {
  return {
    minDistance: radius * MIN_DISTANCE_FACTOR,
    maxDistance: radius * MAX_DISTANCE_FACTOR,
    maxPitch: DEFAULT_MAX_PITCH,
    radius,
  };
}

/** Wraps an angle to (-pi, pi]. */
export function wrapAngle(a: number): number {
  const twoPi = 2 * Math.PI;
  const w = a - twoPi * Math.floor((a + Math.PI) / twoPi); // [-pi, pi)
  return w === -Math.PI ? Math.PI : w;
}

/**
 * Returns `state` with yaw and heading wrapped, pitch, distance and tilt clamped. Non-finite values
 * fall back. `heading` and `tilt` are kept only when present.
 */
export function clampOrbitState(state: OrbitState, limits: OrbitLimits): OrbitState {
  const yaw = Number.isFinite(state.yaw) ? wrapAngle(state.yaw) : 0;
  const pitch = Number.isFinite(state.pitch)
    ? clamp(state.pitch, -limits.maxPitch, limits.maxPitch)
    : 0;
  const distance = Number.isFinite(state.distance)
    ? clamp(state.distance, limits.minDistance, limits.maxDistance)
    : limits.maxDistance;
  const out: { yaw: number; pitch: number; distance: number; heading?: number; tilt?: number } = {
    yaw,
    pitch,
    distance,
  };
  if (state.heading !== undefined) {
    out.heading = Number.isFinite(state.heading) ? wrapAngle(state.heading) : 0;
  }
  if (state.tilt !== undefined && Number.isFinite(state.tilt)) {
    out.tilt = clamp(state.tilt, 0, MAX_TILT);
  }
  return out;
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

/** Zoom coordinate of a distance (see {@link ZOOM_KNEE_FACTOR}): ln(distance) above the knee. */
function zoomCoordinate(distance: number, radius: number): number {
  const knee = radius * ZOOM_KNEE_FACTOR;
  if (distance >= knee) return Math.log(distance);
  const s = (knee - radius) / knee;
  return Math.log(knee) + s * Math.log(Math.max(1e-9, distance - radius) / (knee - radius));
}

function distanceFromZoom(z: number, radius: number): number {
  const knee = radius * ZOOM_KNEE_FACTOR;
  if (z >= Math.log(knee)) return Math.exp(z);
  const s = (knee - radius) / knee;
  return radius + (knee - radius) * Math.exp((z - Math.log(knee)) / s);
}

/**
 * Zooms by `factor` (< 1 zooms in), then clamps. Ignores non-positive factors. Above
 * {@link ZOOM_KNEE_FACTOR} radii the distance is multiplied by `factor` (M1-05); below it (M3-06,
 * when `limits.radius` is set) the range to the ground scales by `factor^(knee / (knee - R))`, so
 * the zoom rate is continuous at the knee and stays proportional near the ground.
 */
export function zoomOrbit(state: OrbitState, factor: number, limits: OrbitLimits): OrbitState {
  if (!(factor > 0) || !Number.isFinite(factor)) return state;
  const r = limits.radius;
  const distance =
    r === undefined
      ? state.distance * factor
      : distanceFromZoom(zoomCoordinate(state.distance, r) + Math.log(factor), r);
  return clampOrbitState({ ...state, distance }, limits);
}

/**
 * Moves `state` toward `target` by an exponential approach with time constant `tau` seconds,
 * frame-rate independent: each call covers the fraction `1 - exp(-dt / tau)` of the remaining
 * way. Yaw and heading take the shortest way around; distance is interpolated in log space so
 * zooming feels uniform; a tilt override is dropped (the automatic tilt follows the distance).
 * Returns exactly `target` (and `done`) once within `epsilon` (radians / log-distance).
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
  const dHeading = wrapAngle((target.heading ?? 0) - (state.heading ?? 0));
  const k = dt > 0 ? 1 - Math.exp(-dt / tau) : 0;
  const next: OrbitState = {
    yaw: wrapAngle(state.yaw + dYaw * k),
    pitch: state.pitch + dPitch * k,
    distance: state.distance * Math.exp(dLogDist * k),
    ...(state.heading !== undefined || target.heading !== undefined
      ? { heading: wrapAngle((state.heading ?? 0) + dHeading * k) }
      : {}),
  };
  const r = 1 - k;
  if (
    Math.abs(dYaw * r) < epsilon &&
    Math.abs(dPitch * r) < epsilon &&
    Math.abs(dLogDist * r) < epsilon &&
    Math.abs(dHeading * r) < epsilon
  ) {
    return { state: target, done: true };
  }
  return { state: next, done: false };
}

/**
 * Near/far clip planes for a camera at `distance` from the center looking at it. Every surface point
 * (radius <= `radius + maxSurfaceHeight`) is at least `distance - radius - maxSurfaceHeight` away
 * along the view axis, so the near plane scales with altitude (good depth precision near the
 * ground); nothing visible lies beyond the planet center, so `far = distance + radius` is ample.
 */
export function clipPlanesForDistance(
  distance: number,
  radius: number,
  maxSurfaceHeight: number,
): { near: number; far: number } {
  const clearance = distance - radius - maxSurfaceHeight;
  return {
    near: Math.max(radius * 1e-4, NEAR_PLANE_FRACTION * clearance),
    far: distance + radius,
  };
}

/**
 * Clip planes of a camera at `cameraRadius` from the centre in any direction (M3-06 tilted views),
 * `groundClearance` (world units, Infinity = not sampled) above the highest ground or water near
 * it. Near: the larger of
 * the orbit rule (0.8 x the height above the highest possible terrain) and
 * {@link GROUND_NEAR_FRACTION} x the local clearance, at least {@link MIN_NEAR_M}. Far: the
 * distance to the horizon of the highest terrain (anything farther is behind the sea-level
 * sphere, which the sky pass draws as sea), never more than `cameraRadius + radius`.
 */
export function clipPlanesForView(
  cameraRadius: number,
  radius: number,
  maxSurfaceHeight: number,
  groundClearance: number,
): { near: number; far: number } {
  const orbit = NEAR_PLANE_FRACTION * (cameraRadius - radius - maxSurfaceHeight);
  const local = Number.isFinite(groundClearance) ? GROUND_NEAR_FRACTION * groundClearance : 0;
  const near = Math.max(orbit, local, (radius * MIN_NEAR_M) / PLANET_RADIUS_M);
  const top = radius + maxSurfaceHeight;
  const horizon =
    Math.sqrt(Math.max(0, cameraRadius * cameraRadius - radius * radius)) +
    Math.sqrt(top * top - radius * radius);
  return { near, far: Math.min(cameraRadius + radius, 1.05 * horizon) };
}

/** Cartesian camera position for an untilted `state` (heading 0), orbiting the origin. */
export function orbitPosition(state: OrbitState): Vec3 {
  const d = latLonToVec3(state.pitch, state.yaw);
  return { x: d.x * state.distance, y: d.y * state.distance, z: d.z * state.distance };
}

/** Camera placement for a state (see {@link orbitPose}). */
export interface OrbitPose {
  /** Camera position, world units. */
  readonly position: Vec3;
  /** The point it looks at (the target on the ground, lifted by `targetHeight`). */
  readonly target: Vec3;
  /** Screen-up direction (unit, orthogonal to the view direction). */
  readonly up: Vec3;
  /** Tilt from looking straight down (radians). */
  readonly tilt: number;
  /** {@link groundBlend} of the range. */
  readonly ground: number;
}

/**
 * Camera pose for `state` around a planet of `radius` (M3-06): the target is the surface point at
 * (pitch, yaw) lifted by `targetHeight` (world units); the camera is `distance - radius` away from
 * it, tilted from the local up by the tilt toward the opposite of the heading, and looks at it.
 * With no tilt and heading 0 this is the M1-05 orbit camera (position `orbitPosition`, north up).
 */
export function orbitPose(state: OrbitState, radius: number, targetHeight = 0): OrbitPose {
  const d = latLonToVec3(state.pitch, state.yaw);
  localEastNorth(d.x, d.y, d.z, EN);
  const h = state.heading ?? 0;
  const ch = Math.cos(h);
  const sh = Math.sin(h);
  // Forward (the heading on the ground).
  const fx = (EN[3] as number) * ch + (EN[0] as number) * sh;
  const fy = (EN[4] as number) * ch + (EN[1] as number) * sh;
  const fz = (EN[5] as number) * ch + (EN[2] as number) * sh;
  const range = Math.max(0, state.distance - radius);
  const ground = groundBlend(range / radius);
  const tilt = state.tilt ?? MAX_TILT * ground;
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const tr = radius + targetHeight;
  const target = { x: d.x * tr, y: d.y * tr, z: d.z * tr };
  return {
    position: {
      x: target.x + range * (d.x * ct - fx * st),
      y: target.y + range * (d.y * ct - fy * st),
      z: target.z + range * (d.z * ct - fz * st),
    },
    target,
    up: { x: d.x * st + fx * ct, y: d.y * st + fy * ct, z: d.z * st + fz * ct },
    tilt,
    ground,
  };
}

const EN = [0, 0, 0, 0, 0, 0];

/**
 * Turns the view by `dHeading` (positive = clockwise from above, toward the east from north) about
 * the camera (M3-06 ground view "look"): the target and its heading direction turn rigidly about
 * the vertical through the camera (`camera`, its unit direction from the centre), so the camera
 * stays where it is however the turn is split into steps. `state.heading` is measured at the
 * target, whose north differs from the camera's (meridian convergence), so it does not change by
 * exactly `dHeading` away from the equator. At the pitch limit the turn stops (the camera does
 * not move) at the point where the target reaches it.
 */
export function turnAboutCamera(
  state: OrbitState,
  camera: Vec3,
  dHeading: number,
  limits: OrbitLimits,
): OrbitState {
  const heading = state.heading ?? 0;
  const t = latLonToVec3(state.pitch, state.yaw);
  const c = camera;
  // c x t: its length is the sine of the angle between the camera and the target.
  const kx = c.y * t.z - c.z * t.y;
  const ky = c.z * t.x - c.x * t.z;
  const kz = c.x * t.y - c.y * t.x;
  if (Math.hypot(kx, ky, kz) < 1e-12) {
    // Looking straight down: the target is under the camera.
    return clampOrbitState({ ...state, heading: heading + dHeading }, limits);
  }
  const turn = limitTurn(t, c, dHeading, Math.sin(limits.maxPitch));
  localEastNorth(t.x, t.y, t.z, EN);
  const ch = Math.cos(heading);
  const sh = Math.sin(heading);
  const f = {
    x: (EN[3] as number) * ch + (EN[0] as number) * sh,
    y: (EN[4] as number) * ch + (EN[1] as number) * sh,
    z: (EN[5] as number) * ch + (EN[2] as number) * sh,
  };
  // Clockwise from above is a negative rotation about the outward vertical.
  const t2 = rotateAbout(t, c, -turn);
  const f2 = rotateAbout(f, c, -turn);
  // The heading direction in the new target's own east / north frame.
  localEastNorth(t2.x, t2.y, t2.z, EN);
  const east = f2.x * (EN[0] as number) + f2.y * (EN[1] as number) + f2.z * (EN[2] as number);
  const north = f2.x * (EN[3] as number) + f2.y * (EN[4] as number) + f2.z * (EN[5] as number);
  return clampOrbitState(
    {
      ...state,
      yaw: Math.atan2(t2.x, t2.z),
      pitch: Math.atan2(t2.y, Math.hypot(t2.x, t2.z)),
      heading: Math.atan2(east, north),
    },
    limits,
  );
}

/** `v` rotated by `angle` about the unit axis `k` (Rodrigues; counterclockwise seen from its tip). */
function rotateAbout(v: Vec3, k: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const d = (k.x * v.x + k.y * v.y + k.z * v.z) * (1 - c);
  return {
    x: v.x * c + (k.y * v.z - k.z * v.y) * s + k.x * d,
    y: v.y * c + (k.z * v.x - k.x * v.z) * s + k.y * d,
    z: v.z * c + (k.x * v.y - k.y * v.x) * s + k.z * d,
  };
}

/**
 * The part of a turn by `dHeading` of the target `t` about the camera direction `c` before the
 * target's latitude passes the limit (`maxY` = its sine). Solved on the circle the target follows,
 * so one large step stops where many small ones do.
 */
function limitTurn(t: Vec3, c: Vec3, dHeading: number, maxY: number): number {
  localEastNorth(c.x, c.y, c.z, EN);
  const east = t.x * (EN[0] as number) + t.y * (EN[1] as number) + t.z * (EN[2] as number);
  const north = t.x * (EN[3] as number) + t.y * (EN[4] as number) + t.z * (EN[5] as number);
  // The target's y along the circle is mid + amp cos(azimuth), azimuth from the camera's north.
  const mid = c.y * (t.x * c.x + t.y * c.y + t.z * c.z);
  const amp = Math.hypot(c.x, c.z) * Math.hypot(east, north);
  if (Math.abs(mid) + amp <= maxY) return dHeading;
  const dir = dHeading < 0 ? -1 : 1;
  const twoPi = 2 * Math.PI;
  const azimuth = Math.atan2(east, north) * dir;
  let room = Math.abs(dHeading);
  // Each pole's cap is an arc of half-width `half` centred on north (0) or south (pi).
  for (const [centre, reach] of [
    [0, maxY - mid],
    [Math.PI, maxY + mid],
  ] as const) {
    if (reach >= amp) continue;
    const half = Math.acos(clamp(reach / amp, -1, 1));
    const a = azimuth - centre;
    room = Math.min(room, Math.max(0, twoPi - half - (a - twoPi * Math.floor(a / twoPi))));
  }
  return dir * room;
}

/**
 * Parses an initial camera from a URL query string (debug / screenshots, M1-09, M3-06):
 * `?view=latDeg,lonDeg[,distance[,headingDeg[,tiltDeg]]]` with the distance in planet radii
 * (default home). Lat / lon are the view target; a tilt overrides the automatic one. Returns null
 * when absent or malformed; the result is not clamped (the camera clamps it).
 */
export function parseViewParam(search: string, radius: number): Partial<OrbitState> | null {
  const raw = new URLSearchParams(search).get('view');
  if (!raw) return null;
  const parts = raw.split(',').map((v) => Number(v.trim()));
  if (parts.length < 2 || parts.length > 5 || parts.some((v) => !Number.isFinite(v))) return null;
  const [lat, lon, dist, heading, tilt] = parts as [
    number,
    number,
    number | undefined,
    number | undefined,
    number | undefined,
  ];
  return {
    pitch: degToRad(lat),
    yaw: degToRad(lon),
    ...(dist !== undefined ? { distance: dist * radius } : {}),
    ...(heading !== undefined ? { heading: degToRad(heading) } : {}),
    ...(tilt !== undefined ? { tilt: degToRad(tilt) } : {}),
  };
}

/**
 * Height of the ground or water surface above the radius (world units) at a direction (x, y, z),
 * for the ground view (M3-06): the camera stays above it and the target rides on it.
 */
export type SurfaceHeightFn = (x: number, y: number, z: number) => number;

/**
 * Drives a three.js PerspectiveCamera from an {@link OrbitState}. Input code calls `rotate` /
 * `zoom` / `turn`; `apply` writes the state into the camera; `update(dt)` (once per frame) lets
 * the target follow the ground (M3-06). Looks at the origin while untilted.
 */
export class OrbitCamera {
  readonly camera: PerspectiveCamera;
  readonly radius: number;
  readonly limits: OrbitLimits;
  /** Default view: {@link HOME_PITCH}, {@link HOME_DISTANCE_FACTOR} x radius, yaw 0. */
  readonly home: OrbitState;
  /** Highest terrain above the radius (world units); bounds the near plane. */
  readonly maxSurfaceHeight: number;
  #state: OrbitState;
  #surface: SurfaceHeightFn | null = null;
  /** Smoothed ground height under the target (world units), and whether it was sampled. */
  #targetHeight = 0;
  #targetHeightSet = false;
  /**
   * Height of the followed point above the ground under the target (world units): a turn keeps
   * the target's height (so the camera's) over uneven ground; moving and zooming wear it off.
   */
  #heldHeight = 0;
  #pose: OrbitPose;
  #clearance = Infinity;

  constructor(
    camera: PerspectiveCamera,
    radius: number,
    initial?: Partial<OrbitState>,
    maxSurfaceHeight = radius * DEFAULT_MAX_SURFACE_HEIGHT_FACTOR,
  ) {
    this.camera = camera;
    this.radius = radius;
    this.maxSurfaceHeight = maxSurfaceHeight;
    this.limits = orbitLimitsForRadius(radius);
    this.home = clampOrbitState(
      { yaw: 0, pitch: HOME_PITCH, distance: radius * HOME_DISTANCE_FACTOR },
      this.limits,
    );
    this.#state = clampOrbitState({ ...this.home, ...initial }, this.limits);
    this.#pose = orbitPose(this.#state, radius);
    this.apply();
  }

  get state(): OrbitState {
    return this.#state;
  }

  set state(next: OrbitState) {
    this.#state = clampOrbitState(next, this.limits);
    this.#heldHeight = 0;
    this.apply();
  }

  /** The pose applied last (camera position, target, tilt, ground blend). */
  get pose(): OrbitPose {
    return this.#pose;
  }

  /**
   * Height of the camera above the highest ground or water sampled under and around it (world
   * units; Infinity without a surface function).
   */
  get clearance(): number {
    return this.#clearance;
  }

  /**
   * Sets the ground / water surface (M3-06; null = none, the target stays at sea level). Called
   * when the terrain changes; the camera then keeps above it.
   */
  setSurface(surface: SurfaceHeightFn | null): void {
    this.#surface = surface;
    this.#targetHeightSet = false;
    this.#heldHeight = 0;
    this.apply();
  }

  /** Rotates by yaw/pitch deltas in radians. */
  rotate(dYaw: number, dPitch: number): void {
    const before = this.#state;
    this.#state = rotateOrbit(before, dYaw, dPitch, this.limits);
    if (this.#heldHeight !== 0) {
      const a = latLonToVec3(before.pitch, before.yaw);
      const b = latLonToVec3(this.#state.pitch, this.#state.yaw);
      const moved = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      this.#heldHeight *= Math.exp(-moved / this.altitudeRatio());
    }
    this.apply();
  }

  /**
   * Turns the view by `dHeading` radians about the camera (ground view look, M3-06). The camera
   * stays where it is: the target keeps its height while it swings over higher or lower ground.
   */
  turn(dHeading: number): void {
    if (dHeading === 0) return;
    const p = this.#pose.position;
    const l = Math.hypot(p.x, p.y, p.z) || 1;
    const followed = this.#groundUnderTarget() + this.#heldHeight;
    this.#state = turnAboutCamera(
      this.#state,
      { x: p.x / l, y: p.y / l, z: p.z / l },
      dHeading,
      this.limits,
    );
    this.#heldHeight = followed - this.#groundUnderTarget();
    this.apply();
  }

  /** Scales the distance by `factor` (< 1 zooms in; see {@link zoomOrbit}). */
  zoom(factor: number): void {
    const before = this.altitudeRatio();
    this.#state = zoomOrbit(this.#state, factor, this.limits);
    this.#heldHeight *= Math.exp(
      -HELD_HEIGHT_PER_ZOOM * Math.abs(Math.log(this.altitudeRatio() / before)),
    );
    this.apply();
  }

  /** Range to the target as a fraction of the radius. Useful to scale input. */
  altitudeRatio(): number {
    return (this.#state.distance - this.radius) / this.radius;
  }

  /** {@link groundBlend} of the current range (0 at orbit, 1 at the ground view). */
  groundBlend(): number {
    return groundBlend(this.altitudeRatio());
  }

  /**
   * Per-frame update (M3-06): the target's height follows the ground under it (plus
   * the height held by turns) with time constant
   * {@link TARGET_HEIGHT_TAU_S} (weighted by the ground blend, so orbit views stay at sea level),
   * then the state is applied (the camera is kept above the ground).
   */
  update(dt: number): void {
    if (this.#surface) {
      const h = this.#groundUnderTarget() + this.#heldHeight;
      if (!this.#targetHeightSet || !(dt > 0)) {
        this.#targetHeight = h;
        this.#targetHeightSet = true;
      } else {
        this.#targetHeight += (h - this.#targetHeight) * (1 - Math.exp(-dt / TARGET_HEIGHT_TAU_S));
      }
    }
    this.apply();
  }

  /** Writes the current state into the camera transform and its clip planes. */
  apply(): void {
    const s = this.#state;
    const ground = groundBlend((s.distance - this.radius) / this.radius);
    const tilted = (s.tilt ?? ground) > 0 || (s.heading ?? 0) !== 0;
    const lift = this.#surface ? this.#targetHeight * ground : 0;
    if (!tilted && ground === 0) {
      // The M1-05 orbit camera, exactly: looking at the centre, north up.
      const p = orbitPosition(s);
      this.#pose = {
        position: p,
        target: { x: 0, y: 0, z: 0 },
        up: { x: 0, y: 1, z: 0 },
        tilt: 0,
        ground: 0,
      };
      this.#clearance = Infinity;
      this.camera.position.set(p.x, p.y, p.z);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(0, 0, 0);
      this.#setClip(clipPlanesForDistance(s.distance, this.radius, this.maxSurfaceHeight));
      return;
    }
    let pose = orbitPose(s, this.radius, lift);
    let p = pose.position;
    let r = Math.hypot(p.x, p.y, p.z);
    let clearance = Infinity;
    const surface = this.#surface;
    if (surface && r < this.radius + this.maxSurfaceHeight + this.#clearanceWorld() * 4) {
      // Keep the camera above the ground (or water) under and around it.
      const ground = this.#groundAround(p.x / r, p.y / r, p.z / r, surface);
      const minR = this.radius + ground + this.#clearanceWorld();
      if (r < minR) {
        const k = minR / r;
        p = { x: p.x * k, y: p.y * k, z: p.z * k };
        r = minR;
        pose = { ...pose, position: p, up: screenUp(p, pose.target, pose.up) };
      }
      clearance = r - this.radius - ground;
    }
    this.#pose = pose;
    this.#clearance = clearance;
    this.camera.position.set(p.x, p.y, p.z);
    this.camera.up.set(pose.up.x, pose.up.y, pose.up.z);
    if (!tilted && lift === 0) {
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(0, 0, 0);
    } else {
      this.camera.lookAt(pose.target.x, pose.target.y, pose.target.z);
    }
    this.#setClip(
      !tilted && lift === 0 && clearance === Infinity
        ? clipPlanesForDistance(s.distance, this.radius, this.maxSurfaceHeight)
        : clipPlanesForView(r, this.radius, this.maxSurfaceHeight, clearance),
    );
  }

  /** Ground or water height (>= 0, world units) under the target; 0 without a surface. */
  #groundUnderTarget(): number {
    if (!this.#surface) return 0;
    const d = latLonToVec3(this.#state.pitch, this.#state.yaw);
    return Math.max(0, this.#surface(d.x, d.y, d.z));
  }

  #clearanceWorld(): number {
    return (this.radius * GROUND_CLEARANCE_M) / PLANET_RADIUS_M;
  }

  /** Highest surface (>= 0, world units) under a unit direction and at 4 points around it. */
  #groundAround(x: number, y: number, z: number, surface: SurfaceHeightFn): number {
    let best = Math.max(0, surface(x, y, z));
    localEastNorth(x, y, z, EN);
    const a = (GROUND_CLEARANCE_M * 1.5) / PLANET_RADIUS_M;
    for (let i = 0; i < 4; i++) {
      const e = i === 0 ? a : i === 1 ? -a : 0;
      const n = i === 2 ? a : i === 3 ? -a : 0;
      const qx = x + (EN[0] as number) * e + (EN[3] as number) * n;
      const qy = y + (EN[1] as number) * e + (EN[4] as number) * n;
      const qz = z + (EN[2] as number) * e + (EN[5] as number) * n;
      const l = Math.hypot(qx, qy, qz);
      best = Math.max(best, surface(qx / l, qy / l, qz / l));
    }
    return best;
  }

  #setClip({ near, far }: { near: number; far: number }): void {
    if (near !== this.camera.near || far !== this.camera.far) {
      this.camera.near = near;
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
  }
}

/** Unit vector orthogonal to the view direction (position -> target), nearest to `hint`. */
function screenUp(position: Vec3, target: Vec3, hint: Vec3): Vec3 {
  let vx = target.x - position.x;
  let vy = target.y - position.y;
  let vz = target.z - position.z;
  const vl = Math.hypot(vx, vy, vz) || 1;
  vx /= vl;
  vy /= vl;
  vz /= vl;
  const k = hint.x * vx + hint.y * vy + hint.z * vz;
  const ux = hint.x - vx * k;
  const uy = hint.y - vy * k;
  const uz = hint.z - vz * k;
  const ul = Math.hypot(ux, uy, uz) || 1;
  return { x: ux / ul, y: uy / ul, z: uz / ul };
}
