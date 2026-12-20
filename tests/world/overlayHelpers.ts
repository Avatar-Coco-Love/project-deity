import type { ColorFn } from '../../src/world/faceMesh';

/** Calls a ColorFn once and returns the color written. */
export function faceMeshTestColor(
  fn: ColorFn | null,
  x: number,
  y: number,
  z: number,
): Float32Array {
  const out = new Float32Array(3);
  const len = Math.hypot(x, y, z);
  fn?.(x / len, y / len, z / len, out, 0);
  return out;
}
