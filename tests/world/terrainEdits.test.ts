import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import {
  type TerrainEdit,
  applyTerrainEdit,
  changedEdits,
  createTerrainEditField,
  editFalloff,
  editMetresAt,
  mergedCenter,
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

describe('applyTerrainEdit', () => {
  it('appends, adds to the edit of the same centre, drops one that comes to 0', () => {
    const one = applyTerrainEdit([], edit(0));
    const two = applyTerrainEdit(one, edit(200, -8));
    expect(two.map((e) => e.metres)).toEqual([8, -8]);
    expect(applyTerrainEdit(two, edit(0)).map((e) => e.metres)).toEqual([16, -8]);
    expect(applyTerrainEdit(two, edit(0, -8)).map((e) => e.metres)).toEqual([-8]);
    expect(one).toHaveLength(1);
    expect(Object.isFrozen(two)).toBe(true);
  });

  it('merges near dabs into the nearest edit of the same radius', () => {
    const list = [edit(0), edit(50)];
    const merge = 27 / PLANET_RADIUS_M;
    expect(mergedCenter(list, at(20), RADIUS, merge)).toEqual(at(0));
    expect(mergedCenter(list, at(30), RADIUS, merge)).toEqual(at(50));
    expect(mergedCenter(list, at(90), RADIUS, merge)).toEqual(at(90));
    expect(mergedCenter(list, at(20), RADIUS / 2, merge)).toEqual(at(20));
  });
});

describe('createTerrainEditField', () => {
  it('sums exactly the edits that reach a point, wherever it is', () => {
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
      const brute = list.reduce((s, e) => s + editMetresAt(e, a, b, c), 0);
      expect(field.sumAt(a, b, c)).toBeCloseTo(brute, 9);
      if (brute !== 0) touched++;
    }
    expect(touched).toBeGreaterThan(1500);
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
    expect(field.sumAt(p.x, p.y, p.z)).toBe(0);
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
