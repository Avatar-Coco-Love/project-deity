/**
 * What stands in the way of the camera (M5-65): a plant, a hut or a statue around the camera, or
 * between it and whom it looks at, is seen through. The camera never dodges anything, so it never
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

export const NO_SIGHT: Sight = { dir: { x: 0, y: 0, z: 1 }, clearM: 0 };

/** Everything is taken for so much larger (metres), as a person is wider than a line. */
const MARGIN_M = 0.4;
/** Fully there from this many times its size away from the way. */
const WHOLE_AT = 1.35;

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
