import { describe, expect, it } from 'vitest';
import { decodeModel, modelGeometry, modelPivots } from '../../src/render/models';
import type { Model } from '../../src/shared/models/model';
import { PERSON_LOOKS, SETTLEMENT_MODELS } from '../../src/shared/models/settlement';
import { TRIAL_MODELS } from '../../src/shared/models/trials';

const ALL: [string, Model][] = Object.entries({ ...SETTLEMENT_MODELS, ...TRIAL_MODELS });

/** Corner `i` in millimetres, as in the file. */
const corner = (position: Float32Array, i: number): number[] =>
  [0, 1, 2].map((k) => Math.round(1000 * (position[3 * i + k] as number)));

/** Problems of the surface of each part: holes, turned faces. */
function surfaceProblems(model: Model): string[] {
  const { position, part } = decodeModel(model);
  const edges = model.parts.map(() => new Map<string, number>());
  const volume = model.parts.map(() => 0);
  for (let i = 0; i < part.length; i += 3) {
    const p = part[i] as number;
    const [a, b, c] = [0, 1, 2].map((k) => corner(position, i + k)) as [
      number[],
      number[],
      number[],
    ];
    const [ax, ay, az] = a as [number, number, number];
    const [bx, by, bz] = b as [number, number, number];
    const [cx, cy, cz] = c as [number, number, number];
    volume[p] =
      (volume[p] as number) +
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx);
    // Every edge is walked once in each direction by the two faces that meet there.
    for (const [from, to] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const [forth, back] = [`${from}>${to}`, `${to}>${from}`];
      const map = edges[p] as Map<string, number>;
      map.set(forth, (map.get(forth) ?? 0) + 1);
      map.set(back, (map.get(back) ?? 0) - 1);
    }
  }
  return model.parts.flatMap(({ name }, p) => [
    ...([...(edges[p] as Map<string, number>).values()].some((n) => n !== 0)
      ? [`${name}: hole`]
      : []),
    ...((volume[p] as number) > 0 ? [] : [`${name}: inside out`]),
  ]);
}

const heights = (model: Model): [number, number] => {
  const y = decodeModel(model).position.filter((_, i) => i % 3 === 1);
  return [Math.min(...y), Math.max(...y)];
};

describe('settlement models', () => {
  it('decode to three vertices per triangle with tint and part', () => {
    for (const [name, model] of ALL) {
      const geometry = modelGeometry(model);
      const vertices = 3 * model.triangles;
      for (const [attribute, size] of [
        ['position', 3],
        ['tint', 4],
        ['part', 1],
      ] as const) {
        expect(geometry.getAttribute(attribute).itemSize, name).toBe(size);
        expect(geometry.getAttribute(attribute).count, name).toBe(vertices);
      }
      const { position, tint, part } = decodeModel(model);
      expect(position.every(Number.isFinite), name).toBe(true);
      expect(
        tint.every((c) => c >= 0 && c <= 1),
        name,
      ).toBe(true);
      expect(new Set(part), name).toEqual(new Set(model.parts.keys()));
      expect(
        modelPivots(model).map((p) => p.toArray()),
        name,
      ).toEqual(model.parts.map(({ pivot }) => pivot));
    }
  });

  // What a neighbour hides is there once the neighbour is gone.
  it('have closed parts whose faces look outward', () => {
    for (const [name, model] of ALL) expect(surfaceProblems(model), name).toEqual([]);
  });

  it('stand on the ground at true size', () => {
    for (const [name, model] of ALL) {
      expect(Math.abs(heights(model)[0]), name).toBeLessThanOrEqual(0.1);
    }
    const tall = PERSON_LOOKS.map((look) => heights(SETTLEMENT_MODELS[look])[1]);
    expect(Math.min(...tall)).toBeGreaterThan(1);
    expect(Math.max(...tall)).toBeLessThan(2.5);
    expect(heights(SETTLEMENT_MODELS.home)[1]).toBeCloseTo(4.25, 2);
  });

  it('glow only where there is fire', () => {
    for (const [name, model] of ALL) {
      const { tint, part } = decodeModel(model);
      const glowing = new Set([...part].filter((_, i) => tint[4 * i + 3] === 1));
      const fires = model.parts.flatMap(({ material }, i) => (material === 'fire' ? [i] : []));
      expect(glowing, name).toEqual(new Set(fires));
    }
    expect(SETTLEMENT_MODELS.campfire.parts.map(({ material }) => material)).toContain('fire');
  });
});
