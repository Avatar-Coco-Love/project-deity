/**
 * LOD manager core: turns a {@link LodSelection} into a set of chunk resources to draw, without
 * knowing what a resource is (three.js meshes in `render/planetLod.ts`, plain records in tests).
 * Pure, no three.js. See docs/ARCHITECTURE.md, "Rendering and camera" (Quadtree LOD).
 *
 * Each {@link ChunkLod.update}:
 * 1. selects the wanted leaves ({@link LodSelector});
 * 2. asks the {@link ChunkBuilder} for the face roots and leaves not yet cached, coarse lods first
 *    (preceded by the ancestor `partDepth` lods up of any missing leaf that has no cached
 *    fallback that close), then (M3-19 build-ahead) the leaves of a second selection with widened culling that lie just
 *    outside the view, built but not drawn until they come into view;
 * 3. caches the meshes the builder returns (resources are created through the hooks);
 * 4. resolves what to draw (M3-19): every selected leaf that is built is drawn whole; a missing
 *    leaf falls back on its own region only, never on its siblings':
 *    - to its descendants drawn in the previous frame, if any are still cached (zooming out: the
 *      children stay until the parent is built), the rest of its region as below;
 *    - else to the matching part of its nearest cached ancestor ({@link ChunkPart}: the
 *      ancestor's triangles over that region only, one contiguous index range thanks to the
 *      Morton cell order of `faceMesh.ts`), when the ancestor is at most `partDepth` lods up;
 *    - else nothing (a hole: the sky pass shows sea there).
 *    Four sibling parts of the same ancestor merge into one part of their parent (and into the
 *    whole ancestor one level up: zooming in, the parent stays until all its children are built).
 *    Drawn chunks and parts never overlap, and there are never more of them than `maxDrawn` (the
 *    leaf cap), so it also caps draw calls; a part has fewer triangles than a chunk;
 * 5. shows/hides resources and trims the LRU cache, never evicting drawn chunks or face roots
 *    (build-ahead chunks are touched first, so they are the first to go when the cache is full).
 *
 * {@link ChunkLod.invalidate} (M2-04, overlay switching) marks every cached chunk stale: stale
 * chunks keep being drawn but are requested again like missing ones (same order), and each is
 * swapped for its rebuilt mesh in place, so the planet refreshes coarse-to-fine with no holes.
 */

import { chunkKey, parseChunkKey, type ChunkId } from '../shared/chunk';
import type { ChunkBuilder } from './chunkBuilder';
import type { ChunkMeshData, ChunkPart } from './faceMesh';
import { LruCache } from './lruCache';
import { childIds, parentId, rootIds, type LodSelector, type LodView } from './quadtree';

export type { ChunkPart } from './faceMesh';

/** Build-ahead (M3-19): a second selection with widened culling, built but not drawn. */
export interface ChunkPrefetchOptions {
  /** A selector of its own (its hysteresis state must not mix with the drawn selection's). */
  readonly selector: LodSelector;
  /** Multiplies the horizon limit and the view-cone half-angle ({@link LodView.cullScale}). */
  readonly cullScale: number;
}

/** Keys of the 6 face roots, never evicted. */
const ROOT_KEYS: ReadonlySet<string> = new Set(rootIds().map(chunkKey));

/** How the manager creates, shows and frees a renderable chunk. */
export interface ChunkResourceHooks<R> {
  create(data: ChunkMeshData): R;
  setVisible(resource: R, visible: boolean): void;
  /**
   * Draws only `parts` of the resource (a fallback for missing descendants), or the whole of it
   * (null). Called before `setVisible(r, true)` and whenever the parts change; a resource is
   * always reset to whole (null) before it is drawn whole again. Optional: without it no part is
   * ever drawn (`partDepth` is treated as 0).
   */
  setParts?(resource: R, parts: readonly ChunkPart[] | null): void;
  dispose(resource: R): void;
}

/** Options for {@link ChunkLod}. */
export interface ChunkLodOptions<R> {
  readonly selector: LodSelector;
  readonly builder: ChunkBuilder;
  readonly hooks: ChunkResourceHooks<R>;
  /** LRU capacity in chunks (drawn chunks and the 6 roots may exceed it; they are never evicted). */
  readonly cacheCapacity: number;
  /** Build-ahead of chunks just outside the view (M3-19). Default: none. */
  readonly prefetch?: ChunkPrefetchOptions;
  /**
   * Deepest {@link ChunkPart} a chunk can draw (`chunkPartMaxDepth(resolution)`: 5 for 33 x 33).
   * Default 0: no parts (a missing leaf with no drawable fallback is a hole).
   */
  readonly partDepth?: number;
  /** Most chunks and parts drawn at once (draw calls). Default: the selector's `maxLeaves`. */
  readonly maxDrawn?: number;
}

/** Counters from the last {@link ChunkLod.update}. */
export interface ChunkLodStats {
  /** Leaves selected (the target). */
  readonly selected: number;
  /** Chunks drawn whole. */
  readonly drawn: number;
  /** Parts of chunks drawn as a fallback for missing leaves (one draw call each). */
  readonly parts: number;
  /** Regions of missing leaves drawn as nothing (no usable fallback was cached). */
  readonly holes: number;
  /** Chunks in the cache (live resources). */
  readonly cached: number;
  /** Chunks still missing from the selection (and roots), queued with the builder. */
  readonly pending: number;
  /** Build-ahead chunks (just outside the view) queued with the builder after `pending`. */
  readonly prefetch: number;
  /** Chunks received from the builder in this update. */
  readonly built: number;
  /** True if the selection hit its leaf cap. */
  readonly capped: boolean;
}

/** One piece of the drawn cover: a whole chunk, a part of an ancestor, or a hole. */
type Piece =
  | { readonly kind: 'whole'; readonly key: string }
  | { readonly kind: 'part'; readonly anc: ChunkId; readonly id: ChunkId }
  | { readonly kind: 'hole' };

const HOLE: Piece = { kind: 'hole' };

function samePart(a: readonly ChunkPart[] | undefined, b: readonly ChunkPart[] | undefined) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const p = a[i] as ChunkPart;
    const q = b[i] as ChunkPart;
    if (p.depth !== q.depth || p.x !== q.x || p.y !== q.y) return false;
  }
  return true;
}

/** Quadtree LOD over the cube-sphere, generic over the chunk resource type `R`. */
export class ChunkLod<R> {
  readonly #selector: LodSelector;
  readonly #builder: ChunkBuilder;
  readonly #hooks: ChunkResourceHooks<R>;
  readonly #cache: LruCache<string, R>;
  readonly #prefetch: ChunkPrefetchOptions | undefined;
  readonly #partDepth: number;
  readonly #maxDrawn: number;
  /** Chunks drawn whole. */
  #drawn = new Set<string>();
  /** Chunks drawn in parts, with their parts (sorted, so changes are cheap to detect). */
  #partial = new Map<string, readonly ChunkPart[]>();
  /** Cached chunks built from outdated inputs (see {@link invalidate}). */
  #stale = new Set<string>();
  #stats: ChunkLodStats = {
    selected: 0,
    drawn: 0,
    parts: 0,
    holes: 0,
    cached: 0,
    pending: 0,
    prefetch: 0,
    built: 0,
    capped: false,
  };

  constructor(options: ChunkLodOptions<R>) {
    this.#selector = options.selector;
    this.#builder = options.builder;
    this.#hooks = options.hooks;
    this.#prefetch = options.prefetch;
    this.#partDepth = options.hooks.setParts ? Math.max(0, options.partDepth ?? 0) : 0;
    this.#maxDrawn = options.maxDrawn ?? options.selector.options.maxLeaves;
    this.#cache = new LruCache<string, R>(options.cacheCapacity, (_k, r) => this.#hooks.dispose(r));
  }

  get stats(): ChunkLodStats {
    return this.#stats;
  }

  /** Keys of the chunks currently drawn whole. */
  get drawnKeys(): ReadonlySet<string> {
    return this.#drawn;
  }

  /** Chunks currently drawn in parts (fallbacks for missing leaves), with their parts. */
  get partialChunks(): ReadonlyMap<string, readonly ChunkPart[]> {
    return this.#partial;
  }

  /** Number of live resources (cached chunks). */
  get cachedCount(): number {
    return this.#cache.size;
  }

  /** Number of cached chunks still waiting to be rebuilt after {@link invalidate}. */
  get staleCount(): number {
    let n = 0;
    for (const k of this.#stale) if (this.#cache.has(k)) n++;
    return n;
  }

  /** Number of chunks drawn now, whole or in parts, that wait to be rebuilt. */
  get staleDrawnCount(): number {
    let n = 0;
    for (const k of this.#stale) if (this.#drawn.has(k) || this.#partial.has(k)) n++;
    return n;
  }

  /**
   * Marks every cached chunk outdated (the builder's inputs changed), or only those for which
   * `affects` is true (M4-04: terrain edits). They stay drawn until their
   * rebuilt meshes arrive, and are re-requested in the usual priority order.
   */
  invalidate(affects?: (id: ChunkId) => boolean): void {
    for (const k of this.#cache.keys()) {
      if (!affects || affects(parseChunkKey(k))) this.#stale.add(k);
    }
  }

  /** Runs one frame of LOD management for `view`. */
  update(view: LodView): ChunkLodStats {
    const sel = this.#selector.select(view);
    const cache = this.#cache;
    const hooks = this.#hooks;

    // 2. Queue what is missing: roots first (the fallback of last resort), then coarse to fine.
    const stale = this.#stale;
    const needs = (id: ChunkId): boolean => {
      const k = chunkKey(id);
      return !cache.has(k) || stale.has(k);
    };
    const missing: ChunkId[] = rootIds().filter(needs);
    const leaves = sel.leaves
      .filter(needs)
      .sort(
        (a, b) =>
          a.lod - b.lod || (sel.errors.get(chunkKey(b)) ?? 0) - (sel.errors.get(chunkKey(a)) ?? 0),
      );
    // A missing leaf with no cached ancestor within `partDepth` lods would be a hole: queue that
    // ancestor first (lod 1 for lod-6 leaves with 33 x 33 chunks; once built, ancestors of the
    // selection are kept warm by the LRU touches below).
    const depth = this.#partDepth;
    const anchors = new Map<string, ChunkId>();
    for (const id of leaves) {
      if (id.lod <= depth) continue;
      let anchor: ChunkId | undefined;
      let found = false;
      for (let p = parentId(id); p && !found; p = parentId(p)) {
        if (id.lod - p.lod > depth) break;
        found = cache.has(chunkKey(p));
        anchor = p;
      }
      if (!found && anchor) anchors.set(chunkKey(anchor), anchor);
    }
    for (const a of anchors.values()) if (needs(a)) missing.push(a);
    missing.push(...leaves);
    const pending = missing.length;
    // Build-ahead: leaves of the widened selection that the drawn selection culls (not a leaf,
    // not split, not finer than one of its leaves), after everything visible, coarse to fine.
    const ahead: ChunkId[] = [];
    if (this.#prefetch) {
      const wideCap = this.#prefetch.selector.options.maxLeaves;
      const wide = this.#prefetch.selector.select({
        ...view,
        cullScale: this.#prefetch.cullScale,
        // A reduced drawn cap (M3-06) shrinks the build-ahead cap in proportion.
        ...(view.maxLeaves !== undefined
          ? {
              maxLeaves: Math.ceil(
                (wideCap * Math.min(view.maxLeaves, this.#selector.options.maxLeaves)) /
                  this.#selector.options.maxLeaves,
              ),
            }
          : {}),
      });
      for (const id of wide.leaves) {
        const k = chunkKey(id);
        if (sel.leafKeys.has(k) || sel.splitKeys.has(k)) continue;
        let finer = false;
        for (let p = parentId(id); p && !finer; p = parentId(p)) {
          finer = sel.leafKeys.has(chunkKey(p));
        }
        if (!finer) ahead.push(id);
      }
      ahead.sort(
        (a, b) =>
          a.lod - b.lod ||
          (wide.errors.get(chunkKey(b)) ?? 0) - (wide.errors.get(chunkKey(a)) ?? 0),
      );
      missing.push(...ahead.filter(needs));
    }
    this.#builder.setWanted(missing);

    // 3. Collect finished meshes.
    const results = this.#builder.poll();
    for (const data of results) {
      const key = chunkKey(data.id);
      const replacing = stale.has(key) && cache.has(key);
      if (cache.has(key) && !replacing) continue; // duplicate from an in-flight request
      stale.delete(key);
      const r = hooks.create(data);
      // A rebuilt stale chunk takes over its predecessor's visibility (and parts); the old one is
      // hidden and then disposed by the cache when replaced.
      const parts = replacing ? this.#partial.get(key) : undefined;
      const show = replacing && (this.#drawn.has(key) || parts !== undefined);
      if (show) hooks.setVisible(cache.peek(key) as R, false);
      if (parts) hooks.setParts?.(r, parts);
      hooks.setVisible(r, show);
      cache.set(key, r);
    }

    // 4. Resolve the drawn cover (see the module comment).
    const prevDrawn = this.#drawn;
    // Chunks drawn whole last frame (still cached), by each of their ancestors.
    const prevUnder = new Map<string, string[]>();
    for (const k of prevDrawn) {
      if (!cache.has(k)) continue;
      for (let p = parentId(parseChunkKey(k)); p; p = parentId(p)) {
        const pk = chunkKey(p);
        const list = prevUnder.get(pk);
        if (list) list.push(k);
        else prevUnder.set(pk, [k]);
      }
    }
    /** Missing leaves whose drawn-last-frame descendants are dropped to respect `maxDrawn`. */
    const noKeep = new Set<string>();
    const fallback = (anc: ChunkId | undefined, id: ChunkId): Piece => {
      if (!anc) return HOLE;
      return id.lod - anc.lod <= this.#partDepth ? { kind: 'part', anc, id } : HOLE;
    };
    /**
     * Combines the pieces of the 4 children of `id`: when every child that is not culled is a part
     * of the same ancestor, they become one part of `id` (or the whole ancestor if it is `id`).
     */
    const combine = (id: ChunkId, kids: Piece[][]): Piece[] => {
      let anc: ChunkId | undefined;
      let ok = true;
      for (const k of kids) {
        if (k.length === 0) continue; // culled
        const p = k[0] as Piece;
        if (k.length !== 1 || p.kind !== 'part' || p.id.lod !== id.lod + 1) {
          ok = false;
          break;
        }
        if (anc === undefined) anc = p.anc;
        else if (chunkKey(anc) !== chunkKey(p.anc)) {
          ok = false;
          break;
        }
      }
      if (ok && anc) {
        return chunkKey(anc) === chunkKey(id)
          ? [{ kind: 'whole', key: chunkKey(id) }]
          : [{ kind: 'part', anc, id }];
      }
      const out: Piece[] = [];
      for (const k of kids) out.push(...k);
      // Holes are only counted: sibling holes count as one region.
      return out.length > 1 && out.every((p) => p.kind === 'hole') ? [HOLE] : out;
    };
    /** Region of a missing leaf (or a descendant of one): last frame's chunks, else fallback. */
    const resolveMissing = (id: ChunkId, anc: ChunkId | undefined, leafKey: string): Piece[] => {
      const k = chunkKey(id);
      if (prevDrawn.has(k) && cache.has(k)) return [{ kind: 'whole', key: k }];
      if (noKeep.has(leafKey) || !prevUnder.has(k)) return [fallback(anc, id)];
      const a = cache.has(k) ? id : anc;
      return combine(
        id,
        childIds(id).map((c) => resolveMissing(c, a, leafKey)),
      );
    };
    const resolve = (id: ChunkId, anc: ChunkId | undefined): Piece[] => {
      const key = chunkKey(id);
      if (sel.leafKeys.has(key)) {
        if (cache.has(key)) return [{ kind: 'whole', key }];
        return resolveMissing(id, anc, key);
      }
      if (!sel.splitKeys.has(key)) return []; // culled
      const a = cache.has(key) ? id : anc;
      return combine(
        id,
        childIds(id).map((c) => resolve(c, a)),
      );
    };
    // Draw-call cap: the selector's, or the view's lower leaf cap (M3-06 ground view).
    const maxDrawn = Math.min(this.#maxDrawn, view.maxLeaves ?? Infinity);
    let pieces: Piece[];
    for (;;) {
      pieces = [];
      for (const root of rootIds()) pieces.push(...resolve(root, undefined));
      let count = 0;
      for (const p of pieces) if (p.kind !== 'hole') count++;
      if (count <= maxDrawn) break;
      // Over the cap (zooming out while rotating): stop keeping the largest group of last frame's
      // chunks under a missing leaf and resolve again. Rare; each pass removes one group.
      let worst: string | undefined;
      let worstSize = 0;
      for (const id of sel.leaves) {
        const k = chunkKey(id);
        if (cache.has(k) || noKeep.has(k)) continue;
        const n = prevUnder.get(k)?.length ?? 0;
        if (n > worstSize) {
          worst = k;
          worstSize = n;
        }
      }
      if (worst === undefined) break;
      noKeep.add(worst);
    }
    const drawn = new Set<string>();
    const partLists = new Map<string, ChunkPart[]>();
    let holes = 0;
    let partCount = 0;
    for (const p of pieces) {
      if (p.kind === 'whole') drawn.add(p.key);
      else if (p.kind === 'hole') holes++;
      else {
        const depth = p.id.lod - p.anc.lod;
        const part: ChunkPart = {
          depth,
          x: p.id.x - (p.anc.x << depth),
          y: p.id.y - (p.anc.y << depth),
        };
        const k = chunkKey(p.anc);
        const list = partLists.get(k);
        if (list) list.push(part);
        else partLists.set(k, [part]);
        partCount++;
      }
    }
    const partial = new Map<string, readonly ChunkPart[]>();
    for (const [k, list] of partLists) {
      list.sort((a, b) => a.depth - b.depth || a.y - b.y || a.x - b.x);
      partial.set(k, list);
    }

    // 5. Visibility, recency, eviction.
    const prevPartial = this.#partial;
    const isShown = (k: string, d: ReadonlySet<string>, p: ReadonlyMap<string, unknown>) =>
      d.has(k) || p.has(k);
    for (const k of [...prevDrawn, ...prevPartial.keys()]) {
      if (!isShown(k, drawn, partial)) {
        const r = cache.peek(k);
        if (r !== undefined) hooks.setVisible(r, false);
      }
    }
    for (const k of drawn) {
      const r = cache.peek(k) as R;
      if (prevPartial.has(k)) hooks.setParts?.(r, null);
      if (!isShown(k, prevDrawn, prevPartial)) hooks.setVisible(r, true);
    }
    for (const [k, parts] of partial) {
      const r = cache.peek(k) as R;
      if (!samePart(prevPartial.get(k), parts)) hooks.setParts?.(r, parts);
      if (!isShown(k, prevDrawn, prevPartial)) hooks.setVisible(r, true);
    }
    // A chunk hidden while drawn in parts goes back to whole for its next use.
    for (const k of prevPartial.keys()) {
      if (!isShown(k, drawn, partial)) {
        const r = cache.peek(k);
        if (r !== undefined) hooks.setParts?.(r, null);
      }
    }
    // Touch build-ahead chunks (first to be evicted), then ancestors of the selection (likely
    // fallbacks and merge targets), then what is drawn.
    for (const id of ahead) cache.get(chunkKey(id));
    for (const id of sel.leaves) {
      for (let p = parentId(id); p; p = parentId(p)) cache.get(chunkKey(p));
    }
    for (const k of drawn) cache.get(k);
    for (const k of partial.keys()) cache.get(k);
    this.#drawn = drawn;
    this.#partial = partial;
    cache.trim((k) => drawn.has(k) || partial.has(k) || ROOT_KEYS.has(k));
    if (stale.size > 0) {
      for (const k of stale) if (!cache.has(k)) stale.delete(k);
    }

    this.#stats = {
      selected: sel.leaves.length,
      drawn: drawn.size,
      parts: partCount,
      holes,
      cached: cache.size,
      pending: Math.max(0, pending - results.length),
      prefetch: Math.max(0, missing.length - pending),
      built: results.length,
      capped: sel.capped,
    };
    return this.#stats;
  }

  /** Disposes every cached resource and the builder. */
  dispose(): void {
    for (const k of [...this.#drawn, ...this.#partial.keys()]) {
      const r = this.#cache.peek(k);
      if (r !== undefined) this.#hooks.setVisible(r, false);
    }
    this.#cache.clear();
    this.#drawn = new Set();
    this.#partial = new Map();
    this.#stale = new Set();
    this.#builder.dispose();
  }
}
