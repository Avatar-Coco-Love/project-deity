/**
 * Moving water (M3-31, quality `high`): ripples that tilt the lighting normal of every water
 * surface, and the caustics the sun throws through them onto the bed of clear shallows. Both are
 * sums of sine waves in planet space (three crossing waves per layer, each layer bent by a wider
 * one, so no pattern repeats in view), which have exact slopes and cost one `cos(vec3)` each. A
 * layer fades out before its waves get as small as a few pixels, so nothing shimmers from afar.
 *
 * Pure TypeScript for the tested maths; {@link RIPPLE_GLSL} mirrors it. See docs/ARCHITECTURE.md,
 * "Light effects and the quality setting".
 */

import { glslFloat as f, glslVec3 as v3 } from './atmosphere';
import { WAVE_TIME_WRAP_S } from './shore';

type V3 = readonly [number, number, number];

/** Pixels per wave below which a layer is gone, and above which it is whole. */
export const RIPPLE_MIN_PIXELS = 7;
export const RIPPLE_FULL_PIXELS = 16;

interface WaveLayer {
  /** Shortest wave (metres); the three waves are 1, 1.13 and 1.31 times as long. */
  readonly lengthM: number;
  /** Steepest slope of one wave. */
  readonly slope: number;
  /** Seconds a wave takes to pass. */
  readonly periodS: number;
}

/**
 * From the swell to what is seen from a few metres up. The two longest are close together, so that
 * they fade together: the three waves of one layer alone would be a pattern.
 */
export const RIPPLE_LAYERS: readonly WaveLayer[] = [
  { lengthM: 14.8, slope: 0.026, periodS: 5.2 },
  { lengthM: 13, slope: 0.026, periodS: 4.8 },
  { lengthM: 7.3, slope: 0.036, periodS: 3.6 },
  { lengthM: 3.7, slope: 0.038, periodS: 2.6 },
  { lengthM: 1.7, slope: 0.038, periodS: 1.8 },
  { lengthM: 0.75, slope: 0.036, periodS: 1.2 },
];
/** How far (in waves) a layer is bent by the one before. */
const RIPPLE_BEND = 0.2;
/** Wide, slow bands that bend the longest ripples and make them fresher here, calmer there. */
const GUST_LENGTH_M = 170;
const GUST_FINE_LENGTH_M = 57;
const GUST_PERIOD_S = 60;
const GUST_BEND = 0.35;
const GUST_FORCE = 0.4;
/** Lakes are sheltered and rivers narrow: ripples there, relative to the sea. */
export const RIPPLE_FRESH = 0.55;

/** The sun's glint on drawn waves (exponent, strength), in full where waves this long (m) are. */
const RIPPLE_GLINT: readonly [number, number] = [420, 0.95];
const RIPPLE_GLINT_M = 9;
/** How much paler the mirrored sky gets as a wave leans away. */
const RIPPLE_SKY = 2.5;
/** The sides of the waves toward the sun are brighter by this much more than their slope gives. */
const RIPPLE_SHADE = 1.6;

/** Caustics: size of the web's meshes (m), time of a change (s), strength, sharpness of the lines. */
export const CAUSTIC_SIZE_M = 5;
const CAUSTIC_PERIOD_S = 5;
const CAUSTIC_STRENGTH = 0.65;
const CAUSTIC_POWER = 5;
/** Mean of the raw web, taken off so that a bed keeps its brightness on average. */
const CAUSTIC_MEAN = 0.43;
/** Depths (m): fade in from the edge, fade out where the light has spread. */
const CAUSTIC_SHALLOW_M: readonly [number, number] = [0.1, 0.8];
const CAUSTIC_DEEP_M: readonly [number, number] = [2.5, 8];
/** Sun elevation (sine) over which they appear. */
export const CAUSTIC_SUN: readonly [number, number] = [0.1, 0.4];

const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/**
 * The wave directions of layer `n`: every direction of all layers is another one, spread evenly
 * over a half sphere. Waves at right angles, or shared directions, would draw a visible grid.
 */
function waveAxes(n: number): readonly V3[] {
  const layers = RIPPLE_LAYERS.length;
  return [0, 1, 2].map((i): V3 => {
    const j = n + layers * i;
    const z = (j + 0.5) / (3 * layers);
    const r = Math.sqrt(1 - z * z);
    return [r * Math.cos(j * GOLDEN_ANGLE), r * Math.sin(j * GOLDEN_ANGLE), z];
  });
}

/** Wave vectors (waves per metre) and whole waves per wrap of the wave clock, so it never jumps. */
function waves(n: number, lengthM: number, periodS: number): { k: readonly V3[]; rate: V3 } {
  const stretch = [1, 1 / 1.13, 1 / 1.31];
  const k = waveAxes(n).map((a, i) => a.map((x) => (x * (stretch[i] as number)) / lengthM));
  const whole = (s: number): number => Math.round((WAVE_TIME_WRAP_S / periodS) * s);
  return {
    k: k as unknown as readonly V3[],
    rate: [whole(1), -whole(0.94), whole(0.87)].map((c) => c / WAVE_TIME_WRAP_S) as unknown as V3,
  };
}
const LAYERS = RIPPLE_LAYERS.map((l, i) => ({ ...l, ...waves(i, l.lengthM, l.periodS) }));
const GUST = waves(4, GUST_LENGTH_M, GUST_PERIOD_S);
const GUST_FINE = waves(5, GUST_FINE_LENGTH_M, GUST_PERIOD_S / 2);
const WEB_A = waves(1, CAUSTIC_SIZE_M, CAUSTIC_PERIOD_S);
const WEB_B = waves(4, CAUSTIC_SIZE_M * 0.8, CAUSTIC_PERIOD_S * 0.83);

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};
const TWO_PI = 2 * Math.PI;

/** How much of waves `lengthM` long is drawn where a pixel is `pxM` metres wide. */
export function rippleShare(lengthM: number, pxM: number): number {
  return 1 - smoothstep(lengthM / RIPPLE_FULL_PIXELS, lengthM / RIPPLE_MIN_PIXELS, pxM);
}

/** Fewest pixels per wave along the view, where a pixel's footprint on the water is stretched. */
const RIPPLE_MIN_PIXELS_ALONG = 2.5;
const ALONG = RIPPLE_MIN_PIXELS_ALONG / RIPPLE_MIN_PIXELS;

/**
 * The pixel width (m) that decides which waves are drawn, where a pixel is `acrossM` wide and the
 * view meets the water at `cosV`: the mean of its width and length, but never so little that a wave
 * drawn spans fewer than RIPPLE_MIN_PIXELS_ALONG pixels along the view.
 */
export function ripplePixel(acrossM: number, cosV: number): number {
  return acrossM * Math.max(1 / Math.sqrt(cosV), ALONG / cosV);
}

/** The three waves of a layer at `p` (m), time `t` (s), bent by `bend` waves; each in [-1, 1]. */
function wave3(p: V3, t: number, w: { k: readonly V3[]; rate: V3 }, bend: V3): V3 {
  return [0, 1, 2].map((i) => {
    const turns = dot(p, w.k[i] as V3) + t * (w.rate[i] as number) + (bend[i] as number);
    return Math.cos((turns - Math.floor(turns)) * TWO_PI);
  }) as unknown as V3;
}
const bent = (c: V3, by: number): V3 => [c[1] * by, c[2] * by, c[0] * by];

/** Slope of the ripples (3D gradient) at `p` metres, wave time `t`, pixel width `pxM`. */
export function rippleSlope(p: V3, t: number, pxM: number): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  if (rippleShare(LAYERS[0]?.lengthM ?? 0, pxM) <= 0) return out;
  const wide = wave3(p, t, GUST, [0, 0, 0]);
  let c = wave3(p, t, GUST_FINE, bent(wide, GUST_BEND));
  const force = 1 + GUST_FORCE * wide[0] * c[1];
  let by = GUST_BEND;
  for (const l of LAYERS) {
    const share = rippleShare(l.lengthM, pxM) * force;
    if (share <= 0) break;
    c = wave3(p, t, l, bent(c, by));
    by = RIPPLE_BEND;
    for (let i = 0; i < 3; i++) {
      for (let a = 0; a < 3; a++) {
        const axis = ((l.k[i] as V3)[a] as number) * l.lengthM;
        (out[a] as number) += share * l.slope * (c[i] as number) * axis;
      }
    }
  }
  return out;
}

/** The normal of a surface with normal `n` tilted by a slope. */
export function rippleNormal(n: V3, slope: V3): [number, number, number] {
  const along = dot(slope, n);
  const v = [0, 1, 2].map((a) => (n[a] as number) * (1 + along) - (slope[a] as number));
  const len = Math.hypot(...v);
  return v.map((x) => x / len) as [number, number, number];
}

/** The web of light at `p` metres and time `t`, about 0 on average (dark meshes, bright lines). */
export function causticWeb(p: V3, t: number): number {
  const a = wave3(p, t, WEB_A, [0, 0, 0]);
  const b = wave3(p, t, WEB_B, bent(a, RIPPLE_BEND));
  const line = 1 - Math.min(Math.abs(a[0] + a[1] + a[2]), Math.abs(b[0] + b[1] + b[2])) / 3;
  return line ** CAUSTIC_POWER - CAUSTIC_MEAN;
}

/** Strength of the caustics under `depthM` of clear water, pixel width `pxM`, sun at `cosSun`. */
export function causticAmount(depthM: number, pxM: number, cosSun: number): number {
  return (
    CAUSTIC_STRENGTH *
    smoothstep(CAUSTIC_SHALLOW_M[0], CAUSTIC_SHALLOW_M[1], depthM) *
    (1 - smoothstep(CAUSTIC_DEEP_M[0], CAUSTIC_DEEP_M[1], depthM)) *
    smoothstep(CAUSTIC_SUN[0], CAUSTIC_SUN[1], cosSun) *
    rippleShare(CAUSTIC_SIZE_M, pxM)
  );
}

const waveCall = (w: { k: readonly V3[]; rate: V3 }, bend: string): string =>
  `wave3(p, t, ${w.k.map((k) => v3(k)).join(', ')}, ${v3(w.rate)}, ${bend})`;
const axisSum = (l: (typeof LAYERS)[number]): string =>
  l.k
    .map((k, i) => `c.${'xyz'[i]} * ${v3(k.map((x) => x * l.lengthM) as unknown as V3)}`)
    .join(' + ');

/**
 * GLSL mirror: `rippleSlope(p, t, pxM)`, `rippleNormal(n, slope)`, `rippleShare(lengthM, pxM)`,
 * `ripplePixel(acrossM, cosV)`,
 * `causticWeb(p, t)`, `causticAmount(depthM, pxM, cosSun)`; `p` in metres, `t` = `uWaveTime`. At
 * most 8 `cos(vec3)` for the ripples and 2 for the caustics, no noise, no texture.
 */
export const RIPPLE_GLSL = /* glsl */ `
const highp float RIPPLE_LONGEST_M = ${f((RIPPLE_LAYERS[0] as WaveLayer).lengthM)};
const highp float RIPPLE_GLINT_M = ${f(RIPPLE_GLINT_M)};
const mediump vec2 RIPPLE_GLINT = vec2(${f(RIPPLE_GLINT[0])}, ${f(RIPPLE_GLINT[1])});
const mediump float RIPPLE_SKY = ${f(RIPPLE_SKY)};
const mediump float RIPPLE_SHADE = ${f(RIPPLE_SHADE)};
mediump float rippleShare(highp float lengthM, highp float pxM) {
  return 1.0 - smoothstep(lengthM * ${f(1 / RIPPLE_FULL_PIXELS)}, lengthM * ${f(1 / RIPPLE_MIN_PIXELS)}, pxM);
}
highp float ripplePixel(highp float acrossM, mediump float cosV) {
  return acrossM * max(1.0 / sqrt(cosV), ${f(ALONG)} / cosV);
}
mediump vec3 wave3(highp vec3 p, highp float t, highp vec3 a, highp vec3 b, highp vec3 c, highp vec3 rate, mediump vec3 bend) {
  highp vec3 turns = vec3(dot(p, a), dot(p, b), dot(p, c)) + t * rate + bend;
  return cos(fract(turns) * ${f(TWO_PI)});
}
mediump vec3 rippleSlope(highp vec3 p, highp float t, highp float pxM) {
  mediump vec3 slope = vec3(0.0);
  mediump float share = rippleShare(RIPPLE_LONGEST_M, pxM);
  if (share <= 0.0) return slope;
  mediump vec3 wide = ${waveCall(GUST, 'vec3(0.0)')};
  mediump vec3 c = ${waveCall(GUST_FINE, `wide.yzx * ${f(GUST_BEND)}`)};
  mediump float force = 1.0 + ${f(GUST_FORCE)} * wide.x * c.y;
${LAYERS.map(
  (l, i) => `  share = rippleShare(${f(l.lengthM)}, pxM) * force;
  if (share <= 0.0) return slope;
  c = ${waveCall(l, `c.yzx * ${f(i === 0 ? GUST_BEND : RIPPLE_BEND)}`)};
  slope += (share * ${f(l.slope)}) * (${axisSum(l)});`,
).join('\n')}
  return slope;
}
mediump vec3 rippleNormal(mediump vec3 n, mediump vec3 slope) {
  return normalize(n * (1.0 + dot(slope, n)) - slope);
}
mediump float causticWeb(highp vec3 p, highp float t) {
  mediump vec3 a = ${waveCall(WEB_A, 'vec3(0.0)')};
  mediump vec3 b = ${waveCall(WEB_B, `a.yzx * ${f(RIPPLE_BEND)}`)};
  mediump float line = 1.0 - min(abs(a.x + a.y + a.z), abs(b.x + b.y + b.z)) / 3.0;
  return pow(line, ${f(CAUSTIC_POWER)}) - ${f(CAUSTIC_MEAN)};
}
mediump float causticAmount(highp float depthM, highp float pxM, mediump float cosSun) {
  return ${f(CAUSTIC_STRENGTH)} * smoothstep(${f(CAUSTIC_SHALLOW_M[0])}, ${f(CAUSTIC_SHALLOW_M[1])}, depthM) *
    (1.0 - smoothstep(${f(CAUSTIC_DEEP_M[0])}, ${f(CAUSTIC_DEEP_M[1])}, depthM)) *
    smoothstep(${f(CAUSTIC_SUN[0])}, ${f(CAUSTIC_SUN[1])}, cosSun) *
    rippleShare(${f(CAUSTIC_SIZE_M)}, pxM);
}
`;
