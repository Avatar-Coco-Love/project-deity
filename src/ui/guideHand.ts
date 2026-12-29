/**
 * What the lines of the first minutes mean for a power that is on (M5-45). Else its standing hint
 * would ask for the same deed again once the line about it is read, and a tap on whoever the next line
 * speaks of would do it. Pure, tested.
 */

import type { GuideLine } from './guideFlow';
import type { PowerId } from './powers';

export class HandRest {
  /** Those that ease the need the line on the screen tells the end of. */
  #answered: readonly PowerId[] | null = null;
  /** The power to put away as soon as no finger uses it. */
  #due: PowerId | null = null;

  /**
   * Whether the hand is to be emptied now: once, after what came of the prayer was told. `active`: the
   * power that is on; `isBusy`: a finger draws, holds a place or chooses. Call every frame.
   */
  update(line: GuideLine | null, active: PowerId | null, isBusy: boolean): boolean {
    if (line?.step === null) this.#answered = line.answered;
    else if (this.#answered) {
      this.#due = active !== null && this.#answered.includes(active) ? active : null;
      this.#answered = null;
    }
    // The player went on to another power, or put it away.
    if (this.#due !== active) this.#due = null;
    if (this.#due === null || isBusy) return false;
    this.#due = null;
    return true;
  }
}

/** Whether to point at what the line speaks of: a tap there with another power on would use that. */
export const isPointing = (line: GuideLine | null, active: PowerId | null): boolean =>
  line?.target != null && (active === null || line.powers.includes(active));
