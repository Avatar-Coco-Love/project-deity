/**
 * Terrain reveal at start-up (M3-01a). Until the planet data and the first planet-aware chunks
 * exist the scene shows a featureless ocean globe with its atmosphere (the sky pass draws the sea
 * where no terrain is drawn), so no continent appears and then changes shape; then the terrain
 * fades in over the sea. Pure logic (no three.js), unit-tested; `planetScene.ts` drives it.
 */

/** Fade-in duration of the terrain (ms). */
export const REVEAL_FADE_MS = 700;

/**
 * Longest wait (ms) after the planet arrived for the chunks under the camera before the terrain is
 * revealed anyway (slow devices: coarse chunks then still fill in while it fades).
 */
export const REVEAL_TIMEOUT_MS = 2500;

/** Reveal phase. */
export type RevealPhase = 'waiting' | 'building' | 'fading' | 'shown';

/** Mutable reveal state (one per scene). */
export interface RevealState {
  phase: RevealPhase;
  /** Time the planet-aware terrain was set (ms), while building. */
  buildingSince: number;
  /** Time the fade started (ms). */
  fadeStart: number;
}

export function createRevealState(): RevealState {
  return { phase: 'waiting', buildingSince: 0, fadeStart: 0 };
}

/** The planet-aware terrain was configured at `now`: start building (from `waiting` only). */
export function revealPlanetSet(state: RevealState, now: number): void {
  if (state.phase !== 'waiting') return;
  state.phase = 'building';
  state.buildingSince = now;
}

/** Show the terrain without waiting for planet data (e.g. generation failed). */
export function revealNow(state: RevealState, now: number): void {
  if (state.phase === 'waiting' || state.phase === 'building') {
    state.phase = 'fading';
    state.fadeStart = now;
  }
}

/** What the chunk LOD reported this frame. */
export interface RevealLodStats {
  /** Chunks drawn. */
  readonly drawn: number;
  /** Chunks of the selection still missing (stale chunks being rebuilt count too). */
  readonly pending: number;
}

/**
 * Advances the state for this frame and returns the terrain opacity in [0, 1] (0 = the bare
 * ocean globe). Building ends when the chunks under the camera are complete (`pending` 0 with
 * something drawn) or after {@link REVEAL_TIMEOUT_MS}; the fade is a smoothstep over
 * {@link REVEAL_FADE_MS}. Returns true in `started` the frame the fade begins.
 */
export function updateReveal(
  state: RevealState,
  now: number,
  lod: RevealLodStats,
): { amount: number; started: boolean } {
  let started = false;
  if (state.phase === 'building') {
    const complete = lod.drawn > 0 && lod.pending === 0;
    if (complete || now - state.buildingSince >= REVEAL_TIMEOUT_MS) {
      state.phase = 'fading';
      state.fadeStart = now;
      started = true;
    }
  }
  if (state.phase === 'waiting' || state.phase === 'building') return { amount: 0, started };
  if (state.phase === 'shown') return { amount: 1, started };
  const t = Math.min(1, Math.max(0, (now - state.fadeStart) / REVEAL_FADE_MS));
  if (t >= 1) state.phase = 'shown';
  return { amount: t * t * (3 - 2 * t), started };
}

/** True while chunks should be requested and drawn (not before the planet-aware terrain exists). */
export function revealWantsChunks(state: RevealState): boolean {
  return state.phase !== 'waiting';
}
