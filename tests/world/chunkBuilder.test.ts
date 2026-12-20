import { describe, expect, it } from 'vitest';
import { chunkKey, type ChunkId } from '../../src/shared/chunk';
import { createSyncChunkBuilder } from '../../src/world/chunkBuilder';
import type { ChunkMeshData } from '../../src/world/faceMesh';

const fake = (id: ChunkId): ChunkMeshData => ({
  id,
  resolution: 2,
  positions: new Float32Array(12),
  normals: new Float32Array(12),
  indices: new Uint16Array(6),
});
const ids = (n: number): ChunkId[] =>
  Array.from({ length: n }, (_, i) => ({ face: 0, lod: 4, x: i, y: 0 }) as ChunkId);

describe('createSyncChunkBuilder', () => {
  it('builds in queue order, at most maxPerPoll per poll', () => {
    const built: string[] = [];
    const b = createSyncChunkBuilder(
      (id) => {
        built.push(chunkKey(id));
        return fake(id);
      },
      { maxPerPoll: 2, budgetMs: 1e9 },
    );
    expect(b.poll()).toEqual([]);
    b.setWanted(ids(5));
    expect(b.poll().map((d) => d.id.x)).toEqual([0, 1]);
    expect(b.poll().map((d) => d.id.x)).toEqual([2, 3]);
    // setWanted replaces the queue.
    b.setWanted(ids(1));
    expect(b.poll().map((d) => d.id.x)).toEqual([0]);
    expect(b.poll()).toEqual([]);
    expect(built).toHaveLength(5);
  });

  it('builds at least one chunk per poll, then stops at the time budget', () => {
    let t = 0;
    const b = createSyncChunkBuilder(
      (id) => {
        t += 5; // each build takes 5 ms
        return fake(id);
      },
      { maxPerPoll: 10, budgetMs: 6, now: () => t },
    );
    b.setWanted(ids(10));
    expect(b.poll()).toHaveLength(2); // 0 ms -> build, 5 ms -> build, 10 ms -> stop
    const slow = createSyncChunkBuilder(
      (id) => {
        t += 50;
        return fake(id);
      },
      { budgetMs: 6, now: () => t },
    );
    slow.setWanted(ids(3));
    expect(slow.poll()).toHaveLength(1);
  });

  it('dedupes wanted ids and clears on dispose', () => {
    const b = createSyncChunkBuilder(fake, { maxPerPoll: 10, budgetMs: 1e9 });
    const one = ids(1)[0] as ChunkId;
    b.setWanted([one, { ...one }, one]);
    expect(b.poll()).toHaveLength(1);
    b.setWanted(ids(3));
    b.dispose();
    expect(b.poll()).toEqual([]);
  });
});
