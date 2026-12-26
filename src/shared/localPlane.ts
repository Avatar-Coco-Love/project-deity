/**
 * A flat map of the ground around a point: metres east and north of it. Gnomonic, so straight lines
 * on it are straight on the ground, and distances agree to 1% within 1 km. Pure.
 */

import { localEastNorth } from './cubeSphere';
import type { Vec3 } from './math';
import { PLANET_RADIUS_M } from './scale';

export interface LocalPlane {
  /** The unit direction so many metres from the middle. */
  at(east: number, north: number): Vec3;
  /** Where a unit direction of this side of the planet is: writes east and north (metres). */
  locate(p: Vec3, out: Float64Array | number[]): void;
}

export function localPlane(p: Vec3): LocalPlane {
  const f = [0, 0, 0, 0, 0, 0];
  localEastNorth(p.x, p.y, p.z, f);
  const [ex, ey, ez, nx, ny, nz] = f as [number, number, number, number, number, number];
  return {
    at(east, north) {
      const e = east / PLANET_RADIUS_M;
      const n = north / PLANET_RADIUS_M;
      const x = p.x + ex * e + nx * n;
      const y = p.y + ey * e + ny * n;
      const z = p.z + ez * e + nz * n;
      const l = Math.hypot(x, y, z);
      return { x: x / l, y: y / l, z: z / l };
    },
    locate(q, out) {
      const up = q.x * p.x + q.y * p.y + q.z * p.z;
      const s = PLANET_RADIUS_M / up;
      out[0] = (q.x * ex + q.y * ey + q.z * ez) * s;
      out[1] = (q.x * nx + q.y * ny + q.z * nz) * s;
    },
  };
}
