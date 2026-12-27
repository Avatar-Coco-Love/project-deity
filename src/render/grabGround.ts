/**
 * The ground under a finger (M5-53): which point of the planet a place on the screen means, and
 * where the camera has to look so that a grabbed point lies under the finger. Pure math on plain
 * numbers, no three.js. See docs/ARCHITECTURE.md, "Rendering and camera".
 *
 * Everything is told in the frame of the view target: x right, y ahead (the heading), z up. Seen
 * from there the camera is always at the same place, wherever on the planet the target is, so
 * moving the camera is one rotation of that frame about the centre of the planet.
 */

import { latLonToVec3, localEastNorth } from '../shared/cubeSphere';
import { clamp, degToRad, type Vec3 } from '../shared/math';
import { EVEN_STROKES, GRAB } from './cameraFeel';

/** The camera in the frame of its target. Lengths in world units. */
export interface GrabView {
  readonly radius: number;
  /** From the camera to the target. */
  readonly range: number;
  /** From looking straight down (radians). */
  readonly tilt: number;
  /** Height of the target over the radius. */
  readonly lift: number;
  /** How much farther from the centre the camera was put to keep above the ground (>= 1). */
  readonly raise: number;
  /** 0 at orbit, 1 at the ground view. */
  readonly ground: number;
  /** Half the height and width of the picture at distance 1. */
  readonly tanY: number;
  readonly tanX: number;
}

/** Where the camera looks: the part of an `OrbitState` that a drag changes. */
export interface Aim {
  readonly yaw: number;
  readonly pitch: number;
  readonly heading: number;
}

const EN = [0, 0, 0, 0, 0, 0];
const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});

/** Distance of the camera from the centre of the planet. */
export function cameraRadius(v: GrabView): number {
  const y = v.range * Math.sin(v.tilt);
  const z = v.radius + v.lift + v.range * Math.cos(v.tilt);
  return Math.hypot(y, z) * v.raise;
}

/**
 * The direction (unit, in the target's frame) of the ground under a place on the screen, `nx` right
 * and `ny` up in -1..1. The ground is a sphere of radius `at`, below the camera. Toward the horizon
 * and over it the way slows down ({@link GRAB}) and ends at the horizon, so there is an answer
 * everywhere, and it never jumps.
 */
export function groundUnder(v: GrabView, nx: number, ny: number, at: number): Vec3 {
  const targetZ = v.radius + v.lift;
  const cy = -v.range * Math.sin(v.tilt) * v.raise;
  const cz = (targetZ + v.range * Math.cos(v.tilt)) * v.raise;
  const far = Math.hypot(cy, cz);
  // Looking at the target; the picture's up is square to that, its right is ours.
  let ly = -cy;
  let lz = targetZ - cz;
  const l = Math.hypot(ly, lz) || 1;
  ly /= l;
  lz /= l;
  const sx = nx * v.tanX;
  const sy = ny * v.tanY;
  const rl = Math.hypot(1, sx, sy);
  const rx = sx / rl;
  const ry = (ly - lz * sy) / rl;
  const rz = (lz + ly * sy) / rl;
  // From straight down at the camera to the ray, and which way that is.
  const uy = cy / far;
  const uz = cz / far;
  const down = -(ry * uy + rz * uz);
  let my = ry + down * uy;
  let mz = rz + down * uz;
  const side = Math.hypot(rx, my, mz);
  if (side < 1e-12) return { x: 0, y: uy, z: uz };
  const mx = rx / side;
  my /= side;
  mz /= side;
  const theta = Math.atan2(side, down);
  // How flat the ray meets the ground, and how far from under the camera that is.
  const exact = degToRad(
    GRAB.exactFarDeg + (GRAB.exactNearDeg - GRAB.exactFarDeg) * clamp(v.ground, 0, 1),
  );
  const last = Math.asin((at / far) * Math.sin(exact));
  let phi: number;
  if (theta <= last) {
    phi = Math.asin(Math.min(1, (far / at) * Math.sin(theta))) - theta;
  } else {
    const rate = (far * Math.cos(last)) / (at * Math.cos(exact)) - 1;
    // Never beyond the horizon: what lies behind it would move the other way.
    const rest = Math.max(1e-9, Math.acos(at / far) - (exact - last));
    phi = exact - last + rest * (1 - Math.exp((-rate * (theta - last)) / rest));
  }
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  return { x: s * mx, y: c * uy + s * my, z: c * uz + s * mz };
}

const smooth = (t: number): number => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

/** How even the strokes of a finger are in a view ({@link EVEN_STROKES}): 0 = the exact ground, 1. */
export function evenShare({ tilt, range, radius }: GrabView): number {
  const f = EVEN_STROKES;
  const exact = degToRad(f.exactTiltDeg);
  const flat = smooth((tilt - exact) / (degToRad(f.evenTiltDeg) - exact));
  const near =
    1 - smooth(Math.log(range / radius / f.evenRange) / Math.log(f.exactRange / f.evenRange));
  return flat * near;
}

/**
 * As {@link groundUnder}, for a stroke of one finger: in a tilted view every px is the same way over
 * the ground ({@link EVEN_STROKES}).
 */
export function groundOfStroke(v: GrabView, nx: number, ny: number, at: number): Vec3 {
  const share = evenShare(v);
  if (share === 0) return groundUnder(v, nx, ny, at);
  const scale = v.range / v.radius;
  const x = nx * v.tanX * scale;
  const y = (ny * v.tanY * scale) / Math.cos(v.tilt) ** EVEN_STROKES.ahead;
  // So far from the target, on the ground.
  const way = Math.hypot(x, y);
  const k = way > 0 ? Math.sin(way) / way : 1;
  const even = { x: x * k, y: y * k, z: Math.cos(way) };
  if (share === 1) return even;
  const seen = groundUnder(v, nx, ny, at);
  const mix = (a: number, b: number): number => a + (b - a) * share;
  const p = { x: mix(seen.x, even.x), y: mix(seen.y, even.y), z: mix(seen.z, even.z) };
  const l = Math.hypot(p.x, p.y, p.z);
  return { x: p.x / l, y: p.y / l, z: p.z / l };
}

/** The frame of a target in the world: right, ahead, up. */
function frameOf({ yaw, pitch, heading }: Aim): { r: Vec3; f: Vec3; u: Vec3 } {
  const u = latLonToVec3(pitch, yaw);
  // Not from `u`: at a pole its longitude is lost.
  const sy = Math.sin(yaw);
  const cy = Math.cos(yaw);
  const sp = Math.sin(pitch);
  const e = { x: cy, y: 0, z: -sy };
  const n = { x: -sp * sy, y: Math.cos(pitch), z: -sp * cy };
  const ch = Math.cos(heading);
  const sh = Math.sin(heading);
  return {
    u,
    f: { x: n.x * ch + e.x * sh, y: n.y * ch + e.y * sh, z: n.z * ch + e.z * sh },
    r: { x: e.x * ch - n.x * sh, y: e.y * ch - n.y * sh, z: e.z * ch - n.z * sh },
  };
}

/** World direction of `d`, given in the frame of `aim`. */
export function toWorld(aim: Aim, d: Vec3): Vec3 {
  const { r, f, u } = frameOf(aim);
  return {
    x: r.x * d.x + f.x * d.y + u.x * d.z,
    y: r.y * d.x + f.y * d.y + u.y * d.z,
    z: r.z * d.x + f.z * d.y + u.z * d.z,
  };
}

/** `v` turned about the unit axis `k`. */
function turned(v: Vec3, k: Vec3, sin: number, cos: number): Vec3 {
  const d = dot(k, v) * (1 - cos);
  const c = cross(k, v);
  return {
    x: v.x * cos + c.x * sin + k.x * d,
    y: v.y * cos + c.y * sin + k.y * d,
    z: v.z * cos + c.z * sin + k.z * d,
  };
}

const wrap = (a: number): number => a - 2 * Math.PI * Math.floor((a + Math.PI) / (2 * Math.PI));

/** `d` by the compass: east, north and up at the target. */
function northward({ heading }: Aim, d: Vec3): { east: number; north: number; up: number } {
  const ch = Math.cos(heading);
  const sh = Math.sin(heading);
  return { east: d.x * ch + d.y * sh, north: d.y * ch - d.x * sh, up: d.z };
}

/** North stays where it is on the screen: exact, whatever way the finger came. */
function northKept(aim: Aim, d: Vec3, point: Vec3, way: GrabWay): Aim {
  const { east, north, up } = northward(aim, d);
  // The height of the point over the equator: |(north, up)| * sin(pitch + lead).
  const lead = Math.atan2(north, up);
  const near = Math.asin(clamp(point.y / (Math.hypot(north, up) || 1), -1, 1));
  const pitch = wrap((way === 'beyond' ? Math.PI - near : near) - lead);
  const ahead = up * Math.cos(pitch) - north * Math.sin(pitch);
  const yaw = wrap(Math.atan2(point.x, point.z) - Math.atan2(east, ahead));
  return { yaw, pitch, heading: aim.heading };
}

/** The whole view rolls with the ball, the short way: nothing special at a pole. */
function rolled(aim: Aim, d: Vec3, point: Vec3): Aim {
  const { f, u } = frameOf(aim);
  const from = toWorld(aim, d);
  const axis = cross(from, point);
  const sin = Math.hypot(axis.x, axis.y, axis.z);
  if (sin < 1e-15) return aim;
  const k = { x: axis.x / sin, y: axis.y / sin, z: axis.z / sin };
  const cos = dot(from, point);
  return aimOf(turned(u, k, sin, cos), turned(f, k, sin, cos));
}

function aimOf(u: Vec3, f: Vec3): Aim {
  localEastNorth(u.x, u.y, u.z, EN);
  const east = f.x * (EN[0] as number) + f.y * (EN[1] as number) + f.z * (EN[2] as number);
  const north = f.x * (EN[3] as number) + f.y * (EN[4] as number) + f.z * (EN[5] as number);
  return {
    yaw: Math.atan2(u.x, u.z),
    pitch: Math.atan2(u.y, Math.hypot(u.x, u.z)),
    heading: Math.atan2(east, north),
  };
}

/**
 * How a drag goes on from the point it took: north stays on the screen, for a point on this side of
 * the pole or `beyond` it, or the view `rolls`, for one so near a pole that the world would spin
 * under it. Chosen when the point is taken, not on the way: the three part ways at the pole.
 */
export type GrabWay = 'near' | 'beyond' | 'rolls';

export function wayOf(aim: Aim, d: Vec3, point: Vec3): GrabWay {
  if (Math.abs(point.y) > Math.sin(degToRad(GRAB.polarDeg))) return 'rolls';
  const { north, up } = northward(aim, d);
  return Math.cos(aim.pitch + Math.atan2(north, up)) >= 0 ? 'near' : 'beyond';
}

/**
 * Where to look so that `point` (a world direction) lies where the frame has `d`, coming from `aim`.
 * No limits: the caller clamps the pitch.
 */
export function aimFor(aim: Aim, d: Vec3, point: Vec3, way: GrabWay): Aim {
  return way === 'rolls' ? rolled(aim, d, point) : northKept(aim, d, point, way);
}
