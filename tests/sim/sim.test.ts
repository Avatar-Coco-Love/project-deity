import { describe, expect, it } from 'vitest';
import type { GameEvent } from '../../src/shared/events';
import {
  DEFAULT_START_TICK,
  SEASON_LENGTH_DAYS,
  Season,
  TICKS_PER_DAY,
  TICKS_PER_YEAR,
  createSim,
  season,
  worldClock,
  type Sim,
} from '../../src/sim';

/** Records every event of a sim. */
function record(sim: Sim): GameEvent[] {
  const log: GameEvent[] = [];
  sim.on('DayStarted', (e) => log.push(e));
  sim.on('SeasonChanged', (e) => log.push(e));
  sim.on('TimeSpeedChanged', (e) => log.push(e));
  return log;
}

describe('createSim', () => {
  it('starts at the default tick: northern summer solstice morning at lon 0', () => {
    const v = createSim().getView();
    expect(v.tick).toBe(DEFAULT_START_TICK);
    expect(v.timeSpeed).toBe(1);
    expect(v.paused).toBe(false);
    expect(v.clock).toEqual(worldClock(DEFAULT_START_TICK));
    expect(v.clock.season).toBe(Season.Summer);
    expect(v.clock.yearFraction).toBeCloseTo(0.25 + 0.32 / 8, 3);
    expect(v.clock.timeOfDay).toBeCloseTo(0.32, 3);
  });

  it('views are immutable snapshots, cached until the state changes', () => {
    const sim = createSim({ startTick: 0 });
    const a = sim.getView();
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(a.clock)).toBe(true);
    expect(sim.getView()).toBe(a);
    sim.tick();
    const b = sim.getView();
    expect(b).not.toBe(a);
    expect(a.tick).toBe(0);
    expect(b.tick).toBe(1);
  });

  it('is deterministic: same seed, start and commands -> same views and events', () => {
    const run = (): { view: unknown; log: GameEvent[] } => {
      const sim = createSim({ seed: 'deity', startTick: TICKS_PER_DAY - 5 });
      const log = record(sim);
      for (let i = 0; i < 3 * TICKS_PER_DAY; i++) {
        if (i === 100) sim.enqueue({ type: 'SetTimeSpeed', speed: 10 });
        if (i === 200) sim.enqueue({ type: 'SetTimeSpeed', speed: 1 });
        sim.tick();
      }
      return { view: JSON.parse(JSON.stringify(sim.getView())), log };
    };
    const a = run();
    expect(run()).toEqual(a);
    expect(JSON.parse(JSON.stringify(a.log))).toEqual(a.log); // plain JSON data
  });

  it('applies commands at the start of the next tick, in order', () => {
    const sim = createSim({ startTick: 10 });
    const log = record(sim);
    sim.enqueue({ type: 'SetTimeSpeed', speed: 10 });
    sim.enqueue({ type: 'SetTimeSpeed', speed: 100 });
    expect(sim.getView().timeSpeed).toBe(1); // not before the tick
    sim.tick();
    expect(sim.getView().timeSpeed).toBe(100);
    expect(sim.getView().tick).toBe(11);
    expect(log).toEqual([
      { type: 'TimeSpeedChanged', speed: 10, previous: 1, tick: 10 },
      { type: 'TimeSpeedChanged', speed: 100, previous: 10, tick: 10 },
    ]);
  });

  it('pause stops the clock; queued commands still apply, and unpausing resumes', () => {
    const sim = createSim({ startTick: 50 });
    sim.enqueue({ type: 'SetTimeSpeed', speed: 0 });
    sim.tick(); // the pause applies at the start of this tick, so it does not advance
    expect(sim.getView().tick).toBe(50);
    expect(sim.getView().paused).toBe(true);
    for (let i = 0; i < 10; i++) sim.tick();
    expect(sim.getView().tick).toBe(50);
    sim.enqueue({ type: 'SetTimeSpeed', speed: 1 });
    sim.tick();
    expect(sim.getView().tick).toBe(51);
    expect(sim.getView().paused).toBe(false);
  });

  it('ignores invalid or unchanged speeds and commands without a system yet', () => {
    const sim = createSim({ startTick: 0 });
    const log = record(sim);
    sim.enqueue({ type: 'SetTimeSpeed', speed: 7 } as never);
    sim.enqueue({ type: 'SetTimeSpeed', speed: 1 });
    sim.enqueue({ type: 'CastMiracle', miracle: 'rain', target: { x: 0, y: 1, z: 0 } });
    sim.enqueue({ type: 'PlaceEffigy', position: { x: 0, y: 1, z: 0 } });
    sim.tick();
    expect(sim.getView().timeSpeed).toBe(1);
    expect(log).toEqual([]);
  });

  it('emits DayStarted at each day boundary and SeasonChanged at each season boundary', () => {
    const sim = createSim({ startTick: 0 });
    const log = record(sim);
    for (let i = 0; i < TICKS_PER_YEAR; i++) sim.tick();
    const days = log.filter((e) => e.type === 'DayStarted');
    expect(days).toHaveLength(8);
    days.forEach((e, i) =>
      expect(e).toEqual({ type: 'DayStarted', day: i + 1, tick: (i + 1) * TICKS_PER_DAY }),
    );
    const seasons = log.filter((e) => e.type === 'SeasonChanged');
    // Seasons are centred on the solstices/equinoxes: Summer starts at 1/8 of the year.
    expect(seasons.map((e) => (e.type === 'SeasonChanged' ? [e.season, e.year] : null))).toEqual([
      [Season.Summer, 0],
      [Season.Autumn, 0],
      [Season.Winter, 0],
      [Season.Spring, 0],
    ]);
    for (const e of seasons) {
      expect(season(e.tick)).not.toBe(season(e.tick - 1));
      expect(e.tick % ((SEASON_LENGTH_DAYS * TICKS_PER_DAY) / 2)).toBe(0);
    }
    expect(sim.getView().tick).toBe(TICKS_PER_YEAR);
  });

  it('handlers see the advanced state; unsubscribing stops delivery', () => {
    const sim = createSim({ startTick: TICKS_PER_DAY - 1 });
    const seen: number[] = [];
    const off = sim.on('DayStarted', () => seen.push(sim.getView().tick));
    sim.tick();
    expect(seen).toEqual([TICKS_PER_DAY]);
    off();
    for (let i = 0; i < TICKS_PER_DAY; i++) sim.tick();
    expect(seen).toEqual([TICKS_PER_DAY]);
  });

  it('rejects invalid start ticks', () => {
    expect(() => createSim({ startTick: -1 })).toThrow(RangeError);
    expect(() => createSim({ startTick: 1.5 })).toThrow(RangeError);
  });
});
