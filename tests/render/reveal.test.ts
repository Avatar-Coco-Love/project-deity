import { describe, expect, it } from 'vitest';
import {
  REVEAL_FADE_MS,
  REVEAL_TIMEOUT_MS,
  createRevealState,
  revealNow,
  revealPlanetSet,
  revealWantsChunks,
  updateReveal,
} from '../../src/render/reveal';

const busy = { drawn: 3, pending: 5 };
const done = { drawn: 12, pending: 0 };

describe('terrain reveal (M3-01a)', () => {
  it('shows the bare globe and builds nothing until the planet terrain is set', () => {
    const s = createRevealState();
    expect(revealWantsChunks(s)).toBe(false);
    for (const t of [0, 1000, 60000]) expect(updateReveal(s, t, done).amount).toBe(0);
    revealPlanetSet(s, 5000);
    expect(revealWantsChunks(s)).toBe(true);
  });

  it('waits for the chunks under the camera, then fades in once', () => {
    const s = createRevealState();
    revealPlanetSet(s, 1000);
    expect(updateReveal(s, 1100, busy)).toEqual({ amount: 0, started: false });
    expect(updateReveal(s, 1200, { drawn: 0, pending: 0 }).amount).toBe(0);
    expect(updateReveal(s, 1300, done)).toEqual({ amount: 0, started: true });
    const mid = updateReveal(s, 1300 + REVEAL_FADE_MS / 2, busy);
    expect(mid.amount).toBeCloseTo(0.5, 6);
    expect(mid.started).toBe(false);
    let last = 0;
    for (let t = 1300; t <= 1300 + REVEAL_FADE_MS; t += 50) {
      const a = updateReveal(s, t, busy).amount;
      expect(a).toBeGreaterThanOrEqual(last);
      last = a;
    }
    expect(updateReveal(s, 1300 + REVEAL_FADE_MS, busy).amount).toBe(1);
    expect(updateReveal(s, 99999, busy)).toEqual({ amount: 1, started: false });
    // Setting the planet again (or later chunk work) never hides the terrain again.
    revealPlanetSet(s, 100000);
    expect(updateReveal(s, 100001, busy).amount).toBe(1);
  });

  it('reveals after the timeout on slow devices, and at once without planet data', () => {
    const s = createRevealState();
    revealPlanetSet(s, 0);
    expect(updateReveal(s, REVEAL_TIMEOUT_MS - 1, busy).started).toBe(false);
    expect(updateReveal(s, REVEAL_TIMEOUT_MS, busy).started).toBe(true);
    const f = createRevealState();
    revealNow(f, 10);
    expect(revealWantsChunks(f)).toBe(true);
    expect(updateReveal(f, 10 + REVEAL_FADE_MS, busy).amount).toBe(1);
  });
});
