import { describe, expect, it } from 'vitest';
import {
  GROUP_FADE_S,
  HerdTracks,
  MAX_ANIMATION_RATE,
  NEW_TRACKS_PER_UPDATE,
  type HerdTrack,
} from '../../../src/render/wildlife/tracks';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import { herdPoses, type WildlifeView } from '../../../src/sim/wildlife';
import { viewOf, type TestHerd } from './helpers';

const DT = 1 / 60;
const M = PLANET_RADIUS_M;
const deer = (over: Partial<TestHerd> = {}): TestHerd => ({
  id: 1,
  species: 'deer',
  size: 20,
  ...over,
});
const run = (t: HerdTracks, view: WildlifeView | null, tick: number, seconds: number): void => {
  for (let s = 0; s < seconds; s += DT) t.update(view, tick, DT);
};
const track = (t: HerdTracks, id = 1): HerdTrack => t.get(id) as HerdTrack;

describe('HerdTracks', () => {
  it('settles where herdPoses puts the group and never writes the view', () => {
    const view = viewOf([deer({ east: 30 })], [deer()]);
    const copy = structuredClone(view.current);
    const tracks = new HerdTracks();
    run(tracks, view, 150, 4);
    const pose = herdPoses(view, 150)[0];
    const t = track(tracks);
    expect(Math.hypot(t.x - (pose?.x ?? 0), t.y - (pose?.y ?? 0)) * M).toBeLessThan(0.05);
    expect(view.current).toEqual(copy);
  });

  it('fades groups in and out instead of popping them', () => {
    const tracks = new HerdTracks();
    const both = viewOf([deer(), deer({ id: 2, east: 50 })]);
    let before = 0;
    for (let s = 0; s < 2 * GROUP_FADE_S; s += DT) {
      tracks.update(both, 100, DT);
      expect(track(tracks).fade - before).toBeLessThan((1.5 * DT) / GROUP_FADE_S);
      before = track(tracks).fade;
    }
    expect(before).toBe(1);
    const one = viewOf([deer()], [deer(), deer({ id: 2, east: 50 })], 200);
    tracks.update(one, 200, DT);
    expect(track(tracks, 2).gone).toBe(true);
    expect(track(tracks, 2).fade).toBeGreaterThan(0.95);
    run(tracks, one, 200, GROUP_FADE_S + 0.1);
    expect(tracks.get(2)).toBeUndefined();
    expect(tracks.list).toHaveLength(1);
    run(tracks, null, 200, GROUP_FADE_S + 0.1);
    expect(tracks.list).toHaveLength(0);
  });

  it('takes a large snapshot over in parts, and all of it', () => {
    const tracks = new HerdTracks();
    const n = 3 * NEW_TRACKS_PER_UPDATE + 5;
    const all = viewOf(Array.from({ length: n }, (_, i) => deer({ id: i + 1, east: 9 * i })));
    const counts = Array.from({ length: 5 }, () => {
      tracks.update(all, 100, DT);
      return tracks.list.length;
    });
    const c = NEW_TRACKS_PER_UPDATE;
    expect(counts).toEqual([c, 2 * c, 3 * c, n, n]);
    expect(tracks.list.some((t) => t.gone)).toBe(false);
  });

  it('eases a size that changes in a step', () => {
    const tracks = new HerdTracks();
    run(tracks, viewOf([deer()]), 100, 1);
    const grown = viewOf([deer({ size: 40 })], [deer()], 200);
    tracks.update(grown, 200, DT);
    expect(track(tracks).size).toBeLessThan(21);
    run(tracks, grown, 200, 8);
    expect(track(tracks).size).toBeCloseTo(40, 0);
  });

  it('stands still while paused, facing the same way', () => {
    const tracks = new HerdTracks();
    const view = viewOf([deer({ north: 40 })], [deer()]);
    let tick = 100;
    for (let i = 0; i < 200; i++) tracks.update(view, (tick += 0.17), DT);
    expect(track(tracks).fy).toBeGreaterThan(0.95);
    run(tracks, view, tick, 3);
    const t = { ...track(tracks) };
    const clock = tracks.animation;
    run(tracks, view, tick, 1);
    expect(tracks.paused).toBe(true);
    expect(tracks.animation).toBe(clock);
    expect(Math.hypot(track(tracks).x - t.x, track(tracks).y - t.y) * M).toBeLessThan(1e-3);
    expect(track(tracks).fy).toBeCloseTo(t.fy, 9);
  });

  it('moves without jitter at 100x, also when snapshots come late and skip steps', () => {
    const tracks = new HerdTracks();
    // 1,000 ticks/s, a snapshot every 0.2 s that covers 200 ticks: 10 m, 50 m/s on screen.
    let tick = 0;
    let shown = viewOf([deer()], [deer()], 0);
    let last = 0;
    const steps: number[] = [];
    for (let i = 0; i < 300; i++) {
      tick += 1000 * DT;
      // Handed over up to 40 ms late.
      const due = Math.floor((tick - (i % 3) * 20) / 200) * 200;
      if (due > shown.current.tick) {
        shown = viewOf([deer({ east: due / 20 })], [deer({ east: due / 20 - 10 })], due, 200);
      }
      tracks.update(shown, tick, DT);
      const x = track(tracks).x * M;
      if (i > 120) steps.push(x - last);
      last = x;
    }
    const mean = steps.reduce((a, b) => a + b, 0) / steps.length;
    expect(mean).toBeCloseTo(50 * DT, 1);
    // Always forward, and close to the mean.
    expect(Math.min(...steps)).toBeGreaterThan(0.5 * mean);
    expect(Math.max(...steps)).toBeLessThan(1.5 * mean);
    // Legs and wings are not sped up with the world.
    expect(tracks.rate).toBeLessThanOrEqual(MAX_ANIMATION_RATE);
  });
});
