/**
 * The water a player means who points at drawn water (M3-30). From afar rivers are painted wider
 * than they are, and shores are as coarse as the mesh, so the point itself may be dry ground. Pure.
 * See docs/ARCHITECTURE.md, "World queries".
 */

import type { Vec3 } from '../shared/math';
import { PLANET_RADIUS_M } from '../shared/scale';
import type { PlanetTerrain } from './planetTerrain';
import type { WaterKind } from './waterFlow';

/** Farthest that drawn water can be from the real one (metres): half a ribbon at lod 1. */
const SEEN_MAX_M = 160;
const FIRST_RING_M = 4;
const RING_GROWTH = 1.3;
const RING_POINTS = 16;

/** A point at drawn water, and the water a player means there. */
export interface WaterPointedAt {
  /** The nearest place in the real water that the player can see; null if all of it is hidden. */
  readonly place: Vec3 | null;
  /** What is drawn at the point. */
  readonly drawn: Exclude<WaterKind, 'none'>;
}

/**
 * The real water that `drawn` (`drawnWaterKind`) stands for at the unit direction `p`, or null where
 * the point can be taken as it is: hidden by the fog, drawn dry, or wet for the game too. Up to ~1 ms:
 * for a tap or a hold, not for loops.
 */
export function waterPointedAt(
  terrain: Pick<PlanetTerrain, 'waterKindAt' | 'nearestRiver'>,
  drawn: WaterKind,
  p: Vec3,
  isRevealed: (x: number, y: number, z: number) => boolean,
): WaterPointedAt | null {
  if (drawn === 'none' || !isRevealed(p.x, p.y, p.z)) return null;
  if (terrain.waterKindAt(p.x, p.y, p.z) !== 'none') return null;
  const fits = (q: Vec3): boolean =>
    isRevealed(q.x, q.y, q.z) && terrain.waterKindAt(q.x, q.y, q.z) !== 'none';
  const river = drawn === 'river' ? terrain.nearestRiver(p.x, p.y, p.z, SEEN_MAX_M, fits) : null;
  return { place: river ?? nearestShore(p, fits), drawn };
}

/** The nearest place that `fits`, by rings around the point. */
function nearestShore(p: Vec3, fits: (q: Vec3) => boolean): Vec3 | null {
  const l = Math.hypot(p.x, p.z) || 1;
  const e = { x: p.z / l, z: -p.x / l };
  const n = { x: p.y * e.z, y: p.z * e.x - p.x * e.z, z: -p.y * e.x };
  for (let r = FIRST_RING_M; r <= SEEN_MAX_M; r *= RING_GROWTH) {
    for (let k = 0; k < RING_POINTS; k++) {
      const a = (r / PLANET_RADIUS_M) * Math.cos((2 * Math.PI * k) / RING_POINTS);
      const b = (r / PLANET_RADIUS_M) * Math.sin((2 * Math.PI * k) / RING_POINTS);
      const x = p.x + a * e.x + b * n.x;
      const y = p.y + b * n.y;
      const z = p.z + a * e.z + b * n.z;
      const s = Math.hypot(x, y, z);
      const q = { x: x / s, y: y / s, z: z / s };
      if (fits(q)) return q;
    }
  }
  return null;
}
