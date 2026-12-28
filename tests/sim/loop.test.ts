import { describe, expect, it } from 'vitest';
import { TIME_SPEEDS } from '../../src/shared/commands';
import {
  MAX_FRAME_SECONDS,
  createFixedStep,
  createSim,
  createSimDriver,
  parseStartTick,
  parseTimeSpeed,
} from '../../src/sim';

describe('createFixedStep', () => {
  it('runs 10 ticks per second at 1x, with the remainder as alpha', () => {
    const s = createFixedStep();
    let ticks = 0;
    for (let i = 0; i < 60; i++) ticks += s.advance(1 / 60, 1);
    expect(ticks).toBe(10);
    expect(s.advance(0.05, 1)).toBe(0);
    expect(s.alpha).toBeCloseTo(0.5, 9);
    expect(s.advance(0.05, 1)).toBe(1);
    expect(s.alpha).toBeCloseTo(0, 9);
  });

  it('speed multiplies ticks; pause runs none and holds alpha', () => {
    const s = createFixedStep();
    expect(s.advance(0.1, 100)).toBe(100);
    expect(s.advance(0.1, 10)).toBe(10);
    s.advance(0.025, 1);
    const alpha = s.alpha;
    expect(alpha).toBeCloseTo(0.25, 9);
    expect(s.advance(0.2, 0)).toBe(0);
    expect(s.alpha).toBe(alpha);
  });

  it('clamps catch-up after a long frame (backgrounded tab) and ignores bad dt', () => {
    const s = createFixedStep();
    expect(s.advance(30, 1)).toBe(Math.floor(MAX_FRAME_SECONDS * 10));
    expect(s.advance(30, 100)).toBe(MAX_FRAME_SECONDS * 1000);
    expect(s.advance(-1, 1)).toBe(0);
    expect(s.advance(NaN, 1)).toBe(0);
    const t = createFixedStep({ maxFrameSeconds: 1, ticksPerSecond: 20 });
    expect(t.advance(5, 1)).toBe(20);
  });
});

describe('createSimDriver', () => {
  it('steps the sim from frame time and interpolates the render tick', () => {
    const sim = createSim({ startTick: 1000 });
    const d = createSimDriver(sim);
    expect(d.frame(0.25)).toBe(2);
    expect(sim.getView().tick).toBe(1002);
    expect(d.renderTick).toBeCloseTo(1002.5, 9);
    expect(d.alpha).toBeCloseTo(0.5, 9);
  });

  it('applies commands while paused (so the player can unpause)', () => {
    const sim = createSim({ startTick: 0, timeSpeed: 0 });
    const d = createSimDriver(sim);
    expect(d.frame(1 / 60)).toBe(0);
    sim.enqueue({ type: 'SetTimeSpeed', speed: 10 });
    expect(d.frame(1 / 60)).toBe(1); // the unpausing tick advances
    expect(sim.getView().timeSpeed).toBe(10);
    expect(d.frame(0.1)).toBe(10);
    sim.enqueue({ type: 'SetTimeSpeed', speed: 0 });
    const t = sim.getView().tick;
    // The pause applies at the first tick of the frame: the clock stops there.
    expect(d.frame(0.1)).toBe(0);
    expect(sim.getView().tick).toBe(t);
  });

  it('a long frame never runs more than the clamp', () => {
    const sim = createSim({ startTick: 0, timeSpeed: 100 });
    const d = createSimDriver(sim);
    expect(d.frame(60)).toBe(MAX_FRAME_SECONDS * 1000);
  });
});

describe('time URL parameters', () => {
  it('parses ?tick= and ?speed=', () => {
    expect(parseStartTick('?tick=62400')).toBe(62400);
    expect(parseStartTick('?tick=0')).toBe(0);
    for (const bad of ['', '?tick=', '?tick=-3', '?tick=1.5', '?tick=abc']) {
      expect(parseStartTick(bad)).toBeNull();
    }
    for (const speed of TIME_SPEEDS) expect(parseTimeSpeed(`?speed=${speed}`)).toBe(speed);
    for (const bad of ['', '?speed=', '?speed=3', '?speed=x'])
      expect(parseTimeSpeed(bad)).toBeNull();
  });
});
