/**
 * Where a person is (M5-04): a function of the tick, so nothing is moved per tick, and the renderer
 * may ask for any moment between two ticks. See docs/ARCHITECTURE.md, "Movement".
 */

import { SIM_TICKS_PER_SECOND } from '../../shared/constants';
import type { Vec3 } from '../../shared/math';
import { PLANET_RADIUS_M } from '../../shared/scale';
import type { SurfacePoint, Tick } from '../../shared/types';

/**
 * A way across the ground. Before `startTick` they stand at the first point, after the arrival at
 * the last one: a path of one point is somebody standing.
 */
export interface Walk {
  /** Unit directions, at least one; straight in between. */
  readonly path: readonly SurfacePoint[];
  readonly startTick: Tick;
  /** Metres per second at 1x (`SIM_TICKS_PER_SECOND` ticks). */
  readonly speed: number;
  /**
   * Missing for a walk over open ground. `climb`: over steep ground too, out of where they were cut
   * off. `escape`: first straight out of water, whatever is there, then like a climb.
   */
  readonly by?: 'climb' | 'escape';
}

/** What {@link walkPose} writes: a place, the way it leads, and how far along it is. */
export interface WalkPose {
  x: number;
  y: number;
  z: number;
  /** Unit vector along the ground; all 0 for somebody who has not walked. */
  hx: number;
  hy: number;
  hz: number;
  /** Metres since the start. */
  walked: number;
  moving: boolean;
}

export function createWalkPose(): WalkPose {
  return { x: 0, y: 0, z: 1, hx: 0, hy: 0, hz: 0, walked: 0, moving: false };
}

/** Metres between two unit directions near each other. */
export function metresBetween(a: Vec3, b: Vec3): number {
  const x = a.x - b.x;
  const y = a.y - b.y;
  const z = a.z - b.z;
  return Math.sqrt(x * x + y * y + z * z) * PLANET_RADIUS_M;
}

export function walkLengthM({ path }: Walk): number {
  let sum = 0;
  for (let i = 1; i < path.length; i++) {
    sum += metresBetween(path[i - 1] as SurfacePoint, path[i] as SurfacePoint);
  }
  return sum;
}

/** The first tick at which they stand at the end of the way. */
export function arrivalTick(walk: Walk): Tick {
  return walk.startTick + Math.ceil((walkLengthM(walk) / walk.speed) * SIM_TICKS_PER_SECOND);
}

/** Where the walker is at `tick`, which may be a fraction. No allocation. */
export function walkPose(walk: Walk, tick: number, out: WalkPose): WalkPose {
  const { path, startTick, speed } = walk;
  let left = (Math.max(0, tick - startTick) / SIM_TICKS_PER_SECOND) * speed;
  out.walked = 0;
  let a = path[0] as SurfacePoint;
  let b = a;
  let share = 1;
  out.moving = false;
  for (let i = 1; i < path.length; i++) {
    a = b;
    b = path[i] as SurfacePoint;
    const length = metresBetween(a, b);
    if (left < length) {
      out.walked += left;
      share = left / length;
      out.moving = left > 0;
      break;
    }
    out.walked += length;
    left -= length;
  }
  const x = a.x + (b.x - a.x) * share;
  const y = a.y + (b.y - a.y) * share;
  const z = a.z + (b.z - a.z) * share;
  const l = Math.sqrt(x * x + y * y + z * z);
  out.x = x / l;
  out.y = y / l;
  out.z = z / l;
  // The way ahead, level at the place itself.
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const up = dx * out.x + dy * out.y + dz * out.z;
  const hx = dx - up * out.x;
  const hy = dy - up * out.y;
  const hz = dz - up * out.z;
  const h = Math.sqrt(hx * hx + hy * hy + hz * hz);
  out.hx = h > 0 ? hx / h : 0;
  out.hy = h > 0 ? hy / h : 0;
  out.hz = h > 0 ? hz / h : 0;
  return out;
}

/** Somebody standing at a place. */
export function standing(at: SurfacePoint, tick: Tick): Walk {
  return Object.freeze({ path: Object.freeze([at]), startTick: tick, speed: 1 });
}
