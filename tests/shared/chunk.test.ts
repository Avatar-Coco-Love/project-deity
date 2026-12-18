import { describe, expect, it } from 'vitest';
import {
  MAX_CHUNK_LOD,
  chunkKey,
  chunkUvBounds,
  isValidChunkId,
  parseChunkKey,
  type ChunkId,
} from '../../src/shared/chunk';
import { FACES, Face } from '../../src/shared/cubeSphere';

describe('chunk keys', () => {
  it('round-trips through chunkKey / parseChunkKey', () => {
    for (const face of FACES) {
      for (const lod of [0, 1, 3, MAX_CHUNK_LOD]) {
        const n = 2 ** lod;
        for (const [x, y] of [
          [0, 0],
          [n - 1, 0],
          [0, n - 1],
          [n - 1, n - 1],
        ] as const) {
          const id: ChunkId = { face, lod, x, y };
          expect(parseChunkKey(chunkKey(id))).toEqual(id);
        }
      }
    }
    expect(chunkKey({ face: Face.PY, lod: 2, x: 3, y: 1 })).toBe('2/2/3/1');
  });

  it('rejects invalid ids and keys', () => {
    expect(isValidChunkId({ face: Face.PX, lod: 1, x: 2, y: 0 })).toBe(false);
    expect(isValidChunkId({ face: 6 as Face, lod: 0, x: 0, y: 0 })).toBe(false);
    expect(isValidChunkId({ face: Face.PX, lod: -1, x: 0, y: 0 })).toBe(false);
    expect(isValidChunkId({ face: Face.PX, lod: 0.5, x: 0, y: 0 })).toBe(false);
    expect(() => chunkKey({ face: Face.PX, lod: 0, x: 1, y: 0 })).toThrow(RangeError);
    for (const bad of ['', '1/2/3', '1/2/3/4/5', 'a/0/0/0', '6/0/0/0', '0/1/2/0', '0/-1/0/0']) {
      expect(() => parseChunkKey(bad)).toThrow(RangeError);
    }
  });
});

describe('chunkUvBounds', () => {
  it('lod 0 covers the whole face', () => {
    expect(chunkUvBounds({ face: Face.NZ, lod: 0, x: 0, y: 0 })).toEqual({
      uMin: -1,
      uMax: 1,
      vMin: -1,
      vMax: 1,
    });
  });

  it('chunks tile the face exactly at every lod', () => {
    for (let lod = 0; lod <= 6; lod++) {
      const n = 2 ** lod;
      let area = 0;
      for (let x = 0; x < n; x++) {
        for (let y = 0; y < n; y++) {
          const b = chunkUvBounds({ face: Face.PX, lod, x, y });
          area += (b.uMax - b.uMin) * (b.vMax - b.vMin);
          if (x + 1 < n) {
            expect(chunkUvBounds({ face: Face.PX, lod, x: x + 1, y }).uMin).toBe(b.uMax);
          }
          if (y + 1 < n) {
            expect(chunkUvBounds({ face: Face.PX, lod, x, y: y + 1 }).vMin).toBe(b.vMax);
          }
          if (x === 0) expect(b.uMin).toBe(-1);
          if (y === 0) expect(b.vMin).toBe(-1);
          if (x === n - 1) expect(b.uMax).toBe(1);
          if (y === n - 1) expect(b.vMax).toBe(1);
        }
      }
      expect(area).toBeCloseTo(4, 12);
    }
  });

  it('children subdivide their parent', () => {
    const parent = chunkUvBounds({ face: Face.PY, lod: 2, x: 1, y: 2 });
    const c00 = chunkUvBounds({ face: Face.PY, lod: 3, x: 2, y: 4 });
    const c11 = chunkUvBounds({ face: Face.PY, lod: 3, x: 3, y: 5 });
    expect(c00.uMin).toBe(parent.uMin);
    expect(c00.vMin).toBe(parent.vMin);
    expect(c11.uMax).toBe(parent.uMax);
    expect(c11.vMax).toBe(parent.vMax);
    expect(c00.uMax).toBe(c11.uMin);
  });
});
