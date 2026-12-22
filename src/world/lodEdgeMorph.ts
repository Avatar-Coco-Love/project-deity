/**
 * LOD edge morph (M3-21): moves the edge vertices of a drawn chunk onto the edge of a coarser
 * neighbour, so there are no T-junctions along LOD borders. Pure (no three.js), worker-safe.
 *
 * Along a border between a chunk drawn at lod D and a neighbour drawn at a coarser lod Dn (whole
 * or as a part of an ancestor, M3-19), the coarse edge is a straight segment between its own
 * vertices, which are every 2^(D - Dn)-th vertex of the fine edge (the same directions, so the
 * same positions: heights depend only on the direction). The fine vertices in between sat at true
 * heights, off that segment: light dots in shallow water (the shore tint follows the floor depth)
 * and creases on land. Each such vertex gets every attribute (position, normal, colour, water,
 * shore, ...) linearly interpolated between the two fine vertices at the ends of its coarse
 * segment, exactly like the coarse triangle's edge. The coarse side never moves. Skirt vertices
 * below a morphed edge vertex follow it.
 *
 * The morph depends on the drawn cover, not on the mesh, so it runs on the main thread when the
 * cover changes ({@link edgeMorphTargets}) and is applied in place to the uploaded buffers
 * ({@link applyEdgeMorph}), restoring the vertices of the previous morph first. Meshes built by
 * the workers and cached are never rebuilt for it. See docs/ARCHITECTURE.md, "Chunk mesh data".
 */

import { chunkKey, chunkUvBounds, type ChunkId } from '../shared/chunk';
import { cubeToSphere, faceUvToCube, sphereToFaceUvInto, type Face } from '../shared/cubeSphere';
import { chunkPartMaxDepth } from './faceMesh';

/** One piece of the drawn cover: the region of `region`, drawn from the mesh of `mesh`. */
export interface DrawnPiece {
  /** Chunk whose mesh is drawn (its lod is the drawn lod). */
  readonly mesh: ChunkId;
  /** Region covered: `mesh` itself (drawn whole) or one of its descendants (a part). */
  readonly region: ChunkId;
}

/**
 * Morph of one mesh: vertex `targets[n]` takes the attributes of vertices `ends[2n]` and
 * `ends[2n + 1]` mixed with weight `weights[n]` (0 = the first end).
 */
export interface EdgeMorph {
  /** Ascending. */
  readonly targets: Int32Array;
  readonly ends: Int32Array;
  readonly weights: Float32Array;
}

/** A vertex attribute buffer to morph (`itemSize` components per vertex). */
export interface MorphAttribute {
  readonly array: Float32Array | Int16Array | Uint8Array | Uint16Array | Int8Array;
  readonly itemSize: number;
}

/** What {@link applyEdgeMorph} changed: the morph and the original values of its targets. */
export interface AppliedEdgeMorph {
  readonly morph: EdgeMorph;
  /** Per attribute, the original values of the targets (`targets.length * itemSize`). */
  readonly saved: readonly Float32Array[];
  /** Per attribute, whether the morph changed any value (constant water, zero shore: no upload). */
  readonly changed: readonly boolean[];
}

/** Outward offset (face uv) of the points that look up the neighbour across an edge. */
const LOOKUP_EPS = 1e-7;

/** Scratch: face uv of the last {@link locate}d point. */
const UV = new Float64Array(2);

/**
 * Writes face uv (`u`, `v`) of `face` to {@link UV} and returns its face: outside [-1, 1] the
 * point is carried over the cube edge onto the neighbouring face.
 */
function locate(face: Face, u: number, v: number): Face {
  if (u >= -1 && u <= 1 && v >= -1 && v <= 1) {
    UV[0] = u;
    UV[1] = v;
    return face;
  }
  const d = cubeToSphere(faceUvToCube(face, u, v));
  const len = Math.hypot(d.x, d.y, d.z);
  return sphereToFaceUvInto(d.x / len, d.y / len, d.z / len, UV);
}

/** Index of the chunk at `lod` containing face coordinate `c` in [-1, 1]. */
function cellIndex(c: number, lod: number): number {
  const n = 2 ** lod;
  return Math.min(n - 1, Math.max(0, Math.floor(((c + 1) / 2) * n)));
}

/** Numeric chunk key (unique over lods up to 24: < 2^53). */
function regionKey(face: number, lod: number, x: number, y: number): number {
  const n = 2 ** lod;
  return ((lod * 6 + face) * n + y) * n + x;
}

/** Per-mesh accumulation: slot (+1) per vertex, then (target, a, b, t) per slot. */
class MorphBuilder {
  slot = new Int32Array(0);
  targets: number[] = [];
  ends: number[] = [];
  weights: number[] = [];
  used: number[] = [];

  reset(vertexCount: number): void {
    if (this.slot.length < vertexCount) this.slot = new Int32Array(vertexCount);
    for (const v of this.used) this.slot[v] = 0;
    this.used.length = 0;
    this.targets.length = 0;
    this.ends.length = 0;
    this.weights.length = 0;
  }

  set(v: number, a: number, b: number, t: number): void {
    let n = (this.slot[v] as number) - 1;
    if (n < 0) {
      n = this.targets.length;
      this.slot[v] = n + 1;
      this.used.push(v);
      this.targets.push(v);
      this.ends.push(a, b);
      this.weights.push(t);
      return;
    }
    this.ends[2 * n] = a;
    this.ends[2 * n + 1] = b;
    this.weights[n] = t;
  }

  pack(): EdgeMorph {
    // Sorted by target, so equal morphs compare equal whatever the piece order (targets < 2^20,
    // entries < 2^11: one sortable integer each).
    const count = this.targets.length;
    const order = new Float64Array(count);
    for (let n = 0; n < count; n++) order[n] = (this.targets[n] as number) * 2048 + n;
    order.sort();
    const targets = new Int32Array(count);
    const ends = new Int32Array(count * 2);
    const weights = new Float32Array(count);
    for (let k = 0; k < count; k++) {
      const n = (order[k] as number) % 2048;
      targets[k] = this.targets[n] as number;
      ends[2 * k] = this.ends[2 * n] as number;
      ends[2 * k + 1] = this.ends[2 * n + 1] as number;
      weights[k] = this.weights[n] as number;
    }
    return { targets, ends, weights };
  }
}

/** A drawn region in the morpher's maps. */
interface RegionEntry {
  readonly region: ChunkId;
  readonly drawnLod: number;
  readonly meshKey: string;
}

/**
 * Incremental edge morphs of a drawn cover (`world/chunkLod.ts`: non-overlapping regions, each
 * drawn whole or as a part of an ancestor's mesh). {@link EdgeMorpher.update} recomputes only the
 * meshes next to regions that changed since the previous call. `maxLod` bounds the search for
 * finer neighbours. Neighbour lods differing by more than the chunk's part depth (5 lods for
 * 33 x 33) are morphed as if that many apart. With `skirt` (meshes built with a skirt,
 * `faceMesh.ts`), the skirt vertices under morphed edge vertices are morphed too.
 */
export class EdgeMorpher {
  readonly #resolution: number;
  readonly #maxLod: number;
  readonly #maxDepth: number;
  readonly #vertexCount: number;
  readonly #skirt: boolean;
  #drawn = new Map<number, RegionEntry>();
  /** Regions with a drawn piece strictly inside: the only ones worth searching for finer ones. */
  #hasFiner = new Set<number>();
  readonly #forced = new Set<string>();
  readonly #builder = new MorphBuilder();
  // Walk state (no closures per side).
  #onFound: (e: RegionEntry, f0: number, f1: number) => void = () => {};
  #face: Face = 0;
  #side = 0;
  #uMin = 0;
  #uMax = 0;
  #vMin = 0;
  #vMax = 0;
  #regionLod = 0;
  /** Lowest drawn lod a finer neighbour may have and still matter (-1: any). */
  #finerBelow = -1;

  constructor(resolution: number, maxLod: number, skirt = true) {
    this.#resolution = resolution;
    this.#maxLod = maxLod;
    this.#maxDepth = chunkPartMaxDepth(resolution);
    this.#skirt = skirt;
    this.#vertexCount = resolution * resolution + (skirt ? 4 * resolution : 0);
  }

  /** Recompute the morph of this mesh at the next {@link update} (e.g. it was rebuilt). */
  markDirty(meshKey: string): void {
    this.#forced.add(meshKey);
  }

  /**
   * Takes the current cover and returns the morph of every mesh of it that may have changed
   * (null: nothing to morph), keyed by the mesh's chunk key. Meshes left out keep their morph.
   */
  update(pieces: readonly DrawnPiece[]): Map<string, EdgeMorph | null> {
    const prev = this.#drawn;
    const drawn = new Map<number, RegionEntry>();
    const hasFiner = new Set<number>();
    const byMesh = new Map<string, DrawnPiece[]>();
    for (const p of pieces) {
      const r = p.region;
      const meshKey = chunkKey(p.mesh);
      drawn.set(regionKey(r.face, r.lod, r.x, r.y), { region: r, drawnLod: p.mesh.lod, meshKey });
      for (let d = r.lod - 1; d >= 0; d--) {
        const k = regionKey(r.face, d, r.x >> (r.lod - d), r.y >> (r.lod - d));
        if (hasFiner.has(k)) break;
        hasFiner.add(k);
      }
      const list = byMesh.get(meshKey);
      if (list) list.push(p);
      else byMesh.set(meshKey, [p]);
    }
    this.#drawn = drawn;
    this.#hasFiner = hasFiner;

    // Meshes to recompute: those of new or changed regions, and those next to any changed region
    // (added, changed or removed), found by walking the changed region's sides in the new cover.
    const dirty = new Set<string>();
    for (const key of this.#forced) if (byMesh.has(key)) dirty.add(key);
    this.#forced.clear();
    this.#finerBelow = -1;
    this.#onFound = (e) => {
      dirty.add(e.meshKey);
    };
    for (const [key, e] of drawn) {
      const old = prev.get(key);
      if (old && old.drawnLod === e.drawnLod && old.meshKey === e.meshKey) continue;
      dirty.add(e.meshKey);
      // A mesh that lost this region (drawn in parts) may keep others.
      if (old && byMesh.has(old.meshKey)) dirty.add(old.meshKey);
      this.#walkSides(e.region);
    }
    for (const [key, e] of prev) {
      if (drawn.has(key)) continue;
      if (byMesh.has(e.meshKey)) dirty.add(e.meshKey);
      this.#walkSides(e.region);
    }

    const out = new Map<string, EdgeMorph | null>();
    for (const meshKey of dirty) out.set(meshKey, this.#meshMorph(byMesh.get(meshKey) ?? []));
    return out;
  }

  /** Morph of one mesh drawn as `list` (whole: one piece; in parts: one per part). */
  #meshMorph(list: readonly DrawnPiece[]): EdgeMorph | null {
    const m = this.#builder;
    const res = this.#resolution;
    const cells = res - 1;
    const grid = res * res;
    const maxDepth = this.#maxDepth;
    m.reset(this.#vertexCount);
    for (const { mesh, region } of list) {
      const D = mesh.lod;
      const depth = region.lod - D;
      if (depth < 0 || depth > maxDepth) continue;
      const cs = cells >> depth; // mesh cells per region side
      const rx = region.x - mesh.x * 2 ** depth;
      const ry = region.y - mesh.y * 2 ** depth;
      // Only neighbours drawn coarser than this mesh matter; one drawn at lod >= D + maxDepth
      // cannot be (finer regions are drawn at most maxDepth lods up).
      this.#finerBelow = D;
      for (let side = 0; side < 4; side++) {
        // Sides: 0 v = vMin (j fixed, u increasing), 1 u = uMax, 2 v = vMax, 3 u = uMin.
        const alongU = side === 0 || side === 2;
        const fixed =
          side === 0 ? ry * cs : side === 1 ? (rx + 1) * cs : side === 2 ? (ry + 1) * cs : rx * cs;
        const base = alongU ? rx * cs : ry * cs;
        // The skirt side under this line when it is the mesh's own edge.
        let skirtSide = -1;
        if (this.#skirt) {
          if (alongU) skirtSide = fixed === 0 ? 0 : fixed === cells ? 2 : -1;
          else skirtSide = fixed === cells ? 1 : fixed === 0 ? 3 : -1;
        }
        const vertexAt = (e: number): number => (alongU ? fixed * res + e : e * res + fixed);
        const skirtAt = (e: number): number =>
          skirtSide === 0
            ? grid + e
            : skirtSide === 1
              ? grid + res + e
              : skirtSide === 2
                ? grid + 2 * res + (cells - e)
                : grid + 3 * res + (cells - e);
        this.#onFound = (e, f0, f1) => {
          if (e.drawnLod >= D) return;
          const step = 2 ** Math.min(D - e.drawnLod, maxDepth);
          const e0 = base + Math.round(f0 * cs);
          const e1 = base + Math.round(f1 * cs);
          for (let k = e0; k <= e1; k++) {
            const a = Math.floor(k / step) * step;
            if (a === k) continue;
            const t = (k - a) / step;
            m.set(vertexAt(k), vertexAt(a), vertexAt(a + step), t);
            if (skirtSide >= 0) m.set(skirtAt(k), skirtAt(a), skirtAt(a + step), t);
          }
        };
        this.#walkSide(region, side);
      }
    }
    return m.targets.length > 0 ? m.pack() : null;
  }

  #walkSides(region: ChunkId): void {
    for (let side = 0; side < 4; side++) this.#walkSide(region, side);
  }

  /** Calls `#onFound` for every drawn region across `side` of `region`, with its edge range. */
  #walkSide(region: ChunkId, side: number): void {
    const b = chunkUvBounds(region);
    this.#face = region.face;
    this.#side = side;
    this.#uMin = b.uMin;
    this.#uMax = b.uMax;
    this.#vMin = b.vMin;
    this.#vMax = b.vMax;
    this.#regionLod = region.lod;
    this.#walk(0, 1, region.lod);
  }

  #walk(f0: number, f1: number, l: number): void {
    const f = (f0 + f1) / 2;
    const side = this.#side;
    const face =
      side === 0 || side === 2
        ? locate(
            this.#face,
            this.#uMin + (this.#uMax - this.#uMin) * f,
            side === 0 ? this.#vMin - LOOKUP_EPS : this.#vMax + LOOKUP_EPS,
          )
        : locate(
            this.#face,
            side === 1 ? this.#uMax + LOOKUP_EPS : this.#uMin - LOOKUP_EPS,
            this.#vMin + (this.#vMax - this.#vMin) * f,
          );
    const u = UV[0] as number;
    const v = UV[1] as number;
    const key = regionKey(face, l, cellIndex(u, l), cellIndex(v, l));
    let found = this.#drawn.get(key);
    // At the region's own lod, an ancestor of the neighbour may be the drawn region.
    for (let d = l - 1; found === undefined && l === this.#regionLod && d >= 0; d--) {
      found = this.#drawn.get(regionKey(face, d, cellIndex(u, d), cellIndex(v, d)));
    }
    if (found !== undefined) {
      this.#onFound(found, f0, f1);
      return;
    }
    if (l >= this.#maxLod || !this.#hasFiner.has(key)) return;
    if (this.#finerBelow >= 0 && l + 1 - this.#maxDepth >= this.#finerBelow) return;
    this.#walk(f0, f, l + 1);
    // Walk state is per side and not changed by the recursion.
    this.#walk(f, f1, l + 1);
  }
}

/**
 * Edge morphs of every mesh of the drawn cover `pieces` (see {@link EdgeMorpher}), keyed by the
 * mesh's chunk key; meshes with nothing to morph are left out.
 */
export function edgeMorphTargets(
  pieces: readonly DrawnPiece[],
  resolution: number,
  maxLod: number,
  skirt = true,
): Map<string, EdgeMorph> {
  const out = new Map<string, EdgeMorph>();
  for (const [key, m] of new EdgeMorpher(resolution, maxLod, skirt).update(pieces)) {
    if (m) out.set(key, m);
  }
  return out;
}

/** True if two morphs move the same vertices the same way. */
export function sameEdgeMorph(
  a: EdgeMorph | null | undefined,
  b: EdgeMorph | null | undefined,
): boolean {
  if (!a || !b) return !a && !b;
  if (a.targets.length !== b.targets.length) return false;
  for (let n = 0; n < a.targets.length; n++) {
    if (a.targets[n] !== b.targets[n] || a.weights[n] !== b.weights[n]) return false;
    if (a.ends[2 * n] !== b.ends[2 * n] || a.ends[2 * n + 1] !== b.ends[2 * n + 1]) return false;
  }
  return true;
}

/**
 * Replaces the morph `prev` (or none) of a mesh's attribute buffers with `next` (or none), in
 * place: the targets of `prev` get their original values back, then the targets of `next` get the
 * mix of their ends (read before any is written; integer buffers are rounded). Returns the new
 * applied state, null when nothing is morphed. `attributes` must be the same list for every call
 * on one mesh.
 */
export function applyEdgeMorph(
  attributes: readonly MorphAttribute[],
  prev: AppliedEdgeMorph | null,
  next: EdgeMorph | null,
): AppliedEdgeMorph | null {
  if (prev) {
    const t = prev.morph.targets;
    for (let ai = 0; ai < attributes.length; ai++) {
      const attr = attributes[ai] as MorphAttribute;
      restore(attr.array, attr.itemSize, t, prev.saved[ai] as Float32Array);
    }
  }
  if (!next || next.targets.length === 0) return null;
  const saved: Float32Array[] = [];
  const changed: boolean[] = [];
  for (const { array, itemSize } of attributes) {
    const original = morphAttribute(array, itemSize, next);
    saved.push(original);
    changed.push(differs(array, itemSize, next.targets, original));
  }
  return { morph: next, saved, changed };
}

function restore(
  a: MorphAttribute['array'],
  s: number,
  targets: Int32Array,
  saved: Float32Array,
): void {
  for (let n = 0; n < targets.length; n++) {
    const o = (targets[n] as number) * s;
    if (o >= a.length) continue;
    for (let c = 0; c < s; c++) a[o + c] = saved[n * s + c] as number;
  }
}

/** Whether any target's value in `a` differs from `saved`. */
function differs(
  a: MorphAttribute['array'],
  s: number,
  targets: Int32Array,
  saved: Float32Array,
): boolean {
  for (let n = 0; n < targets.length; n++) {
    const o = (targets[n] as number) * s;
    if (o >= a.length) continue;
    for (let c = 0; c < s; c++) if (a[o + c] !== saved[n * s + c]) return true;
  }
  return false;
}

/** Scratch for the mixed values (written after all are read: an end may be another target). */
let MIXED = new Float64Array(0);

/** Morphs one buffer; returns the original values of the targets. */
function morphAttribute(a: MorphAttribute['array'], s: number, morph: EdgeMorph): Float32Array {
  const { targets, ends, weights } = morph;
  // Every buffer type here (Float32, Int16, Uint8, ...) holds values a Float32 keeps exactly.
  const keep = new Float32Array(targets.length * s);
  if (MIXED.length < keep.length) MIXED = new Float64Array(keep.length * 2);
  const mixed = MIXED;
  const integer = !(a instanceof Float32Array);
  const len = a.length;
  for (let n = 0; n < targets.length; n++) {
    const o = (targets[n] as number) * s;
    const oa = (ends[2 * n] as number) * s;
    const ob = (ends[2 * n + 1] as number) * s;
    const w = weights[n] as number;
    // Skirt targets of a mesh without a skirt: nothing to move.
    if (o >= len || oa >= len || ob >= len) {
      mixed[n * s] = NaN;
      continue;
    }
    for (let c = 0; c < s; c++) {
      keep[n * s + c] = a[o + c] as number;
      const v = (a[oa + c] as number) * (1 - w) + (a[ob + c] as number) * w;
      mixed[n * s + c] = integer ? Math.round(v) : v;
    }
  }
  for (let n = 0; n < targets.length; n++) {
    if (Number.isNaN(mixed[n * s])) continue;
    const o = (targets[n] as number) * s;
    for (let c = 0; c < s; c++) a[o + c] = mixed[n * s + c] as number;
  }
  return keep;
}

/**
 * Unchanged bytes worth uploading to save a buffer call (~4 us each, headless Chromium): ranges
 * closer than this are joined. A border along the rows' ends is one short range per row in the
 * large attributes (a row of positions is ~400 bytes), and joined in the 2-byte ones.
 */
const RANGE_JOIN_BYTES = 256;

/**
 * Vertex ranges (`start`, `count`, ascending) that replacing morph `prev` by `next` changes, for
 * partial uploads of an attribute with `bytesPerVertex` (M3-23: the changed parts of the changed
 * rows, not everything from the first to the last one).
 */
export function morphUpdateRanges(
  prev: EdgeMorph | null,
  next: EdgeMorph | null,
  bytesPerVertex: number,
): { start: number; count: number }[] {
  const joinGap = RANGE_JOIN_BYTES / bytesPerVertex;
  const a = prev?.targets ?? NO_TARGETS;
  const b = next?.targets ?? NO_TARGETS;
  const out: { start: number; count: number }[] = [];
  let start = -1;
  let end = -1;
  // Both lists are ascending (see `MorphBuilder.pack`): walk them together.
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    const va = i < a.length ? (a[i] as number) : Infinity;
    const vb = j < b.length ? (b[j] as number) : Infinity;
    const v = Math.min(va, vb);
    if (va === v) i++;
    if (vb === v) j++;
    if (start >= 0 && v - end <= joinGap) {
      end = v;
      continue;
    }
    if (start >= 0) out.push({ start, count: end - start + 1 });
    start = v;
    end = v;
  }
  if (start >= 0) out.push({ start, count: end - start + 1 });
  return out;
}

const NO_TARGETS = new Int32Array(0);
