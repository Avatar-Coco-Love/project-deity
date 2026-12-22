import { describe, expect, it } from 'vitest';
import type { ChunkId } from '../../src/shared/chunk';
import { Face } from '../../src/shared/cubeSphere';
import { buildChunkMesh, type ChunkMeshData } from '../../src/world/faceMesh';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import { createSyncChunkBuilder } from '../../src/world/chunkBuilder';
import { ChunkLod } from '../../src/world/chunkLod';
import { LodSelector, type LodView } from '../../src/world/quadtree';
import {
  EdgeMorpher,
  applyEdgeMorph,
  edgeMorphTargets,
  morphUpdateRanges,
  type EdgeMorph,
  sameEdgeMorph,
  type DrawnPiece,
  type MorphAttribute,
} from '../../src/world/lodEdgeMorph';
import { chunkKey } from '../../src/shared/chunk';

const RES = 33;
const CELLS = RES - 1;
const MAX_LOD = 6;
/** Float32 rounding of positions near radius 1. */
const MAX_GAP = 5e-7;

// Bumpy, direction-only terrain and attributes, so T-junctions are large and the coarse edge's
// attribute interpolation is easy to check.
const heightFn = (x: number, y: number, z: number): number =>
  0.01 * Math.sin(40 * x + 3 * y) * Math.cos(37 * z - 2 * x) + 0.004 * Math.sin(91 * y + 13 * z);
const waterFn = (x: number, y: number, z: number, out: Float32Array, o: number): void => {
  out[o] = 0.005 * Math.sin(29 * x + 17 * z);
  out[o + 1] = 0.5 + 0.5 * Math.sin(11 * y);
};
const shoreFn = (x: number, y: number, z: number, out: Float32Array, o: number): void => {
  out[o] = 0.5 + 0.5 * Math.sin(53 * x - 31 * y);
  out[o + 1] = 0.5 + 0.5 * Math.cos(47 * z);
};

const meshCache = new Map<string, ChunkMeshData>();
function mesh(id: ChunkId): ChunkMeshData {
  const key = chunkKey(id);
  let m = meshCache.get(key);
  if (!m) {
    m = buildChunkMesh(id, {
      resolution: RES,
      heightFn,
      waterFn,
      shoreFn,
      skirtDepth: 0.02,
    });
    meshCache.set(key, m);
  }
  return m;
}

/** Fresh copies of a mesh's morphable buffers. */
function morphable(m: ChunkMeshData): {
  positions: Float32Array;
  water: Float32Array;
  shore: Uint8Array;
  normals: Float32Array;
  attrs: MorphAttribute[];
} {
  const positions = m.positions.slice();
  const normals = m.normals.slice();
  const water = (m.water as Float32Array).slice();
  const shore = (m.shore as Uint8Array).slice();
  return {
    positions,
    normals,
    water,
    shore,
    attrs: [
      { array: positions, itemSize: 3 },
      { array: normals, itemSize: 3 },
      { array: water, itemSize: 2 },
      { array: shore, itemSize: 2 },
    ],
  };
}

/** Vertex pairs along the boundary of `piece`'s region in its mesh's grid. */
function boundarySegments(piece: DrawnPiece): [number, number][] {
  const depth = piece.region.lod - piece.mesh.lod;
  const cs = CELLS >> depth;
  const rx = piece.region.x - piece.mesh.x * 2 ** depth;
  const ry = piece.region.y - piece.mesh.y * 2 ** depth;
  const i0 = rx * cs;
  const j0 = ry * cs;
  const segs: [number, number][] = [];
  for (let e = 0; e < cs; e++) {
    segs.push([j0 * RES + i0 + e, j0 * RES + i0 + e + 1]);
    segs.push([(j0 + cs) * RES + i0 + e, (j0 + cs) * RES + i0 + e + 1]);
    segs.push([(j0 + e) * RES + i0, (j0 + e + 1) * RES + i0]);
    segs.push([(j0 + e) * RES + i0 + cs, (j0 + e + 1) * RES + i0 + cs]);
  }
  return segs;
}

function boundaryVertices(piece: DrawnPiece): number[] {
  const set = new Set<number>();
  for (const [a, b] of boundarySegments(piece)) set.add(a).add(b);
  return [...set];
}

const p3 = (a: Float32Array, v: number): [number, number, number] => [
  a[3 * v] as number,
  a[3 * v + 1] as number,
  a[3 * v + 2] as number,
];

/** Distance from `p` to segment ab and the parameter of the closest point. */
function toSegment(
  p: [number, number, number],
  a: [number, number, number],
  b: [number, number, number],
): { d: number; t: number } {
  const ab: [number, number, number] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap: [number, number, number] = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
  const t = Math.min(1, Math.max(0, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / len2));
  const d = Math.hypot(ap[0] - t * ab[0], ap[1] - t * ab[1], ap[2] - t * ab[2]);
  return { d, t };
}

interface Agreement {
  /** Fine boundary vertices on the coarse piece's border. */
  shared: number;
  /** Largest distance (world units) of those from the coarse border polyline. */
  maxGap: number;
  /** Largest water level / shore mismatch against the coarse edge's interpolation. */
  maxWater: number;
  maxShore: number;
}

/**
 * Checks the fine piece's boundary vertices (with its morphed buffers) against the coarse piece's
 * boundary polyline: every fine vertex that lies on the shared border (within a fraction of a
 * fine cell, measured on the unit sphere) must lie on a coarse segment, with the coarse edge's
 * interpolated attributes.
 */
function agreement(
  fine: DrawnPiece,
  fineBuf: ReturnType<typeof morphable>,
  coarse: DrawnPiece,
): Agreement {
  const cm = mesh(coarse.mesh);
  const segs = boundarySegments(coarse);
  const fineCell = (Math.PI / 2 / 2 ** fine.mesh.lod / CELLS) * 0.25;
  let shared = 0;
  let maxGap = 0;
  let maxWater = 0;
  let maxShore = 0;
  for (const v of boundaryVertices(fine)) {
    const p = p3(fineBuf.positions, v);
    const len = Math.hypot(...p);
    const dir: [number, number, number] = [p[0] / len, p[1] / len, p[2] / len];
    let best: { d: number; t: number; a: number; b: number } | null = null;
    let bestDir = Infinity;
    for (const [a, b] of segs) {
      const pa = p3(cm.positions, a);
      const pb = p3(cm.positions, b);
      const la = Math.hypot(...pa);
      const lb = Math.hypot(...pb);
      const da: [number, number, number] = [pa[0] / la, pa[1] / la, pa[2] / la];
      const db: [number, number, number] = [pb[0] / lb, pb[1] / lb, pb[2] / lb];
      const s = toSegment(dir, da, db);
      if (s.d < bestDir) {
        bestDir = s.d;
        best = { ...toSegment(p, pa, pb), a, b };
      }
    }
    if (!best || bestDir > fineCell) continue;
    shared++;
    maxGap = Math.max(maxGap, best.d);
    const w = cm.water as Float32Array;
    const sh = cm.shore as Uint8Array;
    for (let c = 0; c < 2; c++) {
      const wc =
        (w[2 * best.a + c] as number) * (1 - best.t) + (w[2 * best.b + c] as number) * best.t;
      maxWater = Math.max(maxWater, Math.abs((fineBuf.water[2 * v + c] as number) - wc));
      const sc =
        (sh[2 * best.a + c] as number) * (1 - best.t) + (sh[2 * best.b + c] as number) * best.t;
      maxShore = Math.max(maxShore, Math.abs((fineBuf.shore[2 * v + c] as number) - sc));
    }
  }
  return { shared, maxGap, maxWater, maxShore };
}

const whole = (id: ChunkId): DrawnPiece => ({ mesh: id, region: id });

/** Applies the morphs of `pieces` to fresh buffers of `piece`'s mesh. */
function morphed(pieces: DrawnPiece[], piece: DrawnPiece): ReturnType<typeof morphable> {
  const morphs = edgeMorphTargets(pieces, RES, MAX_LOD);
  const buf = morphable(mesh(piece.mesh));
  applyEdgeMorph(buf.attrs, null, morphs.get(chunkKey(piece.mesh)) ?? null);
  return buf;
}

describe('LOD edge morph (M3-21)', () => {
  const cases: { name: string; fine: ChunkId; coarse: ChunkId }[] = [
    {
      name: '1 lod apart',
      fine: { face: Face.PY, lod: 4, x: 7, y: 5 },
      coarse: { face: Face.PY, lod: 3, x: 4, y: 2 },
    },
    {
      name: '2 lods apart',
      fine: { face: Face.PY, lod: 4, x: 7, y: 5 },
      coarse: { face: Face.PY, lod: 2, x: 2, y: 1 },
    },
    {
      name: '3 lods apart, lod 6',
      fine: { face: Face.NZ, lod: 6, x: 40, y: 21 },
      coarse: { face: Face.NZ, lod: 3, x: 4, y: 2 },
    },
    {
      name: 'across a cube edge (PX / PZ)',
      fine: { face: Face.PX, lod: 3, x: 0, y: 3 },
      coarse: { face: Face.PZ, lod: 1, x: 1, y: 0 },
    },
    {
      name: 'across a cube edge (PY / NX)',
      fine: { face: Face.NX, lod: 4, x: 3, y: 15 },
      coarse: { face: Face.PY, lod: 2, x: 0, y: 3 },
    },
  ];

  for (const c of cases) {
    it(`snaps the finer chunk's border onto the coarser one, ${c.name}`, () => {
      const fine = whole(c.fine);
      const coarse = whole(c.coarse);
      const pieces = [fine, coarse];
      const before = agreement(fine, morphable(mesh(c.fine)), coarse);
      expect(before.shared).toBeGreaterThanOrEqual(CELLS / 2 ** (c.fine.lod - c.coarse.lod));
      // T-junctions: the odd vertices sit off the coarse edge.
      expect(before.maxGap).toBeGreaterThan(1e-5);
      const after = agreement(fine, morphed(pieces, fine), coarse);
      expect(after.shared).toBe(before.shared);
      expect(after.maxGap).toBeLessThan(MAX_GAP);
      expect(after.maxWater).toBeLessThan(1e-6);
      expect(after.maxShore).toBeLessThanOrEqual(0.501);
      // The coarse side never moves.
      expect(edgeMorphTargets(pieces, RES, MAX_LOD).has(chunkKey(c.coarse))).toBe(false);
    });
  }

  it('moves only odd edge vertices (and their skirt) of the shared side', () => {
    const fine = whole({ face: Face.PY, lod: 4, x: 7, y: 5 });
    const coarse = whole({ face: Face.PY, lod: 3, x: 4, y: 2 }); // right of the fine chunk
    const m = edgeMorphTargets([fine, coarse], RES, MAX_LOD).get(chunkKey(fine.mesh));
    expect(m).toBeDefined();
    const grid: number[] = [];
    const skirt: number[] = [];
    for (const v of (m as EdgeMorph).targets) (v < RES * RES ? grid : skirt).push(v);
    expect(grid.length).toBe(CELLS / 2);
    expect(skirt.length).toBe(CELLS / 2);
    for (const v of grid) {
      expect(v % RES).toBe(CELLS); // the u1 side
      expect(Math.floor(v / RES) % 2).toBe(1);
    }
  });

  it('leaves equal-lod neighbours and finer neighbours alone', () => {
    const a = whole({ face: Face.PZ, lod: 3, x: 2, y: 2 });
    const b = whole({ face: Face.PZ, lod: 3, x: 3, y: 2 });
    expect(edgeMorphTargets([a, b], RES, MAX_LOD).size).toBe(0);
    // `a` next to the four children of b's region: only the two children touching it morph.
    const kids = [0, 1].flatMap((dy) =>
      [0, 1].map((dx) => whole({ face: Face.PZ, lod: 4, x: 6 + dx, y: 4 + dy })),
    );
    const morphs = edgeMorphTargets([a, ...kids], RES, MAX_LOD);
    expect([...morphs.keys()].sort()).toEqual([
      chunkKey((kids[0] as DrawnPiece).mesh),
      chunkKey((kids[2] as DrawnPiece).mesh),
    ]);
  });

  it('morphs toward a neighbour drawn as a part of a coarser ancestor (M3-19 fallback)', () => {
    const fine = whole({ face: Face.NY, lod: 5, x: 11, y: 9 });
    // The region right of it, drawn from its lod-2 ancestor's mesh.
    const region: ChunkId = { face: Face.NY, lod: 5, x: 12, y: 9 };
    const part: DrawnPiece = { mesh: { face: Face.NY, lod: 2, x: 1, y: 1 }, region };
    const before = agreement(fine, morphable(mesh(fine.mesh)), part);
    expect(before.shared).toBe(RES);
    expect(before.maxGap).toBeGreaterThan(1e-5);
    const after = agreement(fine, morphed([fine, part], fine), part);
    expect(after.maxGap).toBeLessThan(MAX_GAP);
    expect(after.maxWater).toBeLessThan(1e-6);
  });

  it('morphs a part toward a coarser whole neighbour', () => {
    // A lod-5 region drawn from its lod-3 ancestor, next to a whole lod-1 chunk.
    const part: DrawnPiece = {
      mesh: { face: Face.PX, lod: 3, x: 4, y: 3 },
      region: { face: Face.PX, lod: 5, x: 19, y: 15 },
    };
    const coarse = whole({ face: Face.PX, lod: 1, x: 1, y: 1 }); // above
    const before = agreement(part, morphable(mesh(part.mesh)), coarse);
    expect(before.shared).toBe(CELLS / 4 + 1);
    expect(before.maxGap).toBeGreaterThan(1e-5);
    const after = agreement(part, morphed([part, coarse], part), coarse);
    expect(after.maxGap).toBeLessThan(MAX_GAP);
    expect(after.maxWater).toBeLessThan(1e-6);
  });

  it('finds coarser parts among finer neighbours', () => {
    // `big` (lod 3) has finer neighbours on its right: two lod-4 regions, one drawn whole and one
    // drawn from a lod-2 mesh (coarser than `big`), which `big` must morph toward.
    const big = whole({ face: Face.PZ, lod: 3, x: 1, y: 2 });
    const kidWhole = whole({ face: Face.PZ, lod: 4, x: 4, y: 4 });
    const kidPart: DrawnPiece = {
      mesh: { face: Face.PZ, lod: 2, x: 1, y: 1 },
      region: { face: Face.PZ, lod: 4, x: 4, y: 5 },
    };
    const pieces = [big, kidWhole, kidPart];
    const m = edgeMorphTargets(pieces, RES, MAX_LOD).get(chunkKey(big.mesh));
    expect(m).toBeDefined();
    const grid = [...(m as EdgeMorph).targets].filter((v) => v < RES * RES);
    // Upper half of the right side only (rows 17..31 odd).
    expect(grid.length).toBe(8);
    for (const v of grid) {
      expect(v % RES).toBe(CELLS);
      expect(Math.floor(v / RES)).toBeGreaterThan(CELLS / 2);
    }
    const after = agreement(big, morphed(pieces, big), kidPart);
    expect(after.maxGap).toBeLessThan(MAX_GAP);
    // The whole lod-4 child morphs toward `big` as usual.
    expect(agreement(kidWhole, morphed(pieces, kidWhole), big).maxGap).toBeLessThan(MAX_GAP);
  });

  it('restores the original buffers exactly and detects unchanged morphs', () => {
    const fine = whole({ face: Face.PY, lod: 4, x: 7, y: 5 });
    const coarse1 = whole({ face: Face.PY, lod: 3, x: 4, y: 2 });
    const coarse2 = whole({ face: Face.PY, lod: 2, x: 2, y: 1 });
    const m1 = edgeMorphTargets([fine, coarse1], RES, MAX_LOD).get(
      chunkKey(fine.mesh),
    ) as EdgeMorph;
    const m2 = edgeMorphTargets([fine, coarse2], RES, MAX_LOD).get(
      chunkKey(fine.mesh),
    ) as EdgeMorph;
    expect(
      sameEdgeMorph(m1, edgeMorphTargets([fine, coarse1], RES, MAX_LOD).get(chunkKey(fine.mesh))),
    ).toBe(true);
    expect(sameEdgeMorph(m1, m2)).toBe(false);
    expect(sameEdgeMorph(null, undefined)).toBe(true);
    const buf = morphable(mesh(fine.mesh));
    const orig = buf.attrs.map((a) => a.array.slice());
    let state = applyEdgeMorph(buf.attrs, null, m1);
    state = applyEdgeMorph(buf.attrs, state, m2);
    // Switching morphs equals morphing the original directly.
    const direct = morphable(mesh(fine.mesh));
    applyEdgeMorph(direct.attrs, null, m2);
    buf.attrs.forEach((a, i) => expect(a.array).toEqual((direct.attrs[i] as MorphAttribute).array));
    expect(applyEdgeMorph(buf.attrs, state, null)).toBeNull();
    buf.attrs.forEach((a, i) => expect(a.array).toEqual(orig[i]));
  });

  it('updates incrementally exactly like a full recompute (ChunkLod cover while rotating)', () => {
    const fake = (id: ChunkId): ChunkMeshData => ({
      id,
      resolution: 2,
      positions: new Float32Array(12),
      normals: new Float32Array(12),
      indices: new Uint16Array(6),
    });
    // Two chunks per frame: the cover mixes whole chunks, descendants and fallback parts.
    const builder = createSyncChunkBuilder(fake, { maxPerPoll: 2, budgetMs: Infinity });
    const ids = new Map<string, ChunkId>();
    const lod = new ChunkLod<string>({
      selector: new LodSelector({
        radius: 1,
        maxHeight: 0.04,
        resolution: RES,
        maxLod: MAX_LOD,
        splitErrorPx: 10,
        mergeErrorPx: 7,
        maxLeaves: 64,
      }),
      builder,
      cacheCapacity: 96,
      partDepth: 5,
      hooks: {
        create(data) {
          const key = chunkKey(data.id);
          ids.set(key, data.id);
          return key;
        },
        setVisible() {},
        setParts() {},
        dispose() {},
      },
    });
    const view = (pitch: number, yaw: number, distance: number): LodView => {
      const d = latLonToVec3(pitch, yaw);
      return {
        x: d.x * distance,
        y: d.y * distance,
        z: d.z * distance,
        dirX: -d.x,
        dirY: -d.y,
        dirZ: -d.z,
        fovY: 0.87,
        aspect: 1.4,
        viewportHeight: 700,
      };
    };
    const morpher = new EdgeMorpher(RES, MAX_LOD);
    const applied = new Map<string, EdgeMorph | null>();
    let parts = 0;
    let morphed = 0;
    for (let f = 0; f < 90; f++) {
      // Zoom in over a face corner, then rotate across it.
      const dist = f < 30 ? 2.5 - f * 0.045 : 1.15;
      lod.update(view(0.6, 0.8 + Math.max(0, f - 30) * 0.02, dist));
      const pieces: DrawnPiece[] = [];
      for (const key of lod.drawnKeys) pieces.push(whole(ids.get(key) as ChunkId));
      for (const [key, ps] of lod.partialChunks) {
        const id = ids.get(key) as ChunkId;
        for (const p of ps) {
          parts++;
          pieces.push({
            mesh: id,
            region: {
              face: id.face,
              lod: id.lod + p.depth,
              x: (id.x << p.depth) + p.x,
              y: (id.y << p.depth) + p.y,
            },
          });
        }
      }
      for (const [key, m] of morpher.update(pieces)) applied.set(key, m);
      const full = edgeMorphTargets(pieces, RES, MAX_LOD);
      morphed += full.size;
      for (const p of pieces) {
        const key = chunkKey(p.mesh);
        expect(sameEdgeMorph(applied.get(key), full.get(key)), `frame ${f} ${key}`).toBe(true);
      }
    }
    expect(parts).toBeGreaterThan(0);
    expect(morphed).toBeGreaterThan(0);
  });

  it('upload ranges are short runs around the targets of both morphs (M3-23)', () => {
    const m = (targets: number[]): EdgeMorph => ({
      targets: Int32Array.from(targets),
      ends: new Int32Array(targets.length * 2),
      weights: new Float32Array(targets.length),
    });
    const BYTES = 12;
    expect(morphUpdateRanges(null, null, BYTES)).toEqual([]);
    expect(morphUpdateRanges(m([1, 3, 5]), m([1, 31, 60, 62]), BYTES)).toEqual([
      { start: 1, count: 5 },
      { start: 31, count: 1 },
      { start: 60, count: 3 },
    ]);
    expect(morphUpdateRanges(m([65, 131]), null, BYTES)).toEqual([
      { start: 65, count: 1 },
      { start: 131, count: 1 },
    ]);
    // Two bytes per vertex: one call with the 65 vertices between is cheaper than two.
    expect(morphUpdateRanges(m([65, 131]), null, 2)).toEqual([{ start: 65, count: 67 }]);
  });

  it('says which attributes a morph changed (M3-23)', () => {
    const { fine, coarse } = cases[0] as (typeof cases)[0];
    const m = edgeMorphTargets([whole(fine), whole(coarse)], RES, MAX_LOD).get(chunkKey(fine));
    const { attrs } = morphable(mesh(fine));
    const zeros = new Uint8Array(attrs[3]?.array.length ?? 0);
    const applied = applyEdgeMorph([...attrs, { array: zeros, itemSize: 2 }], null, m ?? null);
    expect(applied?.changed).toEqual([true, true, true, true, false]);
  });

  it('one border uploads a few percent of the chunk, and every changed value (M3-23)', () => {
    const vertices = RES * RES + 4 * RES;
    for (const { fine, coarse } of cases) {
      const pieces = [whole(fine), whole(coarse)];
      const m = edgeMorphTargets(pieces, RES, MAX_LOD).get(chunkKey(fine)) ?? null;
      expect(m).not.toBeNull();
      const ranges = morphUpdateRanges(null, m, 12);
      const covered = new Set<number>();
      for (const r of ranges) for (let v = r.start; v < r.start + r.count; v++) covered.add(v);
      for (const v of (m as EdgeMorph).targets) expect(covered.has(v)).toBe(true);
      expect(covered.size / vertices).toBeLessThan(0.08);
    }
  });
});
