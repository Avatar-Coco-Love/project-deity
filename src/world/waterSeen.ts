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

/**
 * The place in the real water that `drawn` (`drawnWaterKind`) stands for at the unit direction `p`,
 * or null where the point can be taken as it is: drawn dry, wet for the game too, or no water near.
 * Up to ~1 ms: for a tap or a hold, not for loops.
 */
export function waterMeantAt(
  terrain: Pick<PlanetTerrain, 'waterKindAt' | 'nearestRiver'>,
  drawn: WaterKind,
  p: Vec3,
): Vec3 | null {
  const wet = (q: Vec3): boolean => terrain.waterKindAt(q.x, q.y, q.z) !== 'none';
  if (drawn === 'none' || wet(p)) return null;
  if (drawn === 'river') {
    const river = terrain.nearestRiver(p.x, p.y, p.z, SEEN_MAX_M);
    if (river && wet(river)) return river;
  }
  // The nearest shore, by rings around the point.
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
      if (wet(q)) return q;
    }
  }
  return null;
}
