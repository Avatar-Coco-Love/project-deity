/** Numbers of the god's hand (M5-58), for tuning. See docs/systems/god-powers.md, "The hand". */

export const HAND = {
  /** Set down so near to where they were lifted (metres) they were not carried: nothing has happened. */
  stillM: 4,
  /**
   * Whoever was missing is home when the hand sets them down so near to the middle of their village
   * (metres), or when they come so near by themselves. Whoever is set down farther off looks around
   * there (`PLACES.astray`) and must not stray home from it: that would not be told as the god's doing.
   */
  homeM: 55,
  foundM: 45,
  /**
   * Where a hut, somebody else or a steep bank is in the way they are set down beside it, on one of so many places
   * on rings of these radii (metres).
   */
  besideM: [2, 4, 6, 8],
  directions: 8,
  /** So many cells of the ground are looked at in one go, so that asking never holds up a frame. */
  cellsAtOnce: 20,
  /** Whether whoever was missing has come home is looked at once in so many ticks. */
  stepTicks: 10,
  /** A tree set down so near to the store of a village (metres) is firewood (M5-59). */
  storeM: 14,
  /** With less room than this (kg) their store is full: the tree goes back instead of being wasted. */
  leastRoomKg: 10,
  /** Elsewhere it lies on ground no steeper than this (rise over run), so far from what stands there (metres). */
  treeSlope: 0.9,
  treeAsideM: 3,
  treeEffigyM: 8,
} as const;
