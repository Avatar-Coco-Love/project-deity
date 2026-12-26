import { describe, expect, it } from 'vitest';
import { chunkKey, parseChunkKey, type ChunkId } from '../../src/shared/chunk';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import { createRng } from '../../src/shared/rng';
import { createSyncChunkBuilder, type ChunkBuilder } from '../../src/world/chunkBuilder';
import { ChunkLod, type ChunkPart } from '../../src/world/chunkLod';
import type { ChunkMeshData } from '../../src/world/faceMesh';
import { LodSelector, childIds, type LodOptions, type LodView } from '../../src/world/quadtree';
import { fastExpect } from '../support/fastExpect';

const OPTIONS: LodOptions = {
  radius: 1,
  maxHeight: 0.04,
  resolution: 33,
  maxLod: 6,
  splitErrorPx: 10,
  mergeErrorPx: 7,
  maxLeaves: 64,
};

function view(pitch: number, yaw: number, distance: number, aspect = 0.6): LodView {
  const d = latLonToVec3(pitch, yaw);
  const fovY = 2 * Math.atan(Math.tan((25 * Math.PI) / 180) / Math.min(aspect, 1));
  return {
    x: d.x * distance,
    y: d.y * distance,
    z: d.z * distance,
    dirX: -d.x,
    dirY: -d.y,
    dirZ: -d.z,
    fovY,
    aspect,
    viewportHeight: 800,
  };
}

const fakeMesh = (id: ChunkId): ChunkMeshData => ({
  id,
  resolution: 2,
  positions: new Float32Array(12),
  normals: new Float32Array(12),
  indices: new Uint16Array(6),
});

interface Res {
  key: string;
  visible: boolean;
  disposed: boolean;
  parts: readonly ChunkPart[] | null;
}

/** 33 x 33 chunks: parts down to 5 lods below a chunk. */
const PART_DEPTH = 5;

function harness(builder: ChunkBuilder, cacheCapacity = 96, options = OPTIONS, parts = true) {
  const live = new Set<Res>();
  let created = 0;
  let disposed = 0;
  const lod = new ChunkLod<Res>({
    selector: new LodSelector(options),
    builder,
    cacheCapacity,
    partDepth: PART_DEPTH,
    hooks: {
      create(data) {
        created++;
        const r: Res = { key: chunkKey(data.id), visible: false, disposed: false, parts: null };
        live.add(r);
        return r;
      },
      setVisible(r, v) {
        fastExpect(r.disposed).toBe(false);
        r.visible = v;
      },
      ...(parts
        ? {
            setParts(r: Res, p: readonly ChunkPart[] | null) {
              expect(r.disposed).toBe(false);
              r.parts = p;
            },
          }
        : {}),
      dispose(r) {
        expect(r.disposed).toBe(false);
        expect(r.visible).toBe(false);
        r.disposed = true;
        disposed++;
        live.delete(r);
      },
    },
  });
  /** Keys of the resources drawn whole. */
  const visibleKeys = () =>
    [...live].filter((r) => r.visible && r.parts === null).map((r) => r.key);
  /** Every drawn region: whole chunks and the descendant regions of drawn parts. */
  const cover = (): ChunkId[] => {
    const out: ChunkId[] = [];
    for (const r of live) {
      if (!r.visible) continue;
      const id = parseChunkKey(r.key);
      if (r.parts === null) out.push(id);
      else for (const p of r.parts) out.push(partRegion(id, p));
    }
    return out;
  };
  return { lod, live, visibleKeys, cover, counts: () => ({ created, disposed }) };
}

/** The descendant chunk whose region a part of `id` draws. */
function partRegion(id: ChunkId, p: ChunkPart): ChunkId {
  return {
    face: id.face,
    lod: id.lod + p.depth,
    x: (id.x << p.depth) + p.x,
    y: (id.y << p.depth) + p.y,
  };
}

/** A builder the test releases by hand. */
function manualBuilder() {
  let wanted: ChunkId[] = [];
  let ready: ChunkId[] = [];
  const builder: ChunkBuilder = {
    setWanted(ids) {
      wanted = [...ids];
    },
    poll() {
      const out = ready.map(fakeMesh);
      ready = [];
      return out;
    },
    dispose() {
      wanted = [];
    },
  };
  return {
    builder,
    wanted: () => wanted,
    release(ids: ChunkId[]) {
      ready.push(...ids);
    },
  };
}

function overlaps(a: ChunkId, b: ChunkId): boolean {
  if (a.face !== b.face) return false;
  const [hi, lo] = a.lod >= b.lod ? [a, b] : [b, a];
  const shift = hi.lod - lo.lod;
  return hi.x >> shift === lo.x && hi.y >> shift === lo.y;
}

describe('ChunkLod', () => {
  it('requests roots first, then coarse to fine', () => {
    const m = manualBuilder();
    const { lod } = harness(m.builder);
    lod.update(view(0.2, 0.3, 1.5));
    const w = m.wanted();
    expect(w.slice(0, 6).every((id) => id.lod === 0)).toBe(true);
    for (let i = 1; i < w.length; i++) {
      expect((w[i] as ChunkId).lod).toBeGreaterThanOrEqual((w[i - 1] as ChunkId).lod);
    }
  });

  it('draws the parent over its missing children only, until all its children are built', () => {
    const m = manualBuilder();
    const { lod, visibleKeys, live } = harness(m.builder);
    const far = view(0.2, 0.3, 6);
    lod.update(far);
    expect(visibleKeys()).toEqual([]); // nothing built yet: nothing drawn, no holes drawn either
    m.release(m.wanted());
    lod.update(far);
    lod.update(far);
    expect(visibleKeys().length).toBeGreaterThan(0);
    // Zoom in step by step (building everything) until a drawn chunk refines exactly one level:
    // all 4 of its children are wanted leaves.
    let parent: ChunkId | undefined;
    let near = far;
    for (let d = 6; d > 1.07 && !parent; d *= 0.93) {
      const settled = visibleKeys().map(parseChunkKey);
      near = view(0.2, 0.3, d);
      lod.update(near);
      const wantedKeys = new Set(m.wanted().map(chunkKey));
      parent = settled.find((p) => childIds(p).every((c) => wantedKeys.has(chunkKey(c))));
      if (!parent) {
        m.release(m.wanted());
        lod.update(near);
      }
    }
    expect(parent).toBeDefined();
    if (!parent) return;
    const parentKey = chunkKey(parent);
    const res = (k: string) => [...live].find((r) => r.key === k);
    // Nothing built yet: the parent is still drawn whole.
    expect(res(parentKey)?.visible).toBe(true);
    expect(res(parentKey)?.parts).toBeNull();
    const siblings = childIds(parent);
    // Release 3 of the 4 children: they are drawn, the parent only over the 4th one's region.
    m.release(siblings.slice(0, -1));
    lod.update(near);
    let vis = new Set(visibleKeys());
    for (const s of siblings.slice(0, -1)) expect(vis.has(chunkKey(s))).toBe(true);
    const last = siblings[3] as ChunkId;
    expect(res(parentKey)?.visible).toBe(true);
    expect(res(parentKey)?.parts).toEqual([
      { depth: 1, x: last.x - parent.x * 2, y: last.y - parent.y * 2 },
    ]);
    expect(lod.stats.parts).toBe(1);
    m.release([last]);
    lod.update(near);
    vis = new Set(visibleKeys());
    for (const s of siblings) expect(vis.has(chunkKey(s))).toBe(true);
    expect(res(parentKey)?.visible).toBe(false);
    expect(res(parentKey)?.parts).toBeNull(); // reset to whole for its next use
    expect(lod.stats.parts).toBe(0);
  });

  it('without part support, a missing child is drawn as nothing (never overlapping)', () => {
    const m = manualBuilder();
    const { lod, visibleKeys } = harness(m.builder, 96, OPTIONS, false);
    const v = view(0.3, -0.4, 1.6);
    const sel = new LodSelector(OPTIONS).select(v);
    const leaf = sel.leaves.find((id) => id.lod >= 2) as ChunkId;
    lod.update(v);
    m.release(m.wanted().filter((id) => chunkKey(id) !== chunkKey(leaf)));
    lod.update(v);
    expect(new Set(visibleKeys())).toEqual(
      new Set(sel.leaves.map(chunkKey).filter((k) => k !== chunkKey(leaf))),
    );
    expect(lod.stats.holes).toBe(1);
    expect(lod.stats.parts).toBe(0);
  });

  it('falls back per child: a missing leaf never swaps its built neighbours for a root', () => {
    for (const [pitch, dist] of [
      [0.35, 1.5],
      [0.17, 1.08],
      [(84 * Math.PI) / 180, 1.3],
    ] as const) {
      const v = view(pitch, 0.5, dist);
      const sel = new LodSelector(OPTIONS).select(v);
      // Only roots and leaves are built, so the ancestors of a missing leaf are uncached.
      const deepest = sel.leaves.reduce((a, b) => (b.lod > a.lod ? b : a));
      const shallow = sel.leaves.find((id) => id.lod <= PART_DEPTH && id.lod >= 2);
      for (const leaf of shallow ? [deepest, shallow] : [deepest]) {
        const m = manualBuilder();
        const { lod, visibleKeys, cover } = harness(m.builder);
        lod.update(v);
        // Build the roots and every leaf but one (and none of its ancestors).
        m.release(m.wanted().filter((id) => id.lod === 0 || !overlaps(id, leaf)));
        lod.update(v);
        let stats = lod.update(v);
        const others = sel.leaves.map(chunkKey).filter((k) => k !== chunkKey(leaf));
        expect(new Set(visibleKeys())).toEqual(new Set(others));
        if (leaf.lod <= PART_DEPTH) {
          // The root draws only the missing leaf's region.
          expect(stats.parts).toBe(1);
          expect(stats.holes).toBe(0);
          expect(cover().map(chunkKey).sort()).toEqual([...others, chunkKey(leaf)].sort());
        } else {
          // Too deep for a root part: a hole, and the ancestor 5 lods up is queued first.
          expect(stats.holes).toBe(1);
          const anchor = m.wanted()[0] as ChunkId;
          expect(anchor.lod).toBe(leaf.lod - PART_DEPTH);
          expect(overlaps(anchor, leaf)).toBe(true);
          m.release([anchor]);
          stats = lod.update(v);
          expect(stats.holes).toBe(0);
          expect(stats.parts).toBe(1);
          expect(new Set(visibleKeys())).toEqual(new Set(others));
        }
        m.release([leaf]);
        stats = lod.update(v);
        expect(new Set(visibleKeys())).toEqual(new Set(sel.leaves.map(chunkKey)));
        expect(stats.parts).toBe(0);
      }
    }
  });

  it('never collapses the drawn set while rotating (1.5R, 1.08R, near a pole)', () => {
    const scenarios = [
      { pitch: 0.35, dist: 1.5, rate: 0.03 },
      { pitch: 0.17, dist: 1.08, rate: 0.008 },
      { pitch: (84 * Math.PI) / 180, dist: 1.3, rate: 0.04 },
    ];
    for (const sc of scenarios) {
      // A builder slower than the rotation needs: 3 chunks per frame.
      const { lod, cover } = harness(
        createSyncChunkBuilder(fakeMesh, { maxPerPoll: 3, budgetMs: 1e9 }),
        192,
      );
      const at = (yaw: number) => view(sc.pitch, yaw, sc.dist);
      let stats = lod.update(at(0));
      for (let i = 0; i < 200 && stats.pending > 0; i++) stats = lod.update(at(0));
      expect(stats.drawn).toBe(stats.selected);
      let minRatio = 1;
      for (let f = 1; f <= 150; f++) {
        const prev = stats.drawn;
        stats = lod.update(at(sc.rate * f));
        const pieces = cover();
        // No root is ever drawn whole over built detail, and the drawn set never collapses.
        expect([...lod.drawnKeys].some((k) => parseChunkKey(k).lod === 0)).toBe(false);
        expect(stats.drawn).toBeGreaterThan(prev * 0.8);
        expect(stats.holes).toBeLessThanOrEqual(2);
        expect(pieces.length).toBe(stats.drawn + stats.parts);
        expect(pieces.length).toBeLessThanOrEqual(OPTIONS.maxLeaves);
        minRatio = Math.min(minRatio, stats.drawn / stats.selected);
      }
      expect(minRatio).toBeGreaterThan(0.5);
    }
  });

  it('keeps the finer chunks of a missing coarse leaf until it is built (zooming out)', () => {
    const m = manualBuilder();
    const { lod, visibleKeys, cover } = harness(m.builder, 400);
    const near = view(0.3, 0.2, 1.15);
    const mirror = new LodSelector(OPTIONS);
    mirror.select(near);
    for (let i = 0; i < 10; i++) {
      lod.update(near);
      m.release(m.wanted());
    }
    lod.update(near);
    const fine = new Set(visibleKeys());
    expect(fine.size).toBeGreaterThan(30);
    // Zoom out: nothing new built yet, the fine chunks stay (within the cap) instead of a root.
    const far = view(0.3, 0.2, 2.2);
    const farSel = mirror.select(far);
    const stats = lod.update(far);
    const vis = visibleKeys();
    const kept = vis.filter((k) => fine.has(k));
    expect(kept.length).toBeGreaterThan(10);
    // Everything else drawn whole is a built leaf of the new selection, or the root of a face
    // where nothing finer is built (it hides nothing that was drawn).
    const keptFaces = new Set(kept.map((k) => parseChunkKey(k).face));
    for (const k of vis) {
      if (fine.has(k) || farSel.leafKeys.has(k)) continue;
      const id = parseChunkKey(k);
      expect(id.lod).toBe(0);
      expect(keptFaces.has(id.face)).toBe(false);
    }
    expect(stats.holes).toBe(0);
    expect(cover().length).toBeLessThanOrEqual(OPTIONS.maxLeaves);
    expect(stats.drawn + stats.parts).toBeLessThanOrEqual(OPTIONS.maxLeaves);
    for (let i = 0; i < 10; i++) {
      m.release(m.wanted());
      lod.update(far);
    }
    expect(lod.stats.pending).toBe(0);
    expect(lod.stats.drawn).toBe(lod.stats.selected);
  });

  it('draws a non-overlapping set within the leaf cap on every frame, every built leaf whole', () => {
    const { lod, cover, visibleKeys, live } = harness(
      createSyncChunkBuilder(fakeMesh, { maxPerPoll: 2, budgetMs: 1e9 }),
    );
    const mirror = new LodSelector(OPTIONS); // same views, same hysteresis: same selection
    const rng = createRng('path-overlap');
    let pitch = 0;
    let yaw = 0;
    let dist = 3;
    let partFrames = 0;
    for (let f = 0; f < 600; f++) {
      if (rng.next() < 0.02) dist = Math.exp(rng.float(Math.log(1.07), Math.log(6))); // jumps
      pitch = Math.max(-1.45, Math.min(1.45, pitch + rng.float(-0.05, 0.05)));
      yaw += rng.float(-0.08, 0.08);
      dist = Math.max(1.07, Math.min(6, dist * Math.exp(rng.float(-0.06, 0.06))));
      const v = view(pitch, yaw, dist);
      const sel = mirror.select(v);
      const stats = lod.update(v);
      const pieces = cover();
      if (stats.parts > 0) partFrames++;
      expect(pieces.length).toBe(stats.drawn + stats.parts);
      expect(pieces.length).toBeLessThanOrEqual(OPTIONS.maxLeaves);
      expect(stats.selected).toBe(sel.leaves.length);
      let overlapping = 0; // one `expect` per frame: per pair they take most of the time
      for (let i = 0; i < pieces.length; i++) {
        for (let j = i + 1; j < pieces.length; j++) {
          if (overlaps(pieces[i] as ChunkId, pieces[j] as ChunkId)) overlapping++;
        }
      }
      expect(overlapping).toBe(0);
      // Every selected leaf that is built is drawn whole.
      const whole = new Set(visibleKeys());
      const cached = new Set([...live].map((r) => r.key));
      for (const id of sel.leaves) {
        if (cached.has(chunkKey(id))) fastExpect(whole.has(chunkKey(id))).toBe(true);
      }
    }
    expect(partFrames).toBeGreaterThan(20); // the path really exercised the fallbacks
  });

  it('settles to drawing exactly the selection', () => {
    const { lod } = harness(createSyncChunkBuilder(fakeMesh, { maxPerPoll: 8, budgetMs: 1e9 }));
    const v = view(0.4, -0.7, 1.25);
    let stats = lod.update(v);
    for (let i = 0; i < 50 && stats.pending > 0; i++) stats = lod.update(v);
    stats = lod.update(v);
    expect(stats.pending).toBe(0);
    expect(stats.drawn).toBe(stats.selected);
  });

  it('keeps the cache bounded over a long random camera session (no leaks)', () => {
    const capacity = 96;
    const { lod, live, counts } = harness(
      createSyncChunkBuilder(fakeMesh, { maxPerPoll: 3, budgetMs: 1e9 }),
      capacity,
    );
    const rng = createRng('long-session');
    let pitch = 0;
    let yaw = 0;
    let dist = 3;
    let maxCached = 0;
    for (let f = 0; f < 6000; f++) {
      // Random walk with occasional jumps (teleports, fast flings and zooms).
      if (rng.next() < 0.01) {
        pitch = rng.float(-1.45, 1.45);
        yaw = rng.float(-Math.PI, Math.PI);
        dist = Math.exp(rng.float(Math.log(1.07), Math.log(6)));
      } else {
        pitch = Math.max(-1.45, Math.min(1.45, pitch + rng.float(-0.03, 0.03)));
        yaw += rng.float(-0.05, 0.05);
        dist = Math.max(1.07, Math.min(6, dist * Math.exp(rng.float(-0.05, 0.05))));
      }
      const stats = lod.update(view(pitch, yaw, dist));
      maxCached = Math.max(maxCached, stats.cached);
      expect(stats.cached).toBe(live.size);
      expect(stats.cached).toBeLessThanOrEqual(capacity + OPTIONS.maxLeaves + 6);
    }
    const { created, disposed } = counts();
    expect(created).toBeGreaterThan(capacity * 3); // the session really churned the cache
    expect(created - disposed).toBe(live.size);
    expect(maxCached).toBeLessThanOrEqual(capacity + OPTIONS.maxLeaves + 6);
    lod.dispose();
    expect(live.size).toBe(0);
    expect(counts().disposed).toBe(created);
    // Close to 5 s with four suites at once on one machine.
  }, 30_000);

  it('invalidate rebuilds every cached chunk in place without holes', () => {
    const m = manualBuilder();
    const { lod, visibleKeys, counts, live } = harness(m.builder);
    const v = view(0.3, -0.4, 1.6);
    for (let i = 0; i < 30; i++) {
      lod.update(v);
      m.release(m.wanted());
    }
    lod.update(v);
    const settled = new Set(visibleKeys());
    expect(settled.size).toBeGreaterThan(6);
    expect(m.wanted()).toEqual([]);
    const cached = lod.cachedCount;
    const before = counts();
    lod.invalidate();
    expect(lod.staleCount).toBe(cached);
    lod.update(v);
    // Every drawn chunk and root is requested again (roots first, coarse to fine).
    const wanted = m.wanted();
    expect(wanted.slice(0, 6).every((id) => id.lod === 0)).toBe(true);
    for (const k of settled) expect(wanted.map(chunkKey)).toContain(k);
    // Release them a few at a time: the drawn set never changes, nothing disappears.
    while (m.wanted().length > 0) {
      m.release(m.wanted().slice(0, 5));
      lod.update(v);
      expect(new Set(visibleKeys())).toEqual(settled);
    }
    expect(lod.staleCount).toBe(0);
    const after = counts();
    expect(after.created - before.created).toBe(after.disposed - before.disposed);
    expect(live.size).toBe(lod.cachedCount);
  });

  it('invalidate with a predicate rebuilds only those, and tells when the drawn ones are done', () => {
    const m = manualBuilder();
    const { lod, visibleKeys, counts } = harness(m.builder);
    const v = view(0.3, -0.4, 1.6);
    for (let i = 0; i < 30; i++) {
      lod.update(v);
      m.release(m.wanted());
    }
    lod.update(v);
    const drawn = visibleKeys();
    const affected = new Set([drawn[0] as string, '5/0/0/0']);
    const before = counts().created;
    lod.invalidate((id) => affected.has(chunkKey(id)));
    lod.invalidate((id) => chunkKey(id) === drawn[0]); // adds to what already waits
    expect(lod.staleCount).toBe(2);
    expect(lod.staleDrawnCount).toBe(1);
    lod.update(v);
    expect(new Set(m.wanted().map(chunkKey))).toEqual(affected);
    m.release(m.wanted());
    lod.update(v);
    expect(lod.staleDrawnCount).toBe(0);
    expect(counts().created).toBe(before + 2);
    expect(new Set(visibleKeys())).toEqual(new Set(drawn));
  });
});
