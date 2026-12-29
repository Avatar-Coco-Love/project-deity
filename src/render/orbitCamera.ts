/**
 * Hand-written orbit camera around the planet center.
 *
 * State is plain data (`OrbitState`); all math lives in pure, unit-tested functions so
 * input (`orbitController.ts`) only moves it by the methods of {@link OrbitCamera} and sets
 * `state` (flights). Orientation reuses the lat/lon conventions of `shared/cubeSphere.ts`:
 * `pitch` is the camera's latitude (+ = above the north pole side, +Y) and `yaw` its longitude
 * (0 along +Z, increasing toward +X).
 */

import type { PerspectiveCamera } from 'three';
import { latLonToVec3, localEastNorth } from '../shared/cubeSphere';
import { clamp, degToRad, type Vec3 } from '../shared/math';
import { PLANET_RADIUS_M } from '../shared/scale';
import { raycastSurface } from '../world/surfaceRaycast';
import { CLOSE_UP, FOLLOW, GRAB, OWN_TILT } from './cameraFeel';
import {
  type Aim,
  type GrabView,
  type GrabWay,
  aimFor,
  cameraRadius,
  groundOfStroke,
  groundUnder,
  wayOf,
  toWorld,
} from './grabGround';
import { SHORT_M, type Sight, type StructureSight } from './sight';
import { softFloor, softLevel, unsoftLevel } from './softEdge';
import { rangeWithin } from './zoomLimit';

/**
 * Camera state (M1-05, M3-06). `yaw` / `pitch` are the longitude / latitude of the view target on
 * the planet (the point at the screen centre; with no tilt it is straight under the camera, as
 * before M3-06), `distance` is the planet radius plus the camera's range to that target. Near the
 * ground the camera tilts toward the horizon ({@link autoTilt}) and turns by `heading`.
 */
export interface OrbitState {
  /** Longitude in radians, wrapped to (-pi, pi]. */
  readonly yaw: number;
  /** Latitude in radians, clamped to [-maxPitch, maxPitch] (see {@link limitsFrom}). */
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
  /**
   * The player's own tilt (M5-53), radians added to the automatic one; it counts less the higher the
   * camera is ({@link ownTiltShare}). Absent = 0. An override goes before it. Zooming works it out
   * anew, so that the view keeps its tilt (M5-64, {@link keepTilt}).
   */
  readonly lean?: number;
}

/** Limits applied to every {@link OrbitState} change. */
export interface OrbitLimits {
  readonly minDistance: number;
  readonly maxDistance: number;
  /**
   * Max |pitch|, strictly less than pi/2 so the camera never reaches a pole (no lookAt flip). Only
   * a turn in the ground view may carry the target past it ({@link turnAboutCamera}).
   */
  readonly maxPitch: number;
  /**
   * Planet radius (M3-06): with it, zooming below {@link ZOOM_KNEE_FACTOR} x radius scales the
   * range to the ground rather than the distance to the centre (see {@link zoomOrbit}).
   */
  readonly radius?: number;
}

/**
 * Lowest range from the camera to its target, metres (M5-65; 60 before): with the full tilt the eye
 * is ~3 m above the target's ground and ~8 m behind it, and a person ~90 px high on a phone.
 */
export const MIN_RANGE_M = 8;
/**
 * Default min distance as a multiple of the planet radius: the radius plus {@link MIN_RANGE_M}
 * (M3-06; was 1.07R, 0.03R above the highest terrain, while the camera looked straight down).
 * The camera itself is kept {@link GROUND_CLEARANCE_M} above the ground under it.
 */
export const MIN_DISTANCE_FACTOR = 1 + MIN_RANGE_M / PLANET_RADIUS_M;
/** Default max distance as a multiple of the planet radius. */
const MAX_DISTANCE_FACTOR = 6;
/** Default pitch limit: 85 degrees. */
export const DEFAULT_MAX_PITCH = degToRad(85);

/** Home (initial) camera pitch: 20 degrees above the equator. */
export const HOME_PITCH = degToRad(20);
/** Home (initial) camera distance as a multiple of the planet radius. */
export const HOME_DISTANCE_FACTOR = 3;
/** Camera distance of the opening view over the start site (M4-02), planet radii. */
export const START_DISTANCE_FACTOR = 1.3;

/** Default highest terrain above the radius, as a multiple of it (terrain `landRelief`). */
const DEFAULT_MAX_SURFACE_HEIGHT_FACTOR = 0.04;
/** Near plane = this fraction of the camera's height above the highest possible terrain. */
const NEAR_PLANE_FRACTION = 0.8;

/**
 * Ground view (M3-06). The camera looks straight down at ranges >= {@link TILT_START_RANGE} radii
 * (1.5R: orbit views are unchanged) and tilts toward the horizon as it descends, smoothly in log
 * range, up to {@link MAX_TILT} at {@link TILT_FULL_RANGE} radii and below.
 */
export const TILT_START_RANGE = 0.5;
export const TILT_FULL_RANGE = 0.012;
/** Largest tilt from looking straight down (76 degrees: the horizon in the upper fifth). */
export const MAX_TILT = degToRad(76);
/**
 * Least height of the camera above the ground or water under it and around it (metres), at
 * {@link CLEARANCE_RANGE_M} of range and above; nearer it shrinks with the range (M5-65), and with it
 * the ground looked at and the soft rise: 1.2 m at 8 m ({@link groundClearanceM}).
 */
export const GROUND_CLEARANCE_M = 6;
const CLEARANCE_RANGE_M = 40;
/**
 * Over a hill the camera begins to rise (M5-64) where the ground comes within the height it has over
 * its target, at most this many metres, and reaches {@link SOFT_CLEARANCE_M} softly.
 */
const RISE_FROM_M = 30;
/** Where the ground between the camera and whom it follows is looked at: shares of the way. */
const SIGHT_AT = [0.12, 0.25, 0.4, 0.55, 0.7, 0.85];
/** The line of sight stays this far above it (metres), and rises softly from this share of the range. */
const SIGHT_OVER_M = 0.3;
const SIGHT_BAND = 0.15;
/**
 * The soft rise ends this high (metres), over a mean of the ground around that leans to the highest:
 * so much higher than {@link GROUND_CLEARANCE_M} that the hard limit is never met on the way.
 */
const SOFT_CLEARANCE_M = GROUND_CLEARANCE_M + 1.7;
/** Near plane = this fraction of the camera's height above the local ground (ground view). */
const GROUND_NEAR_FRACTION = 0.4;
/** Smallest near plane, metres (depth precision near the ground; plants closer are clipped). */
const MIN_NEAR_M = 0.3;
/** Time constant (s) with which the view target follows the ground height (no jolts). */
const TARGET_HEIGHT_TAU_S = 0.12;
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

/**
 * How much of the player's own tilt counts at a range of `range` planet radii: all of it near the
 * ground, nothing from {@link OWN_TILT} `goneRange` on.
 */
export function ownTiltShare(range: number): number {
  if (!(range > OWN_TILT.fullRange)) return 1;
  const t =
    Math.log(range / OWN_TILT.fullRange) / Math.log(OWN_TILT.goneRange / OWN_TILT.fullRange);
  return t >= 1 ? 0 : 1 - t * t * (3 - 2 * t);
}

/** 0 at `far` metres of range and beyond, 1 at `near` and below, smooth in log range. */
function nearShare(rangeM: number, far: number, near: number): number {
  const t = clamp(Math.log(far / Math.max(rangeM, 1e-6)) / Math.log(far / near), 0, 1);
  return t * t * (3 - 2 * t);
}

/** How high over the ground the camera looks at a range (metres; {@link CLOSE_UP}). */
export function lookUpM(rangeM: number): number {
  return CLOSE_UP.lookUpM * nearShare(rangeM, CLOSE_UP.farM, CLOSE_UP.nearM);
}

/** Least height of the camera over the ground at a range (metres). */
export function groundClearanceM(rangeM: number): number {
  return GROUND_CLEARANCE_M * Math.min(1, rangeM / CLEARANCE_RANGE_M);
}

/** Tilt (radians from straight down) of a view on a planet of `radius`. */
export function tiltOf(state: OrbitState, radius: number): number {
  if (state.tilt !== undefined) return state.tilt;
  const range = Math.max(0, state.distance - radius) / radius;
  const own = state.lean ? state.lean * ownTiltShare(range) : 0;
  return clamp(autoTilt(range) + own, 0, MAX_TILT);
}

/**
 * `state` tilted by `tilt` (radians from straight down): by the player's own tilt, in place of an
 * override, as far as that counts at this range.
 */
export function withTilt(state: OrbitState, radius: number, tilt: number): OrbitState {
  const range = Math.max(0, state.distance - radius) / radius;
  const share = ownTiltShare(range);
  const { yaw, pitch, distance, heading } = state;
  const rest = { yaw, pitch, distance, ...(heading === undefined ? {} : { heading }) };
  const lean = share > 0 ? clamp((tilt - autoTilt(range)) / share, -MAX_TILT, MAX_TILT) : 0;
  // Not for the rounding of the range.
  return Math.abs(lean) < 1e-9 ? rest : { ...rest, lean };
}

/**
 * `next`, the same view as `before` from another range, tilted as that was (M5-64): zooming does not
 * tilt. Above {@link OWN_TILT} `fullRange` the view straightens on the way up, in step with
 * {@link ownTiltShare}, and tilts again on the way down unless it went beyond `goneRange`.
 */
export function keepTilt(before: OrbitState, next: OrbitState, radius: number): OrbitState {
  if (next.tilt !== undefined) return next;
  const share = (s: OrbitState): number => ownTiltShare((s.distance - radius) / radius);
  const from = share(before);
  return withTilt(next, radius, from > 0 ? (tiltOf(before, radius) / from) * share(next) : 0);
}

/** Default limits for a planet of `radius`: distance in [R + 8 m, 6R], pitch within +-85 degrees. */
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
 * fall back. `heading`, `tilt` and `lean` are kept only when present, `lean` only where it counts.
 */
export function clampOrbitState(state: OrbitState, limits: OrbitLimits): OrbitState {
  const yaw = Number.isFinite(state.yaw) ? wrapAngle(state.yaw) : 0;
  const pitch = Number.isFinite(state.pitch)
    ? clamp(state.pitch, -limits.maxPitch, limits.maxPitch)
    : 0;
  const distance = Number.isFinite(state.distance)
    ? clamp(state.distance, limits.minDistance, limits.maxDistance)
    : limits.maxDistance;
  const out: { -readonly [K in keyof OrbitState]: OrbitState[K] } = { yaw, pitch, distance };
  if (state.heading !== undefined) {
    out.heading = Number.isFinite(state.heading) ? wrapAngle(state.heading) : 0;
  }
  if (state.tilt !== undefined && Number.isFinite(state.tilt)) {
    out.tilt = clamp(state.tilt, 0, MAX_TILT);
  }
  if (state.lean !== undefined && Number.isFinite(state.lean)) {
    const { radius } = limits;
    const share = radius === undefined ? 1 : ownTiltShare((distance - radius) / radius);
    if (share > 0) out.lean = clamp(state.lean, -MAX_TILT, MAX_TILT);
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
  const tilt = tiltOf(state, radius);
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
 * exactly `dHeading` away from the equator. The pitch limit does not apply (M3-23): the target may
 * swing nearer to the pole, or over it, so a turn is never blocked and can always be undone.
 */
export function turnAboutCamera(
  state: OrbitState,
  camera: Vec3,
  dHeading: number,
  orbitLimits: OrbitLimits,
): OrbitState {
  const limits = { ...orbitLimits, maxPitch: Math.PI / 2 };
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
  localEastNorth(t.x, t.y, t.z, EN);
  const ch = Math.cos(heading);
  const sh = Math.sin(heading);
  const f = {
    x: (EN[3] as number) * ch + (EN[0] as number) * sh,
    y: (EN[4] as number) * ch + (EN[1] as number) * sh,
    z: (EN[5] as number) * ch + (EN[2] as number) * sh,
  };
  // Clockwise from above is a negative rotation about the outward vertical.
  const t2 = rotateAbout(t, c, -dHeading);
  const f2 = rotateAbout(f, c, -dHeading);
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
 * `limits` for changing `state` by anything but a turn (M3-23): a target that a turn carried past
 * the pitch limit may stay at its latitude or leave the pole, not go nearer to it, so it does not
 * jump back to the limit.
 */
function limitsFrom(state: OrbitState, limits: OrbitLimits): OrbitLimits {
  const pitch = Math.abs(state.pitch);
  return pitch > limits.maxPitch ? { ...limits, maxPitch: pitch } : limits;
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
  /** How much the camera was put farther out to keep above the ground (`GrabView.raise`). */
  #raise = 1;
  #grab: Grab | null = null;
  /** Somebody is looked at ({@link watch}), and how far the view has gone over to that (0..1). */
  #isWatching = false;
  #watched = 0;
  /** The same for what huts and statues do ({@link structureSight}), which goes back as softly. */
  #cleared = 0;
  /** It goes back, all the way before it comes again. */
  #isLeaving = false;
  /** The camera is on its way to whom it looks at (the controller says so). */
  isUnderway = false;
  /**
   * The highest range by the god's rank (M5-39; world units). No way leads above it. A camera that is
   * there already may stay and come down; the controller brings it.
   */
  rangeLimit = Infinity;
  #heldBack = 0;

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
    const highest = this.radius + Math.max(this.rangeLimit, this.#state.distance - this.radius);
    this.#state = clampOrbitState(
      next.distance > highest ? { ...next, distance: highest } : next,
      limitsFrom(this.#state, this.limits),
    );
    this.#heldHeight = 0;
    this.#grab = null;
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
    this.#grab = null;
    this.apply();
  }

  /** Rotates by yaw/pitch deltas in radians. */
  rotate(dYaw: number, dPitch: number): void {
    this.#grab = null;
    const before = this.#state;
    this.#state = rotateOrbit(before, dYaw, dPitch, limitsFrom(before, this.limits));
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
    this.#grab = null;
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

  /**
   * Scales the distance by `factor` (< 1 zooms in; see {@link zoomOrbit}); the tilt stays. Toward
   * {@link rangeLimit} it stops softly.
   */
  zoom(factor: number): void {
    const before = this.altitudeRatio();
    const ground = this.groundBlend();
    const free = zoomOrbit(this.#state, factor, limitsFrom(this.#state, this.limits));
    const { radius } = this;
    const range = rangeWithin(
      this.rangeLimit,
      this.#state.distance - radius,
      free.distance - radius,
    );
    if (range < free.distance - radius) {
      this.#heldBack += Math.log((free.distance - radius) / range);
    }
    const s = keepTilt(this.#state, { ...free, distance: radius + range }, radius);
    // A target past the pitch limit (after a turn) is back at it when the view is an orbit again.
    const excess = Math.abs(s.pitch) - this.limits.maxPitch;
    const keep = ground > 0 ? groundBlend((s.distance - this.radius) / this.radius) / ground : 0;
    this.#state =
      excess > 0 && keep < 1
        ? { ...s, pitch: Math.sign(s.pitch) * (this.limits.maxPitch + excess * keep) }
        : s;
    this.#heldHeight *= Math.exp(
      -HELD_HEIGHT_PER_ZOOM * Math.abs(Math.log(this.altitudeRatio() / before)),
    );
    this.#moveOn();
  }

  /** How much of the zooming out {@link rangeLimit} has kept back so far, in steps of e. */
  get heldBack(): number {
    return this.#heldBack;
  }

  /** Turns the view by `dHeading` radians about the place it looks at (M5-53). */
  twist(dHeading: number): void {
    if (dHeading === 0) return;
    const s = this.#state;
    this.#state = clampOrbitState(
      { ...s, heading: (s.heading ?? 0) + dHeading },
      limitsFrom(s, this.limits),
    );
    this.#moveOn();
  }

  /**
   * Tilts the view by `dTilt` radians (+ = toward the horizon) about the place it looks at (M5-53).
   * It is the player's own tilt from then on, also in place of an override; it does nothing where
   * that does not count.
   */
  lean(dTilt: number): void {
    const s = this.#state;
    const range = this.altitudeRatio();
    if (dTilt === 0 || ownTiltShare(range) === 0) return;
    const tilt = clamp(tiltOf(s, this.radius) + dTilt, 0, MAX_TILT);
    this.#state = clampOrbitState(withTilt(s, this.radius, tilt), limitsFrom(s, this.limits));
    this.#moveOn();
  }

  /**
   * Takes hold of the ground at a place on the screen (M5-53; `nx` right, `ny` up, -1..1), for
   * {@link carry}. `isStroke`: with even strokes ({@link groundOfStroke}), else that ground stays
   * exactly there. `again`: the ground is taken as high as the last time, which saves looking.
   * Zooming, twisting and leaning keep the hold; anything else that moves the camera lets go.
   */
  grab(nx: number, ny: number, isStroke = false, again = false): void {
    this.apply();
    const { view, followed } = this.#seen();
    const at = again && this.#grab ? this.#grab.at : this.#heightAt(view, nx, ny);
    const under = isStroke ? groundOfStroke : groundUnder;
    const seen = under(view, nx, ny, belowCamera(view, at));
    const aim = aimOf(this.#state);
    const point = toWorld(aim, seen);
    const way = wayOf(aim, seen, point);
    this.#grab = { view, followed, at, aim, point, way, under, isMoved: false };
  }

  /**
   * Whether the camera looks at somebody who has to stay in sight (M5-65): over a slope in the way it
   * goes up and looks down more steeply. When that ends the view stays as it is.
   */
  watch(on: boolean): void {
    if (on === this.#isWatching) return;
    this.#isWatching = on;
    if (on) return;
    const tilt = this.#pose.tilt;
    const isSteeper = this.#watched > 0 && tilt < tiltOf(this.#state, this.radius) - 1e-9;
    this.#watched = 0;
    if (isSteeper) this.#state = withTilt(this.#state, this.radius, tilt);
    this.apply();
  }

  /**
   * The way that plants leave free (M5-65): to the place looked at, short of it by a metre, near the
   * ground or while somebody is followed; else only around the camera.
   */
  get sight(): Sight {
    const { clearFromM, clearM } = CLOSE_UP;
    const share = Math.max(this.#watchShare(), nearShare(this.#rangeM(), clearFromM, clearM));
    const way = this.#wayToTarget();
    return { dir: way.dir, clearM: share * way.clearM };
  }

  /**
   * The way that huts, stores and statues leave free: the whole of it while somebody is followed
   * and the camera is there, eased in and out; else they are only seen through around the camera, at any range.
   */
  get structureSight(): StructureSight {
    return {
      ...this.#wayToTarget(),
      watched: this.#followShare(this.#cleared),
      isLeaving: this.#isLeaving,
    };
  }

  /** From the camera to a metre short of the place looked at. */
  #wayToTarget(): Sight {
    const { position: o, target: t } = this.#pose;
    const way = Math.hypot(t.x - o.x, t.y - o.y, t.z - o.z) || 1;
    const dir = { x: (t.x - o.x) / way, y: (t.y - o.y) / way, z: (t.z - o.z) / way };
    return { dir, clearM: Math.max(0, way * (PLANET_RADIUS_M / this.radius) - SHORT_M) };
  }

  #rangeM(): number {
    return this.altitudeRatio() * PLANET_RADIUS_M;
  }

  #watchShare(): number {
    return this.#followShare(this.#watched);
  }

  /** `w` (0..1), eased, and nothing where a person is too far away to be seen. */
  #followShare(w: number): number {
    if (w === 0) return 0;
    return w * w * (3 - 2 * w) * nearShare(this.#rangeM(), FOLLOW.noSightM, FOLLOW.sightM);
  }

  /** Whether the ground is held. */
  get isGrabbing(): boolean {
    return this.#grab !== null;
  }

  /**
   * Moves the camera so that the ground held lies at this place on the screen. The view is a function
   * of the place, so a way there and back ends where it began, except where the pitch limit stops it:
   * there the ground slips through the fingers.
   */
  carry(nx: number, ny: number): void {
    const grab = this.#grab;
    if (!grab) return;
    if (grab.isMoved) {
      Object.assign(grab, this.#seen(), { aim: aimOf(this.#state) });
      grab.isMoved = false;
    }
    const before = this.#state;
    const seen = grab.under(grab.view, nx, ny, belowCamera(grab.view, grab.at));
    const aim = aimFor(grab.aim, seen, grab.point, grab.way);
    const limits = limitsFrom(before, this.limits);
    this.#state = clampOrbitState(
      {
        ...before,
        yaw: aim.yaw,
        pitch: aim.pitch,
        ...(before.heading !== undefined || aim.heading !== 0 ? { heading: aim.heading } : {}),
      },
      limits,
    );
    if (Math.abs(aim.pitch) > limits.maxPitch) {
      grab.aim = aimOf(this.#state);
      grab.point = toWorld(grab.aim, seen);
      grab.way = wayOf(grab.aim, seen, grab.point);
    }
    // The camera keeps its height over small ups and downs.
    const most = GRAB.levelShare * (this.#state.distance - this.radius);
    this.#heldHeight = softLevel(grab.followed - this.#groundUnderTarget(), most);
    this.apply();
  }

  /** The angle (radians) between the ground at two places on the screen, as a stroke has it. */
  groundAngle(ax: number, ay: number, bx: number, by: number): number {
    const { view } = this.#seen();
    const at = belowCamera(view, this.#grab?.at ?? this.radius);
    const a = groundOfStroke(view, ax, ay, at);
    const b = groundOfStroke(view, bx, by, at);
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  }

  /** After a change of the view that keeps the hold on the ground. */
  #moveOn(): void {
    if (this.#grab) this.#grab.isMoved = true;
    this.apply();
  }

  /** The camera as it is now, for {@link groundUnder}, and the height its target rides at. */
  #seen(): { view: GrabView; followed: number } {
    const { radius } = this;
    const ground = this.groundBlend();
    // 1 / tan of half the field of view, up and sideways.
    const e = this.camera.projectionMatrix.elements;
    const view = {
      radius,
      range: this.#state.distance - radius,
      tilt: tiltOf(this.#state, radius),
      lift: this.#lift(ground),
      raise: this.#raise,
      ground,
      tanX: 1 / (e[0] as number),
      tanY: 1 / (e[5] as number),
    };
    // What `carry` makes this height of again.
    const held = unsoftLevel(this.#heldHeight, GRAB.levelShare * view.range);
    return { view, followed: this.#groundUnderTarget() + held };
  }

  /** Height of the place looked at over the radius (world units). */
  #lift(ground: number): number {
    return this.#surface ? this.#targetHeight * ground + this.#lookUp() : 0;
  }

  #lookUp(): number {
    return this.#surface ? (lookUpM(this.#rangeM()) * this.radius) / PLANET_RADIUS_M : 0;
  }

  /** How far from the centre of the planet the ground is that is seen at a place on the screen. */
  #heightAt(view: GrabView, nx: number, ny: number): number {
    const level = this.radius + view.lift - this.#lookUp();
    if (!this.#surface || view.ground === 0) return level;
    const { position: o, target, up } = this.#pose;
    const l = { x: target.x - o.x, y: target.y - o.y, z: target.z - o.z };
    const range = Math.hypot(l.x, l.y, l.z) || 1;
    const sx = nx * view.tanX;
    const sy = ny * view.tanY;
    // Right = ahead x up.
    const [lx, ly, lz] = [l.x / range, l.y / range, l.z / range];
    const hit = raycastSurface(
      o.x,
      o.y,
      o.z,
      lx + sx * (ly * up.z - lz * up.y) + sy * up.x,
      ly + sx * (lz * up.x - lx * up.z) + sy * up.y,
      lz + sx * (lx * up.y - ly * up.x) + sy * up.z,
      { radius: this.radius, maxHeight: this.maxSurfaceHeight, heightFn: this.#surface },
    );
    // A far hill is not what the finger holds.
    return hit && hit.t < 6 * range ? Math.hypot(hit.x, hit.y, hit.z) : level;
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
    if (dt > 0) {
      const step = dt / FOLLOW.sightS;
      if (this.#isWatching) this.#watched = Math.min(1, this.#watched + step);
      const isThere = this.#isWatching && !this.isUnderway;
      this.#isLeaving = this.#cleared > 0 && (this.#isLeaving || !isThere);
      if (this.#isLeaving) this.#cleared = Math.max(0, this.#cleared - step);
      else if (isThere) this.#cleared = Math.min(1, this.#cleared + step);
    }
    if (this.#surface) {
      const h = this.#groundUnderTarget() + this.#heldHeight;
      if (!this.#targetHeightSet || !(dt > 0)) {
        this.#targetHeight = h;
        this.#targetHeightSet = true;
      } else {
        // Close to whom it follows quicker: in fast time they run up a hill within a few frames.
        const near = this.#watched * (1 - Math.min(1, this.#rangeM() / CLEARANCE_RANGE_M));
        const tau = TARGET_HEIGHT_TAU_S * (1 - near);
        this.#targetHeight += (h - this.#targetHeight) * (1 - Math.exp(-dt / tau));
      }
    }
    this.apply();
  }

  /** Writes the current state into the camera transform and its clip planes. */
  apply(): void {
    const s = this.#state;
    const ground = groundBlend((s.distance - this.radius) / this.radius);
    const tilted = tiltOf(s, this.radius) > 0 || (s.heading ?? 0) !== 0;
    this.#raise = 1;
    const lift = this.#lift(ground);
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
    let pose = this.#inSight(orbitPose(s, this.radius, lift), lift);
    let p = pose.position;
    let r = Math.hypot(p.x, p.y, p.z);
    let clearance = Infinity;
    const surface = this.#surface;
    const metre = this.radius / PLANET_RADIUS_M;
    if (surface && r < this.radius + this.maxSurfaceHeight + 2 * RISE_FROM_M * metre) {
      // Keep the camera above the ground (or water) under and around it.
      const least = groundClearanceM(this.#rangeM()) * metre;
      const k = least / (GROUND_CLEARANCE_M * metre);
      const { most: ground, mean } = this.#groundAround(p.x / r, p.y / r, p.z / r, surface, k);
      const height = (s.distance - this.radius) * Math.cos(pose.tilt) + this.#lookUp();
      const soft = SOFT_CLEARANCE_M * k * metre;
      const band = Math.min(height, RISE_FROM_M * metre) - soft;
      const minR = Math.max(
        this.radius + mean + softFloor(r - this.radius - mean, soft, Math.max(band, k * metre)),
        this.radius + ground + least,
      );
      if (r < minR) {
        const up = minR / r;
        this.#raise = up;
        p = { x: p.x * up, y: p.y * up, z: p.z * up };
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

  /** `pose`, tilted up as far as needed to see over the ground between, while somebody is watched. */
  #inSight(pose: OrbitPose, lift: number): OrbitPose {
    const surface = this.#surface;
    const share = this.#watchShare();
    if (!surface || share === 0) return pose;
    const { position: o, target: t } = pose;
    const metre = this.radius / PLANET_RADIUS_M;
    let up = -Infinity;
    for (const s of SIGHT_AT) {
      const x = t.x + s * (o.x - t.x);
      const y = t.y + s * (o.y - t.y);
      const z = t.z + s * (o.z - t.z);
      const r = Math.hypot(x, y, z);
      const ground = Math.max(0, surface(x / r, y / r, z / r));
      // So much higher at the camera lifts the line enough there.
      up = Math.max(up, (this.radius + ground + SIGHT_OVER_M * metre - r) / s);
    }
    const range = this.#state.distance - this.radius;
    up = share * softFloor(up, 0, SIGHT_BAND * range);
    if (!(up > 0)) return pose;
    const tilt = Math.atan2(range * Math.sin(pose.tilt), range * Math.cos(pose.tilt) + up);
    return orbitPose({ ...this.#state, tilt }, this.radius, lift);
  }

  /** Ground or water height (>= 0, world units) under the target; 0 without a surface. */
  #groundUnderTarget(): number {
    if (!this.#surface) return 0;
    const d = latLonToVec3(this.#state.pitch, this.#state.yaw);
    return Math.max(0, this.#surface(d.x, d.y, d.z));
  }

  /**
   * The surface (>= 0, world units) under a unit direction and at 4 points around it: the highest,
   * and a mean that leans to it (at most a metre's worth of ln 5 lower) and has no corners. `k`:
   * how much nearer, and finer, than at {@link CLEARANCE_RANGE_M}.
   */
  #groundAround(
    x: number,
    y: number,
    z: number,
    surface: SurfaceHeightFn,
    k: number,
  ): { most: number; mean: number } {
    const heights = [Math.max(0, surface(x, y, z))];
    localEastNorth(x, y, z, EN);
    const a = (k * GROUND_CLEARANCE_M * 1.5) / PLANET_RADIUS_M;
    for (let i = 0; i < 4; i++) {
      const e = i === 0 ? a : i === 1 ? -a : 0;
      const n = i === 2 ? a : i === 3 ? -a : 0;
      const qx = x + (EN[0] as number) * e + (EN[3] as number) * n;
      const qy = y + (EN[1] as number) * e + (EN[4] as number) * n;
      const qz = z + (EN[2] as number) * e + (EN[5] as number) * n;
      const l = Math.hypot(qx, qy, qz);
      heights.push(Math.max(0, surface(qx / l, qy / l, qz / l)));
    }
    const most = Math.max(...heights);
    const metre = (k * this.radius) / PLANET_RADIUS_M;
    const sum = heights.reduce((all, h) => all + Math.exp((h - most) / metre), 0);
    return { most, mean: most + metre * Math.log(sum / heights.length) };
  }

  #setClip({ near, far }: { near: number; far: number }): void {
    if (near !== this.camera.near || far !== this.camera.far) {
      this.camera.near = near;
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
  }
}

/** The ground held by a finger. */
interface Grab {
  /** The camera, and the height its target rode at, when the ground was taken or the view changed. */
  view: GrabView;
  followed: number;
  /** Where the camera looked then: every way of the finger is counted from there. */
  aim: Aim;
  /** Distance of the ground from the centre of the planet. */
  readonly at: number;
  /** The place held (unit direction). */
  point: Vec3;
  way: GrabWay;
  /** Which ground a place on the screen means. */
  readonly under: typeof groundUnder;
  /** The view was zoomed, turned or tilted since. */
  isMoved: boolean;
}

const aimOf = ({ yaw, pitch, heading = 0 }: OrbitState): Aim => ({ yaw, pitch, heading });

/** Ground as high as the camera, or higher, is taken for some lower one. */
function belowCamera(view: GrabView, at: number): number {
  const far = cameraRadius(view);
  return Math.min(at, far - 0.3 * (far - view.radius - view.lift));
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
