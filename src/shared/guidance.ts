/**
 * How far a player is with the first minutes of a world (M5-45). Plain data, shared because it is
 * saved with the world and only the UI knows what it means (`ui/guideFlow.ts`).
 */

/** What a new player gets to know, in this order. Saved: append only. */
export const GUIDE_STEPS = ['look', 'prayer', 'help', 'word', 'time'] as const;
export type GuideStep = (typeof GUIDE_STEPS)[number];

export interface Guidance {
  /** What the player has done, in the order of {@link GUIDE_STEPS}. */
  readonly done: readonly GuideStep[];
  /** The player has been told that the first village is theirs. */
  readonly isWonSeen: boolean;
}

/** Of a new world. */
export const NEW_GUIDANCE: Guidance = Object.freeze({ done: Object.freeze([]), isWonSeen: false });

/** What `x` from storage says; null: nothing that can be believed. */
export function readGuidance(x: unknown): Guidance | null {
  const { done, isWonSeen } = (x ?? {}) as Record<string, unknown>;
  if (!Array.isArray(done) || typeof isWonSeen !== 'boolean') return null;
  const known = GUIDE_STEPS.filter((step) => done.includes(step));
  if (known.length !== done.length) return null;
  return Object.freeze({ done: Object.freeze(known), isWonSeen });
}
