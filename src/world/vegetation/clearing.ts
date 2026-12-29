/**
 * Places kept free of plants (M4-02, M5-03): the feet of the effigies and the settlements. The layer
 * that draws the plants and the sim, which must know whether a tree is there to be lifted (M5-59),
 * ask the same function. Pure.
 */

import type { Vec3 } from '../../shared/math';
import { hashToUnit } from '../../shared/rng';
import { PLANET_RADIUS_M } from '../../shared/scale';

/** Plants stay this far (metres) from the middle of an effigy and of a settlement. */
export const EFFIGY_CLEARING_M = 22;
export const VILLAGE_CLEARING_M = 35;
/** Around a settlement they stand ever denser out to here. */
export const VILLAGE_THIN_M = 75;

/** A round place without plants. */
export interface Clearing {
  /** Unit direction. */
  readonly at: Vec3;
  readonly radiusM: number;
  /** From `radiusM` out to here plants grow ever more densely, up to all of them. */
  readonly thinM?: number;
}

export const effigyClearing = (at: Vec3): Clearing => ({ at, radiusM: EFFIGY_CLEARING_M });
export const villageClearing = (at: Vec3): Clearing => ({
  ...{ at, radiusM: VILLAGE_CLEARING_M, thinM: VILLAGE_THIN_M },
});

/**
 * Whether the clearing keeps the plant out that would stand at the unit direction (x, y, z): at its
 * edge by chance, the same ones whenever they are asked for. The chance is drawn from the bytes of the
 * plant (`PlantInstances.attributes`), as its place changes with the height of the ground.
 */
export function isCleared(
  { at, radiusM, thinM = radiusM }: Clearing,
  x: number,
  y: number,
  z: number,
  size: number,
  tint: number,
  turn: number,
): boolean {
  const d = Math.hypot(x - at.x, y - at.y, z - at.z) * PLANET_RADIUS_M;
  if (d >= thinM) return false;
  return d < radiusM || hashToUnit(size, tint, turn) > (d - radiusM) / (thinM - radiusM);
}
