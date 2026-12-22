import { describe, expect, it } from 'vitest';
import { chunkUvBounds, type ChunkId } from '../../src/shared/chunk';
import { sphereToFaceUv } from '../../src/shared/cubeSphere';
import { createRng } from '../../src/shared/rng';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import {
  FIRST_SEASON,
  createSurfaceSample,
  sampleChunkSurface,
} from '../../src/world/chunkSurface';
import {
  TEMPERATURE_SCALE,
  buildChunkMesh,
  drawnLocalWaterAt,
  type ChunkMeshData,
} from '../../src/world/faceMesh';
import { forEachGridTriangle, interiorBarycentrics } from './drawnWaterHelpers';

const id: ChunkId = { face: 2, lod: 6, x: 17, y: 40 };

/** Rough ground with water levels at random vertices: every case the shader has to tell apart. */
function roughMesh(): ChunkMeshData {
  const rng = createRng('chunk-surface');
  const mesh = buildChunkMesh(id, { resolution: 9 });
  const n = 81;
  const water = new Float32Array(2 * n);
  const temperatures = new Int16Array(4 * n);
  for (let v = 0; v < n; v++) {
    const k = 1 + (rng.next() - 0.5) * 2e-3;
    for (let c = 0; c < 3; c++) (mesh.positions[3 * v + c] as number) *= k;
    water[2 * v] = (rng.next() - 0.4) * 2e-3;
    water[2 * v + 1] = rng.next() < 0.5 ? 0 : 1;
    temperatures[4 * v] = (v % 30) * TEMPERATURE_SCALE;
  }
  return { ...mesh, water, temperatures };
}

describe('sampleChunkSurface', () => {
  it('finds the drawn triangle: point, water and temperature agree with the mesh', () => {
    const mesh = roughMesh();
    const { uMin, uMax, vMin, vMax } = chunkUvBounds(id);
    const p = mesh.positions;
    const out = createSurfaceSample();
    const rise = 2e-4;
    let wet = 0;
    let checked = 0;
    forEachGridTriangle(mesh, (a, b, c) => {
      for (const [wa, wb, wc] of interiorBarycentrics(5)) {
        const at = (k: number): number =>
          wa * (p[3 * a + k] as number) +
          wb * (p[3 * b + k] as number) +
          wc * (p[3 * c + k] as number);
        const [x, y, z] = [at(0), at(1), at(2)];
        const r = Math.hypot(x, y, z);
        const { u, v } = sphereToFaceUv({ x: x / r, y: y / r, z: z / r });
        const fu = (u - uMin) / (uMax - uMin);
        const fv = (v - vMin) / (vMax - vMin);
        sampleChunkSurface(mesh, fu, fv, x / r, y / r, z / r, 1, FIRST_SEASON, rise, out);
        checked++;
        // Height within a millimetre-scale rounding of the flat triangle.
        expect(Math.abs(out.r - r) * PLANET_RADIUS_M).toBeLessThan(0.05);
        expect(out.nx * x + out.ny * y + out.nz * z).toBeGreaterThan(0);
        expect(out.seaDepthM).toBeCloseTo((1 - r) * PLANET_RADIUS_M, 1);
        const local = drawnLocalWaterAt(mesh, a, b, c, wa, wb, wc, 1, rise);
        if (Math.abs(out.localDepthM) > 0.05) expect(out.localDepthM > 0).toBe(local);
        if (local) wet++;
        const t = wa * (a % 30) + wb * (b % 30) + wc * (c % 30);
        expect(out.tempC).toBeCloseTo(t, 1);
      }
    });
    expect(wet).toBeGreaterThan(50);
    expect(checked - wet).toBeGreaterThan(50);
  });

  it('is continuous over the chunk and clamps outside it', () => {
    const mesh = roughMesh();
    const a = createSurfaceSample();
    const b = createSurfaceSample();
    const d = [mesh.positions[0], mesh.positions[1], mesh.positions[2]] as number[];
    const l = Math.hypot(...d);
    const [x, y, z] = d.map((c) => c / l) as [number, number, number];
    sampleChunkSurface(mesh, 0, 0, x, y, z, 1, FIRST_SEASON, 0, a);
    sampleChunkSurface(mesh, -1e-9, -1e-9, x, y, z, 1, FIRST_SEASON, 0, b);
    expect(a.r).toBeCloseTo(l, 6);
    expect(b).toEqual(a);
  });
});
