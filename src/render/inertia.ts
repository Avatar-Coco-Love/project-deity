/**
 * Frame-rate independent 2D inertia (pure, no DOM).
 *
 * Velocity decays exponentially, v(t) = v0 * exp(-t / tau). `step(dt)` returns the exact
 * displacement integrated over `dt` (v * tau * (1 - exp(-dt / tau))), so the path is the same
 * whatever the frame rate. Motion stops once the speed falls below a threshold.
 */

/** Time constant (s) of the velocity decay: speed falls to ~37% after this long. */
export const INERTIA_TIME_CONSTANT_S = 0.35;
/** Inertia stops below this speed (px/s). */
export const INERTIA_STOP_SPEED = 15;

export class Inertia {
  readonly tau: number;
  readonly stopSpeed: number;
  #vx = 0;
  #vy = 0;

  constructor(tau = INERTIA_TIME_CONSTANT_S, stopSpeed = INERTIA_STOP_SPEED) {
    this.tau = tau;
    this.stopSpeed = stopSpeed;
  }

  get active(): boolean {
    return this.#vx !== 0 || this.#vy !== 0;
  }

  /** Current velocity (px/s). */
  get velocity(): { vx: number; vy: number } {
    return { vx: this.#vx, vy: this.#vy };
  }

  /** Starts coasting at (vx, vy) px/s; speeds below the stop threshold (or non-finite) stop. */
  start(vx: number, vy: number): void {
    if (!Number.isFinite(vx) || !Number.isFinite(vy) || Math.hypot(vx, vy) < this.stopSpeed) {
      this.stop();
      return;
    }
    this.#vx = vx;
    this.#vy = vy;
  }

  stop(): void {
    this.#vx = 0;
    this.#vy = 0;
  }

  /** Advances by `dt` seconds; returns the displacement (px) covered during that time. */
  step(dt: number): { dx: number; dy: number } {
    if (!this.active || !(dt > 0)) return { dx: 0, dy: 0 };
    const decay = Math.exp(-dt / this.tau);
    const k = this.tau * (1 - decay);
    const dx = this.#vx * k;
    const dy = this.#vy * k;
    this.#vx *= decay;
    this.#vy *= decay;
    if (Math.hypot(this.#vx, this.#vy) < this.stopSpeed) this.stop();
    return { dx, dy };
  }
}
