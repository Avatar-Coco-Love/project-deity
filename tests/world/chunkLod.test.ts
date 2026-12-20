import { describe, expect, it } from 'vitest';
import { chunkKey, parseChunkKey, type ChunkId } from '../../src/shared/chunk';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import { createRng } from '../../src/shared/rng';
import { createSyncChunkBuilder, type ChunkBuilder } from '../../src/world/chunkBuilder';
import { ChunkLod } from '../../src/world/chunkLod';
import type { ChunkMeshData } from '../../src/world/faceMesh';
import { LodSelector, childIds, type LodOptions, type LodView } from '../../src/world/quadtree';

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
}

function harness(builder: ChunkBuilder, cacheCapacity = 96, options = OPTIONS) {
  const live = new Set<Res>();
  let created = 0;
  let disposed = 0;
  const lod = new ChunkLod<Res>({
    selector: new LodSelector(options),
    builder,
    cacheCapacity,
    hooks: {
      create(data) {
        created++;
        const r = { key: chunkKey(data.id), visible: false, disposed: false };
        live.add(r);
        return r;
      },
      setVisible(r, v) {
        expect(r.disposed).toBe(false);
        r.visible = v;
      },
      dispose(r) {
        expect(r.disposed).toBe(false);
        expect(r.visible).toBe(false);
        r.disposed = true;
        disposed++;
        live.delete(r);
      },
    },
  });
  const visibleKeys = () => [...live].filter((r) => r.visible).map((r) => r.key);
  return { lod, live, visibleKeys, counts: () => ({ created, disposed }) };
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

  it('keeps the parent visible until all its children are built', () => {
    const m = manualBuilder();
    const { lod, visibleKeys } = harness(m.builder);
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
    const siblings = childIds(parent);
    // Release only 3 of the 4 children.
    m.release(siblings.slice(0, -1));
    lod.update(near);
    let vis = new Set(visibleKeys());
    expect(vis.has(chunkKey(parent))).toBe(true);
    for (const s of siblings) expect(vis.has(chunkKey(s))).toBe(false);
    m.release(siblings.slice(-1));
    lod.update(near);
    vis = new Set(visibleKeys());
    expect(vis.has(chunkKey(parent))).toBe(false);
    // All 4 children replace the parent at once.
    for (const s of siblings) expect(vis.has(chunkKey(s))).toBe(true);
  });

  it('draws a non-overlapping set no larger than the selection on every frame', () => {
    const { lod, visibleKeys } = harness(
      createSyncChunkBuilder(fakeMesh, { maxPerPoll: 2, budgetMs: 1e9 }),
    );
    const rng = createRng('path-overlap');
    let pitch = 0;
    let yaw = 0;
    let dist = 3;
    for (let f = 0; f < 600; f++) {
      pitch = Math.max(-1.45, Math.min(1.45, pitch + rng.float(-0.05, 0.05)));
      yaw += rng.float(-0.08, 0.08);
      dist = Math.max(1.07, Math.min(6, dist * Math.exp(rng.float(-0.06, 0.06))));
      const stats = lod.update(view(pitch, yaw, dist));
      const vis = visibleKeys().map(parseChunkKey);
      expect(vis.length).toBe(stats.drawn);
      expect(stats.drawn).toBeLessThanOrEqual(stats.selected);
      expect(stats.selected).toBeLessThanOrEqual(OPTIONS.maxLeaves);
      for (let i = 0; i < vis.length; i++) {
        for (let j = i + 1; j < vis.length; j++) {
          expect(overlaps(vis[i] as ChunkId, vis[j] as ChunkId)).toBe(false);
        }
      }
    }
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
  });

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
});
