/** Longer than no time at all (s): the ground under the camera is followed softly only then. */
const LEAST_S = 1e-4;

/**
 * Time between pictures (M5-64), from the time the browser gives its frame callback: that of the
 * picture, at even steps, however late the callback runs. A clock read in the callback would make
 * whatever moves go by uneven steps.
 */
export class FrameClock {
  #last: number | null = null;

  /** Seconds since the last picture, for one at `timeMs`; never 0 or less, almost 0 at the first. */
  step(timeMs: number): number {
    const dt = this.#last === null ? 0 : (timeMs - this.#last) / 1000;
    this.#last = timeMs;
    return Math.max(LEAST_S, dt);
  }
}
