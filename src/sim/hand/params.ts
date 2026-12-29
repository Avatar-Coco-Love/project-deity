/** Numbers of the god's hand (M5-58), for tuning. See docs/systems/god-powers.md, "The hand". */

export const HAND = {
  /** Set down so near to where they were lifted (metres) they were not carried: nothing has happened. */
  stillM: 4,
  /** Whoever was missing is home so near to the middle of their village (metres): among the huts. */
  homeM: 45,
  /**
   * Where a hut, somebody else or a steep bank is in the way they are set down beside it, on one of so many places
   * on rings of these radii (metres).
   */
  besideM: [2, 4, 6, 8],
  directions: 8,
  /** Whether whoever was missing has come home is looked at once in so many ticks. */
  stepTicks: 10,
} as const;
