import { describe, expect, it } from 'vitest';
import { Author, EventKind, Reading } from '../../../src/shared/chronicle';
import type { CommandRejectionReason } from '../../../src/shared/events';
import { localPlane } from '../../../src/shared/localPlane';
import type { SurfacePoint } from '../../../src/shared/types';
import {
  Like,
  NO_TREES,
  Plea,
  type Sim,
  TICKS_PER_DAY,
  TREES,
  type Trees,
  createSim,
  metresBetween,
  withLying,
  withoutTree,
  woodKg,
  woodPlaceOf,
} from '../../../src/sim';
import { HAND } from '../../../src/sim/hand';
import { captureSave, readSave, savedSimOptions } from '../../../src/sim/save';
import { Trait } from '../../../src/sim/people';
import { isCleared, villageClearing } from '../../../src/world/vegetation/clearing';
import type { World } from '../../../src/world/worldQuery';
import { begun, planOf, worldOf } from '../../support/openingWorld';

/** In seed 1 the village has no firewood at the start (M5-59). */
const SEED = 1;
const world = worldOf(SEED, 64);
const plan = planOf(world, SEED);
const { home } = plan.place;
const { at } = localPlane(home);
const start = (on: World = world): Sim => begun(on, SEED, plan);
const reasonsOf = (sim: Sim): CommandRejectionReason[] => {
  const reasons: CommandRejectionReason[] = [];
  sim.on('CommandRejected', ({ reason }) => reasons.push(reason));
  return reasons;
};
const near = world.treesNear(home, 150);
const standing = (sim: Sim, n = 0) => {
  const tree = near.filter((t) => sim.check({ type: 'LiftTree', tree: t.cell }) === null)[n];
  if (!tree) throw new Error('no tree');
  return tree;
};
const lift = (sim: Sim, tree: number): void => {
  sim.enqueue({ type: 'LiftTree', tree });
  sim.tick();
};
const setDown = (sim: Sim, position: SurfacePoint | null): void => {
  sim.enqueue({ type: 'SetDownTree', position });
  sim.tick();
};
const store = (sim: Sim): SurfacePoint => {
  const [layout] = sim.getView().layouts;
  if (!layout) throw new Error('no village');
  return woodPlaceOf(layout);
};
const eventsOf = (sim: Sim, kind: EventKind) =>
  sim.getView().chronicle.events.filter((e) => e.kind === kind);
const woodIn = (sim: Sim): number => sim.getView().settlements[0]?.stores[2]?.kg ?? NaN;
/** Somewhere in the open where a tree can lie, some way from `from`. */
const openPlace = (sim: Sim, from: SurfacePoint): SurfacePoint => {
  for (let k = 0; k < 200; k++) {
    const m = 60 + (k % 5) * 12;
    const p = at(m * Math.cos(0.3 * k), m * Math.sin(0.3 * k));
    if (metresBetween(p, from) > 20 && sim.check({ type: 'SetDownTree', position: p }) === null)
      return p;
  }
  throw new Error('no place');
};
const reopened = (sim: Sim): Sim => {
  const read = readSave(structuredClone(captureSave({ view: sim.getView(), camera: null })));
  if (read.kind !== 'ok') throw new Error(read.kind);
  const again = createSim(savedSimOptions(read.save));
  again.setWorld(world);
  return again;
};

describe('the hand and a tree (M5-59)', () => {
  it('holds it, and puts it back as if nothing had been', () => {
    const sim = start();
    const tree = standing(sim);
    const before = sim.getView().chronicle.events.length;
    lift(sim, tree.cell);
    expect(sim.getView().held).toEqual({ kind: 'tree', tree: tree.cell });
    expect(sim.getView().trees).toEqual(NO_TREES);
    setDown(sim, null);
    expect(sim.getView().held).toBeNull();
    // Let go where it was.
    lift(sim, tree.cell);
    setDown(sim, tree.at);
    expect(sim.getView().trees).toEqual(NO_TREES);
    expect(sim.getView().chronicle.events).toHaveLength(before);
    expect(sim.check({ type: 'LiftTree', tree: tree.cell })).toBeNull();
  });

  it('holds one thing at a time, a person or a tree', () => {
    const sim = start();
    const reasons = reasonsOf(sim);
    const [a, b] = [standing(sim, 0), standing(sim, 1)];
    lift(sim, a.cell);
    lift(sim, b.cell);
    const { believer } = sim.getView();
    if (believer === null) throw new Error('nobody believes');
    sim.enqueue({ type: 'LiftPerson', person: believer });
    sim.tick();
    expect(reasons).toEqual(['occupied', 'occupied']);
    setDown(sim, null);
    sim.enqueue({ type: 'LiftPerson', person: believer });
    lift(sim, a.cell);
    expect(sim.getView().held).toEqual({ kind: 'person', person: believer });
    expect(reasons).toHaveLength(3);
    // The other command does not put them down either.
    setDown(sim, null);
    expect(sim.getView().held?.kind).toBe('person');
  });

  it('is firewood at the store, once, and there is none of it afterwards', () => {
    const sim = start();
    const tree = standing(sim);
    lift(sim, tree.cell);
    setDown(sim, store(sim));
    const kg = woodIn(sim);
    expect(kg).toBeCloseTo(woodKg(tree), 0);
    expect(sim.getView().trees).toEqual({ taken: [tree.cell], lying: [] });
    setDown(sim, store(sim));
    expect(woodIn(sim)).toBeLessThanOrEqual(kg);
    expect(sim.check({ type: 'LiftTree', tree: tree.cell })).toBe('gone');
    // Nor after a reload, though the generated tree is still there.
    expect(world.treeAt(tree.cell)).not.toBeNull();
    expect(reopened(sim).check({ type: 'LiftTree', tree: tree.cell })).toBe('gone');
  });

  it('is firewood from a trunk that lies right beside the store, too', () => {
    const sim = start();
    const tree = standing(sim);
    const plane = localPlane(store(sim));
    // Just outside, and let go less than 4 m from there, inside.
    const spots = Array.from({ length: 40 }, (_, k) => (d: number) => {
      return plane.at(d * Math.cos(0.157 * k), d * Math.sin(0.157 * k));
    });
    lift(sim, tree.cell);
    const spot = spots.find(
      (p) => sim.check({ type: 'SetDownTree', position: p(HAND.storeM + 1) }) === null,
    );
    if (!spot) throw new Error('no place');
    setDown(sim, spot(HAND.storeM + 1));
    expect(sim.getView().trees.lying).toHaveLength(1);
    lift(sim, tree.cell);
    setDown(sim, spot(HAND.storeM - 2));
    expect(sim.getView().trees.lying).toEqual([]);
    expect(woodIn(sim)).toBeGreaterThan(0);
  });

  it('goes back when the store is full; what does not fit is lost', () => {
    const sim = start();
    const reasons = reasonsOf(sim);
    const room = sim.getView().settlements[0]?.stores[2]?.roomKg ?? 0;
    let given = 0;
    for (const { cell } of near) {
      if (sim.check({ type: 'LiftTree', tree: cell }) !== null) continue;
      lift(sim, cell);
      setDown(sim, store(sim));
      expect(woodIn(sim)).toBeLessThanOrEqual(room);
      if (reasons.length > 0) {
        expect(reasons).toEqual(['full']);
        expect(sim.getView().trees.taken).toHaveLength(given);
        expect(sim.check({ type: 'LiftTree', tree: cell })).toBeNull();
        break;
      }
      given++;
    }
    expect(reasons).toEqual(['full']);
    expect(woodIn(sim)).toBeGreaterThan(room - HAND.leastRoomKg - 1);
    // Few events tell of them (one more where somebody loved the tree), and how many they were.
    const events = eventsOf(sim, EventKind.WoodGiven);
    const sum = (k: number) => events.reduce((n, e) => n + (e.numbers[k] ?? 0), 0);
    expect(events.length).toBeLessThan(given);
    expect(sum(1)).toBe(given);
    expect(sum(0)).toBeLessThanOrEqual(room);
  });

  it('never takes from a store that holds more than there is room for', () => {
    const sim = start();
    lift(sim, standing(sim).cell);
    setDown(sim, store(sim));
    const raw = structuredClone(captureSave({ view: sim.getView(), camera: null }));
    const [village] = raw.settlements as unknown as { stocks: number[] }[];
    if (!village) throw new Error('no village');
    village.stocks[2] = (village.stocks[2] ?? 0) * 100;
    const read = readSave(raw);
    if (read.kind !== 'ok') throw new Error(read.kind);
    const old = createSim(savedSimOptions(read.save));
    old.setWorld(world);
    const kg = woodIn(old);
    lift(old, standing(old).cell);
    expect(old.check({ type: 'SetDownTree', position: store(old) })).toBe('full');
    setDown(old, store(old));
    expect(woodIn(old)).toBeGreaterThan(kg - 5);
    expect(old.getView().trees.taken).toHaveLength(1);
  });

  it('lies elsewhere, can be lifted again from there, and is still one tree', () => {
    const sim = start();
    const tree = standing(sim);
    lift(sim, tree.cell);
    const place = openPlace(sim, tree.at);
    setDown(sim, place);
    const { trees } = sim.getView();
    expect(trees.taken).toEqual([tree.cell]);
    expect(trees.lying).toMatchObject([{ cell: tree.cell, type: tree.type, size: tree.size }]);
    expect(metresBetween(trees.lying[0]?.at ?? home, place)).toBeLessThan(0.1);
    expect(eventsOf(sim, EventKind.TreePulled)).toMatchObject([{ by: Author.God }]);
    expect(eventsOf(sim, EventKind.WoodGiven)).toEqual([]);
    const again = reopened(sim);
    expect(again.getView().trees).toEqual(trees);
    lift(again, tree.cell);
    // Held it lies where it was, for whoever opens the world again.
    expect(again.getView().trees).toEqual(trees);
    expect(reopened(again).getView()).toMatchObject({ held: null, trees });
    setDown(again, store(again));
    expect(again.getView().trees).toEqual({ taken: [tree.cell], lying: [] });
    expect(woodIn(again)).toBeCloseTo(woodKg(tree), 0);
  });

  it('is refused where it cannot lie, and is back where it was', () => {
    const wet: World = {
      ...world,
      standingWaterAt: (x, y, z) =>
        metresBetween({ x, y, z }, at(0, 95)) < 5 ? 'lake' : world.standingWaterAt(x, y, z),
    };
    const sim = start(wet);
    const reasons = reasonsOf(sim);
    const tree = standing(sim);
    const hut = sim.getView().layouts[0]?.huts.find((h) => metresBetween(h.at, store(sim)) > 20);
    const [effigy] = sim.getView().effigies;
    if (!hut || !effigy) throw new Error('nothing built');
    const places = [at(0, 95), at(3000, 0), hut.at, effigy.position, { x: 0, y: 0, z: 0 }];
    for (const p of places) {
      lift(sim, tree.cell);
      setDown(sim, p);
      expect(sim.getView()).toMatchObject({ held: null, trees: NO_TREES });
    }
    expect(reasons).toEqual(['lake', 'fog', 'occupied', 'occupied', 'invalid']);
  });

  it('is not there for the sim where none is drawn: no cell, no tree, in the village, in the fog', () => {
    const sim = start();
    const check = (tree: number) => sim.check({ type: 'LiftTree', tree });
    for (const cell of [-1, 0.5, NaN, 6 * 1024 * 1024]) expect(check(cell)).toBe('gone');
    const village = villageClearing(home);
    const cleared = near.filter(({ at: p, size, tint, rotation }) =>
      isCleared(village, p.x, p.y, p.z, size, tint, rotation),
    );
    for (const { cell } of cleared) expect(check(cell)).toBe('gone');
    const far = world.treesNear(at(0, 1500), 250)[0];
    if (far) expect(check(far.cell)).toBe('fog');
    expect(createSim({ seed: 1 }).check({ type: 'LiftTree', tree: near[0]?.cell ?? 0 })).toBe(
      'notReady',
    );
  });

  it('remembers only so many: the oldest place is grown over, the oldest trunk rotten', () => {
    let trees: Trees = NO_TREES;
    for (let cell = 0; cell <= TREES.mostTaken; cell++) trees = withoutTree(trees, cell);
    expect(trees.taken).toHaveLength(TREES.mostTaken);
    expect(trees.taken[0]).toBe(1);
    const tree = near[0];
    if (!tree) throw new Error('no tree');
    for (let cell = 0; cell <= TREES.mostLying; cell++) {
      trees = withLying(trees, { ...tree, cell }, home);
    }
    expect(trees.lying).toHaveLength(TREES.mostLying);
    expect(trees.lying[0]?.cell).toBe(1);
  });

  it('is the same every time', () => {
    const played = () => {
      const sim = start();
      for (let i = 0; i < 4; i++) {
        const tree = standing(sim, 3 * i);
        lift(sim, tree.cell);
        setDown(sim, i % 2 === 0 ? store(sim) : openPlace(sim, tree.at));
        for (let k = 0; k < 500; k++) sim.tick();
      }
      return { ...sim.getView(), fog: null };
    };
    expect(played()).toEqual(played());
  });
});

describe('no wood (M5-59)', () => {
  it('is what they pray for: the hearth is cold until a tree comes', () => {
    const sim = start();
    expect(sim.getView().prayers).toMatchObject([{ need: Plea.Wood }]);
    for (let i = 0; i < 1000; i++) sim.tick();
    expect(woodIn(sim)).toBe(0);
    const prayer = sim.getView().prayers[0]?.event;
    lift(sim, standing(sim).cell);
    setDown(sim, store(sim));
    expect(sim.getView().prayers).toEqual([]);
    expect(eventsOf(sim, EventKind.WoodGiven)).toMatchObject([{ by: Author.God, cause: prayer }]);
    expect(sim.getView().settlements[0]?.cold).toBeNull();
    // From now on they gather their own again.
    for (let i = 0; i < 2 * TICKS_PER_DAY; i++) sim.tick();
    expect(woodIn(sim)).toBeGreaterThan(0);
  });

  it('ends by itself, and nobody takes it for the god’s doing', () => {
    const sim = start();
    const until = sim.getView().settlements[0]?.cold?.until ?? 0;
    while (sim.getView().tick <= until + 50) sim.tick();
    expect(eventsOf(sim, EventKind.WoodFound)).toMatchObject([{ by: Author.People }]);
    expect(sim.getView().settlements[0]?.cold).toBeNull();
    for (let i = 0; i < TICKS_PER_DAY; i++) sim.tick();
    expect(woodIn(sim)).toBeGreaterThan(0);
  });

  it('comes at a price when it is given and given: more and more leave the work to the god', () => {
    const sim = start();
    const shares: number[] = [];
    let [lazy, diligent] = [0, 0];
    for (let n = 0; n < 6; n++) {
      lift(sim, standing(sim).cell);
      setDown(sim, store(sim));
      const { id } = eventsOf(sim, EventKind.WoodGiven).at(-1) ?? {};
      let [ease, all] = [0, 0];
      for (const p of sim.getView().people.persons) {
        const belief = p.beliefs.find((b) => b.event === id);
        if (!belief) continue;
        all++;
        if (belief.reading !== Reading.Ease) continue;
        ease++;
        if (p.traits.includes(Trait.Lazy)) lazy++;
        if (p.traits.includes(Trait.Diligent)) diligent++;
      }
      shares.push(ease / all);
      for (let i = 0; i < 2500; i++) sim.tick();
    }
    expect(shares[0]).toBeLessThan(0.35);
    expect(shares.at(-1)).toBeGreaterThan(0.6);
    const count = (t: Trait) =>
      sim.getView().people.persons.filter((p) => p.traits.includes(t)).length;
    if (count(Trait.Lazy) > 0 && count(Trait.Diligent) > 0) {
      expect(lazy / count(Trait.Lazy)).toBeGreaterThan(diligent / count(Trait.Diligent));
    }
  });
});

describe('gifts right after each other (M5-59)', () => {
  it('are one event, but the next gift finds as many who leave the work to the god as if they were not', () => {
    const easeAfter = (n: number): number => {
      const sim = start();
      for (let i = 0; i < n; i++) {
        lift(sim, standing(sim).cell);
        setDown(sim, store(sim));
      }
      for (let i = 0; i < TICKS_PER_DAY; i++) sim.tick();
      lift(sim, standing(sim).cell);
      setDown(sim, store(sim));
      const { id } = eventsOf(sim, EventKind.WoodGiven).at(-1) ?? {};
      const read = sim.getView().people.persons.flatMap((p) => {
        const belief = p.beliefs.find((b) => b.event === id);
        return belief ? [belief.reading] : [];
      });
      return read.filter((r) => r === Reading.Ease).length / read.length;
    };
    expect(easeAfter(5)).toBeGreaterThan(easeAfter(1) + 0.2);
  });
});

describe('a tree somebody loves (M5-59)', () => {
  it('is one of some, and who loves it is angry, wherever they were', () => {
    // Everybody likes the forest, so every loved tree has somebody.
    const persons = plan.group.people.persons.map((p) => ({
      ...p,
      likes: [...new Set([Like.Forest, ...p.likes])],
      dislikes: p.dislikes.filter((l) => l !== Like.Forest),
    }));
    const fond = { ...plan, group: { ...plan.group, people: { ...plan.group.people, persons } } };
    let [loved, angry] = [0, 0];
    const first = start();
    const trees = near.filter((t) => first.check({ type: 'LiftTree', tree: t.cell }) === null);
    // Each in a world of its own: deeds soon after each other would be one event.
    for (const tree of trees.slice(0, 30)) {
      const sim = begun(world, SEED, fond);
      lift(sim, tree.cell);
      setDown(sim, openPlace(sim, tree.at));
      const [event] = eventsOf(sim, EventKind.TreePulled);
      const who = event?.who[0];
      if (!event || !who) continue;
      loved++;
      const lover = sim.getView().people.persons.find((p) => p.id === who);
      const belief = lover?.beliefs.find((b) => b.event === event.id);
      expect(belief).toBeDefined();
      if (belief?.reading === Reading.Wrath) angry++;
    }
    expect(loved).toBeGreaterThan(1);
    expect(loved).toBeLessThan(15);
    expect(angry).toBeGreaterThan(loved / 2);
  });
});
