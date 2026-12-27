import { describe, expect, it } from 'vitest';
import type { Command, TimeSpeed } from '../../../src/shared/commands';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import type { EventOf } from '../../../src/shared/events';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import type { Tick } from '../../../src/shared/types';
import {
  Author,
  EventKind,
  FAITH_UNITS,
  type Sim,
  type SimWorld,
  TICKS_PER_DAY,
  captureSave,
  createFogGrid,
  createSim,
  createSimDriver,
  findEvent,
  readSave,
  savedSimOptions,
} from '../../../src/sim';
import { createTerrainEditField, editMetresAt } from '../../../src/world/terrainEdits';

const at = (eastM: number, northM = 0) =>
  latLonToVec3(northM / PLANET_RADIUS_M, eastM / PLANET_RADIUS_M);

/** A plain that can move by 48 m; `wet`: from this many metres east on it is sea. */
function plain(wet = Infinity): SimWorld {
  const field = createTerrainEditField();
  const height = (x: number, y: number, z: number, extra = 0): number => {
    field.gatherAt(x, y, z);
    return 100 + field.foldGathered(-48, 48, extra);
  };
  return {
    standingWaterAt: (x, _y, z) => (Math.atan2(x, z) * PLANET_RADIUS_M > wet ? 'ocean' : 'none'),
    fertilityAt: () => 0.5,
    freshWaterDistanceM: () => 500,
    slopeAt: () => 0,
    elevationM: (x, y, z) => height(x, y, z),
    elevationAfterEditM: (x, y, z, e) => height(x, y, z, editMetresAt(e, x, y, z)),
    setTerrainEdits: (edits) => field.set(edits),
  };
}

function start(startTick = 0, world = plain()): Sim {
  const sim = createSim({
    seed: 3,
    startTick,
    fog: createFogGrid(),
    faithUnits: 10_000 * FAITH_UNITS,
  });
  sim.setWorld(world);
  return sim;
}
const run = (sim: Sim, ticks: number): void => {
  for (let i = 0; i < ticks; i++) sim.tick();
};
const effigy = (eastM: number, northM = 0) =>
  ({ type: 'PlaceEffigy', position: at(eastM, northM) }) as const;
const dab = (miracle: 'raiseLand' | 'lowerLand', eastM: number, northM: number) =>
  ({ type: 'CastMiracle', miracle, target: at(eastM, northM) }) as const;

/** Through storage and the checks. */
function resumed(sim: Sim, world = plain()): Sim {
  const reading = readSave(structuredClone(captureSave({ view: sim.getView(), camera: null })));
  if (reading.kind !== 'ok') throw new Error(JSON.stringify(reading));
  const next = createSim(savedSimOptions(reading.save));
  next.setWorld(world);
  return next;
}
/** Without the fog's version, which counts changes since the sim was made. */
const state = (sim: Sim) => ({ ...sim.getView(), fog: null });
const kinds = (sim: Sim, ...of: EventKind[]) =>
  sim.getView().chronicle.events.filter((e) => of.includes(e.kind));
const { EffigyRaised, LandRaised, LandLowered, PeopleSettled } = EventKind;

describe('what the world records', () => {
  it('has effigies, land that was shaped and people who settle, each with its signal', () => {
    const sim = start();
    const heard: EventOf<'EventRecorded'>['event'][] = [];
    sim.on('EventRecorded', (e) => heard.push(e.event));
    expect(sim.getView().chronicle).toEqual({ nextId: 1, events: [] });
    sim.enqueue(effigy(0));
    sim.tick();
    expect(sim.getView().chronicle.events).toMatchObject([
      { id: 1, tick: 0, kind: EffigyRaised, by: Author.God, who: [1], cause: null },
    ]);
    // A stroke of the brush is one event, and says how far the ground moved.
    for (let i = 0; i < 5; i++) {
      sim.enqueue(dab('raiseLand', -300, 120 * i));
      run(sim, 4);
    }
    sim.enqueue(dab('lowerLand', -300, 300));
    sim.tick();
    expect(kinds(sim, LandRaised, LandLowered)).toMatchObject([
      { id: 2, tick: 1, kind: LandRaised, by: Author.God, numbers: [40] },
      { id: 3, kind: LandLowered, numbers: [8] },
    ]);
    // What was refused did not happen.
    sim.enqueue(effigy(10));
    sim.enqueue(dab('raiseLand', 0, 0));
    sim.tick();
    expect(sim.getView().chronicle.nextId).toBe(4);

    run(sim, 100);
    const { chronicle, settlements, people, nextIds } = sim.getView();
    const [settled] = kinds(sim, PeopleSettled);
    const [settlement] = settlements;
    expect(settled).toMatchObject({
      tick: settlement?.founded,
      by: Author.People,
      who: [1],
      numbers: [people.persons.length],
    });
    // The past they came with is in the record, under ids of its own, but is no news.
    expect(chronicle.events.length).toBeGreaterThan(20);
    expect(chronicle.events.map((e) => e.id)).toEqual(chronicle.events.map((_, i) => i + 1));
    expect(heard.map((e) => e.kind)).toEqual([
      EffigyRaised,
      LandRaised,
      LandLowered,
      PeopleSettled,
    ]);
    // Everyone remembers coming here, last of all.
    for (const p of people.persons) expect(p.history.at(-1)).toBe(settled?.id);
    expect(nextIds).toEqual({
      effigy: 2,
      settlement: 2,
      house: people.houses.length + 1,
      person: people.persons.length + people.dead.length + 1,
    });
  });

  it('forgets at the start of a day what nobody living refers to', () => {
    const sim = start(TICKS_PER_DAY - 300);
    sim.enqueue(effigy(0));
    sim.enqueue(dab('raiseLand', -300, 0));
    run(sim, 299);
    const before = sim.getView();
    expect(kinds(sim, EffigyRaised, LandRaised)).toHaveLength(2);
    const living = new Set(before.people.persons.flatMap((p) => p.history));
    const onlyDead = before.people.dead
      .flatMap((d) => d.history)
      .filter((id) => !living.has(id) && !before.people.feuds.some((f) => f.began === id));
    expect(onlyDead.length).toBeGreaterThan(0);
    for (const id of onlyDead) expect(findEvent(before.chronicle, id)).toBeDefined();
    sim.tick();
    const { chronicle, people, tick } = sim.getView();
    expect(tick % TICKS_PER_DAY).toBe(0);
    for (const id of onlyDead) expect(findEvent(chronicle, id)).toBeUndefined();
    expect(kinds(sim, EffigyRaised, LandRaised)).toEqual([]);
    for (const id of living) expect(findEvent(chronicle, id)).toBeDefined();
    expect(people.persons).toEqual(before.people.persons);
    expect(people.dead).toHaveLength(before.people.dead.length);
    expect(chronicle.nextId).toBe(before.chronicle.nextId);
    // The world goes on through a save.
    expect(state(resumed(sim))).toEqual(state(sim));
    // The next day finds nothing to do and leaves everything as it is.
    run(sim, TICKS_PER_DAY);
    expect(sim.getView().people).toBe(people);
    expect(sim.getView().chronicle).toBe(chronicle);
  });
});

describe('the record of a world', () => {
  /** What the god does, by tick; the day changes in between. */
  const FROM = TICKS_PER_DAY - 1500;
  const deeds = new Map<Tick, Command>([
    [FROM, effigy(0)],
    [FROM + 40, effigy(500)],
    ...Array.from(
      { length: 30 },
      (_, i) => [FROM + 1430 + 5 * i, dab('raiseLand', -300, 10 * i)] as const,
    ),
    [FROM + 2000, dab('lowerLand', -300, 0)] as const,
    [FROM + 2010, effigy(1000)] as const,
  ]);
  const END = FROM + 2500;
  const step = (sim: Sim): void => {
    const deed = deeds.get(sim.getView().tick);
    if (deed) sim.enqueue(deed);
    sim.tick();
  };
  const live = (sim: Sim, until: number): Sim => {
    while (sim.getView().tick < until) step(sim);
    return sim;
  };
  const whole = live(start(FROM), END);

  it('is the same across a save at any moment, also within a stroke', () => {
    // The stroke went on over midnight. Either somebody saw it begin, and it stayed one event, or its
    // first half was forgotten and it began anew (M5-33, tests/sim/beliefs).
    expect(kinds(whole, LandRaised, LandLowered, EffigyRaised).map((e) => e.kind)).toEqual([
      LandRaised,
      LandLowered,
      EffigyRaised,
    ]);
    const { chronicle, nextIds } = whole.getView();
    for (const stop of [1, 99, 101, 1450, 1499, 1500, 1501, 1520, 2005]) {
      const after = live(resumed(live(start(FROM), FROM + stop)), END).getView();
      expect(after.chronicle, `${stop}`).toEqual(chronicle);
      expect(after.nextIds, `${stop}`).toEqual(nextIds);
      expect(after.people, `${stop}`).toEqual(whole.getView().people);
    }
  });

  it('is the same at every speed', () => {
    for (const speed of [1, 10, 100] as TimeSpeed[]) {
      const sim = start(FROM);
      sim.enqueue({ type: 'SetTimeSpeed', speed });
      sim.enqueue(effigy(0));
      sim.tick();
      const driver = createSimDriver(sim);
      while (sim.getView().tick < FROM + 1600) driver.frame(1 / 30);
      const day = kinds(sim, PeopleSettled);
      expect(day, `${speed}`).toHaveLength(1);
      expect(sim.getView().chronicle, `${speed}`).toEqual(
        live1x(sim.getView().tick).getView().chronicle,
      );
    }
    function live1x(until: number): Sim {
      const sim = start(FROM);
      sim.enqueue(effigy(0));
      run(sim, until - FROM);
      return sim;
    }
  });
});

describe('names', () => {
  it('of lost effigies are never given again', () => {
    const sim = start();
    for (const east of [0, 400, 800]) sim.enqueue(effigy(east));
    sim.tick();
    expect(sim.getView().effigies.map((e) => e.id)).toEqual([1, 2, 3]);
    // The planet was made anew and the sea has taken the two newest.
    const flooded = resumed(sim, plain(300));
    expect(flooded.recheckEffigies().map((e) => e.id)).toEqual([2, 3]);
    // Closed and opened again on dry land: only the counter still knows that they were there.
    const later = resumed(flooded);
    later.enqueue(effigy(400));
    later.tick();
    expect(later.getView().effigies.map((e) => e.id)).toEqual([1, 4]);
    // The old events speak of the old ones.
    expect(kinds(later, EffigyRaised).map((e) => e.who[0])).toEqual([1, 2, 3, 4]);
  });

  it('of a group go on where others stopped', () => {
    const nextIds = { effigy: 7, settlement: 5, house: 20, person: 300 };
    const sim = createSim({ seed: 3, startTick: 0, nextIds });
    sim.setWorld(plain());
    sim.enqueue(effigy(0));
    run(sim, 200);
    const { people, settlements, effigies, whereabouts, chronicle } = sim.getView();
    expect(effigies[0]?.id).toBe(7);
    expect(settlements[0]?.id).toBe(5);
    expect(Math.min(...people.houses.map((h) => h.id))).toBe(20);
    expect(Math.min(...[...people.persons, ...people.dead].map((p) => p.id))).toBe(300);
    expect(whereabouts.map((w) => w.id)).toEqual(people.persons.map((p) => p.id));
    expect(kinds(sim, PeopleSettled)[0]?.who).toEqual([5]);
    for (const e of chronicle.events) {
      if (e.at === null) for (const id of e.who) expect(id).toBeGreaterThanOrEqual(300);
    }
  });
});
