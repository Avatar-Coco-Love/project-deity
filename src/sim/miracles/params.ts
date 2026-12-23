/** The tuning of the miracles (M4-04). */

/** Raising and lowering land: one dab of the brush. */
export const SHAPE_LAND = {
  /** Radius of the brush (metres, great circle). */
  radiusM: 80,
  /** Height of one dab at its centre (metres). */
  stepM: 8,
  /** Whole faith per dab. */
  cost: 5,
  /** A dab this near an earlier edit moves onto its centre, to be added to it or folded (metres). */
  mergeM: 27,
  /** Most edits kept: enough to reshape ~1.5 km^2 completely, at 40 bytes each. */
  maxEdits: 2048,
  /** A dab that would move the ground at its target by less than this (metres) is refused. */
  minEffectM: 1,
  /** The rim of the brush stays this far (metres) from the middle of an effigy: its foot. */
  effigyFootM: 12,
} as const;
