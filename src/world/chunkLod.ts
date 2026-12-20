/**
 * LOD manager core: turns a {@link LodSelection} into a set of chunk resources to draw, without
 * knowing what a resource is (three.js meshes in `render/planetLod.ts`, plain records in tests).
 * Pure, no three.js. See docs/ARCHITECTURE.md, "Rendering and camera" (LOD).
 *
 * Each {@link ChunkLod.update}:
 * 1. selects the wanted leaves ({@link LodSelector});
 * 2. asks the {@link ChunkBuilder} for the leaves (and face roots) not yet cached, coarse lods first;
 * 3. caches the meshes the builder returns (resources are created through the hooks);
 * 4. resolves what to draw: every selected leaf that is built; a split node whose children are not
 *    all ready is drawn itself if it is built (the parent stays visible until all its children are
 *    built), else the nearest built ancestor is. The drawn set never overlaps and never has more
 *    chunks than the selection, so the leaf cap is also a cap on draw calls and triangles;
 * 5. shows/hides resources and trims the LRU cache, never evicting drawn chunks or face roots.
 *
 * {@link ChunkLod.invalidate} (M2-04, overlay switching) marks every cached chunk stale: stale
 * chunks keep being drawn but are requested again like missing ones (same order), and each is
 * swapped for its rebuilt mesh in place, so the planet refreshes coarse-to-fine with no holes.
 */

import { chunkKey, type ChunkId } from '../shared/chunk';
import type { ChunkBuilder } from './chunkBuilder';
import type { ChunkMeshData } from './faceMesh';
import { LruCache } from './lruCache';
import { childIds, parentId, rootIds, type LodSelector, type LodView } from './quadtree';

/** Keys of the 6 face roots, never evicted. */
const ROOT_KEYS: ReadonlySet<string> = new Set(rootIds().map(chunkKey));

/** How the manager creates, shows and frees a renderable chunk. */
export interface ChunkResourceHooks<R> {
  create(data: ChunkMeshData): R;
  setVisible(resource: R, visible: boolean): void;
  dispose(resource: R): void;
}

/** Options for {@link ChunkLod}. */
export interface ChunkLodOptions<R> {
  readonly selector: LodSelector;
  readonly builder: ChunkBuilder;
  readonly hooks: ChunkResourceHooks<R>;
  /** LRU capacity in chunks (drawn chunks and the 6 roots may exceed it; they are never evicted). */
  readonly cacheCapacity: number;
}

/** Counters from the last {@link ChunkLod.update}. */
export interface ChunkLodStats {
  /** Leaves selected (the target). */
  readonly selected: number;
  /** Chunks drawn (<= selected). */
  readonly drawn: number;
  /** Chunks in the cache (live resources). */
  readonly cached: number;
  /** Chunks still missing from the selection, queued with the builder. */
  readonly pending: number;
  /** Chunks received from the builder in this update. */
  readonly built: number;
  /** True if the selection hit its leaf cap. */
  readonly capped: boolean;
}

/** Quadtree LOD over the cube-sphere, generic over the chunk resource type `R`. */
export class ChunkLod<R> {
  readonly #selector: LodSelector;
  readonly #builder: ChunkBuilder;
  readonly #hooks: ChunkResourceHooks<R>;
  readonly #cache: LruCache<string, R>;
  #drawn = new Set<string>();
  /** Cached chunks built from outdated inputs (see {@link invalidate}). */
  #stale = new Set<string>();
  #stats: ChunkLodStats = { selected: 0, drawn: 0, cached: 0, pending: 0, built: 0, capped: false };

  constructor(options: ChunkLodOptions<R>) {
    this.#selector = options.selector;
    this.#builder = options.builder;
    this.#hooks = options.hooks;
    this.#cache = new LruCache<string, R>(options.cacheCapacity, (_k, r) => this.#hooks.dispose(r));
  }

  get stats(): ChunkLodStats {
    return this.#stats;
  }

  /** Keys of the chunks currently drawn. */
  get drawnKeys(): ReadonlySet<string> {
    return this.#drawn;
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

  /**
   * Marks every cached chunk outdated (the builder's inputs changed). They stay drawn until their
   * rebuilt meshes arrive, and are re-requested in the usual priority order.
   */
  invalidate(): void {
    this.#stale = new Set(this.#cache.keys());
  }

  /** Runs one frame of LOD management for `view`. */
  update(view: LodView): ChunkLodStats {
    const sel = this.#selector.select(view);
    const cache = this.#cache;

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
    missing.push(...leaves);
    this.#builder.setWanted(missing);

    // 3. Collect finished meshes.
    const results = this.#builder.poll();
    for (const data of results) {
      const key = chunkKey(data.id);
      const replacing = stale.has(key) && cache.has(key);
      if (cache.has(key) && !replacing) continue; // duplicate from an in-flight request
      stale.delete(key);
      const r = this.#hooks.create(data);
      // A rebuilt stale chunk takes over its predecessor's visibility; the old one is hidden and
      // then disposed by the cache when replaced.
      const show = replacing && this.#drawn.has(key);
      if (show) this.#hooks.setVisible(cache.peek(key) as R, false);
      this.#hooks.setVisible(r, show);
      cache.set(key, r);
    }

    // 4. Resolve the drawn set: a non-overlapping cover of the visible selection.
    const resolve = (id: ChunkId): string[] | null => {
      const key = chunkKey(id);
      if (sel.leafKeys.has(key)) return cache.has(key) ? [key] : null;
      if (!sel.splitKeys.has(key)) return []; // culled
      const parts: string[] = [];
      let complete = true;
      for (const c of childIds(id)) {
        const p = resolve(c);
        if (p === null) {
          complete = false;
          break;
        }
        parts.push(...p);
      }
      if (complete) return parts;
      return cache.has(key) ? [key] : null;
    };
    const drawn = new Set<string>();
    for (const root of rootIds()) {
      for (const k of resolve(root) ?? []) drawn.add(k);
    }

    // 5. Visibility, recency, eviction.
    for (const k of this.#drawn) {
      if (!drawn.has(k)) {
        const r = cache.peek(k);
        if (r !== undefined) this.#hooks.setVisible(r, false);
      }
    }
    for (const k of drawn) {
      if (!this.#drawn.has(k)) this.#hooks.setVisible(cache.peek(k) as R, true);
    }
    // Touch ancestors of the selection (likely merge targets), then what is drawn.
    for (const id of sel.leaves) {
      for (let p = parentId(id); p; p = parentId(p)) cache.get(chunkKey(p));
    }
    for (const k of drawn) cache.get(k);
    this.#drawn = drawn;
    cache.trim((k) => drawn.has(k) || ROOT_KEYS.has(k));
    if (stale.size > 0) {
      for (const k of stale) if (!cache.has(k)) stale.delete(k);
    }

    this.#stats = {
      selected: sel.leaves.length,
      drawn: drawn.size,
      cached: cache.size,
      pending: Math.max(0, missing.length - results.length),
      built: results.length,
      capped: sel.capped,
    };
    return this.#stats;
  }

  /** Disposes every cached resource and the builder. */
  dispose(): void {
    for (const k of this.#drawn) {
      const r = this.#cache.peek(k);
      if (r !== undefined) this.#hooks.setVisible(r, false);
    }
    this.#cache.clear();
    this.#drawn = new Set();
    this.#stale = new Set();
    this.#builder.dispose();
  }
}
