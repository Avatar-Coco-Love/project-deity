import { describe, expect, it } from 'vitest';
import type { TimeSpeed } from '../../../src/shared/commands';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import type { EventOf } from '../../../src/shared/events';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import type { Tick } from '../../../src/shared/types';
import {
  EventKind,
  FAITH_UNITS,
  RUMOUR,
  type Sim,
  type SimWorld,
  TICKS_PER_DAY,
  type WalkPose,
  type Whereabouts,
  captureSave,
  chainOf,
  createFogGrid,
  createSim,
  createSimDriver,
  createWalkPose,
  isAsleep,
  metresBetween,
  readSave,
  savedSimOptions,
  walkPose,
} from '../../../src/sim';
import { createTerrainEditField, editMetresAt } from '../../../src/world/terrainEdits';

const at = (eastM: number, northM = 0) =>
  latLonToVec3(northM / PLANET_RADIUS_M, eastM / PLANET_RADIUS_M);

/** Dry land that can move by 48 m. */
function plain(): SimWorld {
  const field = createTerrainEditField();
  const height = (x: number, y: number, z: number, extra = 0): number => {
    field.gatherAt(x, y, z);
    return 100 + field.foldGathered(-48, 48, extra);
  };
  return {
    standingWaterAt: () => 'none',
    fertilityAt: () => 0.5,
    freshWaterDistanceM: () => 500,
    slopeAt: () => 0,
    elevationM: (x, y, z) => height(x, y, z),
    elevationAfterEditM: (x, y, z, e) => height(x, y, z, editMetresAt(e, x, y, z)),
    setTerrainEdits: (edits) => field.set(edits),
  };
}
const run = (sim: Sim, ticks: number): void => {
  for (let i = 0; i < ticks; i++) sim.tick();
};
/** A world whose settlement has just been founded beside its effigy. */
function village(startTick: Tick, seed = 3): Sim {
  const sim = createSim({
    seed,
    startTick,
    fog: createFogGrid(),
    faithUnits: 10_000 * FAITH_UNITS,
  });
  sim.setWorld(plain());
  sim.enqueue({ type: 'PlaceEffigy', position: at(0) });
  for (let i = 0; i < 1000 && !sim.getView().settlements[0]?.home; i++) sim.tick();
  return sim;
}
/** One dab, so many metres north of 300 m west of the effigy. */
const raise = (sim: Sim, northM: number, eastM = -300): void =>
  sim.enqueue({ type: 'CastMiracle', miracle: 'raiseLand', target: at(eastM, northM) });
function resumed(sim: Sim): Sim {
  const reading = readSave(structuredClone(captureSave({ view: sim.getView(), camera: null })));
  if (reading.kind !== 'ok') throw new Error(JSON.stringify(reading));
  const next = createSim(savedSimOptions(reading.save));
  next.setWorld(plain());
  return next;
}
const state = (sim: Sim) => ({ ...sim.getView(), fog: null });
const lands = (sim: Sim) =>
  sim.getView().chronicle.events.filter((e) => e.kind === EventKind.LandRaised);
/** What people believe about the land that was raised. */
const beliefs = (sim: Sim) => {
  const about = new Set(lands(sim).map((e) => e.id));
  return sim.getView().people.persons.flatMap((p) => p.beliefs.filter((b) => about.has(b.event)));
};
const NOON = TICKS_PER_DAY / 2;

describe('a village', () => {
  it('makes up its mind about a stroke in the tick it starts, and once', () => {
    const sim = village(NOON);
    const before = sim.getView();
    raise(sim, 0);
    sim.tick();
    const saw = beliefs(sim);
    const { people, tick, feelings, chronicle } = sim.getView();
    // By day most see it, but not all; no two villages are of one mind.
    expect(saw.length).toBeGreaterThan(people.persons.length * 0.3);
    expect(saw.length).toBeLessThan(people.persons.length);
    expect(new Set(saw.map((b) => b.reading)).size).toBeGreaterThan(1);
    for (const b of saw) expect(b).toMatchObject({ tick: tick - 1, from: null, hops: 0 });
    const awe = (list: typeof feelings) => list.reduce((sum, f) => sum + f.awe, 0);
    expect(awe(feelings)).toBeGreaterThan(awe(before.feelings));
    // What is settled in them has not moved.
    expect(people.persons.map((p) => p.feelings)).toEqual(
      before.people.persons.map((p) => p.feelings),
    );
    // The stroke goes on: the same event, the same beliefs, and more to it.
    for (let i = 1; i < 12; i++) {
      raise(sim, 10 * i);
      run(sim, 3);
    }
    expect(lands(sim)).toHaveLength(1);
    expect(sim.getView().chronicle.nextId).toBe(chronicle.nextId);
    expect(beliefs(sim)).toEqual(saw);
    expect(awe(sim.getView().feelings)).toBeGreaterThan(awe(feelings));
  });

  it('sees it also while the world stands still, and only once', () => {
    const [paused, going] = [village(NOON), village(NOON)];
    paused.enqueue({ type: 'SetTimeSpeed', speed: 0 });
    raise(paused, 0);
    raise(going, 0);
    run(paused, 5);
    run(going, 1);
    expect(beliefs(paused).length).toBeGreaterThan(5);
    expect(beliefs(paused)).toEqual(beliefs(going));
    paused.enqueue({ type: 'SetTimeSpeed', speed: 1 });
    run(paused, 1);
    expect(paused.getView().people).toEqual(going.getView().people);
  });

  it('is partly without a witness by day, and mostly by night', () => {
    const share = (until: Tick) => {
      const sim = village(NOON);
      while (sim.getView().tick < until) sim.tick();
      raise(sim, 0);
      sim.tick();
      return beliefs(sim).length / sim.getView().people.persons.length;
    };
    const day = share(NOON);
    // Two in the morning, when they have found their huts.
    const night = share(TICKS_PER_DAY * 1.08);
    expect(night).toBeGreaterThan(0);
    expect(day).toBeLessThan(0.9);
    expect(night).toBeLessThan(day / 2);
  });
});

describe('a great deed', () => {
  /** Seeds whose founding group has 36 people. */
  const SEEDS = [6, 16, 20, 46, 65, 70, 81, 98];
  /** Twenty dabs, 700 m away: a landmark that few see rise. */
  const landmark = (sim: Sim): void => {
    for (let i = 0; i < 20; i++) {
      raise(sim, 12 * (i % 4), -700 - 12 * Math.floor(i / 4));
      sim.tick();
    }
  };

  it('is known to half of a village of 36 within half a day, from mouth to mouth', () => {
    for (const seed of SEEDS) {
      const sim = village(0.4 * TICKS_PER_DAY, seed);
      const talks: EventOf<'StoryTold'>[] = [];
      sim.on('StoryTold', (talk) => {
        talks.push(talk);
        const { whereabouts, tick } = sim.getView();
        expect(talk.tick).toBe(tick);
        const [a, b] = [talk.teller, talk.listener].map((id) => {
          const w = whereabouts.find((x) => x.id === id) as Whereabouts;
          expect(isAsleep(w, tick)).toBe(false);
          return walkPose(w.walk, tick, createWalkPose());
        }) as [WalkPose, WalkPose];
        expect(metresBetween(a, b)).toBeLessThanOrEqual(RUMOUR.reachM);
      });
      const begun = sim.getView().tick;
      landmark(sim);
      expect(sim.getView().people.persons, `${seed}`).toHaveLength(36);
      const saw = beliefs(sim).filter((b) => b.from === null).length;
      expect(saw, `${seed}`).toBeLessThan(18);
      while (sim.getView().tick < begun + TICKS_PER_DAY / 2) sim.tick();
      expect(beliefs(sim).length, `${seed}`).toBeGreaterThanOrEqual(18);
      for (const p of sim.getView().people.persons) {
        for (const b of p.beliefs) {
          // Whoever did not see it can name who told them, and when.
          if (b.from === null) continue;
          const told = talks.find((t) => t.listener === p.id && t.tick === b.tick);
          expect(told).toMatchObject({ teller: b.from, event: b.event });
          expect(chainOf(sim.getView().people, p.id, b.event)?.links.length).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe('a stroke over midnight', () => {
  const stroke = (sim: Sim): Sim => {
    while (sim.getView().tick < TICKS_PER_DAY - 30) sim.tick();
    for (let i = 0; i < 20; i++) {
      raise(sim, 10 * i);
      run(sim, 3);
    }
    return sim;
  };

  it('stays one event if somebody saw it begin', () => {
    const sim = stroke(village(TICKS_PER_DAY - 1500));
    expect(sim.getView().tick).toBeGreaterThan(TICKS_PER_DAY);
    const [event, ...others] = lands(sim);
    expect(others).toEqual([]);
    expect(event?.tick).toBe(TICKS_PER_DAY - 30);
    // Both halves: before midnight it was 80 m at most.
    expect(event?.numbers[0]).toBeGreaterThan(120);
    const saw = beliefs(sim);
    expect(saw.length).toBeGreaterThan(0);
    for (const b of saw) expect(b.tick).toBe(event?.tick);
  });

  it('that nobody saw begin starts anew: its first half is forgotten', () => {
    // Nobody lives here: all effigies lie in a world without people.
    const sim = createSim({
      seed: 3,
      startTick: TICKS_PER_DAY - 30,
      fog: createFogGrid(),
      faithUnits: 10_000 * FAITH_UNITS,
    });
    sim.setWorld(plain());
    sim.enqueue({ type: 'PlaceEffigy', position: at(0) });
    stroke(sim);
    expect(beliefs(sim)).toEqual([]);
    const [event, ...others] = lands(sim);
    expect(others).toEqual([]);
    expect(event?.tick).toBeGreaterThanOrEqual(TICKS_PER_DAY);
    expect(event?.numbers[0]).toBeLessThan(100);
  });
});

describe('beliefs and feelings', () => {
  const FROM = 0.7 * TICKS_PER_DAY;
  const STROKES = [0, 400, 2300, 5000];
  const END = 7000;
  /** A stroke by day, another that joins it, one before midnight and one at night. */
  const live = (sim: Sim, until: number): Sim => {
    while (sim.getView().tick < until) {
      const since = sim.getView().tick - begun;
      for (const s of STROKES) {
        if (since >= s && since < s + 60 && (since - s) % 4 === 0) raise(sim, (since - s) * 3);
      }
      sim.tick();
    }
    return sim;
  };
  const begun = village(FROM).getView().tick;
  const whole = live(village(FROM), begun + END);

  it('are the same after closing and reopening at any moment', () => {
    expect(beliefs(whole).length).toBeGreaterThan(10);
    expect(beliefs(whole).filter((b) => b.from !== null).length).toBeGreaterThan(5);
    const midnight = TICKS_PER_DAY - begun;
    const stops = [0, 1, 2, 30, 401, 450, 2301, midnight - 1, midnight, midnight + 1, 5002, 6999];
    for (const stop of stops) {
      const closed = live(village(FROM), begun + stop);
      const opened = resumed(closed);
      expect(state(opened), `${stop}`).toEqual(state(closed));
      const later = live(opened, begun + END).getView();
      expect(later.people, `${stop}`).toEqual(whole.getView().people);
      expect(later.feelings, `${stop}`).toEqual(whole.getView().feelings);
      expect(later.chronicle, `${stop}`).toEqual(whole.getView().chronicle);
      expect(later.whereabouts, `${stop}`).toEqual(whole.getView().whereabouts);
    }
  });

  it('are the same at every speed', () => {
    const played = (speed: TimeSpeed, ticks: number): Sim => {
      const sim = village(FROM);
      sim.enqueue({ type: 'SetTimeSpeed', speed });
      raise(sim, 0);
      const driver = createSimDriver(sim);
      while (sim.getView().tick < begun + ticks) driver.frame(1 / 30);
      return sim;
    };
    for (const speed of [1, 10, 100] as TimeSpeed[]) {
      const { people, feelings, tick } = played(speed, 4000).getView();
      const slow = village(FROM);
      raise(slow, 0);
      while (slow.getView().tick < tick) slow.tick();
      expect(people.persons.some((p) => p.beliefs.some((b) => b.from !== null))).toBe(true);
      expect(people, `${speed}`).toEqual(slow.getView().people);
      expect(feelings, `${speed}`).toEqual(slow.getView().feelings);
    }
  });

  it('fade over the days until little is left of them in what is settled', () => {
    const sim = resumed(whole);
    const at0 = sim.getView();
    const awe = (view: typeof at0) => view.feelings.reduce((sum, f) => sum + f.awe, 0);
    const settled = (view: typeof at0) =>
      view.people.persons.reduce((sum, p) => sum + p.feelings.awe, 0);
    let last = awe(at0);
    // For some days word still goes round, and with it the awe may rise (M5-34).
    let stirred: boolean;
    let quiet = 0;
    sim.on('StoryTold', ({ heard }) => {
      if (heard !== 'unmoved' && heard !== 'doubted') stirred = true;
    });
    expect(last).toBeGreaterThan(settled(at0));
    for (let day = 0; day < 60 && beliefs(sim).length > 0; day++) {
      stirred = false;
      run(sim, TICKS_PER_DAY);
      const now = awe(sim.getView());
      if (!stirred) {
        expect(now).toBeLessThan(last);
        quiet++;
      }
      last = now;
    }
    expect(quiet).toBeGreaterThan(10);
    // Every one was let go, and with the last the events; what stays is in the settled feelings.
    expect(beliefs(sim)).toEqual([]);
    expect(settled(sim.getView())).toBeGreaterThan(settled(at0));
    expect(last).toBeCloseTo(settled(sim.getView()));
    const reopened = resumed(sim);
    expect(state(reopened)).toEqual(state(sim));
  });
});
