/**
 * The rules of the close-up shadows (M3-32): how strong they are, how wide the map reaches, where it is
 * snapped to and how many things fit into it. Pure TypeScript with the GLSL beside it, shared by the
 * pass that draws the map (`shadows.ts`) and by every material that takes it. See
 * docs/systems/water-and-light.md, "Close-up shadows and ambient occlusion".
 */

import { type Vec3, smoothstep } from '../shared/math';
import { PLANET_RADIUS_M } from '../shared/scale';
import { ambientColor, glslFloat as f, sunlightColor } from './atmosphere';

/** Defined in the shaders that draw the map: the vertex shader of the visible thing, seen by the sun. */
export const SHADOW_DEFINE = 'SHADOW_PASS';

/** Texels per side of the shadow map. */
export const SHADOW_MAP_SIZE = 1024;

/**
 * Triangles the shadows use, in the map and as soft blobs on the ground. Everything else is chosen first
 * ("Triangle budget split"), so what is over jumps by thousands as the camera turns; this much is over
 * even in the fullest views, so how far the shadows reach does not depend on where the camera looks.
 */
export const SHADOW_TRIANGLES = 1_600;
/** Of those for the blobs of what stands too far off for the map. */
export const BLOB_TRIANGLES = 400;

/** Share of the direct sunlight a shadow takes. */
export const SHADOW_STRENGTH = 0.85;
/** Heights of the sun (sine) over which they come in: before, they would be longer than the map. */
export const SHADOW_SUN_START = 0.05;
export const SHADOW_SUN_FULL = 0.2;
/** Ranges of the camera (metres to its target) over which they go. */
export const SHADOW_RANGE_FULL_M = 260;
export const SHADOW_RANGE_GONE_M = 420;

/** Share of the direct sunlight that shadows take now: 0 = there are none, and no pass is drawn. */
export function shadowStrength(cosSun: number, rangeM: number): number {
  return (
    SHADOW_STRENGTH *
    smoothstep(SHADOW_SUN_START, SHADOW_SUN_FULL, cosSun) *
    (1 - smoothstep(SHADOW_RANGE_FULL_M, SHADOW_RANGE_GONE_M, rangeM))
  );
}

/** Triangles of a frame by who draws them, before the shadows get theirs. */
export interface FrameTriangles {
  /** The frame's budget, and what of it is kept for the sky, markers and miracles. */
  readonly budget: number;
  readonly reserve: number;
  /** What is drawn now, layer by layer; of plants what they are heading for. */
  readonly drawn: readonly number[];
}

/** What a frame has over for the shadows; never below 0. */
export function shadowsLeft({ budget, reserve, drawn }: FrameTriangles): number {
  return Math.max(0, Math.floor(drawn.reduce((left, n) => left - n, budget - reserve)));
}

/** Longest step (s) and time constant (s) with which reaches change, and the most of them in a second. */
const EASE_STEP_S = 1 / 30;
const EASE_TAU_S = 0.8;
const EASE_RATE = 0.3;
/** They begin at this (metres) where there was nothing left for any. */
const EASE_FROM_M = 10;

/**
 * A reach (metres) on its way from `now` to `goal`, both farther and nearer: slow enough that shadows
 * turn into blobs and back without anybody seeing when. NaN = there was none yet.
 */
export function easeReach(now: number, goal: number, dt: number): number {
  if (Number.isNaN(now)) return goal;
  const from = Math.max(now, Math.min(goal, EASE_FROM_M));
  const step = Math.min(dt, EASE_STEP_S);
  const most = EASE_RATE * step * from;
  const change = (goal - from) * (1 - Math.exp(-step / EASE_TAU_S));
  return from + Math.min(most, Math.max(-most, change));
}

/** Half the side of the ground in the map (metres), in steps so that its texels keep their size. */
const EXTENTS_M = [64, 90, 128, 180, 256] as const;

/**
 * Half the side of the map (metres) for a camera `rangeM` from its target; `now` is the one in use,
 * which stays until it is clearly too wide or too narrow.
 */
export function shadowExtent(rangeM: number, now = 0): number {
  const want = 50 + 0.45 * rangeM;
  const i = EXTENTS_M.findIndex((e) => e >= want);
  const next = EXTENTS_M[i < 0 ? EXTENTS_M.length - 1 : i] as number;
  return next < now && want > 0.92 * next ? now : next;
}

/** Two unit axes across the light of `sun`; they turn only as the sun does, not with the camera. */
export function lightAxes({ x, y, z }: Vec3): { readonly across: Vec3; readonly along: Vec3 } {
  // The sun stays within the tropics, far from the planet's axis.
  const l = Math.hypot(x, z) || 1;
  const across = { x: z / l, y: 0, z: -x / l };
  const along = {
    x: y * across.z - z * across.y,
    y: z * across.x - x * across.z,
    z: x * across.y - y * across.x,
  };
  return { across, along };
}

const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;

/**
 * Middle of the map for a camera looking at `target`: whole texels from `last`, the middle of the frame
 * before, so a thing that stands still falls on the same place of the texels however the camera moves,
 * and nothing shimmers. Not turned about the planet's centre, 6 km off, where the smallest move of the
 * sun would slide the texels over the ground.
 */
export function snapShadowCentre(last: Vec3 | null, target: Vec3, sun: Vec3, texel: number): Vec3 {
  if (!last) return target;
  const { across, along } = lightAxes(sun);
  const d = { x: target.x - last.x, y: target.y - last.y, z: target.z - last.z };
  const a = Math.round(dot(d, across) / texel) * texel;
  const b = Math.round(dot(d, along) / texel) * texel;
  const c = dot(d, sun);
  return {
    x: last.x + a * across.x + b * along.x + c * sun.x,
    y: last.y + a * across.y + b * along.y + c * sun.y,
    z: last.z + a * across.z + b * along.z + c * sun.z,
  };
}

/** Rings a plan counts in. */
const RINGS = 64;
const COUNTS = new Float64Array(RINGS);

/** Triangles by distance, to find how far a budget reaches; reused every frame. */
export const shadowRings = {
  clear(): void {
    COUNTS.fill(0);
  },
  /** `triangles` more at the share `d` (0..1) of the whole reach; what is beyond does not count. */
  add(d: number, triangles: number): void {
    if (d < 1)
      COUNTS[Math.floor(d * RINGS)] = (COUNTS[Math.floor(d * RINGS)] as number) + triangles;
  },
  /** Share of the reach within which everything fits into `budget`. */
  reach(budget: number): number {
    let used = 0;
    for (let i = 0; i < RINGS; i++) {
      used += COUNTS[i] as number;
      if (used > budget) return i / RINGS;
    }
    return 1;
  },
};

/** For the vertex shaders: where a point falls in the map, and in the pass that draws it, how. */
export const SHADOW_PLACE_GLSL = /* glsl */ `
uniform highp vec3 uShadowAt;
uniform highp mat4 uShadowView;
highp vec4 shadowPlace(highp vec3 world) {
  return uShadowView * vec4(world - uShadowAt, 1.0);
}
#ifdef ${SHADOW_DEFINE}
varying mediump float vCast;
void castShadow(highp vec3 world, float there) {
  gl_Position = shadowPlace(world);
  // What towers over the map still casts.
  gl_Position.z = max(gl_Position.z, -1.0);
  vCast = there;
}
// The coarse shapes stick out of the visible ones here and there: so many metres farther down the
// light they throw the same shadow, but none on what they stand for.
uniform highp vec3 uSunDir;
highp vec3 behindItself(highp vec3 world, float metres) {
  return world - uSunDir * (metres * uPlanetRadius / ${f(PLANET_RADIUS_M)});
}
#endif
`;

/** The fragment shader of the pass: what is only half there throws half a shadow, by a fine dither. */
export const SHADOW_CAST_FRAGMENT = /* glsl */ `
varying mediump float vCast;
void main() {
  highp float grain = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
  if (vCast < 0.995 && vCast <= grain) discard;
  gl_FragColor = vec4(1.0);
}
`;

/** Share of the sunlight taken `away` metres from the middle, by a map that ends softly at `far`. */
export function shadowShare(strength: number, near: number, far: number, away: number): number {
  return strength * (1 - smoothstep(near, far, away));
}

/** Metres a point is moved off a face of a model turned `facing` (cosine) to the sun, before it is looked up. */
export function shadowPush(texelM: number, facing: number): number {
  return texelM * (0.6 + 1.6 * Math.sqrt(1 - facing * facing));
}

/**
 * For the fragment shaders: `groundShadow(world)` = the share of the direct sunlight taken from the
 * ground, `modelShadow(world, n)` from a face of a model. Only the ground is looked up softly (4 times,
 * each of them 2 x 2 texels); it throws no shadow itself, so it needs no bias and shadows stay at the foot
 * of what throws them. `uShadow`: strength, the distances between which it fades, a texel in metres.
 */
export const SHADOW_GLSL = /* glsl */ `
${SHADOW_PLACE_GLSL}
uniform highp sampler2DShadow uShadowMap;
uniform highp vec4 uShadow;
float shadowShare(highp float away) {
  return uShadow.x * (1.0 - smoothstep(uShadow.y, uShadow.z, away));
}
highp float shadowPush(highp float facing) {
  return uShadow.w * (0.6 + 1.6 * sqrt(1.0 - facing * facing));
}
highp float shadowAway(highp vec3 world) {
  return length(world - uShadowAt) * (${f(PLANET_RADIUS_M)} / uPlanetRadius);
}
mediump float groundShadow(highp vec3 world) {
  mediump float share = uShadow.x > 0.0 ? shadowShare(shadowAway(world)) : 0.0;
  if (share <= 0.0) return 0.0;
  highp vec3 spot = shadowPlace(world).xyz * 0.5 + 0.5;
  mediump float light = 0.0;
  light += texture(uShadowMap, spot + vec3(0.9, 0.35, 0.0) * ${f(1 / SHADOW_MAP_SIZE)});
  light += texture(uShadowMap, spot + vec3(-0.35, 0.9, 0.0) * ${f(1 / SHADOW_MAP_SIZE)});
  light += texture(uShadowMap, spot + vec3(-0.9, -0.35, 0.0) * ${f(1 / SHADOW_MAP_SIZE)});
  light += texture(uShadowMap, spot + vec3(0.35, -0.9, 0.0) * ${f(1 / SHADOW_MAP_SIZE)});
  return share * (1.0 - 0.25 * light);
}
mediump float modelShadow(highp vec3 world, mediump vec3 n) {
  mediump float share = uShadow.x > 0.0 ? shadowShare(shadowAway(world)) : 0.0;
  if (share <= 0.0) return 0.0;
  highp float push = shadowPush(clamp(dot(n, uSunDir), 0.0, 1.0));
  highp vec3 spot = shadowPlace(world + n * (push * uPlanetRadius / ${f(PLANET_RADIUS_M)})).xyz * 0.5 + 0.5;
  return share * (1.0 - texture(uShadowMap, spot));
}
`;

/** The screen shows about this power of the light; blobs are laid over what it shows. */
const SCREEN_GAMMA = 2.2;

/** How bright a colour of light is (Rec. 709). */
const brightness = ([r, g, b]: readonly [number, number, number]): number =>
  0.2126 * r + 0.7152 * g + 0.0722 * b;

/** How bright level ground is by the sun at `high` (sine), and by the sky. */
export function blobLight(high: number): { readonly sun: number; readonly sky: number } {
  return {
    sun: brightness(sunlightColor(high)) * Math.max(high, 0),
    sky: brightness(ambientColor(high)),
  };
}

/**
 * How dark the middle of a blob is where `sun` and `sky` light the ground ({@link blobLight}, less what
 * clouds take of the sun) and shadows take `strength` of the sun: as dark as the map's shadow, which
 * keeps the light of the sky. `cover` = how many times the blobs cover the place: together they are as
 * dark as one.
 */
export function blobDarkness(sun: number, sky: number, strength: number, cover: number): number {
  return (
    1 -
    (1 - (strength * sun) / Math.max(sun + sky, 0.001)) ** (1 / SCREEN_GAMMA / Math.max(1, cover))
  );
}

/** How much longer than wide a blob is, where the sun stands at `high` (sine): with the shadow. */
export function blobDrawn(high: number): number {
  return 0.6 * Math.min(Math.sqrt(1 - high * high) / Math.max(high, 0.2), 2.5);
}

/** GLSL of {@link blobDrawn} and {@link blobDarkness}. */
export const BLOB_GLSL = /* glsl */ `
float blobDarkness(float sun, float sky, float strength, float cover) {
  return 1.0 - pow(1.0 - strength * sun / max(sun + sky, 0.001), ${f(1 / SCREEN_GAMMA)} / max(1.0, cover));
}
float blobDrawn(float high) {
  return 0.6 * min(sqrt(1.0 - high * high) / max(high, 0.2), 2.5);
}
`;
