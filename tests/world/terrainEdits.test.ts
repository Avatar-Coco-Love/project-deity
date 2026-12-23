import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import type { Vec3 } from '../../src/shared/math';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import {
  LOWERS,
  RAISES,
  type TerrainEdit,
  applyTerrainEdit,
  changedEdits,
  createTerrainEditField,
  editFalloff,
  editMetresAt,
  mergedDab,
  packTerrainEdits,
  terrainEditList,
  unpackTerrainEdits,
} from '../../src/world/terrainEdits';

const RADIUS = 80 / PLANET_RADIUS_M;
const at = (eastM: number, northM = 0) =>
  latLonToVec3(northM / PLANET_RADIUS_M, eastM / PLANET_RADIUS_M);
const edit = (eastM: number, metres = 8, northM = 0): TerrainEdit => ({
  center: at(eastM, northM),
  radius: RADIUS,
  metres,
});

describe('the brush', () => {
  it('is 1 at the centre, 0 with slope 0 at the rim, and falls all the way', () => {
    expect(editFalloff(0)).toBe(1);
    expect(editFalloff(1)).toBe(0);
    expect(editFalloff(2)).toBe(0);
    for (let t = 0.05; t < 1; t += 0.05) {
      expect(editFalloff(t * t)).toBeLessThan(editFalloff((t - 0.05) ** 2));
    }
    const h = 1e-4;
    expect(editFalloff((1 - h) ** 2) / h).toBeLessThan(1e-3);
  });

  it('reaches its metric radius and no farther', () => {
    const e = edit(0);
    const m = (east: number): number => {
      const p = at(east);
      return editMetresAt(e, p.x, p.y, p.z);
    };
    expect(m(0)).toBe(8);
    expect(m(40)).toBeCloseTo(8 * 0.75 ** 2, 3);
    expect(m(79)).toBeGreaterThan(0);
    expect(m(80.01)).toBe(0);
  });
});

const MERGE = 27 / PLANET_RADIUS_M;
/** Metres the list moves the ground at a place whose limits are `lo` and `hi`. */
const moves = (list: readonly TerrainEdit[], p: Vec3, lo = -48, hi = 48): number => {
  const field = createTerrainEditField();
  field.set(list);
  field.gatherAt(p.x, p.y, p.z);
  return field.foldGathered(lo, hi, 0);
};

describe('applyTerrainEdit', () => {
  it('appends, or adds to an edit of the same centre and direction', () => {
    const one = applyTerrainEdit([], edit(0));
    const two = applyTerrainEdit(one, edit(200, -8));
    expect(two.map((e) => e.metres)).toEqual([8, -8]);
    expect(applyTerrainEdit(two, edit(0)).map((e) => e.metres)).toEqual([16, -8]);
    expect(applyTerrainEdit(two, edit(0, -8)).map((e) => e.metres)).toEqual([8, -8, -8]);
    expect(one).toHaveLength(1);
    expect(Object.isFrozen(two)).toBe(true);
  });

  it('adds nothing to an edit before an overlapping one of the other direction', () => {
    const list = [edit(0), edit(100, -8)];
    expect(applyTerrainEdit(list, edit(0)).map((e) => e.metres)).toEqual([8, -8, 8]);
  });

  it('mergedDab: onto the nearest edit of the same radius and direction', () => {
    const list = [edit(0), edit(50)];
    const to = (east: number, metres = 8, radius = RADIUS): Vec3 =>
      mergedDab(list, { ...edit(east, metres), radius }, MERGE).center;
    expect(to(20)).toEqual(at(0));
    expect(to(30)).toEqual(at(50));
    expect(to(90)).toEqual(at(90));
    expect(to(20, 8, RADIUS / 2)).toEqual(at(20));
    expect(to(20, -8)).toEqual(at(20));
  });

  it('adding to an earlier edit is the same as appending, within any limits', () => {
    let list: readonly TerrainEdit[] = [];
    let plain: TerrainEdit[] = [];
    for (let i = 0; i < 300; i++) {
      const dab = edit(90 * Math.sin(i * 1.3), i % 75 < 45 ? 8 : -8, 90 * Math.cos(i * 0.7));
      const merged = mergedDab(list, dab, MERGE);
      list = applyTerrainEdit(list, merged);
      plain = [...plain, merged];
    }
    expect(list.length).toBeLessThan(plain.length * 0.7);
    for (let i = 0; i < 200; i++) {
      const p = at(170 * Math.sin(i * 2.4), 170 * Math.cos(i * 1.1));
      expect(moves(list, p)).toBeCloseTo(moves(plain, p), 6);
      expect(moves(list, p, -3, 11)).toBeCloseTo(moves(plain, p, -3, 11), 6);
    }
  });
});

describe('createTerrainEditField', () => {
  it('finds exactly the edits that reach a point, wherever it is', () => {
    const list: TerrainEdit[] = [];
    for (let i = 0; i < 400; i++) {
      list.push({
        center: latLonToVec3(Math.asin(((i * 0.618) % 1) * 2 - 1), i * 2.4),
        radius: RADIUS * (1 + (i % 3)),
        metres: (i % 7) - 3.5,
      });
    }
    const field = createTerrainEditField();
    field.set(list);
    let touched = 0;
    for (let i = 0; i < 4000; i++) {
      const near = list[i % 400] as TerrainEdit;
      const { x, y, z } = near.center;
      const k = 0.9 * RADIUS;
      const [px, py, pz] = [
        x + k * Math.sin(i),
        y + k * Math.sin(i * 1.7),
        z + k * Math.sin(i * 2.3),
      ];
      const l = Math.hypot(px, py, pz);
      const [a, b, c] = [px / l, py / l, pz / l];
      const each = list.map((e) => editMetresAt(e, a, b, c));
      const bits = (each.some((m) => m > 0) ? RAISES : 0) | (each.some((m) => m < 0) ? LOWERS : 0);
      expect(field.gatherAt(a, b, c)).toBe(bits);
      expect(field.foldGathered(-1e9, 1e9, 1)).toBeCloseTo(
        each.reduce((s, m) => s + m, 1),
        9,
      );
      if (bits !== 0) touched++;
    }
    expect(touched).toBeGreaterThan(1500);
  });

  it('piles nothing up behind a limit', () => {
    const list = [edit(0, 48), edit(10, 48), edit(0, -8)];
    expect(moves(list, at(0))).toBeCloseTo(40, 6);
    expect(moves(list, at(0), 0, 5)).toBe(0);
  });

  it('counts revisions, ignores the same array, and empties', () => {
    const field = createTerrainEditField();
    const list = [edit(0)];
    field.set(list);
    const { revision } = field;
    field.set(list);
    expect(field.revision).toBe(revision);
    field.set([]);
    expect(field.revision).not.toBe(revision);
    const p = at(0);
    expect(field.gatherAt(p.x, p.y, p.z)).toBe(0);
  });
});

describe('the list as data', () => {
  it('survives packing and JSON exactly', () => {
    const list = [edit(0), edit(120.3, -16, 7), edit(-3000.77, 24)];
    expect(unpackTerrainEdits(packTerrainEdits(list))).toEqual(list);
    expect(terrainEditList(JSON.parse(JSON.stringify(list)) as TerrainEdit[])).toEqual(list);
  });

  it('refuses malformed lists', () => {
    for (const bad of [
      { ...edit(0), center: { x: 0, y: 0, z: 0 } },
      { ...edit(0), center: { x: NaN, y: 0, z: 0 } },
      { ...edit(0), radius: 0 },
      { ...edit(0), radius: 1 },
      { ...edit(0), metres: NaN },
    ]) {
      expect(() => terrainEditList([bad])).toThrow(RangeError);
    }
  });

  it('changedEdits finds what was added, changed and removed', () => {
    const [a, b, c] = [edit(0), edit(200), edit(400)];
    const b2 = { ...b, metres: 16 };
    expect(changedEdits([a, b], [a, b2, c])).toEqual([b, b2, c]);
    expect(changedEdits([a, b], [a])).toEqual([b]);
  });
});
