/**
 * Advection on the weather grid (M2-10): first-order upwind (donor-cell) in the face axes, i.e.
 * semi-Lagrangian with linear interpolation along the axes for Courant numbers below 1. The
 * displacement `u dt` is decomposed into the two face-axis displacements (E and N neighbours,
 * `axisInverse`); for each axis the departure value is interpolated toward the upwind neighbour.
 * Monotone (new values are convex combinations of old ones) as long as `|a| + |b| <= 1`, which
 * is enforced by scaling (it never binds at the default step: Courant ~0.005).
 */

import type { WeatherStencils } from './stencils';

/**
 * Advects `src` into `dst` (distinct arrays) by the wind `windEast`/`windNorth` (m/s) over a
 * displacement of `radPerMps` radians per m/s (= time x steering x angular scale).
 */
export function advect(
  st: WeatherStencils,
  src: Float32Array,
  dst: Float32Array,
  windEast: Float32Array,
  windNorth: Float32Array,
  radPerMps: number,
): void {
  const { axis, axisInverse } = st;
  const N = st.cellCount;
  for (let c = 0; c < N; c++) {
    const ue = (windEast[c] as number) * radPerMps;
    const un = (windNorth[c] as number) * radPerMps;
    const o = 4 * c;
    let a = (axisInverse[o] as number) * ue + (axisInverse[o + 1] as number) * un;
    let b = (axisInverse[o + 2] as number) * ue + (axisInverse[o + 3] as number) * un;
    const s = Math.abs(a) + Math.abs(b);
    if (s > 1) {
      a /= s;
      b /= s;
    }
    const f = src[c] as number;
    // a > 0: the air came from the W side (slot 2 of the axis list), else from E (slot 0).
    const ua = src[axis[o + (a > 0 ? 2 : 0)] as number] as number;
    const ub = src[axis[o + (b > 0 ? 3 : 1)] as number] as number;
    dst[c] = f + Math.abs(a) * (ua - f) + Math.abs(b) * (ub - f);
  }
}

/** {@link advect} of two fields at once (same wind): `srcA -> dstA`, `srcB -> dstB`. */
export function advect2(
  st: WeatherStencils,
  srcA: Float32Array,
  dstA: Float32Array,
  srcB: Float32Array,
  dstB: Float32Array,
  windEast: Float32Array,
  windNorth: Float32Array,
  radPerMps: number,
): void {
  const { axis, axisInverse } = st;
  const N = st.cellCount;
  for (let c = 0; c < N; c++) {
    const ue = (windEast[c] as number) * radPerMps;
    const un = (windNorth[c] as number) * radPerMps;
    const o = 4 * c;
    let a = (axisInverse[o] as number) * ue + (axisInverse[o + 1] as number) * un;
    let b = (axisInverse[o + 2] as number) * ue + (axisInverse[o + 3] as number) * un;
    const s = Math.abs(a) + Math.abs(b);
    if (s > 1) {
      a /= s;
      b /= s;
    }
    const ca = axis[o + (a > 0 ? 2 : 0)] as number;
    const cb = axis[o + (b > 0 ? 3 : 1)] as number;
    const wa = Math.abs(a);
    const wb = Math.abs(b);
    const fa = srcA[c] as number;
    dstA[c] = fa + wa * ((srcA[ca] as number) - fa) + wb * ((srcA[cb] as number) - fa);
    const fb = srcB[c] as number;
    dstB[c] = fb + wa * ((srcB[ca] as number) - fb) + wb * ((srcB[cb] as number) - fb);
  }
}
