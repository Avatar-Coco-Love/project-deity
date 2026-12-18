/**
 * Small shared types used across sim, world, render and UI.
 */

import type { Vec3 } from './math';

/**
 * A point on the planet surface as a unit-length direction from the planet center
 * (Y-up conventions, see docs/ARCHITECTURE.md). Independent of terrain height and planet radius;
 * convert with `latLonToVec3` / `vec3ToLatLon` from `cubeSphere.ts` when lat/lon is needed.
 */
export type SurfacePoint = Vec3;

/** Simulation tick number (0-based, increases by 1 per fixed sim step). */
export type Tick = number;

/** Identifier of a sim entity. A branded number: serializes as a plain JSON number. */
export type EntityId = number & { readonly __brand: 'EntityId' };

/** Brands a non-negative integer as an {@link EntityId}. Throws otherwise. */
export function entityId(n: number): EntityId {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`Invalid EntityId: ${n}`);
  return n as EntityId;
}

/** Exhaustiveness check for discriminated-union switches. Throws if ever reached at runtime. */
export function assertNever(x: never): never {
  throw new Error(`Unexpected value: ${JSON.stringify(x)}`);
}
