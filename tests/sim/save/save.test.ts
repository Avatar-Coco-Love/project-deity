import { describe, expect, it } from 'vitest';
import { TIME_SPEEDS } from '../../../src/shared/commands';
import { NO_TREES, TREES } from '../../../src/sim/trees';
import { GUIDE_STEPS, NEW_GUIDANCE } from '../../../src/shared/guidance';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import type { EntityId, SurfacePoint } from '../../../src/shared/types';
import {
  FAITH_UNITS,
  EMPTY_CHRONICLE,
  EventKind,
  MAX_FAVOURITES,
  NO_PEOPLE,
  MIGRATIONS,
  SAVE_VERSION,
  SHAPE_LAND,
  TICKS_PER_DAY,
  type SaveData,
  type Sim,
  type SimView,
  type SimWorld,
  captureSave,
  createFogGrid,
  eventInfo,
  findEvent,
  generateGroup,
  START_GLIMPSE_RAD,
  createSim,
  effigyCost,
  effigyFaithPerHour,
  isGroundRemade,
  metresBetween,
  isUnopened,
  migrateSave,
  moveGroup,
  newWorldSave,
  packChronicle,
  readChronicle,
  readSave,
  resumeSpeed,
  sameSave,
  savedSimOptions,
  urgentNeed,
  withoutBeliefs,
} from '../../../src/sim';
import { PLANET_GEN_VERSION, createPlanetView } from '../../../src/world/planet';
import { createWorld } from '../../../src/world/worldQuery';
import { createTerrainEditField, editMetresAt } from '../../../src/world/terrainEdits';
import { saveV1 } from './v1';
import { saveV2 } from './v2';
import { saveV3 } from './v3';
import { saveV4 } from './v4';
import { saveV5 } from './v5';
import { saveV6 } from './v6';
import { saveV7 } from './v7';
import { saveV8 } from './v8';
import { saveV10 } from './v10';
import { saveV11 } from './v11';
import { saveV12 } from './v12';
import { saveV13 } from './v13';
import { saveV14 } from './v14';
import { saveV9 } from './v9';
import { sharedPlanet } from '../../support/sharedPlanet';

const at = (eastM: number, northM = 0) =>
  latLonToVec3(northM / PLANET_RADIUS_M, eastM / PLANET_RADIUS_M);

/** A plain 100 m high that can move by 48 m; `wet`: from this many metres east on it is sea. */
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Mutable = Record<string, any>;

/** What a world gets that was played before version 12 (M5-45): nobody is taught it again. */
const knowsAll = {
  trees: NO_TREES,
  favourites: [],
  guidance: { done: GUIDE_STEPS, isWonSeen: true },
};
const noEdits = new Float64Array(0);
const noBeliefs = new Int32Array(0);
/** What a save from before version 8 gets (M5-37). */
/** What a save from before version 9 gets (M5-38). */
/** What a save from before version 10 gets (M5-39): its zoom stays whole. */
const noRanks = { rank: 'village', rules: { isZoomWhole: true, startsWithEffigy: false } };
const noWorship = { worships: [], prayers: [], ...noRanks };
const noMiracles = { showers: [], scorches: [], ...noWorship };
/** From before version 15 the first believer is a favourite (M5-09). */
const marked = (save: Record<string, unknown>) => ({
  favourites: save['believer'] === null ? [] : [save['believer']],
});
/** Before version 13 nobody was missing (M5-58). */
const allHome = (save: Record<string, unknown>) => ({
  settlements: (save['settlements'] as object[]).map((s) => ({ ...s, lost: null, cold: null })),
  ...marked(save),
  trees: NO_TREES,
});
/** What a settlement gets from before version 11 (M5-40): it has always been the god's. */
const theirs = (settlement: object) => ({
  dryUntil: null,
  won: (settlement as { founded: number }).founded,
  cutOff: null,
  lost: null,
  cold: null,
});
const underGod = (save: Record<string, unknown>) => ({
  settlements: (save['settlements'] as object[]).map((s) => ({ ...s, ...theirs(s) })),
  believer: null,
  ...knowsAll,
});
/** What a save from before version 7 gets (M5-36). */
const underSky = (save: Record<string, unknown>) => ({
  settlements: (save['settlements'] as object[]).map((s) => ({
    ...s,
    sky: { since: save['tick'], wetness: 1, dry: null, storm: null, rain: null },
    ...theirs(s),
  })),
  believer: null,
  ...knowsAll,
  weather: null,
  ...noMiracles,
});
const camera = { lat: 0.3, lon: -2, distance: 1.02, heading: 1 };

/** A world with some history: three effigies, hills and hollows, an odd amount of faith. */
function played(): Sim {
  const sim = createSim({
    seed: 'atlantis',
    startTick: 500,
    fog: createFogGrid(),
    faithUnits: 1000 * FAITH_UNITS,
  });
  sim.setWorld(plain());
  for (const east of [0, 400, 800]) {
    sim.enqueue({ type: 'PlaceEffigy', position: at(east) });
    for (let i = 0; i < 7; i++) sim.tick();
  }
  for (const [miracle, east] of [
    ['raiseLand', 200],
    ['raiseLand', 210],
    ['lowerLand', 230],
    ['raiseLand', 600],
    ['rain', 100],
    ['lightning', 300],
  ] as const) {
    sim.enqueue({ type: 'CastMiracle', miracle, target: at(east, 150) });
    sim.tick();
  }
  sim.enqueue({ type: 'SetTimeSpeed', speed: 100 });
  sim.tick();
  return sim;
}

/** Without the fog's version, which counts changes since the sim was made. */
const state = (v: SimView) => ({ ...v, fog: { ...v.fog, version: 0 } });

interface OldFact {
  readonly tick: number;
  readonly kind: number;
  readonly who: readonly (number | null)[];
  readonly numbers: readonly number[];
}
interface OldKin {
  readonly id: number;
  readonly history: readonly OldFact[];
}
/** Up to version 4 everyone held the facts themselves. */
interface OldPeople {
  readonly persons: readonly OldKin[];
  readonly dead: readonly OldKin[];
  readonly houses: readonly object[];
  readonly feuds: readonly { readonly began: OldFact }[];
}
const textOf = ({ tick, kind, who, numbers }: OldFact): string =>
  JSON.stringify([tick, kind, who, numbers]);
const withoutPeople = (save: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(save).filter(([key]) => key !== 'people'));
/** Who remembers what, and what the feuds are about. */
const oldFacts = (save: Record<string, unknown>) => {
  const { persons, dead, feuds } = save['people'] as OldPeople;
  return {
    known: [...persons, ...dead].map((p) => [p.id, p.history.map(textOf)]),
    feuds: feuds.map((f) => textOf(f.began)),
  };
};
/** The same of a save as it is now, looked up in its chronicle. */
const factsOf = ({ people: { persons, dead, feuds }, chronicle, tick }: SaveData) => {
  const events = new Map(readChronicle(chronicle, tick).events.map((e) => [e.id, textOf(e)]));
  return {
    known: [...persons, ...dead].map((p) => [p.id, p.history.map((id) => events.get(id))]),
    feuds: feuds.map((f) => events.get(f.began)),
  };
};

/** Through storage and the checks. */
function stored(save: unknown): SaveData {
  const reading = readSave(structuredClone(save));
  if (reading.kind !== 'ok') throw new Error(JSON.stringify(reading));
  return reading.save;
}

function resume(save: SaveData, world = plain()): Sim {
  const sim = createSim(savedSimOptions(save));
  sim.setWorld(world);
  return sim;
}

describe('a saved world', () => {
  it('comes back identical and goes on identically', () => {
    const before = played();
    const save = stored(captureSave({ view: before.getView(), camera }));
    expect(save.camera).toEqual(camera);
    // The player's own tilt is there only if there is one, as in saves from before M5-40.
    const tilted = { ...camera, lean: -0.3 };
    expect(stored(captureSave({ view: before.getView(), camera: tilted })).camera).toEqual(tilted);
    const broken = { ...save, camera: { ...camera, lean: 9 } };
    expect(stored(broken).camera).toBeUndefined();
    expect(save.planetGenVersion).toBe(PLANET_GEN_VERSION);
    const after = resume(save);
    expect(before.getView().terrainEdits.length).toBeGreaterThan(2);
    expect(state(after.getView())).toEqual(state(before.getView()));
    for (const sim of [before, after]) {
      sim.enqueue({ type: 'PlaceEffigy', position: at(1200) });
      sim.enqueue({ type: 'CastMiracle', miracle: 'raiseLand', target: at(205, 150) });
      for (let i = 0; i < 1000; i++) sim.tick();
    }
    expect(after.getView().effigies.map((e) => e.id)).toEqual([1, 2, 3, 4]);
    expect(state(after.getView())).toEqual(state(before.getView()));
  });

  it('is a moment of its own: what happens later does not reach it', () => {
    const sim = played();
    const save = captureSave({ view: sim.getView(), camera });
    const copy = structuredClone(save);
    sim.enqueue({ type: 'PlaceEffigy', position: at(1200) });
    for (let i = 0; i < 5; i++) sim.tick();
    expect(save).toEqual(copy);
  });

  it('saved at any moment around the arrival, goes on the same (M5-03)', () => {
    const fresh = (): Sim => {
      const sim = createSim({ seed: 3, startTick: 0, fog: createFogGrid() });
      sim.setWorld(plain());
      sim.enqueue({ type: 'PlaceEffigy', position: at(0) });
      return sim;
    };
    const whole = fresh();
    for (let i = 0; i < 400; i++) whole.tick();
    expect(whole.getView().settlements).toHaveLength(1);
    for (const stop of [1, 60, 99, 100, 101, 149, 150, 260]) {
      const first = fresh();
      for (let i = 0; i < stop; i++) first.tick();
      const second = resume(stored(captureSave({ view: first.getView(), camera })));
      expect(state(second.getView()), `${stop}`).toEqual(state(first.getView()));
      for (let i = stop; i < 400; i++) second.tick();
      expect(state(second.getView()), `${stop}`).toEqual(state(whole.getView()));
    }
  });

  it('knows when nothing changed', () => {
    const sim = played();
    sim.enqueue({ type: 'SetTimeSpeed', speed: 0 });
    sim.tick();
    const a = { view: sim.getView(), camera };
    sim.tick();
    expect(sameSave(a, { view: sim.getView(), camera: { ...camera } })).toBe(true);
    expect(sameSave(a, { view: sim.getView(), camera: { ...camera, lat: 0.31 } })).toBe(false);
    expect(sameSave(a, { view: sim.getView(), camera: { ...camera, lean: 0.2 } })).toBe(false);
    expect(sameSave(a, { view: sim.getView(), camera: null })).toBe(false);
    const { chronicle } = a.view;
    const other = { ...a.view, chronicle: chronicle && { ...chronicle } };
    expect(chronicle).toBeTruthy();
    expect(sameSave(a, { view: other, camera })).toBe(false);
    sim.enqueue({ type: 'PlaceEffigy', position: at(1200) });
    sim.tick();
    expect(sim.getView().tick).toBe(a.view.tick);
    expect(sameSave(a, { view: sim.getView(), camera })).toBe(false);
  });

  it('can be one that nobody has opened yet', () => {
    const save = stored(newWorldSave(7));
    expect(isUnopened(save)).toBe(true);
    expect(save.camera).toBeUndefined();
    expect(state(resume(save).getView())).toEqual(
      state(createSim({ seed: 7, fog: createFogGrid() }).getView()),
    );
    expect(isUnopened(captureSave({ view: played().getView(), camera }))).toBe(false);
  });

  it('goes on at 1x if it ran faster', () => {
    expect(TIME_SPEEDS.map(resumeSpeed)).toEqual([0, 1, 1, 1, 1, 1]);
  });

  it('is not made without a fog', () => {
    expect(() => captureSave({ view: createSim().getView(), camera: null })).toThrow(RangeError);
  });
});

describe('the planet generated anew', () => {
  it('takes effigies that stand in water, gives back their price and keeps the rest', () => {
    const save = stored(captureSave({ view: played().getView(), camera }));
    const sim = resume(save, plain(300));
    const before = sim.getView();
    expect(sim.recheckEffigies().map((e) => e.id)).toEqual([2, 3]);
    const { effigies, faith, fog, terrainEdits } = sim.getView();
    expect(effigies.map((e) => e.id)).toEqual([1]);
    expect(faith.amount - before.faith.amount).toBe(effigyCost(1) + effigyCost(2));
    expect(faith.effigyCost).toBe(effigyCost(1));
    expect(fog).toBe(before.fog);
    expect(terrainEdits).toBe(before.terrainEdits);
    expect(sim.recheckEffigies()).toEqual([]);
    expect(resume(save).recheckEffigies()).toEqual([]);
  });

  it('moves a settlement out of the water, after the effigies (M5-03)', () => {
    const sim = played();
    for (let i = 0; i < 200; i++) sim.tick();
    const [settled] = sim.getView().settlements;
    if (!settled?.home) throw new Error('nobody came');
    const save = stored(captureSave({ view: sim.getView(), camera }));
    const east = Math.atan2(settled.home.x, settled.home.z) * PLANET_RADIUS_M;
    // Dry ground stays home, also when it is steep now.
    const same = resume(save, { ...plain(east + 40), slopeAt: () => 2 });
    expect(same.recheckSettlements()).toEqual([]);
    expect(state(same.getView())).toEqual(state(sim.getView()));
    // Water up to 20 m past the middle.
    const shore = resume(save, plain(east + 20));
    shore.recheckEffigies();
    const [moved] = shore.recheckSettlements();
    expect(moved?.home).not.toBeNull();
    expect(moved).toMatchObject({ members: settled.members, stocks: settled.stocks });
    const { x, z } = moved?.home ?? { x: 0, z: 0 };
    expect(Math.atan2(x, z) * PLANET_RADIUS_M).toBeLessThan(east + 20 - 45);
    expect(shore.getView().settlements).toEqual([moved]);
    expect(shore.recheckSettlements()).toEqual([]);
    // Nothing but water: they wait without a home, live on, are saved so, and settle later.
    const sunk = resume(save, plain(-Infinity));
    expect(sunk.recheckSettlements()).toMatchObject([{ home: null }]);
    for (let i = 0; i < 300; i++) sunk.tick();
    expect(sunk.getView()).toMatchObject({ settling: 'noSite', settlements: [{ home: null }] });
    const later = resume(stored(captureSave({ view: sunk.getView(), camera })));
    let told = 0;
    later.on('PeopleSettled', (e) => (told = e.newcomers ? 0 : e.count));
    for (let i = 0; i < 100; i++) later.tick();
    expect(told).toBe(settled.members.length);
    expect(later.getView().settling).toBeNull();
    // The same people, who remember that they settled a second time (M5-32).
    const { people, chronicle } = later.getView();
    const second = chronicle.events.at(-1);
    expect(second).toMatchObject({ kind: EventKind.PeopleSettled, numbers: [told] });
    for (const p of people.persons) expect(p.history.at(-1)).toBe(second?.id);
    const persons = people.persons.map((p) => ({ ...p, history: p.history.slice(0, -1) }));
    expect({ ...people, persons }).toEqual(sim.getView().people);
  });

  it('never leaves a player without an effigy and the faith for one', () => {
    const { view } = { view: played().getView() };
    const broke = { ...stored(captureSave({ view, camera })), faithUnits: 0 };
    const sim = resume(broke, plain(-1));
    expect(sim.recheckEffigies()).toHaveLength(3);
    expect(sim.getView().faith.amount).toBe(effigyCost(0) + effigyCost(1) + effigyCost(2));
    // Nor does a save that says so.
    const none = resume({ ...broke, effigies: [] });
    expect(none.check({ type: 'PlaceEffigy', position: at(0) })).toBeNull();
  });
});

describe('versions', () => {
  it('reads a save of version 1', () => {
    const v1 = saveV1();
    const save = stored(v1);
    expect(save).toEqual({
      ...v1,
      version: SAVE_VERSION,
      people: NO_PEOPLE,
      settlements: [],
      trees: NO_TREES,
      favourites: [],
      whereabouts: [],
      chronicle: packChronicle(EMPTY_CHRONICLE),
      nextIds: { effigy: 3, settlement: 1, house: 1, person: 1 },
      beliefs: noBeliefs,
      weather: null,
      ...noMiracles,
      believer: null,
      // Nothing was won here, as there was nobody to win.
      guidance: { done: GUIDE_STEPS, isWonSeen: false },
    });
    const view = resume(save).getView();
    expect(view).toMatchObject({ seed: 'atlantis', tick: 34567, timeSpeed: 10 });
    expect(view.faith.units).toBe(12345);
    expect(view.effigies).toEqual(v1['effigies']);
    expect(view.terrainEdits.map((e) => e.metres)).toEqual([24, -8]);
    expect(view.fog?.cells).toEqual((v1['fog'] as SaveData['fog']).cells);
  });

  it('sends a group to the effigies of a save of version 1 (M5-03)', () => {
    // The first effigy of the fixture stands in the fog, the second too: lift it.
    const fog = { n: 64, cells: new Uint8Array(24576).fill(255) };
    const sim = resume(stored({ ...saveV1(), fog }));
    const before = sim.getView();
    expect(before.faith.units).toBe(12345);
    for (let i = 0; i < 100; i++) sim.tick();
    const { settlements, people, effigies, terrainEdits, faith } = sim.getView();
    expect(settlements).toHaveLength(1);
    expect(settlements[0]?.members).toHaveLength(people.persons.length);
    expect(effigies).toBe(before.effigies);
    expect(terrainEdits).toBe(before.terrainEdits);
    // What it had, and from then on the income of today (M5-57).
    expect(faith.units).toBe(12345 + 100 * effigyFaithPerHour(effigies.length));
    expect(faith.perHour).toBe(before.faith.perHour);
    // And it is saved with everyone.
    const again = stored(captureSave({ view: sim.getView(), camera }));
    expect(again.version).toBe(SAVE_VERSION);
    expect(state(resume(again).getView())).toEqual(state(sim.getView()));
  });

  it('gives everyone in a save of version 2 a place, the same every time (M5-04)', () => {
    const v2 = saveV2();
    const save = stored(v2);
    const { people, chronicle, nextIds, ...rest } = save;
    expect(rest).toEqual({
      ...withoutPeople(v2),
      ...underSky(v2),
      version: SAVE_VERSION,
      whereabouts: [],
      beliefs: noBeliefs,
    });
    const view = resume(save).getView();
    expect(withoutBeliefs(view.people)).toEqual(people);
    expect(packChronicle(view.chronicle)).toEqual(chronicle);
    expect(view.nextIds).toEqual(nextIds);
    expect(factsOf(save)).toEqual(oldFacts(v2));
    expect(view.settlements).toMatchObject(v2['settlements'] as object[]);
    // Also in a paused world, before any time passes.
    expect(view.whereabouts.map((w) => w.id)).toEqual(view.people.persons.map((p) => p.id));
    const home = view.settlements[0]?.home ?? { x: 0, y: 0, z: 0 };
    for (const { walk } of view.whereabouts) {
      expect(metresBetween(walk.path[0] ?? home, home)).toBeLessThan(35);
    }
    const again = resume(stored(captureSave({ view, camera })));
    expect(state(again.getView())).toEqual(state(resume(save).getView()));
  });

  it('gives everyone in a save of version 3 needs and a day; nobody jumps (M5-05)', () => {
    const v3 = saveV3();
    const old = v3['whereabouts'] as SaveData['whereabouts'];
    expect(old.filter((w) => w.thought).length).toBeGreaterThan(3);
    const save = stored(v3);
    expect(save).toMatchObject({
      ...withoutPeople(v3),
      version: SAVE_VERSION,
      whereabouts: old.map(() => ({})),
    });
    expect(factsOf(save)).toEqual(oldFacts(v3));
    save.whereabouts.forEach(({ id, walk, faces, indoors, thought, needs }, i) => {
      expect({ id, walk, faces }).toEqual({
        id: old[i]?.id,
        walk: old[i]?.walk,
        faces: old[i]?.faces,
      });
      expect(indoors).toBe(false);
      // The land around them may be another one by now: they think again.
      expect(thought).toBeNull();
      expect(urgentNeed(needs, false, () => true)).toBeNull();
    });
    expect(new Set(save.whereabouts.map((w) => w.needs.join())).size).toBeGreaterThan(10);
    expect(stored(saveV3())).toEqual(save);
    const again = resume(stored(captureSave({ view: resume(save).getView(), camera })));
    expect(state(again.getView())).toEqual(state(resume(save).getView()));
  });

  it('makes one record of the facts in a save of version 4: none lost, equal ones joined (M5-32)', () => {
    const v4 = saveV4();
    const old = v4['people'] as OldPeople;
    const save = stored(v4);
    const { people, chronicle: packed, nextIds, ...rest } = save;
    expect(rest).toEqual({
      ...withoutPeople(v4),
      ...underSky(v4),
      version: SAVE_VERSION,
      beliefs: noBeliefs,
    });
    expect(factsOf(save)).toEqual(oldFacts(v4));
    // Everything else about the people is as it was.
    const bare = (list: readonly object[]) => list.map((x) => ({ ...x, history: [], began: 0 }));
    for (const part of ['persons', 'dead', 'feuds'] as const) {
      expect(bare(people[part]), part).toEqual(bare(old[part]));
    }
    expect(people.houses).toEqual(old.houses);

    const chronicle = readChronicle(packed, save.tick);
    const all = [...old.persons, ...old.dead].flatMap((p) => p.history);
    const different = new Set([...all, ...old.feuds.map((f) => f.began)].map(textOf));
    expect(chronicle.events).toHaveLength(different.size);
    expect(all.length).toBeGreaterThan(different.size + 10);
    expect(new Set(chronicle.events.map(textOf))).toEqual(different);
    expect(chronicle.nextId).toBe(different.size + 1);
    chronicle.events.forEach((e, i) => {
      expect(e).toMatchObject({ id: i + 1, by: 2, at: null, cause: null });
      expect(e.tick).toBeGreaterThanOrEqual(chronicle.events[i - 1]?.tick ?? -Infinity);
    });
    expect(nextIds).toEqual({
      effigy: 2,
      settlement: 2,
      house: old.houses.length + 1,
      person: old.persons.length + old.dead.length + 1,
    });

    // It is the same people that a new world of this seed would get.
    const founded = save.settlements[0]?.founded ?? NaN;
    const made = moveGroup(generateGroup({ seed: save.seed, tick: 0 }), { ticks: founded });
    expect({ people, events: chronicle.events }).toEqual({
      ...made,
      people: withoutBeliefs(made.people),
    });
  });

  it('goes on from a save of version 4 and forgets at the next day (M5-32)', () => {
    const sim = resume(stored(saveV4()));
    const before = sim.getView();
    while (sim.getView().clock.dayIndex === before.clock.dayIndex) sim.tick();
    const { people, chronicle } = sim.getView();
    expect(people.persons.map((p) => p.history)).toEqual(
      before.people.persons.map((p) => p.history),
    );
    expect(chronicle.events.length).toBeLessThan(before.chronicle.events.length);
    for (const id of people.persons.flatMap((p) => p.history)) {
      expect(findEvent(chronicle, id)).toEqual(findEvent(before.chronicle, id));
    }
    const again = resume(stored(captureSave({ view: sim.getView(), camera })));
    expect(state(again.getView())).toEqual(state(sim.getView()));
  });

  it('refuses a save of version 4 with a broken fact', () => {
    for (const spoil of [
      (f: Mutable) => (f['kind'] = 99),
      (f: Mutable) => (f['tick'] = 1.5),
      (f: Mutable) => (f['tick'] = 1e9),
      (f: Mutable) => (f['who'] = []),
      (f: Mutable) => (f['who'] = [f['who'][0], 9999]),
      (f: Mutable) => (f['who'] = [2, 2]),
      (f: Mutable) => (f['numbers'] = ['many']),
    ]) {
      const v4 = saveV4() as Mutable;
      spoil(v4['people'].persons.find((p: Mutable) => p['history'].length > 0).history[0]);
      expect(readSave(v4), String(spoil)).toMatchObject({ kind: 'unreadable' });
    }
  });

  it('keeps what people feel in a save of version 5; they believe nothing yet (M5-33)', () => {
    const v5 = saveV5();
    const { beliefs, ...rest } = stored(v5);
    expect(beliefs).toEqual(noBeliefs);
    expect(rest).toEqual({ ...v5, ...underSky(v5), version: SAVE_VERSION });
    const sim = resume(stored(v5));
    const { people, feelings } = sim.getView();
    expect(feelings.length).toBe(41);
    feelings.forEach((f, i) => {
      const old = (v5['people'] as SaveData['people']).persons[i];
      expect(f).toMatchObject({ id: old?.id, ...old?.feelings });
    });
    expect(feelings.some((f) => f.love > 30 && f.devotion > 60)).toBe(true);
    // The two strokes on the land were made before anyone could believe something about them: they
    // are forgotten at the next day, and what everyone feels stays.
    const shaped = () =>
      sim.getView().chronicle.events.filter((e) => e.kind === EventKind.LandRaised).length;
    expect(shaped()).toBe(2);
    while (sim.getView().clock.dayIndex === 2) sim.tick();
    expect(shaped()).toBe(0);
    // (The sweep also takes small events of the past from their histories, as before.)
    const later = sim.getView().people.persons.map((p) => ({ id: p.id, beliefs: p.beliefs }));
    expect(later).toEqual(people.persons.map((p) => ({ id: p.id, beliefs: [] })));
    expect(sim.getView().feelings).toEqual(feelings);
    const again = resume(stored(captureSave({ view: sim.getView(), camera })));
    expect(state(again.getView())).toEqual(state(sim.getView()));
  });

  it('keeps everything in a save of version 6; the weather begins anew over it (M5-36)', () => {
    const v6 = saveV6();
    const save = stored(v6);
    expect(save).toEqual({ ...v6, ...underSky(v6), version: SAVE_VERSION });
    expect(save.beliefs.length).toBeGreaterThan(100);
    const sim = resume(save);
    expect(sim.getView().whereabouts.some((w) => w.thought)).toBe(true);
    for (let i = 0; i < 1000; i++) sim.tick();
    const again = resume(stored(captureSave({ view: sim.getView(), camera })));
    expect(state(again.getView())).toEqual(state(sim.getView()));
  });

  it('keeps everything in a save of version 7, a dry spell and the weather included (M5-37)', () => {
    const v7 = saveV7();
    const save = stored(v7);
    expect(save).toEqual({ ...v7, ...noMiracles, ...underGod(v7), version: SAVE_VERSION });
    expect(save.weather?.cells).toHaveLength(2 * 6 * 32 * 32);
    const sim = resume(save);
    const [home] = sim.getView().settlements;
    expect(home?.sky.dry).toBe(43300);
    sim.enqueue({ type: 'CastMiracle', miracle: 'rain', target: home?.home as SurfacePoint });
    sim.tick();
    const last = sim.getView().chronicle.events.at(-1);
    expect(last).toMatchObject({ kind: EventKind.Rain });
    expect(last?.cause).not.toBeNull();
    for (let i = 0; i < 1000; i++) sim.tick();
    const again = resume(stored(captureSave({ view: sim.getView(), camera })));
    expect(state(again.getView())).toEqual(state(sim.getView()));
  });

  it('keeps everything in a save of version 8, rain in a dry spell included (M5-38)', () => {
    const v8 = saveV8();
    const save = stored(v8);
    expect(save).toEqual({ ...v8, ...noWorship, ...underGod(v8), version: SAVE_VERSION });
    expect([save.showers.length, save.scorches.length]).toEqual([1, 1]);
    const sim = resume(save);
    const before = sim.getView();
    expect(before.faith).toMatchObject({
      ...{ units: save.faithUnits, perHour: 1 },
      worship: { praying: 0, visiting: 0, units: 0, hasPrayed: false, isNew: true, next: [] },
    });
    // Until the next morning there is what the effigy gives.
    for (let i = 0; i < 1000; i++) sim.tick();
    expect(sim.getView().faith.units).toBe(save.faithUnits + 1000);
    for (let i = 0; i < TICKS_PER_DAY; i++) sim.tick();
    const { worships, prayers, faith } = sim.getView();
    expect(worships).toHaveLength(1);
    expect(faith.units).toBeGreaterThan(save.faithUnits + 1000 + TICKS_PER_DAY + 50 * FAITH_UNITS);
    const again = resume(stored(captureSave({ view: sim.getView(), camera })));
    expect(state(again.getView())).toEqual(state(sim.getView()));
    expect(again.getView()).toMatchObject({ worships, prayers });
  });

  it('keeps everything in a save of version 9, and the whole zoom (M5-39)', () => {
    const v9 = saveV9();
    const save = stored(v9);
    expect(save).toEqual({ ...v9, ...noRanks, ...underGod(v9), version: SAVE_VERSION });
    expect([save.worships.length, save.prayers.length]).toEqual([1, 1]);
    const sim = resume(save);
    const rises: unknown[] = [];
    sim.on('RankRose', (e) => rises.push(e));
    expect(sim.getView().power).toBeGreaterThan(5);
    for (let i = 0; i < 1500; i++) sim.tick();
    // Nothing opens that was never closed.
    expect(rises).toEqual([]);
    expect(sim.getView()).toMatchObject({ ...noRanks, canRaiseEffigies: true });
  });

  it("keeps everything in a save of version 10; its village is the god's as before (M5-40)", () => {
    const v10 = saveV10();
    const save = stored(v10);
    expect(save).toEqual({ ...v10, ...underGod(v10), version: SAVE_VERSION });
    const sim = resume(save);
    expect(sim.getView().settlements).toMatchObject([{ controlled: true, cutOff: null }]);
    expect(sim.getView().believer).toBeNull();
    const news: string[] = [];
    sim.on('VillageWon', (e) => news.push(e.type));
    for (let i = 0; i < 1000; i++) sim.tick();
    expect(news).toEqual([]);
    const again = resume(stored(captureSave({ view: sim.getView(), camera })));
    expect(state(again.getView())).toEqual(state(sim.getView()));
  });

  it('keeps everything in a save of version 11; its player knows it all but the winning (M5-45)', () => {
    const v11 = saveV11();
    const save = stored(v11);
    const guidance = { done: GUIDE_STEPS, isWonSeen: false };
    expect(save).toEqual({ ...v11, ...allHome(v11), guidance, version: SAVE_VERSION });
    const sim = resume(save);
    expect(sim.getView().believer).toBe(59);
    for (let i = 0; i < 1000; i++) sim.tick();
    const again = stored(captureSave({ view: sim.getView(), camera, guidance: save.guidance }));
    expect(again.guidance).toEqual(guidance);
    expect(state(resume(again).getView())).toEqual(state(sim.getView()));
    // One that was won before there was a word for it.
    const [village] = v11['settlements'] as object[];
    const won = stored({ ...v11, settlements: [{ ...village, won: v11['tick'] }] });
    expect(won.guidance.isWonSeen).toBe(true);
    // One nobody has been in yet begins like a new one.
    const now = Object.entries(newWorldSave(7));
    const unopened = Object.fromEntries(now.filter(([key]) => key !== 'guidance'));
    expect(stored({ ...unopened, version: 11 }).guidance).toEqual(NEW_GUIDANCE);
  });

  it('keeps everything in a save of version 12; nobody is missing in it (M5-58)', () => {
    const v12 = saveV12();
    const save = stored(v12);
    expect(save).toEqual({ ...v12, ...allHome(v12), version: SAVE_VERSION });
    const sim = resume(save);
    expect(sim.getView().held).toBeNull();
    for (let i = 0; i < 1000; i++) sim.tick();
    const again = stored(captureSave({ view: sim.getView(), camera, guidance: save.guidance }));
    expect(state(resume(again).getView())).toEqual(state(sim.getView()));
  });

  it('keeps everything in a save of version 13; every tree stands in it (M5-59)', () => {
    const v13 = saveV13();
    const save = stored(v13);
    const settlements = (v13['settlements'] as object[]).map((s) => ({ ...s, cold: null }));
    expect(save).toEqual({
      ...{ ...v13, ...marked(v13), settlements },
      ...{ trees: NO_TREES, version: SAVE_VERSION },
    });
    const sim = resume(save);
    expect(sim.getView().settlements[0]?.lost).not.toBeNull();
    for (let i = 0; i < 1000; i++) sim.tick();
    const again = stored(captureSave({ view: sim.getView(), camera, guidance: save.guidance }));
    expect(state(resume(again).getView())).toEqual(state(sim.getView()));
  });

  it('keeps everything in a save of version 14; its believer is a favourite (M5-09)', () => {
    const v14 = saveV14();
    const save = stored(v14);
    expect(save).toEqual({ ...v14, favourites: [v14['believer']], version: SAVE_VERSION });
    expect(save.trees.lying).toHaveLength(1);
    const sim = resume(save);
    for (let i = 0; i < 1000; i++) sim.tick();
    const again = stored(captureSave({ view: sim.getView(), camera, guidance: save.guidance }));
    expect(state(resume(again).getView())).toEqual(state(sim.getView()));
  });

  it('keeps whom the player has marked; a mark that means nobody is no reason to lose a world (M5-09)', () => {
    const sim = resume(stored(saveV14()));
    const { people, believer } = sim.getView();
    const one = people.persons.find((p) => p.id !== believer)?.id as EntityId;
    const dead = people.dead[0]?.id as EntityId;
    const before = sim.getView();
    for (const person of [one, dead]) sim.enqueue({ type: 'SetFavourite', person, on: true });
    sim.enqueue({ type: 'SetFavourite', person: believer as EntityId, on: false });
    sim.tick();
    const view = sim.getView();
    expect(view.favourites).toEqual([one, dead]);
    expect(
      sameSave({ view, camera }, { view: { ...view, favourites: before.favourites }, camera }),
    ).toBe(false);
    const save = stored(captureSave({ view, camera }));
    expect(save.favourites).toEqual([one, dead]);
    expect(resume(save).getView().favourites).toEqual([one, dead]);
    for (const [bad, left] of [
      [undefined, []],
      ['all', []],
      [[one, 1e6, 'x', null, one], [one]],
      [people.persons.concat(people.dead as never).map((p) => p.id), 'cap'],
    ] as const) {
      const read = stored({ ...save, favourites: bad }).favourites;
      if (left === 'cap') expect(read).toHaveLength(MAX_FAVOURITES);
      else expect(read).toEqual(left);
    }
  });

  it('keeps the trees the hand has moved, and refuses what cannot be one (M5-59)', () => {
    const { view } = { view: played().getView() };
    const tree = { cell: 70, at: { x: 0, y: 0, z: 1 }, type: 1, size: 9, tint: 8, rotation: 7 };
    const trees = { taken: [5, 70], lying: [tree] };
    const save = stored(captureSave({ view: { ...view, trees }, camera }));
    expect(save.trees).toEqual(trees);
    expect(resume(save).getView().trees).toEqual(trees);
    expect(sameSave({ view, camera }, { view: { ...view, trees }, camera })).toBe(false);
    const raw = captureSave({ view, camera });
    for (const bad of [
      undefined,
      { taken: [5] },
      { taken: [5, 5], lying: [] },
      { taken: [-1], lying: [] },
      { taken: [6 * 1024 * 1024], lying: [] },
      { taken: Array.from({ length: TREES.mostTaken + 1 }, (_, i) => i), lying: [] },
      { taken: [], lying: [tree, tree] },
      { taken: [], lying: [{ ...tree, at: { x: 0, y: 0, z: 2 } }] },
      // Grass is no tree.
      { taken: [], lying: [{ ...tree, type: 12 }] },
      { taken: [], lying: [{ ...tree, size: 256 }] },
    ]) {
      expect(readSave({ ...raw, trees: bad }).kind).toBe('unreadable');
    }
  });

  it('keeps what the player has done of the first minutes (M5-45)', () => {
    const view = played().getView();
    const guidance = { done: ['look', 'help'], isWonSeen: true } as const;
    const save = stored(captureSave({ view, camera, guidance }));
    expect(save.guidance).toEqual(guidance);
    expect(sameSave({ view, camera, guidance }, { view, camera, guidance })).toBe(true);
    expect(sameSave({ view, camera, guidance }, { view, camera })).toBe(false);
    expect(newWorldSave(7).guidance).toEqual(NEW_GUIDANCE);
    for (const bad of [undefined, 'all', { done: ['dance'], isWonSeen: false }, { done: [] }]) {
      // It is not worth a world, and whoever has begun one is not taught again.
      expect(stored({ ...save, guidance: bad }).guidance.done).toEqual(GUIDE_STEPS);
    }
  });

  it('a world of version 9 that nobody has opened yet begins like a new one (M5-39)', () => {
    const now = newWorldSave(7) as unknown as Record<string, unknown>;
    const v9 = Object.fromEntries(
      Object.entries(now).filter(([key]) => key !== 'rank' && key !== 'rules'),
    );
    expect(stored({ ...v9, version: 9 })).toEqual(stored(now));
    expect(stored(now)).toMatchObject({
      rank: 'whisper',
      rules: { isZoomWhole: false, startsWithEffigy: false },
    });
  });

  it('a world of version 9 without an effigy keeps the whole zoom once it was opened (M5-39)', () => {
    // As `openGame` in main.ts does: a glimpse of the ground is the first thing in any world.
    const fog = createFogGrid();
    fog.reveal(at(0), START_GLIMPSE_RAD);
    const { rank, rules, ...v9 } = captureSave({
      view: createSim({ seed: 7, fog }).getView(),
      camera: null,
    });
    expect([rank, rules.isZoomWhole, v9.effigies]).toEqual(['whisper', false, []]);
    expect(stored({ ...v9, version: 9 })).toMatchObject(noRanks);
  });

  it('refuses a rank or rules it does not know (M5-39)', () => {
    const save = newWorldSave(7);
    for (const broken of [
      { rank: 'king' },
      { rank: undefined },
      { rules: null },
      { rules: { isZoomWhole: true } },
      { rules: { isZoomWhole: 1, startsWithEffigy: false } },
    ]) {
      expect(readSave({ ...save, ...broken }).kind).toBe('unreadable');
    }
  });

  it('has a migration from every older version', () => {
    expect(Object.keys(MIGRATIONS)).toEqual(
      Array.from({ length: SAVE_VERSION - 1 }, (_, i) => String(i + 1)),
    );
  });

  it('migrates step by step', () => {
    const table = {
      1: (s: Readonly<Record<string, unknown>>) => ({ ...s, people: [] }),
      2: (s: Readonly<Record<string, unknown>>) => ({ ...s, people: [...(s['people'] as []), 1] }),
    };
    expect(migrateSave({ version: 1, a: 1 }, table, 3)).toEqual({ version: 3, a: 1, people: [1] });
    expect(migrateSave({ version: 3 }, table, 3)).toEqual({ version: 3 });
    expect(() => migrateSave({ version: 1 }, {}, 2)).toThrow(RangeError);
  });

  it('finds every effigy again on a planet that only gained data (M5-01)', () => {
    const save = stored({
      ...saveV1(),
      seed: 'deity',
      planetGenVersion: 12,
      terrainEdits: noEdits,
    });
    expect(PLANET_GEN_VERSION).toBeGreaterThan(12);
    // Nothing is checked and nothing told...
    expect(isGroundRemade(save.planetGenVersion)).toBe(false);
    expect(isGroundRemade(11)).toBe(true);
    // ...and a check would find nothing: the ground hashes of `generatePlanet.test.ts` are those
    // of version 12. Effigies on land of that planet:
    const world = createWorld(createPlanetView(sharedPlanet('deity', 16)));
    const { centers, cellCount } = world.view.grid;
    const dry = Array.from({ length: cellCount }, (_, c) => ({
      x: centers[3 * c] as number,
      y: centers[3 * c + 1] as number,
      z: centers[3 * c + 2] as number,
    })).filter(({ x, y, z }, c) => c % 10 === 0 && world.waterAt(x, y, z) === 'none');
    expect(dry.length).toBeGreaterThan(5);
    const effigies = dry.map((position, i) => ({
      id: (i + 1) as EntityId,
      position,
      level: 1,
      tick: 22300,
    }));
    const sim = createSim(savedSimOptions({ ...save, effigies }));
    sim.setWorld(world);
    expect(sim.recheckEffigies()).toEqual([]);
    expect(sim.getView().effigies).toHaveLength(dry.length);
    expect(sim.getView().faith.units).toBe(save.faithUnits);
  });

  it('leaves saves of a newer game or planet alone', () => {
    expect(readSave({ version: SAVE_VERSION + 1 })).toEqual({ kind: 'newer' });
    const planetGenVersion = PLANET_GEN_VERSION + 1;
    expect(readSave({ ...saveV1(), planetGenVersion })).toEqual({ kind: 'newer' });
  });
});

describe('data that is not a sound save', () => {
  const effigy = { id: 1, position: { x: 0, y: 0, z: 1 }, level: 1, tick: 0 };
  const edits = (...n: number[]) => ({ terrainEdits: new Float64Array(n) });
  const fogWith = (value: number) => {
    const cells = new Uint8Array(24576);
    cells[5] = value;
    return { fog: { n: 64, cells } };
  };
  it.each<[string, Record<string, unknown>]>([
    ['no version', { version: undefined }],
    ['version 0', { version: 0 }],
    ['a version in text', { version: '1' }],
    ['an empty seed', { seed: '' }],
    ['a long seed', { seed: 'x'.repeat(65) }],
    ['a seed that is no number', { seed: NaN }],
    ['no planet version', { planetGenVersion: null }],
    ['a negative tick', { tick: -1 }],
    ['half a tick', { tick: 1.5 }],
    ['an endless tick', { tick: Infinity }],
    ['an unknown speed', { timeSpeed: 3 }],
    ['negative faith', { faithUnits: -1 }],
    ['fractional faith', { faithUnits: 0.5 }],
    ['faith beyond counting', { faithUnits: 1e300 }],
    ['effigies that are no list', { effigies: { length: 1 } }],
    ['an empty effigy', { effigies: [null] }],
    ['an effigy nowhere', { effigies: [{ ...effigy, position: { x: NaN, y: 0, z: 1 } }] }],
    ['an effigy in the sky', { effigies: [{ ...effigy, position: { x: 0, y: 0, z: 2 } }] }],
    ['effigies of one name', { effigies: [effigy, effigy] }],
    ['an effigy of a huge name', { effigies: [{ ...effigy, id: Number.MAX_SAFE_INTEGER }] }],
    ['an effigy of level -1', { effigies: [{ ...effigy, level: -1 }] }],
    ['an effigy of a huge level', { effigies: [{ ...effigy, level: 1e9 }] }],
    ['an effigy from the future', { effigies: [{ ...effigy, tick: 1e6 }] }],
    ['no fog', { fog: null }],
    ['a fog of another size', { fog: { n: 32, cells: new Uint8Array(6 * 32 * 32) } }],
    ['a short fog', { fog: { n: 64, cells: new Uint8Array(10) } }],
    ['a fog in a plain list', { fog: { n: 64, cells: new Array(24576).fill(0) } }],
    ['half revealed fog', fogWith(100)],
    ['edits in a plain list', { terrainEdits: [0, 0, 1, 0.01, 8] }],
    ['part of an edit', edits(0, 0, 1, 0.01)],
    ['an edit nowhere', edits(0, 0, 0, 0.01, 8)],
    ['an edit without a radius', edits(0, 0, 1, NaN, 8)],
    ['a pinprick of an edit', edits(0, 0, 1, 1e-200, 8)],
    ['an edit of a continent', edits(0, 0, 1, 1, 8)],
    ['an endless edit', edits(0, 0, 1, 0.01, Infinity)],
    ['too many edits', { terrainEdits: new Float64Array(5 * (SHAPE_LAND.maxEdits + 1)).fill(0.5) }],
  ])('is refused: %s', (_, wrong) => {
    expect(readSave({ ...saveV1(), ...wrong })).toMatchObject({ kind: 'unreadable' });
  });

  it.each<[string, (s: Mutable) => void]>([
    ['no people', (s) => delete s['people']],
    ['no settlements', (s) => delete s['settlements']],
    ['a person without a body', (s) => delete s['people'].persons[3].body],
    ['a person nobody lives with', (s) => s['settlements'][0].members.pop()],
    ['a member who is nobody', (s) => (s['settlements'][0].members[0] = 9999)],
    [
      'a member of two settlements',
      (s) => s['settlements'].push({ ...s['settlements'][0], id: 2 }),
    ],
    [
      'a settlement of nobody',
      (s) => s['settlements'].push({ ...s['settlements'][0], id: 2, members: [] }),
    ],
    ['a home nowhere', (s) => (s['settlements'][0].home = { x: 0, y: NaN, z: 1 })],
    ['a home in the sky', (s) => (s['settlements'][0].home = { x: 0, y: 0, z: 2 })],
    ['a settlement from the future', (s) => (s['settlements'][0].founded = 1e9)],
    ['an unknown stage', (s) => (s['settlements'][0].stage = 9)],
    ['a negative stock', (s) => (s['settlements'][0].stocks[0] = -1)],
    ['a stock that is no number', (s) => (s['settlements'][0].stocks[1] = NaN)],
    ['part of a unit', (s) => (s['settlements'][0].stocks[1] = 0.5)],
    ['no sky (M5-36)', (s) => delete s['settlements'][0].sky],
    ['won in the future (M5-40)', (s) => (s['settlements'][0].won = 1e9)],
    ['no word on whether it was won (M5-40)', (s) => delete s['settlements'][0].won],
    ['a summer without an end (M5-40)', (s) => (s['settlements'][0].dryUntil = Infinity)],
    ['a way cut off by nothing (M5-40)', (s) => (s['settlements'][0].cutOff = {})],
    ['a storm still to come (M5-36)', (s) => (s['settlements'][0].sky.storm = s['tick'] + 1)],
    ['a missing stock', (s) => s['settlements'][0].stocks.pop()],
    ['settlements in text', (s) => (s['settlements'] = 'none')],
    ['no chronicle (M5-32)', (s) => delete s['chronicle']],
    [
      'a chronicle that lost its events (M5-32)',
      (s) => (s['chronicle'].events = new Int32Array(0)),
    ],
    [
      'a history that leads to nothing (M5-32)',
      (s) => (s['people'].persons[0].history = [s['chronicle'].nextId - 1, 5000]),
    ],
    ['a dead person whose history leads to nothing', (s) => (s['people'].dead[0].history = [5000])],
    ['a feud over nothing', (s) => (s['people'].feuds[0].began = 5000)],
    ['an event about something still to come', (s) => (s['chronicle'].events[7] = 5000)],
    ['no counters', (s) => delete s['nextIds']],
    ['a missing counter', (s) => delete s['nextIds'].house],
    ['a counter that would name an effigy again', (s) => (s['nextIds'].effigy = 3)],
    ['a counter that would name a person again', (s) => (s['nextIds'].person = 30)],
    ['no beliefs (M5-33)', (s) => delete s['beliefs']],
    [
      'a belief about something nobody recorded (M5-33)',
      (s) => (s['beliefs'] = new Int32Array([s['people'].persons[0].id, 5000, 600, 0, 60 << 3])),
    ],
    [
      'a story told by someone still to come (M5-33)',
      (s) =>
        (s['beliefs'] = new Int32Array([
          s['people'].persons[0].id,
          s['chronicle'].nextId - 1,
          s['tick'],
          s['nextIds'].person,
          (60 << 3) | (1 << 10),
        ])),
    ],
    ['an endless counter', (s) => (s['nextIds'].settlement = Infinity)],
  ])('is refused: %s (M5-03)', (_, spoil) => {
    const sim = played();
    for (let i = 0; i < 200; i++) sim.tick();
    const save = structuredClone(
      captureSave({ view: sim.getView(), camera }),
    ) as unknown as Mutable;
    expect(readSave(save).kind).toBe('ok');
    spoil(save);
    expect(readSave(save)).toMatchObject({ kind: 'unreadable' });
  });

  it.each<[string, (w: Mutable) => void]>([
    ['nobody', (w) => (w['id'] = 9999)],
    ['someone twice', (w) => (w['id'] += 1)],
    ['no walk', (w) => delete w['walk']],
    ['a walk to nowhere', (w) => (w['walk'].path = [])],
    ['a walk through the sky', (w) => w['walk'].path.push({ x: 2, y: 0, z: 0 })],
    ['a walk from the future', (w) => (w['walk'].startTick = 1e9)],
    ['a walk without end', (w) => (w['walk'].speed = 0)],
    ['a look at nothing', (w) => (w['faces'] = 7)],
    ['a thought from the past', (w) => (w['thought'].due = 5)],
    ['a thought nobody waits for', (w) => (w['thought'].due += 1)],
    ['a thought of another', (w) => (w['thought'].request.id = 'x')],
    ['ground in a plain list', (w) => (w['thought'].request.ground.cells = [1, 2])],
    ['ground of another size', (w) => (w['thought'].request.ground.width += 1)],
  ])('is refused: %s (M5-04)', (_, spoil) => {
    const sim = played();
    const first = (): Mutable | undefined => sim.getView().whereabouts[0];
    for (let i = 0; i < 5000 && !first()?.['thought']; i++) sim.tick();
    const save = structuredClone(
      captureSave({ view: sim.getView(), camera }),
    ) as unknown as Mutable;
    expect(readSave(save).kind).toBe('ok');
    spoil(save['whereabouts'][0]);
    expect(readSave(save)).toMatchObject({ kind: 'unreadable' });
  });

  it.each<[string, (s: Mutable) => void]>([
    ['no showers', (s) => delete s['showers']],
    ['a shower that is over', (s) => (s['showers'][0].until = s['tick'])],
    ['a shower without end', (s) => (s['showers'][0].until += 1e6)],
    ['a shower to come', (s) => (s['showers'][0].from = s['tick'] + 1)],
    ['a shower over everything', (s) => (s['showers'][0].radius = 7)],
    ['a shower nowhere', (s) => (s['showers'][0].center = { x: 2, y: 0, z: 0 })],
    ['too many showers', (s) => (s['showers'] = Array(99).fill(s['showers'][0]))],
    ['no scorches', (s) => (s['scorches'] = null)],
    ['a scorch to come', (s) => (s['scorches'][0].tick = 1e9)],
    ['a scorch nowhere', (s) => (s['scorches'][0].at = null)],
    ['a scorch at a house to come', (s) => (s['scorches'][0].house = 9999)],
  ])('is refused: %s (M5-37)', (_, spoil) => {
    const save = structuredClone(
      captureSave({ view: played().getView(), camera }),
    ) as unknown as Mutable;
    expect(readSave(save).kind).toBe('ok');
    spoil(save);
    expect(readSave(save)).toMatchObject({ kind: 'unreadable' });
  });

  it.each([undefined, null, 0, '', 'save', [], {}, new Uint8Array(4)])('is refused: %o', (raw) => {
    expect(readSave(raw)).toMatchObject({ kind: 'unreadable' });
  });

  it.each([
    'here',
    { lat: 0 },
    { ...camera, lat: NaN },
    { ...camera, distance: 0 },
    { ...camera, lon: '1' },
  ])('but a bad camera only loses the view: %o', (bad) => {
    const save = stored({ ...saveV1(), camera: bad });
    expect(save.camera).toBeUndefined();
    expect(save.tick).toBe(34567);
  });

  it('believes that an event speaks of people who are gone (M5-32)', () => {
    const sim = played();
    for (let i = 0; i < 200; i++) sim.tick();
    const save = structuredClone(captureSave({ view: sim.getView(), camera })) as Mutable;
    save['nextIds'] = { effigy: 1e6, settlement: 1e6, house: 1e6, person: 1e6 };
    const { events } = save['chronicle'] as { events: Int32Array };
    const about = (is: string) => {
      for (let o = 0; o < events.length; o += 12) {
        const { who } = eventInfo(((events[o + 2] as number) & 255) as EventKind);
        if (who[0]?.is === is) return o + 7;
      }
      throw new Error(is);
    };
    for (const is of ['effigy', 'settlement', 'person']) {
      events[about(is)] = 9999;
      expect(readSave(save).kind, is).toBe('ok');
    }
  });

  it('believes in a teller who is gone (M5-33)', () => {
    const sim = played();
    for (let i = 0; i < 200; i++) sim.tick();
    const save = structuredClone(captureSave({ view: sim.getView(), camera })) as Mutable;
    const { person } = save['nextIds'];
    save['nextIds'].person += 1;
    const believer = save['people'].persons[0].id;
    const about = save['chronicle'].nextId - 1;
    save['beliefs'] = new Int32Array([
      believer,
      about,
      save['tick'],
      person,
      (60 << 3) | (1 << 10),
    ]);
    const [first] = resume(stored(save)).getView().people.persons;
    expect(first?.beliefs).toMatchObject([{ event: about, from: person, hops: 1, certainty: 60 }]);
  });

  it('a weather that cannot be right only loses the weather (M5-36)', () => {
    const save = captureSave({ view: played().getView(), camera });
    const cells = new Int16Array(2 * 6 * 32 * 32).fill(7);
    const { tick } = save;
    const hour = tick - (tick % 400);
    for (const good of [
      { tick: hour, cells },
      { tick, cells: null },
    ]) {
      const read = stored({ ...save, weather: good });
      expect(read.weather).toEqual(good);
      expect(savedSimOptions(read).weatherMemory).toEqual(good);
    }
    for (const bad of [
      undefined,
      'rain',
      { tick: hour, cells: cells.slice(1) },
      { tick: hour, cells: [...cells] },
      { tick: hour + 1, cells },
      { tick: tick + 1, cells: null },
      { tick: tick - 501, cells: null },
      { tick: -400, cells },
    ]) {
      expect(stored({ ...save, weather: bad }).weather).toBeNull();
    }
  });

  it('what is accepted can be saved again after the next effigy', () => {
    const high = { ...effigy, id: 1e9 };
    const fog = { n: 64, cells: new Uint8Array(24576).fill(255) };
    const sim = resume(stored({ ...saveV1(), fog, effigies: [high], faithUnits: 1e6 }));
    sim.enqueue({ type: 'PlaceEffigy', position: at(300) });
    sim.tick();
    expect(sim.getView().effigies.map((e) => e.id)).toEqual([1e9, 1e9 + 1]);
    expect(readSave(captureSave({ view: sim.getView(), camera })).kind).toBe('ok');
  });

  it('nothing it does not know gets through', () => {
    expect(stored({ ...saveV1(), extra: 1 })).not.toHaveProperty('extra');
  });

  it('a full world of edits is within the limits', () => {
    const one = [0, 0.6, 0.8, SHAPE_LAND.radiusM / PLANET_RADIUS_M, 8];
    const full = Array.from({ length: SHAPE_LAND.maxEdits }, () => one).flat();
    expect(stored({ ...saveV1(), ...edits(...full) }).terrainEdits).toHaveLength(full.length);
  });
});
