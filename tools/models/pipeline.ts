/**
 * From Sculta scripts to the committed model files (M5-31): everything but running Sculta and
 * touching files, which `build.mjs` does. This file is part of the source hash, so a change here
 * asks for a new build. Web APIs only: the tests run it too. See docs/ARCHITECTURE.md, "Settlement models".
 */

import type { Model, ModelFile, ModelMaterial, ModelPart } from '../../src/shared/models/model.ts';
import { GROUND, supportProblems } from '../../src/shared/models/model.ts';

/** The only version the files are built with (tag v0.5.1, commit 6b63c235f32a2a57ebeb0b914f04cd6b4e669208). */
export const SCULTA_VERSION = '0.5.1';

export const PALETTE = 'palette.sculta';

/** Most triangles of a model ("Performance budgets"); trials and anything not listed get the last. */
const TRIANGLE_LIMITS: Readonly<Record<string, number>> = {
  home: 320,
  storage: 320,
  effigy_straw: 280,
  campfire: 130,
  villager: 180,
  gatherer: 180,
  elder: 180,
  hunter: 180,
  child: 180,
};
const FAR_TRIANGLES = 48;
const TRIAL_TRIANGLES = 380;

export function triangleLimit(name: string): number {
  return name.endsWith('_far') ? FAR_TRIANGLES : (TRIANGLE_LIMITS[name] ?? TRIAL_TRIANGLES);
}

/** What a script says about its model in `#@` lines. */
export interface Declarations {
  /** `#@ name: held, by`, in the order of the part numbers. */
  readonly parts: readonly { readonly name: string; readonly heldBy: readonly string[] }[];
  /** `#@far`: there is also a cheap version. */
  readonly far: boolean;
  /** `#@near a, b`: objects the cheap version leaves out. */
  readonly nearOnly: readonly string[];
}

const list = (text: string): string[] => text.split(',').map((item) => item.trim());

export function readDeclarations(script: string): Declarations {
  const parts: { name: string; heldBy: string[] }[] = [];
  const nearOnly: string[] = [];
  let far = false;
  for (const line of script.split('\n').filter((l) => l.startsWith('#@'))) {
    const part = /^#@ (\w+): (.+)$/.exec(line);
    const near = /^#@near (.+)$/.exec(line);
    if (part) parts.push({ name: part[1] as string, heldBy: list(part[2] as string) });
    else if (near) nearOnly.push(...list(near[1] as string));
    else if (line.trim() === '#@far') far = true;
    else throw new Error(`cannot read "${line}"`);
  }
  return { parts, far, nearOnly };
}

/** What Sculta is given for one version of a model. */
export function fullScript(palette: string, script: string, far: boolean): string {
  return `${palette}\nfar = ${far ? 1 : 0}\n${script}`;
}

type P3 = readonly [number, number, number];

/** The parts of a glTF file this uses; Sculta writes x ahead, y up, z right, as the models want it. */
interface Gltf {
  readonly nodes: readonly {
    name: string;
    mesh?: number;
    translation?: P3;
    /** Sculta notes how the pivot was set: `origin` if it was not. */
    extras?: { sculta?: { pivot?: string } };
  }[];
  readonly meshes: readonly {
    primitives: readonly { attributes: { POSITION: number }; indices: number; material: number }[];
  }[];
  readonly materials: readonly {
    name: string;
    pbrMetallicRoughness: { baseColorFactor: readonly number[] };
    emissiveFactor?: P3;
  }[];
  readonly accessors: readonly {
    bufferView: number;
    byteOffset?: number;
    componentType: number;
    count: number;
  }[];
  readonly bufferViews: readonly { byteOffset?: number; byteStride?: number }[];
}

const COMPONENT = { 5121: 1, 5123: 2, 5125: 4 } as const;

function readGlb(glb: Uint8Array): { gltf: Gltf; bin: DataView } {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB file');
  const jsonLength = view.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength))) as Gltf;
  const start = 20 + jsonLength + 8;
  return { gltf, bin: new DataView(glb.buffer, glb.byteOffset + start, glb.byteLength - start) };
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`the GLB file has no item ${index}`);
  return item;
}

function hexColor(linear: readonly number[]): string {
  const channel = (c: number): string => {
    const s = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
    return Math.round(255 * Math.min(1, Math.max(0, s)))
      .toString(16)
      .padStart(2, '0');
  };
  return `#${linear.slice(0, 3).map(channel).join('')}`;
}

/** Vertices (mm, 3 each) and triangles of one part in one material. */
interface Run {
  readonly part: number;
  readonly material: number;
  readonly keys: Map<string, number>;
  readonly points: number[];
  readonly corners: number[];
}

/**
 * The model in a GLB scene. An object `name__more` belongs to the part `name`; the pivot is that of
 * the object called exactly like the part.
 */
export function convertGlb(glb: Uint8Array, declared: Declarations, far: boolean): Model {
  const { gltf, bin } = readGlb(glb);
  const numbers = new Map(declared.parts.map((part, i) => [part.name, i]));
  const pivots = new Map<number, P3>();
  const materials: ModelMaterial[] = [];
  const runs: Run[] = [];
  const triangles = declared.parts.map(() => new Map<string, number>());

  // By name: the order does not depend on how Sculta stores its scene.
  const nodes = [...gltf.nodes].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const node of nodes) {
    if (node.mesh === undefined) throw new Error(`"${node.name}" has no mesh`);
    if (far && declared.nearOnly.includes(node.name)) continue;
    const partName = node.name.split('__')[0] as string;
    const part = numbers.get(partName);
    if (part === undefined) throw new Error(`"${partName}" has no "#@ ${partName}: ..." line`);
    const origin = node.translation ?? [0, 0, 0];
    if (node.name === partName) {
      // What stands on the ground may turn about the middle of the model; the rest must say where.
      const free = declared.parts[part]?.heldBy.some((by) => by !== GROUND);
      if (free && (node.extras?.sculta?.pivot ?? 'origin') === 'origin') {
        throw new Error(`"${partName}" has no pivot: add "| pivot(...)"`);
      }
      pivots.set(part, origin.map((c) => Math.round(1000 * c) / 1000 + 0) as unknown as P3);
    }
    for (const primitive of at(gltf.meshes, node.mesh).primitives) {
      const source = at(gltf.materials, primitive.material);
      const look: ModelMaterial = {
        name: source.name,
        color: hexColor(source.pbrMetallicRoughness.baseColorFactor),
        glow: source.emissiveFactor?.some((c) => c > 0) ? 1 : 0,
      };
      let material = materials.findIndex((m) => m.name === look.name && m.color === look.color);
      if (material < 0) material = materials.push(look) - 1;
      let run = runs.find((r) => r.part === part && r.material === material);
      if (!run) {
        run = { part, material, keys: new Map(), points: [], corners: [] };
        runs.push(run);
      }
      const position = at(gltf.accessors, primitive.attributes.POSITION);
      const positions = at(gltf.bufferViews, position.bufferView);
      const index = at(gltf.accessors, primitive.indices);
      const indices = at(gltf.bufferViews, index.bufferView);
      const size = COMPONENT[index.componentType as keyof typeof COMPONENT];
      const vertex = (i: number): number => {
        const offset = (indices.byteOffset ?? 0) + (index.byteOffset ?? 0) + i * size;
        const n =
          size === 1
            ? bin.getUint8(offset)
            : size === 2
              ? bin.getUint16(offset, true)
              : bin.getUint32(offset, true);
        const base =
          (positions.byteOffset ?? 0) +
          (position.byteOffset ?? 0) +
          n * (positions.byteStride ?? 12);
        const p = [0, 1, 2].map((k) =>
          Math.round(1000 * (bin.getFloat32(base + 4 * k, true) + (origin[k] as number))),
        );
        const key = p.join();
        let known = run.keys.get(key);
        if (known === undefined) {
          known = run.keys.size;
          run.keys.set(key, known);
          run.points.push(...p);
        }
        return known;
      };
      const base = source.name.split('_')[0] as string;
      const counts = triangles[part] as Map<string, number>;
      for (let i = 0; i < index.count; i += 3) {
        const [a, b, c] = [vertex(i), vertex(i + 1), vertex(i + 2)];
        // Thinner than a millimetre: gone, and its neighbours meet.
        if (a === b || b === c || c === a) continue;
        run.corners.push(a, b, c);
        counts.set(base, (counts.get(base) ?? 0) + 1);
      }
    }
  }

  const parts = declared.parts.map(({ name, heldBy }, i): ModelPart => {
    const pivot = pivots.get(i);
    if (!pivot) throw new Error(`the script makes no "${name}"`);
    const [largest] = [...(triangles[i] as Map<string, number>)].sort((a, b) => b[1] - a[1]);
    return { name, material: largest?.[0] ?? '', pivot, heldBy };
  });
  const problems = supportProblems(parts);
  if (problems.length > 0) throw new Error(problems.join('; '));
  return {
    triangles: runs.reduce((sum, run) => sum + run.corners.length / 3, 0),
    parts,
    materials,
    mesh: base64(runs.sort((a, b) => a.part - b.part).map(encodeRun)),
  };
}

function encodeRun({ part, material, keys, points, corners }: Run): Uint8Array {
  const count = corners.length / 3;
  if (keys.size > 255 || count > 255) {
    throw new Error('more than 255 vertices or triangles of one material in a part');
  }
  if (points.some((p) => Math.abs(p) > 32_767)) throw new Error('larger than 32 m');
  const out = new Uint8Array(4 + 2 * points.length + corners.length);
  const view = new DataView(out.buffer);
  out.set([part, material, keys.size, count]);
  points.forEach((p, i) => view.setInt16(4 + 2 * i, p, true));
  out.set(corners, 4 + 2 * points.length);
  return out;
}

const base64 = (chunks: readonly Uint8Array[]): string =>
  btoa(chunks.map((chunk) => String.fromCharCode(...chunk)).join(''));

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Hash of the files a model file is made from, whatever their line ends and order. */
export function sourceHash(files: Readonly<Record<string, string>>): Promise<string> {
  return sha256(
    Object.keys(files)
      .sort()
      .map((path) => `${path}\0${(files[path] as string).replace(/\r\n/g, '\n')}\0`)
      .join(''),
  );
}

export function contentHash(models: Readonly<Record<string, Model>>): Promise<string> {
  return sha256(JSON.stringify(models));
}

/** The text of a committed file: a line per part and per mesh, so that a change can be read. */
export async function modelFileText(
  models: Readonly<Record<string, Model>>,
  sources: string,
): Promise<string> {
  const file: ModelFile = {
    sculta: SCULTA_VERSION,
    sources,
    content: await contentHash(models),
    models,
  };
  const lines = (items: readonly unknown[]): string =>
    items.map((item) => `\n        ${JSON.stringify(item)}`).join(',');
  const body = Object.entries(models).map(
    ([name, m]) =>
      `    ${JSON.stringify(name)}: {\n      "triangles": ${m.triangles},\n` +
      `      "parts": [${lines(m.parts)}\n      ],\n      "materials": [${lines(m.materials)}\n      ],\n` +
      `      "mesh": ${JSON.stringify(m.mesh)}\n    }`,
  );
  return (
    `{\n  "sculta": ${JSON.stringify(file.sculta)},\n  "sources": ${JSON.stringify(file.sources)},\n` +
    `  "content": ${JSON.stringify(file.content)},\n  "models": {\n${body.join(',\n')}\n  }\n}\n`
  );
}
