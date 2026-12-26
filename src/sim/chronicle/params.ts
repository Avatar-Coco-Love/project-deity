/** Limits of the chronicle (M5-32). See docs/ARCHITECTURE.md, "Forgetting". */
export const CHRONICLE = {
  /** Most events after a sweep. */
  keep: 8192,
  /** A sweep also comes before the day is over once there are this many. */
  crowded: 12_288,
  /** Most a save may hold: no honest world gets here, the sweep comes long before. */
  readable: 16_384,
} as const;
