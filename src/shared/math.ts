/**
 * Small scalar and 3D vector helpers. Pure TypeScript, allocation-light, no three.js.
 * Perf-critical inner loops (mesh building, noise) should use typed arrays instead of Vec3 objects.
 */

/** Default tolerance for float comparisons and degenerate-length checks. */
export const EPSILON = 1e-9;

/** Restricts `x` to [min, max]. */
export function clamp(x: number, min: number, max: number): number {
  return x < min ? min : x > max ? max : x;
}

/** Linear interpolation: `a` at t=0, `b` at t=1 (t is not clamped). */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Inverse of {@link lerp}: the t for which lerp(a, b, t) = v. Returns 0 when a === b. */
export function inverseLerp(a: number, b: number, v: number): number {
  return a === b ? 0 : (v - a) / (b - a);
}

/** Hermite smoothstep (GLSL semantics): 0 at/below edge0, 1 at/above edge1. */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp(inverseLerp(edge0, edge1, x), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Degrees to radians. */
export function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/** Radians to degrees. */
export function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/** Plain immutable 3D vector. Coordinate conventions: see docs/ARCHITECTURE.md (Y-up). */
export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Constructs a Vec3. */
export function vec3(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

/** a + b */
export function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

/** a - b */
export function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

/** v * s */
export function scale(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

/** Dot product. */
export function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/** Cross product a x b (right-handed). */
export function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

/** Euclidean length. */
export function length(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

/** Unit vector in the direction of `v`; returns the zero vector if |v| < EPSILON. */
export function normalize(v: Vec3): Vec3 {
  const len = length(v);
  return len < EPSILON ? { x: 0, y: 0, z: 0 } : scale(v, 1 / len);
}

/** Euclidean distance between two points. */
export function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** `p` at unit length, or null if it is no direction (it may come from untyped JSON). */
export function unitOrNull(p: Vec3 | null | undefined): Vec3 | null {
  const l = p ? Math.hypot(p.x, p.y, p.z) : 0;
  return p && l > 0 && Number.isFinite(l) ? { x: p.x / l, y: p.y / l, z: p.z / l } : null;
}
