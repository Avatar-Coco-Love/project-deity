import { describe, expect, it } from 'vitest';
import settlement from '../../src/shared/models/settlement.json';
import trials from '../../src/shared/models/trials.json';
import type { Model, ModelFile } from '../../src/shared/models/model';
import {
  SCULTA_VERSION,
  contentHash,
  convertGlb,
  modelFileText,
  readDeclarations,
  sourceHash,
  triangleLimit,
} from '../../tools/models/pipeline';

// The committed model files are made on a developer's machine with Sculta, which CI does not have:
// these checks tell when the scripts and the files no longer belong together.

const sources = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>(
      ['../../tools/models/pipeline.ts', '../../tools/models/sculta/**/*.sculta'],
      { query: '?raw', import: 'default', eager: true },
    ),
  ).map(([path, text]) => [path.replace('../../tools/models/', ''), text]),
);

const text = (path: string): string => sources[path] ?? '';

describe.each([
  ['settlement', settlement as unknown as ModelFile],
  ['trials', trials as unknown as ModelFile],
])('the committed file of the %s', (set, file) => {
  const scripts = Object.keys(sources).filter((path) => path.startsWith(`sculta/${set}/`));

  it('is built from the scripts as they are', async () => {
    const used = ['pipeline.ts', 'sculta/palette.sculta', ...scripts];
    const hash = await sourceHash(Object.fromEntries(used.map((path) => [path, text(path)])));
    expect(file.sources, 'the scripts changed: run `npm run models` (docs/systems/models.md)').toBe(
      hash,
    );
    expect(file.sculta).toBe(SCULTA_VERSION);
  });

  it('was not edited by hand', async () => {
    expect(await contentHash(file.models)).toBe(file.content);
  });

  it('has the parts the scripts declare, and a far version where asked', () => {
    const expected = scripts.flatMap((path) => {
      const { parts, far } = readDeclarations(text(path));
      const name = path.replace(/^.*\/|\.sculta$/g, '');
      return (far ? [name, `${name}_far`] : [name]).map((model) => [model, parts] as const);
    });
    expect(expected.length).toBeGreaterThan(5);
    const made = Object.entries(file.models).map(([name, { parts }]) => [
      name,
      parts.map(({ name: part, heldBy }) => ({ name: part, heldBy })),
    ]);
    expect(Object.fromEntries(made)).toEqual(Object.fromEntries(expected));
  });

  it('keeps every model within its triangle limit', () => {
    for (const [name, { triangles }] of Object.entries(file.models)) {
      expect(triangles, name).toBeGreaterThan(0);
      expect(triangles, name).toBeLessThanOrEqual(triangleLimit(name));
    }
  });
});

describe('readDeclarations', () => {
  it('reads parts, supports, the far version and what it leaves out', () => {
    expect(
      readDeclarations('# note\n#@far\n#@near a__x, b\n#@ a: ground\n#@ b: a, ground\na = 1'),
    ).toEqual({
      parts: [
        { name: 'a', heldBy: ['ground'] },
        { name: 'b', heldBy: ['a', 'ground'] },
      ],
      far: true,
      nearOnly: ['a__x', 'b'],
    });
  });

  it('refuses a line it does not know', () => {
    expect(() => readDeclarations('#@ a ground')).toThrow('#@ a ground');
  });
});

interface Box {
  name: string;
  material: number;
  translation?: number[];
  pivot?: string;
}

/** A GLB scene of tetrahedra, laid out as Sculta writes it. */
function glb(objects: readonly Box[]): Uint8Array {
  const corners = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
  // The last vertex is less than a millimetre from the first: its triangle vanishes.
  const positions = new Float32Array([...corners, 0.0002, 0, 0]);
  const indices = new Uint16Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3, 0, 4, 1]);
  const json = new TextEncoder().encode(
    JSON.stringify({
      nodes: objects.map(({ name, translation, pivot }, mesh) => ({
        name,
        mesh,
        translation,
        extras: { sculta: { pivot: pivot ?? 'origin' } },
      })),
      meshes: objects.map(({ material }) => ({
        primitives: [{ attributes: { POSITION: 0 }, indices: 1, material }],
      })),
      materials: [
        { name: 'wood_old', pbrMetallicRoughness: { baseColorFactor: [1, 0, 0.21404, 1] } },
        {
          name: 'fire',
          pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1] },
          emissiveFactor: [1, 0, 0],
        },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 5 },
        { bufferView: 1, componentType: 5123, count: 15 },
      ],
      bufferViews: [{ byteOffset: 0 }, { byteOffset: positions.byteLength }],
    }).padEnd(1200),
  );
  const out = new Uint8Array(28 + json.length + positions.byteLength + indices.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(12, json.length, true);
  out.set(json, 20);
  out.set(new Uint8Array(positions.buffer), 28 + json.length);
  out.set(new Uint8Array(indices.buffer), 28 + json.length + positions.byteLength);
  return out;
}

describe('convertGlb', () => {
  const declared = readDeclarations('#@near post__top\n#@ post: ground\n#@ flame: post');
  const scene = [
    { name: 'flame', material: 1, translation: [0, 2, 0], pivot: 'base' },
    { name: 'post', material: 0 },
    { name: 'post__top', material: 0, translation: [0, 1, 0] },
  ];

  it('numbers the parts as declared, with pivots, materials and glow', () => {
    const model = convertGlb(glb(scene), declared, false);
    expect(model.parts).toEqual([
      { name: 'post', material: 'wood', pivot: [0, 0, 0], heldBy: ['ground'] },
      { name: 'flame', material: 'fire', pivot: [0, 2, 0], heldBy: ['post'] },
    ]);
    expect(model.materials).toEqual([
      { name: 'fire', color: '#ffffff', glow: 1 },
      { name: 'wood_old', color: '#ff007f', glow: 0 },
    ]);
    expect(model.triangles).toBe(12);
  });

  it('gives the same model whatever the order of the objects', () => {
    expect(convertGlb(glb([...scene].reverse()), declared, false)).toEqual(
      convertGlb(glb(scene), declared, false),
    );
  });

  it('leaves the small things out of the far version', () => {
    expect(convertGlb(glb(scene), declared, true).triangles).toBe(8);
  });

  it('refuses undeclared, missing and floating parts', () => {
    const convert = (script: string, objects = scene): Model =>
      convertGlb(glb(objects), readDeclarations(script), false);
    expect(() => convert('#@ post: ground')).toThrow('"flame"');
    expect(() => convert('#@ post: ground\n#@ flame: post', scene.slice(1))).toThrow('"flame"');
    const turning = scene.map((object) => ({ ...object, pivot: 'base' }));
    expect(() => convert('#@ post: flame\n#@ flame: post', turning)).toThrow(
      'do not end on the ground',
    );
  });

  it('refuses a part on another part that does not say where it turns', () => {
    const forgotten = scene.map(({ name, material }) => ({ name, material }));
    expect(() => convertGlb(glb(forgotten), declared, false)).toThrow('"flame" has no pivot');
  });

  it('writes a file that reads back the same', async () => {
    const models = { a: convertGlb(glb(scene), declared, false) };
    const written = await modelFileText(models, 'x');
    expect(JSON.parse(written)).toEqual({
      sculta: SCULTA_VERSION,
      sources: 'x',
      content: await contentHash(models),
      models,
    });
  });
});
