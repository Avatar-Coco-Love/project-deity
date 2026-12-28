/**
 * What stands in the way of the camera (M5-65): a plant, a hut or a statue around the camera, or
 * between it and whom it looks at, is seen through; huts and statues between only while somebody is
 * followed ({@link structureShare}). The camera never dodges anything, so it never
 * jumps. How much is seen of a thing is a function of the places alone. See docs/systems/rendering.md,
 * "Close to a person".
 */

import type { Vec3 } from '../shared/math';
import { glslFloat as f } from './atmosphere';

/** The way that is kept clear: from the camera along `dir` (unit), so many metres. */
export interface Sight {
  readonly dir: Vec3;
  /** 0: only the place of the camera itself. */
  readonly clearM: number;
}

/** {@link Sight} for huts, stores and statues: the way counts only while somebody is followed. */
export interface StructureSight extends Sight {
  /** How much the way counts (0..1), eased in and out; the place of the camera itself always does. */
  readonly watched: number;
  /** The view goes away from whom was followed: `watched` goes down to 0. */
  readonly isLeaving: boolean;
}

/** The way ends so far (metres) short of the place looked at. */
export const SHORT_M = 1;

export const NO_SIGHT: Sight = { dir: { x: 0, y: 0, z: 1 }, clearM: 0 };

/** Everything is taken for so much larger (metres), as a person is wider than a line. */
const MARGIN_M = 0.4;
/** Fully there from this many times its size away from the way. */
const WHOLE_AT = 1.35;
/** Whoever is nearer to the middle of a hut than this share of its radius is in it. */
const INSIDE_AT = 0.8;
/**
 * Whoever is farther behind the middle of a thing than the second (in radii of it, times the sine of
 * the angle from straight down) is behind it, nearer than the first beside or before it.
 */
const BEHIND_FROM = 0.1;
const BEHIND_AT = 0.35;

const smooth = (from: number, to: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/**
 * How much is seen (0..1) of a thing whose middle is `at` from the camera (metres): `wide` its
 * radius, `tall` half its height along `up`.
 */
export function seenShare(sight: Sight, at: Vec3, up: Vec3, wide: number, tall: number): number {
  const across = 1 / (wide + MARGIN_M);
  const along = 1 / (tall + MARGIN_M) - across;
  // In a space where the thing is a ball of radius 1.
  const squeeze = (v: Vec3, k: number): Vec3 => {
    const h = (v.x * up.x + v.y * up.y + v.z * up.z) * along;
    return {
      x: (v.x * across + up.x * h) * k,
      y: (v.y * across + up.y * h) * k,
      z: (v.z * across + up.z * h) * k,
    };
  };
  const c = squeeze(at, 1);
  const w = squeeze(sight.dir, Math.max(0, sight.clearM));
  const ww = w.x * w.x + w.y * w.y + w.z * w.z;
  const t = Math.min(1, Math.max(0, (c.x * w.x + c.y * w.y + c.z * w.z) / Math.max(ww, 1e-9)));
  const d = Math.hypot(c.x - t * w.x, c.y - t * w.y, c.z - t * w.z);
  const s = Math.min(1, Math.max(0, (d - 1) / (WHOLE_AT - 1)));
  return s * s * (3 - 2 * s);
}

/**
 * How far (metres) a way along `dir` has to end short of the foot of a thing, for the thing to be
 * fully there: looked at from above that is more than from the side if it is tall.
 */
export function gapM(dir: Vec3, up: Vec3, wide: number, tall: number): number {
  const down = dir.x * up.x + dir.y * up.y + dir.z * up.z;
  // Where the way back from the foot leaves the ball of radius WHOLE_AT of `seenShare`.
  const foot = tall / (tall + MARGIN_M);
  const v = down / (tall + MARGIN_M);
  const a = v * v + Math.max(0, 1 - down * down) / (wide + MARGIN_M) ** 2;
  const b = foot * v;
  return (Math.sqrt(b * b + a * (WHOLE_AT * WHOLE_AT - foot * foot)) - b) / a;
}

/** What {@link structureShare} keeps of a hut, store or statue from frame to frame. */
export interface InTheWay {
  /** How much of it is hidden (0..1) for being in the way to whom is followed. */
  hidden: number;
}

/**
 * {@link seenShare} of a hut, store or statue. One that is looked at stays: the way does not count
 * if the place looked at is in the thing, and unless that is behind the thing it ends `gap` metres
 * short of it. While the view leaves somebody nothing more is hidden, wherever the way goes: what
 * was comes back.
 */
export function structureShare(
  thing: InTheWay,
  { dir, clearM, watched, isLeaving }: StructureSight,
  at: Vec3,
  up: Vec3,
  wide: number,
  tall: number,
  gap = gapM(dir, up, wide, tall),
): number {
  if (watched === 0) thing.hidden = 0;
  else if (isLeaving) thing.hidden = Math.min(thing.hidden, watched);
  else {
    // The place looked at, from the middle of the thing, on the level, in radii of it.
    const way = clearM + SHORT_M;
    const p = { x: dir.x * way - at.x, y: dir.y * way - at.y, z: dir.z * way - at.z };
    const h = p.x * up.x + p.y * up.y + p.z * up.z;
    const off = Math.hypot(p.x - h * up.x, p.y - h * up.y, p.z - h * up.z) / wide;
    // How far behind it that is; from straight above nothing is behind anything.
    const down = dir.x * up.x + dir.y * up.y + dir.z * up.z;
    const behind = (p.x * dir.x + p.y * dir.y + p.z * dir.z - h * down) / wide;
    const end = clearM - gap * (1 - smooth(BEHIND_FROM, BEHIND_AT, behind));
    const inWay = 1 - seenShare({ dir, clearM: end }, at, up, wide, tall);
    thing.hidden = inWay * watched * smooth(INSIDE_AT, 1, off);
  }
  return Math.min(1 - thing.hidden, seenShare({ dir, clearM: 0 }, at, up, wide, tall));
}

/** {@link seenShare} for vertex shaders; `sight`: direction and metres. */
export const SIGHT_GLSL = /* glsl */ `
float seenShare(vec4 sight, vec3 at, vec3 up, float wide, float tall) {
  float across = 1.0 / (wide + ${f(MARGIN_M)});
  float along = 1.0 / (tall + ${f(MARGIN_M)}) - across;
  vec3 c = at * across + up * (dot(at, up) * along);
  vec3 w = (sight.xyz * across + up * (dot(sight.xyz, up) * along)) * max(sight.w, 0.0);
  float t = clamp(dot(c, w) / max(dot(w, w), 1e-9), 0.0, 1.0);
  return smoothstep(1.0, ${f(WHOLE_AT)}, length(c - t * w));
}
`;
