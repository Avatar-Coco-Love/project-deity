/**
 * Where a point of the world is on the screen, and which way it lies if it is not there (M5-45): off
 * the frame, behind the camera or beyond the horizon. Pure, no three.js.
 */

import type { Vec3 } from '../shared/math';

/** Matrices are column-major, as those of three.js. */
export interface ScreenCamera {
  readonly position: Vec3;
  /** Camera to world, and world to clip space. */
  readonly world: ArrayLike<number>;
  readonly clip: ArrayLike<number>;
  /** Unit direction of the place looked at. */
  readonly lookAt: Vec3;
  /** Of the screen (CSS px). */
  readonly width: number;
  readonly height: number;
  /**
   * How far the drawn ground at a unit direction is from the middle of the planet. Without it whatever
   * lies beyond the horizon of a smooth planet is hidden.
   */
  readonly ground?: (x: number, y: number, z: number) => number;
}

/** One object, written anew by every call; nothing else outlives the call. */
export interface ScreenPlace {
  /** On the page (CSS px); means something only if `isInSight`. */
  x: number;
  y: number;
  /** Within the frame, and on this side of the horizon. */
  isInSight: boolean;
  /** Unit vector on the screen from its middle toward the place; y is down. */
  dx: number;
  dy: number;
}

export const newScreenPlace = (): ScreenPlace => ({ x: 0, y: 0, isInSight: false, dx: 0, dy: 1 });

const at = (m: ArrayLike<number>, i: number): number => m[i] ?? 0;

/**
 * Whether the round of the planet hides a point `r` from its middle: `cos` is that of the angle to
 * the camera, which is `c` from it. The ground between is taken to be as high as the lower of both.
 */
function isBeyondHorizon(r: number, c: number, cos: number): boolean {
  const ground = Math.min(r, c);
  return Math.acos(Math.min(1, cos)) > Math.acos(ground / r) + Math.acos(ground / c);
}

/** So many points of the line of sight are held against the ground. */
const SIGHT_STEPS = 12;

/** Whether the ground rises above the straight line between two points. */
export function isBehindGround(
  from: Vec3,
  to: Vec3,
  ground: (x: number, y: number, z: number) => number,
): boolean {
  for (let i = 1; i < SIGHT_STEPS; i++) {
    const k = i / SIGHT_STEPS;
    const x = from.x + (to.x - from.x) * k;
    const y = from.y + (to.y - from.y) * k;
    const z = from.z + (to.z - from.z) * k;
    const r = Math.hypot(x, y, z);
    if (r < ground(x / r, y / r, z / r)) return true;
  }
  return false;
}

/** Where the unit direction `place`, at `radius` from the middle of the planet, is seen. */
export function toScreen(
  place: Vec3,
  radius: number,
  camera: ScreenCamera,
  out: ScreenPlace,
): ScreenPlace {
  const { position: p, clip: m, world: w, lookAt: u, width, height } = camera;
  const [x, y, z] = [place.x * radius, place.y * radius, place.z * radius];
  const depth = at(m, 3) * x + at(m, 7) * y + at(m, 11) * z + at(m, 15);
  const far = Math.hypot(p.x, p.y, p.z);
  const cos = (p.x * place.x + p.y * place.y + p.z * place.z) / far;
  out.isInSight = false;
  // A village a little higher than the plain before it is seen from low over that plain, though a planet
  // as high as the village all around would hide it.
  const isHidden = (): boolean =>
    isBeyondHorizon(radius, far, cos) &&
    (camera.ground === undefined || isBehindGround(p, { x, y, z }, camera.ground));
  if (depth > 0 && !isHidden()) {
    const sx = (at(m, 0) * x + at(m, 4) * y + at(m, 8) * z + at(m, 12)) / depth;
    const sy = (at(m, 1) * x + at(m, 5) * y + at(m, 9) * z + at(m, 13)) / depth;
    out.x = ((1 + sx) * width) / 2;
    out.y = ((1 - sy) * height) / 2;
    out.isInSight = Math.abs(sx) <= 1 && Math.abs(sy) <= 1;
    return turnTo(out, out.x - width / 2, out.y - height / 2);
  }
  // Along the ground from the place looked at: to the right as the camera has it, and onward = up.
  const [rx, ry, rz] = [at(w, 0), at(w, 1), at(w, 2)];
  const [fx, fy, fz] = [u.y * rz - u.z * ry, u.z * rx - u.x * rz, u.x * ry - u.y * rx];
  return turnTo(
    out,
    place.x * rx + place.y * ry + place.z * rz,
    -(place.x * fx + place.y * fy + place.z * fz),
  );
}

function turnTo(out: ScreenPlace, dx: number, dy: number): ScreenPlace {
  const length = Math.hypot(dx, dy);
  out.dx = length > 0 ? dx / length : 0;
  out.dy = length > 0 ? dy / length : 1;
  return out;
}
