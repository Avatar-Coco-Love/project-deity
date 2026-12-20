/**
 * Analytic ray vs. terrain surface (M2-04 inspector picking). The surface is `r = radius +
 * heightFn(dir)` with `0 <= heightFn <= maxHeight` (the sea surface is at `radius`: pass the
 * terrain height clamped at 0 so picks over the ocean land on the water, M1-09), so a hit lies
 * between the sea sphere and the outer shell: the ray is clipped to that shell, marched in fixed
 * steps until it is below the surface, then refined by bisection. Independent of which chunks are
 * loaded or their LOD. Pure, allocation-light, no three.js. See docs/ARCHITECTURE.md, "World
 * inspector and overlays".
 */

import type { HeightFn } from './faceMesh';

/** Options for {@link raycastSurface}. */
export interface SurfaceRaycastOptions {
  readonly radius: number;
  /** Highest terrain above `radius` (world units). */
  readonly maxHeight: number;
  /** Radial offset above `radius` for a unit direction; must stay in [0, maxHeight]. */
  readonly heightFn: HeightFn;
  /** March steps across the shell. Default {@link RAYCAST_STEPS}. */
  readonly steps?: number;
  /** Bisection iterations. Default {@link RAYCAST_REFINE}. */
  readonly refine?: number;
}

/** Default march steps (a grazing ray crosses ~0.57 R of shell: ~0.004 R per step). */
export const RAYCAST_STEPS = 128;
/** Default bisection iterations (step / 2^20: far below a metre). */
export const RAYCAST_REFINE = 20;

/** A ray hit on the terrain surface. */
export interface SurfaceHit {
  /** Ray parameter (distance along the unit direction). */
  readonly t: number;
  /** Hit point (world units). */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Unit direction from the planet center (what terrain and planet fields are sampled at). */
  readonly dirX: number;
  readonly dirY: number;
  readonly dirZ: number;
}

/** Ray parameters `[t0, t1]` where the ray enters and leaves the sphere of radius `r` (t0 may be < 0 from inside), or null if it misses or the sphere is behind. */
function sphereSpan(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  r: number,
): [number, number] | null {
  // |o + t d|^2 = r^2 with |d| = 1: t^2 + 2 b t + c = 0.
  const b = ox * dx + oy * dy + oz * dz;
  const c = ox * ox + oy * oy + oz * oz - r * r;
  const disc = b * b - c;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  const t0 = -b - s;
  const t1 = -b + s;
  if (t1 < 0) return null;
  return [t0, t1];
}

/**
 * First intersection of the ray `o + t d` (t >= 0; `d` is normalized here) with the terrain
 * surface, or null. Cost: at most `steps + refine` height evaluations.
 */
export function raycastSurface(
  ox: number,
  oy: number,
  oz: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  options: SurfaceRaycastOptions,
): SurfaceHit | null {
  const len = Math.hypot(dirX, dirY, dirZ);
  if (!(len > 0)) return null;
  const dx = dirX / len;
  const dy = dirY / len;
  const dz = dirZ / len;
  const { radius, maxHeight, heightFn } = options;
  const steps = Math.max(1, options.steps ?? RAYCAST_STEPS);
  const refine = options.refine ?? RAYCAST_REFINE;

  const outer = sphereSpan(ox, oy, oz, dx, dy, dz, radius + maxHeight);
  if (!outer) return null;
  const tStart = Math.max(0, outer[0]);
  // The sea sphere is always solid: the surface is at or above it.
  const sea = sphereSpan(ox, oy, oz, dx, dy, dz, radius);
  const hitsSea = sea !== null && sea[0] >= 0;
  const tEnd = hitsSea ? sea[0] : outer[1];
  if (tEnd < tStart) return null;

  /** Signed height of the ray point above the surface (> 0 above). */
  const above = (t: number): number => {
    const px = ox + t * dx;
    const py = oy + t * dy;
    const pz = oz + t * dz;
    const r = Math.hypot(px, py, pz);
    return r - radius - heightFn(px / r, py / r, pz / r);
  };

  let lo = tStart;
  let hi = -1;
  if (above(tStart) <= 0) {
    hi = tStart;
  } else {
    const dt = (tEnd - tStart) / steps;
    for (let i = 1; i <= steps; i++) {
      const last = i === steps;
      const t = last ? tEnd : tStart + i * dt;
      // The sea surface is solid even if rounding puts the ray a hair above it.
      if ((last && hitsSea) || above(t) <= 0) {
        hi = t;
        break;
      }
      lo = t;
    }
  }
  if (hi < 0) return null;
  for (let i = 0; i < refine && hi > lo; i++) {
    const mid = 0.5 * (lo + hi);
    if (above(mid) <= 0) hi = mid;
    else lo = mid;
  }
  const t = hi;
  const x = ox + t * dx;
  const y = oy + t * dy;
  const z = oz + t * dz;
  const r = Math.hypot(x, y, z);
  return { t, x, y, z, dirX: x / r, dirY: y / r, dirZ: z / r };
}
