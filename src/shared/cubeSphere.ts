/**
 * Cube-sphere and lat/lon mapping utilities for the unit planet.
 *
 * Conventions (mirrored in docs/ARCHITECTURE.md, "Shared module"):
 * - Right-handed coordinates, **Y-up**. The planet is the unit sphere centered at the origin.
 * - Six cube faces, identified by {@link Face}: PX=0, NX=1, PY=2, NY=3, PZ=4, NZ=5.
 * - Face-local coordinates (u, v) are in [-1, 1]. Each face has a fixed basis with
 *   `uAxis x vAxis = normal` (outward normal, counter-clockwise winding seen from outside):
 *
 *   | face | normal | uAxis | vAxis |
 *   |------|--------|-------|-------|
 *   | PX   | +X     | -Z    | +Y    |
 *   | NX   | -X     | +Z    | +Y    |
 *   | PY   | +Y     | +X    | -Z    |
 *   | NY   | -Y     | +X    | +Z    |
 *   | PZ   | +Z     | +X    | +Y    |
 *   | NZ   | -Z     | -X    | +Y    |
 *
 *   Cube point: `normal + u * uAxis + v * vAxis`.
 * - Cube -> sphere uses the spherified-cube mapping (much more uniform cell areas than
 *   normalizing): x' = x * sqrt(1 - y^2/2 - z^2/2 + y^2 z^2 / 3), and cyclically for y', z'.
 * - The inverse ({@link sphereToFaceUv}) is closed-form (no iteration). Face is chosen by the
 *   dominant axis of the point; exact ties (cube edges/corners) resolve in the order X, Y, Z.
 * - Lat/lon: latitude in [-pi/2, pi/2] measured from the equator, +Y is the north pole
 *   (lat = +pi/2). Longitude in (-pi, pi], lon = 0 along +Z, increasing toward +X (eastward,
 *   i.e. counter-clockwise seen from above the north pole). At the poles lon is reported as 0.
 */

import { dot, type Vec3 } from './math';

/** Cube face ids. A `const` object rather than an enum (isolatedModules). */
export const Face = {
  PX: 0,
  NX: 1,
  PY: 2,
  NY: 3,
  PZ: 4,
  NZ: 5,
} as const;

/** A cube face id, 0..5. */
export type Face = (typeof Face)[keyof typeof Face];

/** All faces in id order. */
export const FACES: readonly Face[] = [Face.PX, Face.NX, Face.PY, Face.NY, Face.PZ, Face.NZ];

/** Orthonormal basis of a cube face. `uAxis x vAxis = normal`. */
export interface FaceBasis {
  readonly normal: Vec3;
  readonly uAxis: Vec3;
  readonly vAxis: Vec3;
}

const X: Vec3 = { x: 1, y: 0, z: 0 };
const Y: Vec3 = { x: 0, y: 1, z: 0 };
const Z: Vec3 = { x: 0, y: 0, z: 1 };
const NEG_X: Vec3 = { x: -1, y: 0, z: 0 };
const NEG_Y: Vec3 = { x: 0, y: -1, z: 0 };
const NEG_Z: Vec3 = { x: 0, y: 0, z: -1 };

/** Face bases indexed by {@link Face} id. See the table in the file header. */
export const FACE_BASES: readonly FaceBasis[] = [
  { normal: X, uAxis: NEG_Z, vAxis: Y }, // PX
  { normal: NEG_X, uAxis: Z, vAxis: Y }, // NX
  { normal: Y, uAxis: X, vAxis: NEG_Z }, // PY
  { normal: NEG_Y, uAxis: X, vAxis: Z }, // NY
  { normal: Z, uAxis: X, vAxis: Y }, // PZ
  { normal: NEG_Z, uAxis: NEG_X, vAxis: Y }, // NZ
];

/** Basis of `face`. */
export function faceBasis(face: Face): FaceBasis {
  return FACE_BASES[face] as FaceBasis;
}

/** Point on the surface of the cube [-1, 1]^3 for face-local (u, v). */
export function faceUvToCube(face: Face, u: number, v: number): Vec3 {
  const { normal: n, uAxis: a, vAxis: b } = faceBasis(face);
  return {
    x: n.x + u * a.x + v * b.x,
    y: n.y + u * a.y + v * b.y,
    z: n.z + u * a.z + v * b.z,
  };
}

/**
 * Spherified-cube mapping of a point on the cube surface to the unit sphere.
 * Gives far more uniform cell areas than plain normalization.
 */
export function cubeToSphere(p: Vec3): Vec3 {
  const x2 = p.x * p.x;
  const y2 = p.y * p.y;
  const z2 = p.z * p.z;
  return {
    x: p.x * Math.sqrt(Math.max(0, 1 - y2 / 2 - z2 / 2 + (y2 * z2) / 3)),
    y: p.y * Math.sqrt(Math.max(0, 1 - z2 / 2 - x2 / 2 + (z2 * x2) / 3)),
    z: p.z * Math.sqrt(Math.max(0, 1 - x2 / 2 - y2 / 2 + (x2 * y2) / 3)),
  };
}

/** Point on the unit sphere for face-local (u, v), via the spherified-cube mapping. */
export function faceUvToSphere(face: Face, u: number, v: number): Vec3 {
  return cubeToSphere(faceUvToCube(face, u, v));
}

/** Face whose normal is the dominant axis of `p`. Ties resolve in the order X, Y, Z. */
export function faceOf(p: Vec3): Face {
  const ax = Math.abs(p.x);
  const ay = Math.abs(p.y);
  const az = Math.abs(p.z);
  if (ax >= ay && ax >= az) return p.x >= 0 ? Face.PX : Face.NX;
  if (ay >= az) return p.y >= 0 ? Face.PY : Face.NY;
  return p.z >= 0 ? Face.PZ : Face.NZ;
}

/** Face-local coordinates of a point on the sphere. */
export interface FaceUv {
  readonly face: Face;
  readonly u: number;
  readonly v: number;
}

/**
 * Inverse of {@link faceUvToSphere}. `p` should be (close to) unit length; it is used as given.
 *
 * Closed form: on a face the mapping is s_u = u*sqrt(1/2 - v^2/6), s_v = v*sqrt(1/2 - u^2/6).
 * Squaring and eliminating gives, with d = 2(s_u^2 - s_v^2) and D = (3 + d)^2 - 24 s_u^2,
 * u^2 = 12 s_u^2 / ((3 + d) + sqrt(D)) and v^2 = 12 s_v^2 / ((3 - d) + sqrt(D))
 * (the cancellation-free form of the smaller quadratic root).
 */
export function sphereToFaceUv(p: Vec3): FaceUv {
  const face = faceOf(p);
  const { uAxis, vAxis } = faceBasis(face);
  const su = dot(p, uAxis);
  const sv = dot(p, vAxis);
  const su2 = su * su;
  const sv2 = sv * sv;
  const d = 2 * (su2 - sv2);
  const root = Math.sqrt(Math.max(0, (3 + d) * (3 + d) - 24 * su2));
  const u2 = (12 * su2) / (3 + d + root);
  const v2 = (12 * sv2) / (3 - d + root);
  const u = Math.min(1, Math.sqrt(u2));
  const v = Math.min(1, Math.sqrt(v2));
  return { face, u: su < 0 ? -u : u, v: sv < 0 ? -v : v };
}

/** Unit vector for latitude/longitude in radians (conventions in the file header). */
export function latLonToVec3(latRad: number, lonRad: number): Vec3 {
  const c = Math.cos(latRad);
  return { x: c * Math.sin(lonRad), y: Math.sin(latRad), z: c * Math.cos(lonRad) };
}

/** Latitude/longitude in radians of a (non-zero) direction. Never NaN; lon = 0 at the poles. */
export function vec3ToLatLon(p: Vec3): { lat: number; lon: number } {
  const lat = Math.atan2(p.y, Math.hypot(p.x, p.z));
  const lon = p.x === 0 && p.z === 0 ? 0 : Math.atan2(p.x, p.z);
  return { lat, lon };
}
