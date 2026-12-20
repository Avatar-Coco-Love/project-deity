/** Small geometric helpers for the climate model. */

/**
 * Great-circle angle (radians) between two unit vectors from their difference (dx, dy, dz):
 * `2 asin(chord / 2)`, evaluated as `chord * (1 + chord^2 / 24 + 3 chord^4 / 640)` (series; relative
 * error < 1e-7 for chord < 0.2, i.e. neighbouring cells at n >= 16). Avoids `acos` in hot loops.
 */
export function chordToAngle(dx: number, dy: number, dz: number): number {
  const c2 = dx * dx + dy * dy + dz * dz;
  const c = Math.sqrt(c2);
  return c * (1 + c2 / 24 + (3 * c2 * c2) / 640);
}
