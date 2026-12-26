import { describe, expect, it } from 'vitest';
import {
  type ModelVertices,
  decodeModel,
  modelGeometry,
  modelPivots,
} from '../../src/render/models';
import { GROUND, type Model } from '../../src/shared/models/model';
import { PERSON_LOOKS, SETTLEMENT_MODELS } from '../../src/shared/models/settlement';
import { TRIAL_MODELS } from '../../src/shared/models/trials';
import { hexToLinearRgb } from '../../src/world/biomes';

const ALL: [string, Model][] = Object.entries({ ...SETTLEMENT_MODELS, ...TRIAL_MODELS });

type P3 = readonly [number, number, number];

/** Corner `i` in millimetres, as in the file. */
const corner = (position: Float32Array, i: number): P3 =>
  [0, 1, 2].map((k) => Math.round(1000 * (position[3 * i + k] as number))) as unknown as P3;

/** Problems of the surface of each part: holes, and solids that are turned inside out. */
function surfaceProblems({ parts }: Model, { position, part }: ModelVertices): string[] {
  return parts.flatMap(({ name }, p) => {
    const edges = new Map<string, number>();
    const faces: { readonly points: readonly string[]; readonly volume: number }[] = [];
    for (let i = 0; i < part.length; i += 3) {
      if (part[i] !== p) continue;
      const [a, b, c] = [0, 1, 2].map((k) => corner(position, i + k)) as [P3, P3, P3];
      const volume =
        a[0] * (b[1] * c[2] - b[2] * c[1]) +
        a[1] * (b[2] * c[0] - b[0] * c[2]) +
        a[2] * (b[0] * c[1] - b[1] * c[0]);
      const points = [a, b, c].map(String);
      faces.push({ points, volume });
      // Every edge is walked once in each direction by the two faces that meet there.
      points.forEach((from, k) => {
        const to = points[(k + 1) % 3] as string;
        edges.set(`${from}>${to}`, (edges.get(`${from}>${to}`) ?? 0) + 1);
        edges.set(`${to}>${from}`, (edges.get(`${to}>${from}`) ?? 0) - 1);
      });
    }
    // Faces that share a corner are one solid; a small one must not hide behind a large one.
    let solids: { points: Set<string>; volume: number }[] = [];
    for (const face of faces) {
      const joined = { points: new Set(face.points), volume: face.volume };
      solids = solids.filter((solid) => {
        if (!face.points.some((point) => solid.points.has(point))) return true;
        for (const point of solid.points) joined.points.add(point);
        joined.volume += solid.volume;
        return false;
      });
      solids.push(joined);
    }
    return [
      ...([...edges.values()].some((n) => n !== 0) ? [`${name}: hole`] : []),
      ...solids.filter(({ volume }) => volume <= 0).map(() => `${name}: inside out`),
    ];
  });
}

/** How far (metres) the pivot of a part is outside its bounding box. */
function pivotDistance(model: Model, index: number): number {
  const { position, part } = decodeModel(model);
  const pivot = model.parts[index]?.pivot ?? [];
  const outside = pivot.map((at, k) => {
    const values = [...part.keys()]
      .filter((i) => part[i] === index)
      .map((i) => position[3 * i + k] as number);
    return Math.max(Math.min(...values) - at, at - Math.max(...values), 0);
  });
  return Math.hypot(...outside);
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
    for (const [name, model] of ALL) {
      expect(surfaceProblems(model, decodeModel(model)), name).toEqual([]);
    }
  });

  it('would show a hole, or a small solid turned inside out beside a large one', () => {
    const model = SETTLEMENT_MODELS.villager;
    const good = decodeModel(model);
    const hole = { ...good, position: good.position.slice(9), part: good.part.slice(3) };
    expect(surfaceProblems(model, hole).join()).toContain('hole');
    // The belt is a solid of its own round the body: swap two corners of its faces.
    const belt = hexToLinearRgb(0x2b1f17)[0];
    const position = good.position.slice();
    for (let v = 0; v < good.part.length; v += 3) {
      if (good.part[v] !== 0 || Math.abs((good.tint[4 * v] as number) - belt) > 1e-6) continue;
      position.copyWithin(3 * v, 3 * v + 3, 3 * v + 6);
      position.set(good.position.subarray(3 * v, 3 * v + 3), 3 * v + 3);
    }
    expect(surfaceProblems(model, { ...good, position })).toEqual(['body: inside out']);
  });

  it('turn their parts about a point in or at the part', () => {
    for (const [name, model] of ALL) {
      const pieces = name === 'home' || name === 'storage';
      model.parts.forEach(({ name: part, heldBy }, i) => {
        if (!pieces && heldBy.every((by) => by === GROUND)) return;
        expect(pivotDistance(model, i), `${name}, ${part}`).toBeLessThanOrEqual(0.02);
      });
    }
  });

  it('turn the colours of the palette into linear light', () => {
    const model = SETTLEMENT_MODELS.home;
    const { tint, part } = decodeModel(model);
    const v = 4 * part.indexOf(model.parts.findIndex(({ name }) => name === 'door'));
    // Wood is sRGB (0.40, 0.26, 0.15) in palette.sculta.
    [0.133, 0.054, 0.019].forEach((c, k) => expect(tint[v + k]).toBeCloseTo(c, 2));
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
