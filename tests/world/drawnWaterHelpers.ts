// Drawn lake / river water checks on real chunk meshes (M3-20; shared with the M3-11 shoreline
// tests). They evaluate `drawnLocalWaterAt` (src/world/faceMesh.ts), the TypeScript mirror of the
// terrain shader's lake test, at points inside each grid triangle.
import { chunkIndexCount, drawnLocalWaterAt, type ChunkMeshData } from '../../src/world/faceMesh';

/** A barycentric point (weights of the triangle's vertices a, b, c; sum 1). */
export type Barycentric = readonly [number, number, number];

/**
 * Points strictly inside a triangle: the lattice `(i, j, k) / n` with i, j, k >= 1 (n = 6: 10
 * points, the centroid among them), plus the three edge midpoints, where a coarse triangle sags
 * the most below a sphere through its vertices after the centroid.
 */
export function interiorBarycentrics(n = 6): Barycentric[] {
  const out: Barycentric[] = [];
  for (let i = 1; i < n; i++) {
    for (let j = 1; i + j < n; j++) out.push([i / n, j / n, (n - i - j) / n]);
  }
  out.push([0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]);
  return out;
}

/** Calls `fn(a, b, c)` for every grid triangle of `mesh` (skirt triangles excluded). */
export function forEachGridTriangle(
  mesh: ChunkMeshData,
  fn: (a: number, b: number, c: number) => void,
): void {
  const n = chunkIndexCount(mesh.resolution);
  const idx = mesh.indices;
  for (let k = 0; k < n; k += 3) fn(idx[k] as number, idx[k + 1] as number, idx[k + 2] as number);
}

/** Radius of `mesh`'s vertex `v` (world units). */
export function vertexRadius(mesh: ChunkMeshData, v: number): number {
  const p = mesh.positions;
  return Math.hypot(p[3 * v] as number, p[3 * v + 1] as number, p[3 * v + 2] as number);
}

/** Whether vertex `v` lies above its drawn water level (dry, or its level is below the sea). */
export function isDryVertex(mesh: ChunkMeshData, v: number, radius = 1): boolean {
  return !drawnLocalWaterAt(mesh, v, v, v, 1, 0, 0, radius);
}

/**
 * The lake test before M3-20: the fragment is under local water when its radius on the flat
 * triangle is below the sphere `radius + interpolated level`. Kept here to show what the new test
 * catches (coarse triangles sag below that sphere and flooded dry land).
 */
export function sphereLakeTestAt(
  mesh: ChunkMeshData,
  a: number,
  b: number,
  c: number,
  w: Barycentric,
  radius = 1,
): boolean {
  const water = mesh.water as Float32Array;
  const p = mesh.positions;
  const at = (k: number): number =>
    w[0] * (p[3 * a + k] as number) +
    w[1] * (p[3 * b + k] as number) +
    w[2] * (p[3 * c + k] as number);
  const level =
    w[0] * (water[2 * a] as number) +
    w[1] * (water[2 * b] as number) +
    w[2] * (water[2 * c] as number);
  return level > 0 && Math.hypot(at(0), at(1), at(2)) < radius + level;
}

/** Counts of a dry-land scan ({@link scanDryTriangles}). */
export interface DryScan {
  /** Grid triangles whose three vertices are dry. */
  readonly dryTriangles: number;
  /** Interior points of those triangles that the shader's test draws as lake / river water. */
  readonly drawnWet: number;
  /** Interior points of those triangles that the pre-M3-20 sphere test drew as water. */
  readonly sphereWet: number;
  /** Interior points checked. */
  readonly points: number;
}

/** Scans every all-dry grid triangle of `meshes` at {@link interiorBarycentrics}. */
export function scanDryTriangles(meshes: readonly ChunkMeshData[], radius = 1): DryScan {
  const bary = interiorBarycentrics();
  let dryTriangles = 0;
  let drawnWet = 0;
  let sphereWet = 0;
  let points = 0;
  for (const m of meshes) {
    forEachGridTriangle(m, (a, b, c) => {
      if (!isDryVertex(m, a, radius) || !isDryVertex(m, b, radius) || !isDryVertex(m, c, radius)) {
        return;
      }
      dryTriangles++;
      for (const w of bary) {
        points++;
        if (drawnLocalWaterAt(m, a, b, c, w[0], w[1], w[2], radius)) drawnWet++;
        if (sphereLakeTestAt(m, a, b, c, w, radius)) sphereWet++;
      }
    });
  }
  return { dryTriangles, drawnWet, sphereWet, points };
}
