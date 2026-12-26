/**
 * Data of the settlement models (M5-31): what they are made of and what holds what up. Pure, no
 * three.js: the sim reads the parts (material, supports), the renderer decodes the mesh
 * (`render/models.ts`). Written by `tools/models/build.mjs`, never by hand. See
 * docs/ARCHITECTURE.md, "Settlement models".
 *
 * Model space: metres, true size; x ahead, y up, z to the right; the model stands on y = 0.
 */

/** In {@link ModelPart.heldBy}: the part stands on the ground. */
export const GROUND = 'ground';

export interface ModelPart {
  readonly name: string;
  /** What it is made of (`wood`, `daub`, ...); of a part of several materials, the largest. */
  readonly material: string;
  /** The point it turns about (metres, model space): shoulder, hinge, foot of a post. */
  readonly pivot: readonly [number, number, number];
  /**
   * What carries it: {@link GROUND} or parts of the same model. For a piece of a building the
   * pieces it rests on; for a limb or a tool what it moves with.
   */
  readonly heldBy: readonly string[];
}

/** One look of a surface; `material` names of parts are these up to an underscore. */
export interface ModelMaterial {
  readonly name: string;
  /** sRGB, `#rrggbb`. */
  readonly color: string;
  /** 1 if it shines by itself (fire), else 0. */
  readonly glow: number;
}

export interface Model {
  readonly triangles: number;
  /** The part number of a vertex is the index here. */
  readonly parts: readonly ModelPart[];
  readonly materials: readonly ModelMaterial[];
  /**
   * Base64 of runs of triangles that share a part and a material, up to the end of the data: four
   * bytes (part, material, vertices, triangles), then the vertices as 3 little-endian int16 in
   * millimetres, then 3 bytes per triangle, counter-clockwise seen from outside.
   */
  readonly mesh: string;
}

/** A committed file of models. */
export interface ModelFile<Name extends string = string> {
  /** Version of Sculta that made it. */
  readonly sculta: string;
  /** Hash of the scripts and the converter it was made from. */
  readonly sources: string;
  /** Hash of `models`. */
  readonly content: string;
  readonly models: Readonly<Record<Name, Model>>;
}

/** What is wrong with the supports of a model; empty if every part is carried by the ground. */
export function supportProblems(
  parts: readonly Pick<ModelPart, 'name' | 'heldBy'>[],
): readonly string[] {
  const problems: string[] = [];
  const byName = new Map(parts.map((part) => [part.name, part]));
  if (byName.size !== parts.length) problems.push('two parts have the same name');
  for (const { name, heldBy } of parts) {
    if (name === GROUND) problems.push(`a part is called "${GROUND}"`);
    if (heldBy.length === 0) problems.push(`nothing holds "${name}"`);
    for (const by of heldBy) {
      if (by !== GROUND && !byName.has(by)) problems.push(`"${name}" rests on unknown "${by}"`);
    }
  }
  // Parts whose supports all stand, again and again: what is left over hangs on a cycle.
  const stands = new Set([GROUND]);
  for (let before = 0; before !== stands.size;) {
    before = stands.size;
    for (const { name, heldBy } of parts) {
      if (heldBy.length > 0 && heldBy.every((by) => stands.has(by))) stands.add(name);
    }
  }
  for (const { name } of parts) {
    if (!stands.has(name)) problems.push(`the supports of "${name}" do not end on the ground`);
  }
  return problems;
}
