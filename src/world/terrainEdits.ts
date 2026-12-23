/**
 * Terrain edits (M4-04): the delta layer over the generated terrain. The sim owns the list
 * (`SimView.terrainEdits`); every terrain that must show it (main thread, chunk workers) holds a
 * {@link TerrainEditField} set from the same list, so they agree bit for bit. Pure, no three.js.
 * See docs/ARCHITECTURE.md, "Terrain edits".
 */

import type { Vec3 } from '../shared/math';

/** One radial brush edit, plain data. */
export interface TerrainEdit {
  /** Unit direction. */
  readonly center: Vec3;
  /** Great-circle radius (radians), (0, {@link TERRAIN_EDIT_MAX_RADIUS}]. */
  readonly radius: number;
  /** Height added at the centre in metres (negative = lowered), falling to 0 at the rim. */
  readonly metres: number;
}

/** All edits together move no point by more than this many metres, up or down. */
export const TERRAIN_EDIT_MAX_M = 48;
export const TERRAIN_EDIT_MAX_RADIUS = 0.1;

/** The brush at squared relative distance `t2` = (d / radius)^2: 1 to 0, value and slope 0 at 1. */
export function editFalloff(t2: number): number {
  if (t2 >= 1) return 0;
  const k = 1 - t2;
  return k * k;
}

/** Chord on the unit sphere of the great-circle angle `rad`. */
const chordOf = (rad: number): number => 2 * Math.sin(rad / 2);

/** Metres `edit` alone adds at the unit direction. */
export function editMetresAt(edit: TerrainEdit, x: number, y: number, z: number): number {
  const { center: c } = edit;
  const r = chordOf(edit.radius);
  const d2 = (x - c.x) ** 2 + (y - c.y) ** 2 + (z - c.z) ** 2;
  return edit.metres * editFalloff(d2 / (r * r));
}

/**
 * The centre a dab at `center` gets: that of the nearest edit of the same radius within `mergeRad`,
 * into which {@link applyTerrainEdit} then merges it, else its own.
 */
export function mergedCenter(
  edits: readonly TerrainEdit[],
  center: Vec3,
  radius: number,
  mergeRad: number,
): Vec3 {
  let best = center;
  let limit = chordOf(mergeRad) ** 2;
  for (const e of edits) {
    if (e.radius !== radius) continue;
    const c = e.center;
    const d2 = (center.x - c.x) ** 2 + (center.y - c.y) ** 2 + (center.z - c.z) ** 2;
    if (d2 < limit) {
      limit = d2;
      best = c;
    }
  }
  return best;
}

/**
 * The list after `edit`: added to the edit with exactly its centre and radius, which goes when its
 * metres reach 0, else appended. A function of the sequence of edits alone; the input is kept.
 */
export function applyTerrainEdit(
  edits: readonly TerrainEdit[],
  edit: TerrainEdit,
): readonly TerrainEdit[] {
  const { x, y, z } = edit.center;
  const i = edits.findIndex(
    ({ center: c, radius }) => c.x === x && c.y === y && c.z === z && radius === edit.radius,
  );
  const next = edits.slice();
  const metres = edit.metres + (i < 0 ? 0 : (edits[i] as TerrainEdit).metres);
  const merged = Object.freeze({ center: Object.freeze({ x, y, z }), radius: edit.radius, metres });
  if (i < 0) next.push(merged);
  else if (metres === 0) next.splice(i, 1);
  else next[i] = merged;
  return Object.freeze(next);
}

/** Checked, frozen copy of a list from outside (a save). Throws on anything malformed. */
export function terrainEditList(edits: readonly TerrainEdit[]): readonly TerrainEdit[] {
  return Object.freeze(
    edits.map(({ center: { x, y, z }, radius, metres }) => {
      const ok =
        Math.abs(Math.hypot(x, y, z) - 1) < 1e-6 &&
        radius > 0 &&
        radius <= TERRAIN_EDIT_MAX_RADIUS &&
        Number.isFinite(metres);
      if (!ok) throw new RangeError('malformed terrain edit');
      return Object.freeze({ center: Object.freeze({ x, y, z }), radius, metres });
    }),
  );
}

/** Edits in one list but not the other (by identity): where the ground may differ. */
export function changedEdits(
  before: readonly TerrainEdit[],
  after: readonly TerrainEdit[],
): TerrainEdit[] {
  const a = new Set(before);
  const b = new Set(after);
  return [...before.filter((e) => !b.has(e)), ...after.filter((e) => !a.has(e))];
}

const STRIDE = 5;

/** The list as numbers (x, y, z, radius, metres per edit): what goes to the chunk workers. */
export function packTerrainEdits(edits: readonly TerrainEdit[]): Float64Array {
  const out = new Float64Array(STRIDE * edits.length);
  edits.forEach(({ center: c, radius, metres }, i) =>
    out.set([c.x, c.y, c.z, radius, metres], STRIDE * i),
  );
  return out;
}

export function unpackTerrainEdits(packed: Float64Array): TerrainEdit[] {
  const out: TerrainEdit[] = [];
  for (let i = 0; i < packed.length; i += STRIDE) {
    const [x, y, z, radius, metres] = packed.subarray(i, i + STRIDE) as unknown as number[];
    out.push({
      center: { x: x as number, y: y as number, z: z as number },
      radius: radius as number,
      metres: metres as number,
    });
  }
  return out;
}

/** The edits of one terrain, indexed for sampling. */
export interface TerrainEditField {
  readonly edits: readonly TerrainEdit[];
  /** Changes whenever the list does. */
  readonly revision: number;
  /** Replaces the list; does nothing when it is the same array. */
  set(edits: readonly TerrainEdit[]): void;
  /** Sum of all edits at the unit direction (metres, not limited to {@link TERRAIN_EDIT_MAX_M}). */
  sumAt(x: number, y: number, z: number): number;
}

/** Bins of the unit cube per axis: ~160 m, so a brush of 80 m reaches 1 to 8 of them. */
const BINS = 80;
const binOf = (v: number): number => Math.floor((v + 1.5) * (BINS / 2));

export function createTerrainEditField(): TerrainEditField {
  let edits: readonly TerrainEdit[] = [];
  let revision = 0;
  /** Bin -> x, y, z, 1 / r^2, metres of every edit reaching it, in list order. */
  let bins: Map<number, number[]> | null = null;
  return {
    get edits() {
      return edits;
    },
    get revision() {
      return revision;
    },
    set(next) {
      if (next === edits) return;
      edits = next;
      revision++;
      bins = next.length > 0 ? new Map() : null;
      if (!bins) return;
      for (const { center: c, radius, metres } of next) {
        const r = chordOf(radius);
        const x1 = binOf(c.x + r);
        const y1 = binOf(c.y + r);
        const z1 = binOf(c.z + r);
        for (let i = binOf(c.x - r); i <= x1; i++) {
          for (let j = binOf(c.y - r); j <= y1; j++) {
            for (let k = binOf(c.z - r); k <= z1; k++) {
              const key = (i * 256 + j) * 256 + k;
              const bin = bins.get(key);
              if (bin) bin.push(c.x, c.y, c.z, 1 / (r * r), metres);
              else bins.set(key, [c.x, c.y, c.z, 1 / (r * r), metres]);
            }
          }
        }
      }
    },
    sumAt(x, y, z) {
      const bin = bins?.get((binOf(x) * 256 + binOf(y)) * 256 + binOf(z));
      if (!bin) return 0;
      let sum = 0;
      for (let o = 0; o < bin.length; o += STRIDE) {
        const dx = x - (bin[o] as number);
        const dy = y - (bin[o + 1] as number);
        const dz = z - (bin[o + 2] as number);
        const k = 1 - (dx * dx + dy * dy + dz * dz) * (bin[o + 3] as number);
        if (k > 0) sum += (bin[o + 4] as number) * k * k;
      }
      return sum;
    },
  };
}
