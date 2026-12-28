/**
 * Ranks of the god (M5-39), from the lowest to the highest. Valley, region and world are to follow
 * ("Rank and zoom" in docs/DESIGN.md).
 */
export const RANKS = ['whisper', 'village'] as const;

export type Rank = (typeof RANKS)[number];
