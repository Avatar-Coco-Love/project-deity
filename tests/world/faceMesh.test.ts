import { describe, expect, it } from 'vitest';
import {
  FACES,
  Face,
  faceBasis,
  faceUvToSphere,
  type Face as FaceT,
} from '../../src/shared/cubeSphere';
import { cross, dot, sub, vec3, type Vec3 } from '../../src/shared/math';
import type { ChunkId } from '../../src/shared/chunk';
import {
  TEMPERATURE_SCALE,
  quantizeTemperature,
  type TemperatureFn,
  DEFAULT_CHUNK_RESOLUTION,
  buildChunkMesh,
  chunkIndexCount,
  chunkPartIndexRange,
  chunkPartMaxDepth,
  chunkTriangleCount,
  skirtIndexCount,
  skirtVertexCount,
  type ChunkMeshData,
  type ColorFn,
  type HeightFn,
  CURVATURE_SHADE_MAX,
  quantizeUnit,
  drawnLocalWaterAt,
  vertexWaterDepth,
} from '../../src/world/faceMesh';
import { scanDryTriangles } from './drawnWaterHelpers';
import { createTerrain } from '../../src/world/terrain';
import { fastExpect } from '../support/fastExpect';

const lod0 = (face: FaceT): ChunkId => ({ face, lod: 0, x: 0, y: 0 });

function vertex(arr: Float32Array, i: number): Vec3 {
  return vec3(arr[i * 3] as number, arr[i * 3 + 1] as number, arr[i * 3 + 2] as number);
}

/** Vertex indices along one edge of a res x res grid, in grid order. */
function edgeIndices(res: number, side: 'u0' | 'u1' | 'v0' | 'v1'): number[] {
  const out: number[] = [];
  for (let k = 0; k < res; k++) {
    if (side === 'u0') out.push(k * res);
    else if (side === 'u1') out.push(k * res + res - 1);
    else if (side === 'v0') out.push(k);
    else out.push((res - 1) * res + k);
  }
  return out;
}

const SIDES = ['u0', 'u1', 'v0', 'v1'] as const;

/** Cube-space position of the middle of an edge, to identify which edges are shared. */
function edgeMidCube(face: FaceT, side: (typeof SIDES)[number]): Vec3 {
  const { normal: n, uAxis: a, vAxis: b } = faceBasis(face);
  const [u, v] =
    side === 'u0' ? [-1, 0] : side === 'u1' ? [1, 0] : side === 'v0' ? [0, -1] : [0, 1];
  return vec3(n.x + u * a.x + v * b.x, n.y + u * a.y + v * b.y, n.z + u * a.z + v * b.z);
}

/** Point-set key with Float32 exactness (positions are already Float32). */
const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;

describe('buildChunkMesh', () => {
  it('produces the documented buffer sizes', () => {
    const m = buildChunkMesh(lod0(Face.PX));
    const res = DEFAULT_CHUNK_RESOLUTION;
    expect(m.resolution).toBe(33);
    expect(m.positions.length).toBe(res * res * 3);
    expect(m.normals.length).toBe(res * res * 3);
    expect(m.indices.length).toBe(chunkIndexCount(res));
    expect(m.indices.length).toBe(32 * 32 * 6);
    expect(m.indices).toBeInstanceOf(Uint16Array);
    expect(Math.max(...m.indices)).toBe(res * res - 1);
  });

  it('orders cells so that every chunk part is one contiguous index range (M3-19)', () => {
    expect(chunkPartMaxDepth(33)).toBe(5);
    expect(chunkPartMaxDepth(9)).toBe(3);
    expect(chunkPartMaxDepth(2)).toBe(0);
    expect(chunkPartMaxDepth(6)).toBe(0);
    for (const res of [9, 33]) {
      const m = buildChunkMesh(
        { face: Face.PY, lod: 2, x: 1, y: 2 },
        { resolution: res, skirtDepth: 0.01 },
      );
      const cells = res - 1;
      const grid = chunkIndexCount(res);
      // Same triangles as row order: every cell's two triangles appear exactly once.
      const seen = new Set<string>();
      for (let t = 0; t < grid; t += 3) {
        seen.add([m.indices[t], m.indices[t + 1], m.indices[t + 2]].join(','));
      }
      expect(seen.size).toBe(cells * cells * 2);
      for (let depth = 1; depth <= chunkPartMaxDepth(res); depth++) {
        const n = 2 ** depth;
        const side = cells / n;
        let total = 0;
        for (let y = 0; y < n; y++) {
          for (let x = 0; x < n; x++) {
            const r = chunkPartIndexRange(res, { depth, x, y });
            expect(r).not.toBeNull();
            if (!r) continue;
            expect(r.count).toBe(side * side * 6);
            expect(r.start + r.count).toBeLessThanOrEqual(grid); // never the skirt
            total += r.count;
            // Every vertex of the range lies inside the part's block of the grid.
            for (let k = r.start; k < r.start + r.count; k++) {
              const v = m.indices[k] as number;
              const i = v % res;
              const j = (v - i) / res;
              fastExpect(i).toBeGreaterThanOrEqual(x * side);
              fastExpect(i).toBeLessThanOrEqual((x + 1) * side);
              fastExpect(j).toBeGreaterThanOrEqual(y * side);
              fastExpect(j).toBeLessThanOrEqual((y + 1) * side);
            }
          }
        }
        expect(total).toBe(grid); // the parts of one depth partition the grid
      }
    }
    expect(chunkPartIndexRange(33, { depth: 6, x: 0, y: 0 })).toBeNull();
    expect(chunkPartIndexRange(33, { depth: 1, x: 2, y: 0 })).toBeNull();
    expect(chunkPartIndexRange(6, { depth: 1, x: 0, y: 0 })).toBeNull();
    // Other resolutions keep the row order.
    const row = buildChunkMesh(lod0(Face.PX), { resolution: 6 });
    expect([...row.indices.slice(0, 12)]).toEqual([0, 1, 7, 0, 7, 6, 1, 2, 8, 1, 8, 7]);
  });

  it('uses 32-bit indices when the vertex count exceeds 16 bits', () => {
    const m = buildChunkMesh(lod0(Face.PZ), { resolution: 257 });
    expect(m.indices).toBeInstanceOf(Uint32Array);
  });

  it('places vertices on the sphere of the given radius with outward unit normals', () => {
    const radius = 6.5;
    for (const face of FACES) {
      const m = buildChunkMesh(lod0(face), { radius, resolution: 9 });
      for (let i = 0; i < 81; i++) {
        const p = vertex(m.positions, i);
        const n = vertex(m.normals, i);
        expect(Math.hypot(p.x, p.y, p.z)).toBeCloseTo(radius, 5);
        expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 6);
        expect(dot(n, p) / radius).toBeCloseTo(1, 5);
      }
    }
  });

  it('matches faceUvToSphere at the grid points, including chunk corners', () => {
    const id: ChunkId = { face: Face.NY, lod: 2, x: 1, y: 3 };
    const m = buildChunkMesh(id, { resolution: 5 });
    // chunk (1, 3) at lod 2 covers u in [-0.5, 0], v in [0.5, 1].
    const first = faceUvToSphere(Face.NY, -0.5, 0.5);
    const lastP = faceUvToSphere(Face.NY, 0, 1);
    const mid = faceUvToSphere(Face.NY, -0.25, 0.75);
    expect(vertex(m.positions, 0)).toEqual(
      vec3(Math.fround(first.x), Math.fround(first.y), Math.fround(first.z)),
    );
    expect(vertex(m.positions, 24)).toEqual(
      vec3(Math.fround(lastP.x), Math.fround(lastP.y), Math.fround(lastP.z)),
    );
    expect(vertex(m.positions, 12)).toEqual(
      vec3(Math.fround(mid.x), Math.fround(mid.y), Math.fround(mid.z)),
    );
  });

  it('winds every triangle counter-clockwise seen from outside', () => {
    for (const face of FACES) {
      for (const id of [lod0(face), { face, lod: 3, x: 5, y: 2 }]) {
        const m = buildChunkMesh(id, { resolution: 17 });
        for (let t = 0; t < m.indices.length; t += 3) {
          const a = vertex(m.positions, m.indices[t] as number);
          const b = vertex(m.positions, m.indices[t + 1] as number);
          const c = vertex(m.positions, m.indices[t + 2] as number);
          const n = cross(sub(b, a), sub(c, a));
          const centroid = vec3(
            (a.x + b.x + c.x) / 3,
            (a.y + b.y + c.y) / 3,
            (a.z + b.z + c.z) / 3,
          );
          expect(dot(n, centroid)).toBeGreaterThan(0);
        }
      }
    }
  });

  it('has no seams: all 12 cube edges share identical vertices and normals', () => {
    const res = DEFAULT_CHUNK_RESOLUTION;
    const meshes = FACES.map((f) => buildChunkMesh(lod0(f)));
    let sharedEdges = 0;
    for (let fa = 0; fa < 6; fa++) {
      for (let fb = fa + 1; fb < 6; fb++) {
        for (const sa of SIDES) {
          for (const sb of SIDES) {
            const ma = edgeMidCube(fa as FaceT, sa);
            const mb = edgeMidCube(fb as FaceT, sb);
            if (key(ma) !== key(mb)) continue;
            sharedEdges++;
            const A = meshes[fa] as ChunkMeshData;
            const B = meshes[fb] as ChunkMeshData;
            const ia = edgeIndices(res, sa);
            const ib = edgeIndices(res, sb);
            const posB = new Map(ib.map((i) => [key(vertex(B.positions, i)), i]));
            for (const i of ia) {
              const j = posB.get(key(vertex(A.positions, i)));
              expect(j, `face ${fa}.${sa} vs ${fb}.${sb}`).toBeDefined();
              expect(vertex(B.normals, j as number)).toEqual(vertex(A.normals, i));
            }
          }
        }
      }
    }
    expect(sharedEdges).toBe(12);
  });

  it('keeps seams closed between neighbouring chunks of one face', () => {
    const left = buildChunkMesh({ face: Face.PZ, lod: 1, x: 0, y: 0 }, { resolution: 9 });
    const right = buildChunkMesh({ face: Face.PZ, lod: 1, x: 1, y: 0 }, { resolution: 9 });
    const a = edgeIndices(9, 'u1').map((i) => key(vertex(left.positions, i)));
    const b = edgeIndices(9, 'u0').map((i) => key(vertex(right.positions, i)));
    expect(a).toEqual(b);
  });

  it('applies the height hook radially and keeps cube edges seam-free with it', () => {
    const heightFn: HeightFn = (x, y, z) => 0.05 * Math.sin(5 * x) * Math.cos(3 * y + z);
    const res = 9;
    const meshes = FACES.map((f) => buildChunkMesh(lod0(f), { resolution: res, heightFn }));
    for (const m of meshes) {
      for (let i = 0; i < res * res; i++) {
        const p = vertex(m.positions, i);
        const r = Math.hypot(p.x, p.y, p.z);
        expect(r).toBeCloseTo(1 + heightFn(p.x / r, p.y / r, p.z / r), 5);
        const n = vertex(m.normals, i);
        expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 6);
        expect(dot(n, p)).toBeGreaterThan(0);
      }
    }
    // Every position that occurs on more than one face carries the same normal everywhere.
    const normalByPos = new Map<string, string>();
    let shared = 0;
    for (const m of meshes) {
      for (let i = 0; i < res * res; i++) {
        const k = key(vertex(m.positions, i));
        const n = key(vertex(m.normals, i));
        const prev = normalByPos.get(k);
        if (prev !== undefined) {
          shared++;
          expect(n).toBe(prev);
        } else normalByPos.set(k, n);
      }
    }
    // 12 edges x (res - 2) interior edge vertices + 8 corners x 2 extra occurrences.
    expect(shared).toBe(12 * (res - 2) + 8 * 2);
  });

  it('omits colors without a colorFn and fills them with one', () => {
    expect(buildChunkMesh(lod0(Face.PX), { resolution: 5 }).colors).toBeUndefined();
    const colorFn: ColorFn = (x, y, z, out, o) => {
      out[o] = (x + 1) / 2;
      out[o + 1] = (y + 1) / 2;
      out[o + 2] = (z + 1) / 2;
    };
    const m = buildChunkMesh(lod0(Face.NY), { resolution: 5, colorFn });
    expect(m.colors).toBeInstanceOf(Float32Array);
    expect(m.colors?.length).toBe(25 * 3);
    for (let i = 0; i < 25; i++) {
      const p = vertex(m.positions, i);
      const c = vertex(m.colors as Float32Array, i);
      expect(c.x).toBeCloseTo((p.x + 1) / 2, 6);
      expect(c.y).toBeCloseTo((p.y + 1) / 2, 6);
      expect(c.z).toBeCloseTo((p.z + 1) / 2, 6);
    }
  });

  it('writes the water attribute per vertex and copies it to the skirt (M2-09)', () => {
    expect(buildChunkMesh(lod0(Face.PX), { resolution: 5 }).water).toBeUndefined();
    const m = buildChunkMesh(lod0(Face.PZ), {
      resolution: 5,
      waterFn: (x, _y, z, out, o) => {
        out[o] = 0.01 * x;
        out[o + 1] = z;
      },
      skirtDepth: 0.01,
    });
    const w = m.water as Float32Array;
    expect(w.length).toBe((25 + 4 * 5) * 2);
    for (let i = 0; i < 25; i++) {
      const p = vertex(m.positions, i);
      const l = Math.hypot(p.x, p.y, p.z);
      expect(w[2 * i]).toBeCloseTo((0.01 * p.x) / l, 7);
      expect(w[2 * i + 1]).toBeCloseTo(p.z / l, 6);
    }
    for (let k = 0; k < 5; k++) {
      expect(w[(25 + k) * 2]).toBe(w[k * 2]);
      expect(w[(25 + k) * 2 + 1]).toBe(w[k * 2 + 1]);
    }
  });

  it('quantizes seasonal temperatures per vertex and copies them to the skirt (M2-08)', () => {
    expect(buildChunkMesh(lod0(Face.PX), { resolution: 5 }).temperatures).toBeUndefined();
    const temperatureFn: TemperatureFn = (x, y, _z, out, o) => {
      out[o] = 10 * x;
      out[o + 1] = 10 * y + 0.004;
      out[o + 2] = -400; // clamped to the Int16 range
      out[o + 3] = NaN; // no data -> 0
    };
    const m = buildChunkMesh(lod0(Face.PY), { resolution: 5, temperatureFn, skirtDepth: 0.01 });
    const t = m.temperatures as Int16Array;
    expect(t).toBeInstanceOf(Int16Array);
    expect(t.length).toBe((25 + 4 * 5) * 4);
    for (let i = 0; i < 25; i++) {
      const p = vertex(m.positions, i);
      const l = Math.hypot(p.x, p.y, p.z);
      expect(t[4 * i]).toBe(Math.round((1000 * p.x) / l));
      expect(t[4 * i + 1]).toBe(Math.round((1000 * p.y) / l + 0.4));
      expect(t[4 * i + 2]).toBe(-32768);
      expect(t[4 * i + 3]).toBe(0);
    }
    // Skirt vertex k of side v0 copies grid vertex k.
    for (let k = 0; k < 5; k++) {
      for (let c = 0; c < 4; c++) expect(t[(25 + k) * 4 + c]).toBe(t[k * 4 + c]);
    }
    expect(TEMPERATURE_SCALE).toBe(100);
    expect(quantizeTemperature(-1.234)).toBe(-123);
    expect(quantizeTemperature(1e9)).toBe(32767);
  });

  it('has no seams with real terrain: shared vertices match in position, normal and color', () => {
    const terrain = createTerrain('seams');
    const res = 17;
    const lod = 1;
    const vertexByPos = new Map<string, string>();
    let shared = 0;
    for (const face of FACES) {
      for (let y = 0; y < 2; y++) {
        for (let x = 0; x < 2; x++) {
          const m = buildChunkMesh(
            { face, lod, x, y },
            { resolution: res, heightFn: terrain.heightAt, colorFn: terrain.colorAt },
          );
          for (let i = 0; i < res * res; i++) {
            const k = key(vertex(m.positions, i));
            const attrs = `${key(vertex(m.normals, i))}|${key(vertex(m.colors as Float32Array, i))}`;
            const prev = vertexByPos.get(k);
            if (prev !== undefined) {
              shared++;
              expect(attrs, `vertex ${k}`).toBe(prev);
            } else vertexByPos.set(k, attrs);
          }
        }
      }
    }
    // Every chunk edge is shared: 6 faces * 4 chunks * 4 edges * res / 2, plus extra corner hits.
    expect(shared).toBeGreaterThan((6 * 4 * 4 * (res - 2)) / 2);
  });

  it('also keeps curvature-shaded colours and ribbons seam-free (M3-10)', () => {
    const terrain = createTerrain('seams');
    const res = 9;
    const vertexByPos = new Map<string, string>();
    let shared = 0;
    const ribbonFn = (x: number, y: number, z: number, out: Float32Array, o: number): void => {
      out[o] = (x + 1) / 2;
      out[o + 1] = (y * z + 1) / 2;
    };
    for (const face of FACES) {
      for (let y = 0; y < 2; y++) {
        for (let x = 0; x < 2; x++) {
          const m = buildChunkMesh(
            { face, lod: 1, x, y },
            {
              resolution: res,
              heightFn: terrain.heightAt,
              colorFn: terrain.colorAt,
              ribbonFn,
              curvatureShade: 3,
            },
          );
          for (let i = 0; i < res * res; i++) {
            const k = key(vertex(m.positions, i));
            const rib = `${m.ribbon?.[2 * i]},${m.ribbon?.[2 * i + 1]}`;
            const attrs = `${key(vertex(m.normals, i))}|${key(vertex(m.colors as Float32Array, i))}|${rib}`;
            const prev = vertexByPos.get(k);
            if (prev !== undefined) {
              shared++;
              expect(attrs, `vertex ${k}`).toBe(prev);
            } else vertexByPos.set(k, attrs);
          }
        }
      }
    }
    expect(shared).toBeGreaterThan((6 * 4 * 4 * (res - 2)) / 2);
  });

  it('computes normals from the grid itself, filtered to the vertex spacing (M3-10)', () => {
    // Detail far finer than the vertex spacing: a sampled normal would follow it, the grid normal
    // follows the drawn triangles.
    const heightFn: HeightFn = (x, y, z) => 0.002 * Math.sin(4000 * x) * Math.cos(3000 * y + z);
    const res = 9;
    const m = buildChunkMesh({ face: Face.PZ, lod: 2, x: 1, y: 2 }, { resolution: res, heightFn });
    for (let j = 1; j < res - 1; j++) {
      for (let i = 1; i < res - 1; i++) {
        const p = (di: number, dj: number): Vec3 => vertex(m.positions, (j + dj) * res + i + di);
        const n = cross(sub(p(1, 0), p(-1, 0)), sub(p(0, 1), p(0, -1)));
        const l = Math.hypot(n.x, n.y, n.z);
        const got = vertex(m.normals, j * res + i);
        expect(got.x).toBeCloseTo(n.x / l, 5);
        expect(got.y).toBeCloseTo(n.y / l, 5);
        expect(got.z).toBeCloseTo(n.z / l, 5);
      }
    }
    // A bump narrower than a vertex spacing between vertices leaves the normals unchanged.
    const c = faceUvToSphere(Face.PZ, 0.3, 0.1);
    const bump: HeightFn = (x, y, z) => {
      const d = Math.hypot(x - c.x, y - c.y, z - c.z);
      return d < 1e-4 ? 0.01 * (1 - d / 1e-4) : 0;
    };
    const id = { face: Face.PZ, lod: 2, x: 2, y: 2 };
    const flat = buildChunkMesh(id, { resolution: res, heightFn: () => 0 });
    const bumped = buildChunkMesh(id, { resolution: res, heightFn: bump });
    expect(bumped.normals).toEqual(flat.normals);
    expect(bump(c.x, c.y, c.z)).toBeCloseTo(0.01, 12);
  });

  it('shades valleys darker and crests lighter with curvatureShade (M3-10)', () => {
    const c = faceUvToSphere(Face.PZ, 0, 0);
    // A Gaussian dip: concave at the centre, convex on its rim.
    const heightFn: HeightFn = (x, y, z) => {
      const d2 = (x - c.x) ** 2 + (y - c.y) ** 2 + (z - c.z) ** 2;
      return -0.02 * Math.exp(-d2 / 0.04);
    };
    const colorFn: ColorFn = (_x, _y, _z, out, o) => out.fill(0.5, o, o + 3);
    const res = 17;
    const id = { face: Face.PZ, lod: 0, x: 0, y: 0 };
    const plain = buildChunkMesh(id, { resolution: res, heightFn, colorFn });
    const shaded = buildChunkMesh(id, { resolution: res, heightFn, colorFn, curvatureShade: 2 });
    expect(Array.from(plain.colors as Float32Array).every((v) => v === 0.5)).toBe(true);
    const centre = ((res - 1) / 2) * res + (res - 1) / 2;
    const col = shaded.colors as Float32Array;
    expect(col[3 * centre] as number).toBeLessThan(0.5);
    let lighter = 0;
    for (let i = 0; i < res * res; i++) {
      const v = col[3 * i] as number;
      expect(v).toBeGreaterThanOrEqual(0.5 * (1 - CURVATURE_SHADE_MAX) - 1e-6);
      expect(v).toBeLessThanOrEqual(0.5 * (1 + CURVATURE_SHADE_MAX) + 1e-6);
      if (v > 0.5) lighter++;
    }
    expect(lighter).toBeGreaterThan(0);
    // Positions, normals and the rest are unchanged.
    expect(shaded.positions).toEqual(plain.positions);
    expect(shaded.normals).toEqual(plain.normals);
  });

  it('fills the shore attribute (quantized to bytes) and copies it to the skirt (M3-02)', () => {
    const res = 5;
    const m = buildChunkMesh(lod0(Face.PY), {
      resolution: res,
      skirtDepth: 0.01,
      shoreFn: (x, _y, z, out, o) => {
        out[o] = (z + 1) / 2;
        out[o + 1] = x > 0 ? 0.5 : 0;
      },
    });
    const s = m.shore as Uint8Array;
    expect(s).toHaveLength((res * res + 4 * res) * 2);
    const p = vertex(m.positions, 7);
    const l = Math.hypot(p.x, p.y, p.z);
    expect(s[14]).toBe(quantizeUnit((p.z / l + 1) / 2));
    expect(s[15]).toBe(p.x > 0 ? quantizeUnit(0.5) : 0);
    for (let k = 0; k < res; k++) {
      expect(s[(res * res + k) * 2]).toBe(s[k * 2]);
      expect(s[(res * res + k) * 2 + 1]).toBe(s[k * 2 + 1]);
    }
    expect(buildChunkMesh(lod0(Face.PY), { resolution: res }).shore).toBeUndefined();
  });

  it('fills the ribbon attribute (quantized to bytes) and copies it to the skirt (M3-10)', () => {
    const res = 5;
    const m = buildChunkMesh(lod0(Face.PY), {
      resolution: res,
      skirtDepth: 0.01,
      ribbonFn: (x, _y, z, out, o) => {
        out[o] = (x + 1) / 2;
        out[o + 1] = z > 0 ? 1 : 0;
      },
    });
    const r = m.ribbon as Uint8Array;
    expect(r).toHaveLength((res * res + 4 * res) * 2);
    const p = vertex(m.positions, 7);
    const l = Math.hypot(p.x, p.y, p.z);
    expect(r[14]).toBe(quantizeUnit((p.x / l + 1) / 2));
    // Skirt side v0 copies the v0 edge.
    for (let k = 0; k < res; k++) {
      expect(r[(res * res + k) * 2]).toBe(r[k * 2]);
      expect(r[(res * res + k) * 2 + 1]).toBe(r[k * 2 + 1]);
    }
    expect(buildChunkMesh(lod0(Face.PY), { resolution: res }).ribbon).toBeUndefined();
    expect([
      quantizeUnit(-1),
      quantizeUnit(0.5),
      quantizeUnit(2),
      quantizeUnit(Number.NaN),
    ]).toEqual([0, 128, 255, 0]);
  });

  it('builds the fixed-LOD terrain planet within the startup time budget', () => {
    // Render uses lod 1 at 49x49 (24 chunks, 110,592 triangles). Generous CI limit; ~200 ms locally.
    const terrain = createTerrain('deity');
    const t0 = performance.now();
    let triangles = 0;
    for (const face of FACES) {
      for (let y = 0; y < 2; y++) {
        for (let x = 0; x < 2; x++) {
          const m = buildChunkMesh(
            { face, lod: 1, x, y },
            { resolution: 49, heightFn: terrain.heightAt, colorFn: terrain.colorAt },
          );
          triangles += m.indices.length / 3;
        }
      }
    }
    const ms = performance.now() - t0;
    expect(triangles).toBe(110_592);
    expect(triangles).toBeLessThanOrEqual(150_000);
    expect(ms).toBeLessThan(2000);
  });

  it('is deterministic', () => {
    const a = buildChunkMesh(lod0(Face.NZ));
    const b = buildChunkMesh(lod0(Face.NZ));
    expect(a.positions).toEqual(b.positions);
    expect(a.indices).toEqual(b.indices);
  });

  it('rejects invalid input', () => {
    expect(() => buildChunkMesh({ face: Face.PX, lod: 0, x: 1, y: 0 })).toThrow(RangeError);
    expect(() => buildChunkMesh(lod0(Face.PX), { resolution: 1 })).toThrow(RangeError);
    expect(() => buildChunkMesh(lod0(Face.PX), { radius: 0 })).toThrow(RangeError);
  });
});

describe('buildChunkMesh skirts', () => {
  const terrain = createTerrain('skirts');
  const opts = { resolution: 9, heightFn: terrain.heightAt, colorFn: terrain.colorAt };
  const id: ChunkId = { face: Face.PY, lod: 2, x: 1, y: 2 };

  it('adds 4 * res vertices and 4 * (res - 1) * 2 triangles, keeping the grid unchanged', () => {
    const plain = buildChunkMesh(id, opts);
    const skirted = buildChunkMesh(id, { ...opts, skirtDepth: 0.01 });
    const res = 9;
    expect(skirted.positions.length).toBe((res * res + skirtVertexCount(res)) * 3);
    expect(skirted.indices.length).toBe(chunkIndexCount(res) + skirtIndexCount(res));
    expect(chunkTriangleCount(res, true)).toBe(skirted.indices.length / 3);
    expect(chunkTriangleCount(33, true)).toBe(2304);
    // Grid vertices, normals, colors and triangles are identical to the plain mesh.
    const n = res * res * 3;
    expect(skirted.positions.subarray(0, n)).toEqual(plain.positions);
    expect(skirted.normals.subarray(0, n)).toEqual(plain.normals);
    expect(skirted.colors?.subarray(0, n)).toEqual(plain.colors);
    expect(skirted.indices.subarray(0, chunkIndexCount(res))).toEqual(plain.indices);
    // skirtDepth 0 is the plain mesh.
    expect(buildChunkMesh(id, { ...opts, skirtDepth: 0 }).positions).toEqual(plain.positions);
  });

  it('hangs each skirt vertex radially below an edge vertex by the depth', () => {
    const depth = 0.02;
    const m = buildChunkMesh(id, { ...opts, skirtDepth: depth });
    const res = 9;
    const edge = new Map<string, number>();
    for (let j = 0; j < res; j++) {
      for (let i = 0; i < res; i++) {
        if (i === 0 || j === 0 || i === res - 1 || j === res - 1)
          edge.set(`${i},${j}`, j * res + i);
      }
    }
    const edgeIdx = [...edge.values()];
    for (let s = res * res; s < m.positions.length / 3; s++) {
      const p = vertex(m.positions, s);
      // Its top is some edge vertex along the same direction, `depth` higher.
      const top = edgeIdx.find((e) => {
        const q = vertex(m.positions, e);
        const lp = Math.hypot(p.x, p.y, p.z);
        const lq = Math.hypot(q.x, q.y, q.z);
        return Math.abs(dot(p, q) / (lp * lq) - 1) < 1e-9 && Math.abs(lq - lp - depth) < 1e-5;
      });
      expect(top, `skirt vertex ${s}`).toBeDefined();
      const t = top as number;
      expect(vertex(m.normals, s)).toEqual(vertex(m.normals, t));
      expect(vertex(m.colors as Float32Array, s)).toEqual(vertex(m.colors as Float32Array, t));
    }
  });

  it('only connects edge vertices to skirt vertices, facing away from the chunk', () => {
    const m = buildChunkMesh(id, { ...opts, skirtDepth: 0.02 });
    const res = 9;
    // Chunk center direction (on the surface).
    const c = faceUvToSphere(id.face, -0.25, 0.25);
    for (let t = chunkIndexCount(res); t < m.indices.length; t += 3) {
      const ia = m.indices[t] as number;
      const ib = m.indices[t + 1] as number;
      const ic = m.indices[t + 2] as number;
      const a = vertex(m.positions, ia);
      const b = vertex(m.positions, ib);
      const cc = vertex(m.positions, ic);
      const nrm = cross(sub(b, a), sub(cc, a));
      // Outward from the chunk: along the tangent pointing from the chunk center to the triangle.
      const mid = vec3((a.x + b.x + cc.x) / 3, (a.y + b.y + cc.y) / 3, (a.z + b.z + cc.z) / 3);
      const away = sub(mid, vec3(c.x * dot(mid, c), c.y * dot(mid, c), c.z * dot(mid, c)));
      expect(dot(nrm, away)).toBeGreaterThan(0);
      // Every skirt triangle uses at least one grid edge vertex and one skirt vertex.
      const grid = [ia, ib, ic].filter((i) => i < res * res);
      expect(grid.length).toBeGreaterThan(0);
      expect(grid.length).toBeLessThan(3);
    }
  });

  it('keeps the top edge a pure function of the direction (neighbours match)', () => {
    const a = buildChunkMesh({ face: Face.PZ, lod: 1, x: 0, y: 0 }, { ...opts, skirtDepth: 0.03 });
    const b = buildChunkMesh({ face: Face.PZ, lod: 1, x: 1, y: 0 }, { ...opts, skirtDepth: 0.01 });
    const res = 9;
    for (let k = 0; k < res; k++) {
      const ia = k * res + res - 1; // a's u1 edge
      const ib = k * res; // b's u0 edge
      expect(vertex(a.positions, ia)).toEqual(vertex(b.positions, ib));
      expect(vertex(a.normals, ia)).toEqual(vertex(b.normals, ib));
    }
  });

  it('rejects invalid skirt depths', () => {
    expect(() => buildChunkMesh(id, { skirtDepth: -1 })).toThrow(RangeError);
    expect(() => buildChunkMesh(id, { skirtDepth: Number.NaN })).toThrow(RangeError);
  });
});

describe('drawn water depth (M3-20)', () => {
  const M = 1 / 6371; // 1 m on the unit planet
  const id = lod0(Face.PZ);
  const mesh = (levelOffset: number): ChunkMeshData =>
    buildChunkMesh(id, {
      resolution: 9,
      heightFn: (x) => 0.002 + 0.001 * x,
      waterFn: (x, _y, _z, out, o) => {
        out[o] = 0.002 + 0.001 * x + levelOffset;
        out[o + 1] = x > 0 ? 1 : 0;
      },
      skirtDepth: 0.01,
    });

  it('is R + level - |p| per vertex, plus the river rise on flowing water', () => {
    const m = mesh(-M);
    for (const v of [0, 7, 40, 80]) expect(vertexWaterDepth(m, v) / M).toBeCloseTo(-1, 3);
    const flowing = (m.water as Float32Array)[2 * 80 + 1] as number;
    expect(vertexWaterDepth(m, 80, 1, 3 * M) / M).toBeCloseTo(-1 + 3 * flowing, 3);
    expect(vertexWaterDepth(buildChunkMesh(id, { resolution: 3 }), 0)).toBeNaN();
  });

  it('keeps all-dry coarse triangles dry inside, where the sphere test flooded them', () => {
    // Lod-0 triangles sag ~2 m below the sphere through their vertices on the 6371 m planet.
    const scan = scanDryTriangles([mesh(-M)]);
    expect(scan.dryTriangles).toBe(2 * 8 * 8);
    expect(scan.drawnWet).toBe(0);
    expect(scan.sphereWet).toBeGreaterThan(scan.points / 2);
  });

  it('draws water everywhere inside all-wet triangles and none over the sea level', () => {
    const wet = mesh(M);
    expect(drawnLocalWaterAt(wet, 0, 1, 10, 1 / 3, 1 / 3, 1 / 3)).toBe(true);
    expect(scanDryTriangles([wet]).dryTriangles).toBe(0);
    const sea = buildChunkMesh(id, {
      resolution: 3,
      heightFn: () => -0.01,
      waterFn: (_x, _y, _z, out, o) => {
        out[o] = -0.005;
        out[o + 1] = 0;
      },
    });
    expect(vertexWaterDepth(sea, 4)).toBeGreaterThan(0);
    expect(drawnLocalWaterAt(sea, 0, 1, 4, 1 / 3, 1 / 3, 1 / 3)).toBe(false);
  });
});
