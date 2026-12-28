import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import type { TimeSpeed } from '../../../src/shared/commands';
import type { EntityId } from '../../../src/shared/types';
import {
  type Effigy,
  RANK,
  type Sim,
  type SimOptions,
  type SimWorld,
  type Worship,
  captureSave,
  createFogGrid,
  createSim,
  isAdult,
  isTimeToRise,
  powerOf,
  rankWith,
  readSave,
  savedSimOptions,
} from '../../../src/sim';

const at = (eastM: number) => latLonToVec3(0.35, 1 + eastM / PLANET_RADIUS_M);
const land = (): SimWorld => ({
  standingWaterAt: () => 'none',
  slopeAt: () => 0,
  elevationM: () => 100,
  elevationAfterEditM: () => 108,
  setTerrainEdits: () => undefined,
  fertilityAt: () => 0.5,
  freshWaterDistanceM: () => 200,
});
const start = (options: SimOptions = {}): Sim => {
  const sim = createSim({ seed: 'river', fog: createFogGrid(), ...options });
  sim.setWorld(land());
  return sim;
};
const run = (sim: Sim, ticks: number): void => {
  for (let i = 0; i < ticks; i++) sim.tick();
};
const risesOf = (sim: Sim): unknown[] => {
  const rises: unknown[] = [];
  sim.on('RankRose', ({ rank, tick }) => rises.push([rank, tick]));
  return rises;
};
/** Until the first worship is over and the god has risen: about 2 minutes at 1x. */
const RISEN = 1300;
const founded = (options?: SimOptions): Sim => {
  const sim = start(options);
  sim.enqueue({ type: 'PlaceEffigy', position: at(0) });
  return sim;
};
/** Another world that goes on from this one, with what `other` says. */
const resumed = (sim: Sim, other: Partial<SimOptions> = {}): Sim => {
  const reading = readSave(structuredClone(captureSave({ view: sim.getView(), camera: null })));
  if (reading.kind !== 'ok') throw new Error(reading.kind);
  return start({ ...savedSimOptions(reading.save), ...other });
};
/** The same people without any love, fear or awe. */
const cold = (sim: Sim): Pick<SimOptions, 'people'> => {
  const { people } = sim.getView();
  const persons = people.persons.map((p) => ({
    ...p,
    beliefs: [],
    feelings: { love: 0, fear: 0, awe: 0 },
  }));
  return { people: { ...people, persons } };
};

describe('power and rank (M5-39)', () => {
  it('power is the devotion of the adults / 100', () => {
    const sim = founded();
    expect(sim.getView().power).toBe(0);
    run(sim, 200);
    const { power, people, feelings, tick } = sim.getView();
    const adults = people.persons.flatMap((p, i) =>
      isAdult(p, tick) ? [feelings[i]?.devotion ?? NaN] : [],
    );
    expect(adults.length).toBeLessThan(people.persons.length);
    expect(power).toBeCloseTo(adults.reduce((a, b) => a + b, 0) / 100, 9);
    // The founders are devoted: above the threshold, and within what the docs say of them.
    expect(power).toBeGreaterThan(14);
    expect(powerOf(people, feelings, tick)).toBe(power);
  });

  it('a rank is reached at its threshold and never lost', () => {
    expect(rankWith(RANK.from.village - 0.01, 'whisper')).toBe('whisper');
    expect(rankWith(RANK.from.village, 'whisper')).toBe('village');
    expect(rankWith(0, 'village')).toBe('village');
  });

  it('is time when a worship is over, not before the first and not during one', () => {
    const w = (to: number): Worship => ({
      settlement: 1 as EntityId,
      from: 0,
      to,
      points: 9,
      before: 0,
    });
    expect(isTimeToRise([], 1000)).toBe(false);
    expect(isTimeToRise([w(950)], 1000)).toBe(false);
    expect(isTimeToRise([w(900)], 1000)).toBe(true);
    expect(isTimeToRise([w(100), w(950)], 1000)).toBe(false);
    expect(isTimeToRise([w(900)], 1001)).toBe(false);
  });

  it('a new world begins as a whisper and rises once, after the first worship', () => {
    const sim = founded();
    const rises = risesOf(sim);
    run(sim, 200);
    // They have come and believe, but have not prayed yet.
    expect(sim.getView()).toMatchObject({ rank: 'whisper', canRaiseEffigies: true });
    expect(sim.getView().power).toBeGreaterThan(RANK.from.village);
    const saved = resumed(sim);
    const later = risesOf(saved);
    run(sim, RISEN);
    expect(sim.getView().rank).toBe('village');
    expect(rises).toHaveLength(1);
    // Saved on the way it rises at the same moment; saved afterwards never again.
    run(saved, RISEN);
    expect(later).toEqual(rises);
    const again = resumed(sim);
    const never = risesOf(again);
    run(again, 200);
    expect([again.getView().rank, never]).toEqual(['village', []]);
  });

  it('does not depend on the time speed or on how often the view is asked', () => {
    const [slow, fast] = ([1, 100] as TimeSpeed[]).map((timeSpeed) => {
      const sim = founded({ timeSpeed });
      const rises = risesOf(sim);
      for (let i = 0; i < RISEN; i++) {
        sim.tick();
        if (timeSpeed === 1 && i % 10 === 0) void sim.getView().power;
      }
      return rises;
    });
    expect(slow).toHaveLength(1);
    expect(fast).toEqual(slow);
  });

  it('people who believe nothing do not raise it; those who turn away take nothing back', () => {
    const sim = founded();
    run(sim, 200);
    const whisper = resumed(sim, cold(sim));
    run(whisper, RISEN);
    expect(whisper.getView().worships.length).toBeGreaterThan(0);
    expect(whisper.getView().rank).toBe('whisper');
    run(sim, RISEN);
    const fallen = resumed(sim, cold(sim));
    expect(fallen.getView().power).toBeLessThan(RANK.from.village);
    run(fallen, 100);
    expect(fallen.getView().rank).toBe('village');
  });
});

describe('effigies in a world that starts with one (M5-39)', () => {
  const rules = { isZoomWhole: false, startsWithEffigy: true };
  const stands: Effigy = { id: 1 as EntityId, position: at(0), level: 1, tick: 0 };
  const next = { type: 'PlaceEffigy', position: at(200) } as const;
  const rich = { rules, faithUnits: 1e6 };

  it('the next one waits for the village rank, and the rule is saved', () => {
    const fog = createFogGrid();
    fog.reveal(stands.position, 0.15);
    const sim = start({ ...rich, fog, effigies: [stands] });
    // It is asked before the ground, so a refusal tells nothing of it.
    run(sim, 200);
    expect(sim.getView().people.persons.length).toBeGreaterThan(0);
    const saved = resumed(sim);
    for (const s of [sim, saved]) {
      expect(s.getView()).toMatchObject({ rank: 'whisper', canRaiseEffigies: false, rules });
      expect(s.check(next)).toBe('rank');
    }
    const refused: string[] = [];
    sim.on('CommandRejected', (e) => refused.push(e.reason));
    sim.enqueue(next);
    sim.tick();
    expect(refused).toEqual(['rank']);
    run(sim, RISEN);
    expect(sim.getView()).toMatchObject({ rank: 'village', canRaiseEffigies: true });
    expect(sim.check(next)).not.toBe('rank');
  });

  it('is no dead end: without an effigy, or without anybody, one can always be raised', () => {
    const none = start(rich);
    expect(none.getView().canRaiseEffigies).toBe(true);
    expect(none.check(next)).toBeNull();
    const empty = start({ ...rich, effigies: [stands] });
    expect(empty.getView().people.persons).toEqual([]);
    expect(empty.check(next)).not.toBe('rank');
    // People who lost their home and find no other: a new effigy may show them one.
    const fog = createFogGrid();
    fog.reveal(stands.position, 0.15);
    const lost = start({ ...rich, fog, effigies: [stands] });
    run(lost, 200);
    expect(lost.check(next)).toBe('rank');
    lost.setWorld({ ...land(), standingWaterAt: () => 'ocean' });
    lost.recheckSettlements();
    expect(lost.getView().settlements.map((s) => s.home)).toEqual([null]);
    expect(lost.getView()).toMatchObject({ rank: 'whisper', canRaiseEffigies: true });
  });
});
