/** Numbers of the trees the hand can lift (M5-59), for tuning. See docs/systems/vegetation.md. */

export const TREES = {
  /**
   * So many places where a tree was pulled up are remembered. One more, and a new tree has grown where
   * the first was. A village burns some three trees a week.
   */
  mostTaken: 2048,
  /** So many trees lie about at most. One more, and the oldest has rotted away. */
  mostLying: 64,
  /**
   * Firewood of a tree so many metres tall is this x height², in kg: 50 of 10 m, 200 of 20 m, 800 of
   * the tallest. Trunks weigh more, but what is not split and dried burns badly.
   */
  woodKgPerM2: 0.5,
  loved: {
    /** Share of the trees near a village that somebody there loves. */
    share: 0.2,
    /** Near is within so many metres of its middle. */
    metres: 300,
    /** Old enough to have a tree. */
    fromAge: 6,
  },
} as const;
