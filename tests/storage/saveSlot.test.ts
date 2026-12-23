import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SAVE_VERSION,
  type SaveData,
  type SaveSource,
  type Sim,
  createFogGrid,
  createSim,
  newWorldSave,
} from '../../src/sim';
import {
  AUTOSAVE_MS,
  LOAD_TIMEOUT_MS,
  type SaveSlot,
  createSaveSlot,
  usesSaveSlot,
} from '../../src/storage/saveSlot';
import { type SaveStore, createIdbSaveStore } from '../../src/storage/saveStore';
import { FakeIndexedDb } from './fakeIndexedDb';

const settle = (ms = 20): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const newSim = (seed: string | number = 'here'): Sim =>
  createSim({ seed, startTick: 0, fog: createFogGrid() });
const now = (sim: Sim): SaveSource => ({ view: sim.getView(), camera: null });

/** The save in the slot, as a new visit finds it (and so takes it over). */
async function visit(idb: FakeIndexedDb): Promise<{ slot: SaveSlot; save: SaveData | null }> {
  const slot = createSaveSlot(createIdbSaveStore(idb.factory));
  const loading = slot.load();
  await settle();
  return { slot, save: await loading };
}

let idb: FakeIndexedDb;
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  idb = new FakeIndexedDb();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Puts something in the slot that this code did not write. */
async function plant(save: unknown): Promise<void> {
  const store = createIdbSaveStore(idb.factory);
  void store.replace(save);
  await settle();
}

describe('the save slot', () => {
  it('saves every few seconds, only if something changed, and loads it again', async () => {
    const { slot, save } = await visit(idb);
    expect(save).toBeNull();
    expect(slot.state).toBe('saving');
    const sim = newSim();
    slot.update(1000, now(sim));
    slot.update(1000 + AUTOSAVE_MS - 1, now(sim));
    await settle();
    expect(slot.stats.writes).toBe(0);
    slot.update(1000 + AUTOSAVE_MS, now(sim));
    await settle();
    expect(slot.stats.writes).toBe(1);
    slot.update(1000 + 2 * AUTOSAVE_MS, now(sim));
    slot.flush(now(sim));
    await settle();
    expect(slot.stats.writes).toBe(1);
    sim.tick();
    slot.update(1000 + 3 * AUTOSAVE_MS, now(sim));
    await settle();
    expect(slot.stats.writes).toBe(2);
    sim.tick();
    slot.flush(now(sim));
    expect((await visit(idb)).save).toMatchObject({ seed: 'here', tick: 2 });
  });

  it('writes nothing before the slot is read', async () => {
    await plant(newWorldSave('old'));
    const slot = createSaveSlot(createIdbSaveStore(idb.factory));
    slot.flush(now(newSim()));
    const loading = slot.load();
    slot.flush(now(newSim()));
    slot.update(0, now(newSim()));
    slot.update(AUTOSAVE_MS, now(newSim()));
    await settle();
    expect((await loading)?.seed).toBe('old');
  });

  it.each([
    ['unreadable', { version: 1, seed: 'old' }],
    ['unreadable', 'garbage'],
    ['unreadable', null],
    ['newer', { ...newWorldSave('old'), version: SAVE_VERSION + 1, more: [1] }],
  ])('keeps what is %s until the player wants a new world', async (state, found) => {
    await plant(found);
    const { slot, save } = await visit(idb);
    expect(save).toBeNull();
    expect(slot.state).toBe(state);
    slot.update(0, now(newSim()));
    slot.update(AUTOSAVE_MS, now(newSim()));
    slot.flush(now(newSim()));
    await settle();
    expect([...idb.slot.values()]).toEqual([{ rev: 0, save: found }]);
    const replaced = slot.replace(newWorldSave('new'));
    await settle();
    expect(await replaced).toBe(true);
    expect((await visit(idb)).save?.seed).toBe('new');
  });

  it('starts without storage that is refused or hangs, and then never writes', async () => {
    await plant(newWorldSave('old'));
    idb.mode = 'fails';
    expect((await visit(idb)).slot.state).toBe('unavailable');
    idb.mode = 'works';
    idb.db.hanging = true;
    const slot = createSaveSlot(createIdbSaveStore(idb.factory));
    const loading = slot.load();
    await settle(LOAD_TIMEOUT_MS + 1);
    expect(await loading).toBeNull();
    expect(slot.state).toBe('unavailable');
    idb.db.hanging = false;
    void idb.db.run();
    await settle();
    slot.flush(now(newSim()));
    await settle();
    expect((await visit(idb)).save?.seed).toBe('old');
  });

  it('a load that was given up does not take the slot from an older tab later', async () => {
    const older = await visit(idb);
    const sim = newSim();
    older.slot.flush(now(sim));
    await settle();
    // Slow to open, then slow to answer: longer than the player is kept waiting.
    idb.openMs = LOAD_TIMEOUT_MS - 1000;
    const slot = createSaveSlot(createIdbSaveStore(idb.factory));
    const loading = slot.load();
    idb.db.hanging = true;
    await settle(LOAD_TIMEOUT_MS + 500);
    expect(await loading).toBeNull();
    expect(slot.state).toBe('unavailable');
    idb.openMs = 0;
    idb.db.hanging = false;
    void idb.db.run();
    await settle();
    sim.tick();
    older.slot.flush(now(sim));
    await settle();
    expect(older.slot.state).toBe('saving');
    expect((await visit(idb)).save?.tick).toBe(1);
  });

  it('tells of a failed write and tries again', async () => {
    const { slot } = await visit(idb);
    const sim = newSim();
    slot.update(0, now(sim));
    idb.db.quotaExceeded = true;
    slot.update(AUTOSAVE_MS, now(sim));
    await settle();
    expect(slot.state).toBe('failing');
    idb.db.quotaExceeded = false;
    // Although nothing changed since.
    slot.update(2 * AUTOSAVE_MS, now(sim));
    await settle();
    expect(slot.state).toBe('saving');
    expect((await visit(idb)).save?.seed).toBe('here');
  });

  describe('on full storage', () => {
    /** A visit that finds a world of tick 5 and no room to write. */
    const crampedVisit = async (): Promise<{ slot: SaveSlot; sim: Sim }> => {
      await plant({ ...newWorldSave('old'), tick: 5 });
      idb.db.quotaExceeded = true;
      const { slot, save } = await visit(idb);
      expect(save).toMatchObject({ seed: 'old', tick: 5 });
      expect(slot.state).toBe('failing');
      const sim = createSim({ seed: 'old', startTick: 6, fog: createFogGrid() });
      slot.update(0, now(sim));
      slot.update(AUTOSAVE_MS, now(sim));
      await settle();
      expect(slot.state).toBe('failing');
      return { slot, sim };
    };

    it('still loads the world, and saves it once there is room', async () => {
      const { slot, sim } = await crampedVisit();
      idb.db.quotaExceeded = false;
      slot.update(2 * AUTOSAVE_MS, now(sim));
      await settle();
      expect(slot.state).toBe('saving');
      sim.tick();
      slot.flush(now(sim));
      await settle();
      expect(slot.state).toBe('saving');
      expect(idb.slot.size).toBe(1);
      expect((await visit(idb)).save?.tick).toBe(7);
    });

    it('leaves it to its tab if that saved more meanwhile', async () => {
      const owner = await visit(idb);
      const theirs = createSim({ seed: 'old', startTick: 5, fog: createFogGrid() });
      owner.slot.flush(now(theirs));
      await settle();
      idb.db.quotaExceeded = true;
      const reader = await visit(idb);
      idb.db.quotaExceeded = false;
      theirs.tick();
      theirs.tick();
      owner.slot.flush(now(theirs));
      await settle();
      const mine = createSim({ seed: 'old', startTick: 6, fog: createFogGrid() });
      reader.slot.flush(now(mine));
      await settle();
      expect([owner.slot.state, reader.slot.state]).toEqual(['saving', 'taken']);
      expect((await visit(idb)).save?.tick).toBe(7);
    });

    it('leaves it to a tab that claimed it in between', async () => {
      const { slot, sim } = await crampedVisit();
      idb.db.quotaExceeded = false;
      const newer = await visit(idb);
      const theirs = createSim({ seed: 'old', startTick: 50, fog: createFogGrid() });
      newer.slot.flush(now(theirs));
      slot.update(2 * AUTOSAVE_MS, now(sim));
      await settle();
      expect(slot.state).toBe('taken');
      expect(newer.slot.state).toBe('saving');
      expect((await visit(idb)).save?.tick).toBe(50);
    });
  });

  it('goes on saving after its database was deleted', async () => {
    const { slot } = await visit(idb);
    const sim = newSim();
    slot.flush(now(sim));
    await settle();
    idb.deleteDatabase();
    sim.tick();
    slot.flush(now(sim));
    sim.tick();
    slot.flush(now(sim));
    await settle();
    expect(slot.state).toBe('saving');
    expect((await visit(idb)).save?.tick).toBe(2);
  });

  it('after that the older of two tabs still gives way', async () => {
    const [older, newer] = [await visit(idb), await visit(idb)];
    const [a, b] = [newSim('older'), newSim('newer')];
    idb.deleteDatabase();
    older.slot.flush(now(a));
    newer.slot.flush(now(b));
    await settle();
    a.tick();
    older.slot.flush(now(a));
    await settle();
    expect([older.slot.state, newer.slot.state]).toEqual(['taken', 'saving']);
    expect((await visit(idb)).save?.seed).toBe('newer');
  });

  it('does not pile up writes on storage that hangs', async () => {
    const answers: (() => void)[] = [];
    const store: SaveStore = {
      claim: () => Promise.resolve({ save: undefined, mine: true }),
      write: () => new Promise((resolve) => answers.push(() => resolve(true))),
      replace: () => Promise.resolve(),
    };
    const slot = createSaveSlot(store);
    await slot.load();
    const sim = newSim();
    for (let i = 0; i < 4; i++) {
      sim.tick();
      slot.update(i * AUTOSAVE_MS, now(sim));
    }
    expect(answers).toHaveLength(1);
    expect(slot.state).toBe('failing');
    answers[0]?.();
    await settle();
    expect(slot.state).toBe('saving');
  });

  it('leaves the slot to a tab opened later', async () => {
    const first = await visit(idb);
    const [older, newer] = [newSim(), newSim()];
    older.tick();
    first.slot.flush(now(older));
    const second = await visit(idb);
    expect(second.save?.tick).toBe(1);
    for (let i = 0; i < 9; i++) older.tick();
    first.slot.flush(now(older));
    await settle();
    expect(first.slot.state).toBe('taken');
    newer.tick();
    newer.tick();
    second.slot.flush(now(newer));
    await settle();
    expect(second.slot.state).toBe('saving');
    older.tick();
    first.slot.flush(now(older));
    expect((await visit(idb)).save?.tick).toBe(2);
  });

  it('a new world replaces the old one for good', async () => {
    const { slot } = await visit(idb);
    const sim = newSim('old');
    slot.flush(now(sim));
    sim.tick();
    slot.flush(now(sim)); // still under way
    const replaced = slot.replace(newWorldSave(7));
    sim.tick();
    slot.flush(now(sim)); // the page is left
    await settle();
    expect(await replaced).toBe(true);
    sim.tick();
    slot.flush(now(sim));
    slot.update(1e6, now(sim));
    slot.update(2e6, now(sim));
    expect((await visit(idb)).save).toEqual(newWorldSave(7));
  });

  it('goes on saving the old world if the new one cannot be stored', async () => {
    const { slot } = await visit(idb);
    const sim = newSim('old');
    slot.flush(now(sim));
    await settle();
    idb.db.quotaExceeded = true;
    const replaced = slot.replace(newWorldSave(7));
    await settle();
    expect(await replaced).toBe(false);
    idb.db.quotaExceeded = false;
    sim.tick();
    slot.flush(now(sim));
    expect((await visit(idb)).save).toMatchObject({ seed: 'old', tick: 1 });
  });
});

it('sessions for trying things out leave the slot alone', () => {
  for (const s of ['', '?perf=1', '?view=1,2', '?fog=1', '?speed=0']) {
    expect(usesSaveSlot(s), s).toBe(true);
  }
  for (const s of ['?seed=7', '?tick=100', '?fog=0', '?save=0', '?perf=1&seed=deity']) {
    expect(usesSaveSlot(s), s).toBe(false);
  }
});
