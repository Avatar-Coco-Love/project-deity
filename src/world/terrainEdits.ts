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

/** The edits together move no point by more than this many metres, up or down. */
export const TERRAIN_EDIT_MAX_M = 48;
const TERRAIN_EDIT_MAX_RADIUS = 0.1;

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

const distance2 = (a: Vec3, b: Vec3): number =>
  (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;

/**
 * Index of the edit a dab may be added to, or -1: the nearest one of the same radius and direction
 * (up or down) within `mergeRad`, with no edit of the other direction after it that the dab could
 * overlap. Only then is adding to it the same as appending, as edits apply in order and each stops
 * at the limits of the ground ({@link TerrainEditField.foldGathered}).
 */
function mergeIndex(edits: readonly TerrainEdit[], dab: TerrainEdit, mergeRad: number): number {
  const { center, radius, metres } = dab;
  let best = -1;
  let limit = chordOf(mergeRad) ** 2;
  for (let i = edits.length - 1; i >= 0; i--) {
    const e = edits[i] as TerrainEdit;
    const d2 = distance2(center, e.center);
    if (e.metres > 0 !== metres > 0) {
      if (d2 < (e.radius + radius + mergeRad) ** 2) break;
    } else if (e.radius === radius && (best < 0 ? d2 <= limit : d2 < limit)) {
      limit = d2;
      best = i;
    }
  }
  return best;
}

/**
 * `dab` moved onto the centre of a near earlier edit of its radius (within `mergeRad`): one that
 * {@link applyTerrainEdit} can then add it to, else the nearest of either direction, so that going
 * back and forth on one spot stays on one centre and can be folded. As it is if none is near.
 */
export function mergedDab(
  edits: readonly TerrainEdit[],
  dab: TerrainEdit,
  mergeRad: number,
): TerrainEdit {
  let into = edits[mergeIndex(edits, dab, mergeRad)];
  if (!into) {
    let limit = chordOf(mergeRad) ** 2;
    for (const e of edits) {
      const d2 = distance2(dab.center, e.center);
      if (e.radius !== dab.radius || d2 > limit) continue;
      limit = d2;
      into = e;
    }
  }
  return into ? { ...dab, center: into.center } : dab;
}

/**
 * Folds back and forth on one spot, in place: three edits of one centre and radius, the middle one
 * the other way and no larger than either neighbour, move every point as their sum does. If the
 * first or the third stops at a limit of the ground, so does the sum; the middle one cannot reach
 * the other limit unless the third stops at this one anyway. Edits between them that go the way of
 * the outer two may be passed over; one the other way that overlaps stops the search. `i`: the
 * edit just changed. So a spot keeps a few edits however often its direction changes.
 */
function foldBackAndForth(edits: TerrainEdit[], i: number): void {
  let last = i;
  for (;;) {
    const c = edits[last] as TerrainEdit;
    let back = -1;
    let first = -1;
    for (let k = last - 1; k >= 0 && first < 0; k--) {
      const e = edits[k] as TerrainEdit;
      const d2 = distance2(c.center, e.center);
      if (d2 >= (c.radius + e.radius) ** 2) continue;
      const same = d2 === 0 && e.radius === c.radius;
      if (e.metres > 0 !== c.metres > 0) {
        if (!same || back >= 0) return;
        back = k;
      } else if (same && back >= 0) first = k;
    }
    if (first < 0) return;
    const a = edits[first] as TerrainEdit;
    const b = edits[back] as TerrainEdit;
    if (Math.abs(b.metres) > Math.min(Math.abs(a.metres), Math.abs(c.metres))) return;
    edits[first] = Object.freeze({ ...a, metres: a.metres + b.metres + c.metres });
    edits.splice(last, 1);
    edits.splice(back, 1);
    last = first;
  }
}

/**
 * The list after `edit`: added to an earlier edit of exactly its centre and radius where that is
 * the same as appending it (`mergeIndex`), else appended; then back and forth on that spot is
 * folded ({@link foldBackAndForth}). The ground is the same as with the edit appended. The input is
 * kept.
 */
export function applyTerrainEdit(
  edits: readonly TerrainEdit[],
  edit: TerrainEdit,
): readonly TerrainEdit[] {
  const { x, y, z } = edit.center;
  const i = mergeIndex(edits, edit, 0);
  const next = edits.slice();
  const metres = edit.metres + (i < 0 ? 0 : (edits[i] as TerrainEdit).metres);
  const merged = Object.freeze({ center: Object.freeze({ x, y, z }), radius: edit.radius, metres });
  const at = i < 0 ? next.length : i;
  next[at] = merged;
  foldBackAndForth(next, at);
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

/** Numbers per edit in a packed list. */
export const TERRAIN_EDIT_STRIDE = 5;

/** The list as numbers (x, y, z, radius, metres per edit): what goes to the chunk workers. */
export function packTerrainEdits(edits: readonly TerrainEdit[]): Float64Array {
  const out = new Float64Array(TERRAIN_EDIT_STRIDE * edits.length);
  edits.forEach(({ center: c, radius, metres }, i) =>
    out.set([c.x, c.y, c.z, radius, metres], TERRAIN_EDIT_STRIDE * i),
  );
  return out;
}

export function unpackTerrainEdits(packed: Float64Array): TerrainEdit[] {
  const out: TerrainEdit[] = [];
  for (let i = 0; i < packed.length; i += TERRAIN_EDIT_STRIDE) {
    const [x, y, z, radius, metres] = packed.subarray(
      i,
      i + TERRAIN_EDIT_STRIDE,
    ) as unknown as number[];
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
  /**
   * Collects the edits that reach the unit direction, for {@link foldGathered}. Returns whether any
   * raises ({@link RAISES}) or lowers ({@link LOWERS}) there, as bits; 0: none.
   */
  gatherAt(x: number, y: number, z: number): number;
  /**
   * Metres the gathered edits, then `extraM`, move the ground whose limits there are `lo` <= 0 <=
   * `hi`: applied in order, each stopping at the limits. So nothing piles up unseen behind a limit,
   * and an edit the other way always starts from the ground as it is.
   */
  foldGathered(lo: number, hi: number, extraM: number): number;
}

/** Bits of {@link TerrainEditField.gatherAt}. */
export const RAISES = 1;
export const LOWERS = 2;

/** Bins of the unit cube per axis: ~160 m, so a brush of 80 m reaches 1 to 8 of them. */
const BINS = 80;
const binOf = (v: number): number => Math.floor((v + 1.5) * (BINS / 2));

export function createTerrainEditField(): TerrainEditField {
  let edits: readonly TerrainEdit[] = [];
  let revision = 0;
  /** Bin -> x, y, z, 1 / r^2, metres of every edit reaching it, in list order. */
  let bins: Map<number, number[]> | null = null;
  const gathered: number[] = [];
  let count = 0;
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
    gatherAt(x, y, z) {
      count = 0;
      const bin = bins?.get((binOf(x) * 256 + binOf(y)) * 256 + binOf(z));
      if (!bin) return 0;
      let bits = 0;
      for (let o = 0; o < bin.length; o += TERRAIN_EDIT_STRIDE) {
        const dx = x - (bin[o] as number);
        const dy = y - (bin[o + 1] as number);
        const dz = z - (bin[o + 2] as number);
        const k = 1 - (dx * dx + dy * dy + dz * dz) * (bin[o + 3] as number);
        if (k <= 0) continue;
        const m = (bin[o + 4] as number) * k * k;
        gathered[count++] = m;
        bits |= m > 0 ? RAISES : LOWERS;
      }
      return bits;
    },
    foldGathered(lo, hi, extraM) {
      let d = 0;
      for (let i = 0; i < count; i++) {
        d += gathered[i] as number;
        d = d < lo ? lo : d > hi ? hi : d;
      }
      d += extraM;
      return d < lo ? lo : d > hi ? hi : d;
    },
  };
}
