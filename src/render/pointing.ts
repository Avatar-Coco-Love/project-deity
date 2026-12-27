/**
 * What the player means who taps or holds on the world (M3-30). From afar rivers are painted wider
 * than they are: pointing at one means its real water, never the dry ground under the paint, and
 * never a place under the fog. No three.js. See docs/ARCHITECTURE.md, "World inspector and overlays".
 */

import { PLANET_RADIUS_M } from '../shared/scale';
import type { Vec3 } from '../shared/math';
import {
  type SurfaceHit,
  type SurfaceRaycastOptions,
  raycastSurface,
} from '../world/surfaceRaycast';
import type { PlanetTerrain } from '../world/planetTerrain';
import type { WaterKind } from '../world/waterFlow';
import { waterPointedAt } from '../world/waterSeen';

/**
 * Whether a tap near the sign of a settlement and perhaps a group of animals means the settlement
 * (M5-03). The arguments are CSS px from the finger to each, null for none. On the sign (`signPx`,
 * its radius) it always does, within a finger (`fingerPx`) if no animal is nearer.
 */
export function meansSettlement(
  toSign: number | null,
  toHerd: number | null,
  signPx: number,
  fingerPx: number,
): boolean {
  if (toSign === null || toSign > fingerPx) return false;
  return toSign <= signPx || toHerd === null || toSign <= toHerd;
}

/**
 * Whether a tap near a person means them (M5-35): always before the ground, but not on the sign of
 * their settlement (`signPx`, its radius), which would else be out of reach behind the people around
 * it, nor if an animal is nearer. `onTalk`: the finger is on the sign over them (M5-47), which lies on
 * top of all of that. The other arguments are CSS px from the finger, null for none.
 */
export function meansPerson(
  toPerson: number | null,
  toSign: number | null,
  toHerd: number | null,
  signPx: number,
  onTalk = false,
): boolean {
  if (toPerson !== null && onTalk) return true;
  if (toPerson === null || (toSign !== null && toSign <= signPx)) return false;
  return toHerd === null || toPerson <= toHerd;
}

/**
 * Whether the drawn ground leaves what stands `from` (metres) the camera in sight, not behind a
 * hill. `camera` is in world units.
 */
export function isClearOfGround(from: Vec3, camera: Vec3, ground: SurfaceRaycastOptions): boolean {
  const metres = Math.hypot(from.x, from.y, from.z);
  const hit = raycastSurface(camera.x, camera.y, camera.z, from.x, from.y, from.z, ground);
  // The drawn ground is coarser than the true one, the more so the farther away.
  const slack = 3 + 0.03 * metres;
  return !hit || (hit.t / ground.radius) * PLANET_RADIUS_M > metres - slack;
}

export interface PointingOptions {
  /** The terrain as shown, or null while no water is drawn (no planet yet, an overlay). */
  readonly terrain: () => Pick<PlanetTerrain, 'waterKindAt' | 'nearestRiver'> | null;
  /** The water drawn at a unit direction, at the lod on screen. */
  readonly drawnAt: (x: number, y: number, z: number) => WaterKind;
  readonly isRevealed: (x: number, y: number, z: number) => boolean;
  /** Puts a hit on the surface at its direction. */
  readonly snap: (hit: SurfaceHit) => SurfaceHit;
}

/** A hold: where, and the drawn water nothing can be built on there. */
export interface HoldPlace {
  readonly hit: SurfaceHit | null;
  /**
   * Set where the hold is on drawn water whose real place is hidden by the fog: the ground at `hit`
   * is dry, but nothing may be placed on it. It tells no more than the picture does.
   */
  readonly onWater: Exclude<WaterKind, 'none'> | null;
}

export interface Pointing {
  /** The place a tap asks about: the real water, or the point itself if that is hidden. */
  tap(hit: SurfaceHit | null): SurfaceHit | null;
  hold(hit: SurfaceHit | null): HoldPlace;
}

export function createPointing(o: PointingOptions): Pointing {
  const hold = (hit: SurfaceHit | null): HoldPlace => {
    const terrain = o.terrain();
    if (!hit || !terrain) return { hit, onWater: null };
    const { dirX: x, dirY: y, dirZ: z } = hit;
    const water = waterPointedAt(terrain, o.drawnAt(x, y, z), { x, y, z }, o.isRevealed);
    if (!water) return { hit, onWater: null };
    const { place, drawn } = water;
    if (!place) return { hit, onWater: drawn };
    const moved = o.snap({ ...hit, dirX: place.x, dirY: place.y, dirZ: place.z });
    return { hit: moved, onWater: null };
  };
  return { hold, tap: (hit) => hold(hit).hit };
}
