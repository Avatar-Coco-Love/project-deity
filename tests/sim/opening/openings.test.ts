import { describe, expect, it } from 'vitest';
import { EventKind } from '../../../src/shared/chronicle';
import {
  Act,
  DEFAULT_START_TICK,
  FAITH_UNITS,
  OPENINGS,
  START_NEEDS,
  TICKS_PER_DAY,
  captureSave,
  createFogGrid,
  createSim,
  needsInOrder,
  planOpening,
  readSave,
  savedSimOptions,
} from '../../../src/sim';
import { createRng } from '../../../src/shared/rng';
import type { World } from '../../../src/world/worldQuery';
import { begun, planOf, worldOf } from '../../support/openingWorld';

import { checkOpening } from '../../support/checkOpening';
import { localPlane } from '../../../src/shared/localPlane';
import { RANK_ZOOM } from '../../../src/render/cameraFeel';
import { comeDownView } from '../../../src/render/zoomLimit';

describe('the lone believer (M5-40)', () => {
  it('is what a new world begins with', () => {
    expect(OPENINGS[0]?.id).toBe('loneBeliever');
    expect(START_NEEDS.length).toBeGreaterThanOrEqual(2);
  });

  // Four worlds of 98 000 cells: half a minute on a busy machine.
  it(
    'every need comes first for some seed, and is there on a planet as large as the game’s',
    { timeout: 60_000 },
    () => {
      const first = new Set(
        Array.from(
          { length: 40 },
          (_, s) => needsInOrder(createRng(s).fork('opening').fork('need'))[0],
        ),
      );
      expect(first.size).toBe(START_NEEDS.length);
      const met = [1, 3, 5, 9].map((seed) => checkOpening(worldOf(seed, 128), seed).plea);
      expect(met.sort()).toEqual(START_NEEDS.map((n) => n.plea).sort());
    },
  );

  // At all three the effigy once stood in rainforest and hid behind it.
  it.each(['deity', 22, 24])('seed %s: no woods hide the first look', (seed) => {
    const world = worldOf(seed, 128);
    const sim = begun(world, seed);
    const { at: look, heading = 0, tilt = 0 } = comeDownView(sim.getView());
    if (!look) throw new Error('no look');
    // From under the camera to what it looks at, `heading` away from north.
    const { at } = localPlane(look);
    const back = RANK_ZOOM.limitM.whisper * Math.sin(tilt);
    for (let m = 0; m <= back; m += 10) {
      const { x, y, z } = at(-m * Math.sin(heading), -m * Math.cos(heading));
      expect(world.vegetationAt(x, y, z).treeCover).toBeLessThan(0.3);
    }
  });

  it('is the same for the same seed, and so is what follows', () => {
    const [a, b] = [worldOf(3, 24), worldOf(3, 24)];
    expect(planOf(a, 3)).toEqual(planOf(b, 3));
    expect(planOf(a, 4)).not.toEqual(planOf(a, 3));
    const [one, two] = [begun(a, 3), begun(b, 3)];
    for (let i = 0; i < 6000; i++) {
      one.tick();
      two.tick();
    }
    expect(one.getView().people).toEqual(two.getView().people);
    expect(one.getView().chronicle).toEqual(two.getView().chronicle);
  });

  it('goes on from a save as if it had never been closed', () => {
    const world = worldOf(3, 24);
    const sim = begun(world, 3);
    for (let i = 0; i < 2000; i++) sim.tick();
    const file = structuredClone(captureSave({ view: sim.getView(), camera: null }));
    const read = readSave(file);
    if (read.kind !== 'ok') throw new Error(read.kind);
    const again = createSim(savedSimOptions(read.save));
    again.setWorld(world);
    expect(again.getView().believer).toBe(sim.getView().believer);
    expect(again.getView().settlements).toEqual(sim.getView().settlements);
    for (let i = 0; i < 3000; i++) {
      sim.tick();
      again.tick();
    }
    const [a, b] = [sim, again].map((s) => ({ ...s.getView(), fog: null }));
    expect(b).toEqual(a);
  });

  it('begins only in an empty world whose planet is there', () => {
    const world = worldOf(1, 24);
    const plan = planOf(world, 1);
    const sim = createSim({ seed: 1, fog: createFogGrid() });
    expect(() => sim.begin(plan)).toThrow('empty world');
    sim.setWorld(world);
    sim.begin(plan);
    expect(() => sim.begin(plan)).toThrow('empty world');
    expect(sim.getView().faith.units).toBe(plan.faith * FAITH_UNITS);
  });

  it('has no plan for a planet without a place', () => {
    const real = worldOf(1, 24);
    const sea: World = { ...real, standingWaterAt: () => 'ocean', waterAt: () => 'ocean' };
    expect(planOpening({ world: sea, seed: 1, tick: DEFAULT_START_TICK })).toBeNull();
  });
});

describe('nobody helps', () => {
  it('the prayer stays unanswered, and the one who believes goes on praying', () => {
    const sim = begun(worldOf(1, 24), 1);
    const daysAtPrayer = new Set<number>();
    for (let i = 0; i < 3 * TICKS_PER_DAY; i++) {
      sim.tick();
      // Those who are at the effigy as the first day begins do not count.
      const isLater = i > TICKS_PER_DAY / 8;
      if (i % 50 === 0 && isLater && sim.getView().faith.worship.praying > 0) {
        daysAtPrayer.add(Math.floor((i - TICKS_PER_DAY / 8) / TICKS_PER_DAY));
      }
    }
    const { chronicle, settlements, rank, feelings, believer } = sim.getView();
    const kinds = chronicle.events.map((e) => e.kind);
    expect(kinds).toContain(EventKind.PrayerUnanswered);
    expect(kinds.filter((k) => k === EventKind.Prayed).length).toBeGreaterThan(1);
    expect(daysAtPrayer.size).toBe(3);
    expect(settlements).toMatchObject([{ controlled: false }]);
    expect(rank).toBe('whisper');
    expect(feelings.filter((f) => f.id !== believer).every((f) => f.devotion < 60)).toBe(true);
  });

  it('is no dead end: once nobody believes, whoever doubts least visits the effigy', () => {
    const world = worldOf(1, 24);
    const plan = planOf(world, 1);
    const { people, events } = plan.group;
    const persons = people.persons.map((p) => ({
      ...p,
      feelings: { love: p.id === 5 ? 1 : 0, fear: 0, awe: 0 },
      beliefs: [],
    }));
    const lost = { ...plan, group: { events, people: { ...people, persons } } };
    const sim = begun(world, 1, lost);
    expect(sim.getView().feelings.every((f) => f.devotion < 20)).toBe(true);
    const visitors = new Set<number>();
    for (let i = 0; i < 1.5 * TICKS_PER_DAY; i++) {
      sim.tick();
      if (i % 50 > 0) continue;
      for (const { id, doing } of sim.getView().whereabouts) {
        if (doing.act === Act.Visit) visitors.add(id);
      }
    }
    expect(visitors.size).toBeGreaterThan(0);
    expect(visitors.size).toBeLessThan(5);
    // There is somebody to help again.
    expect(sim.getView().chronicle.events.some((e) => e.kind === EventKind.Prayed)).toBe(true);
  });
});
