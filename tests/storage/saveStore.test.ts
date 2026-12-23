import { afterEach, describe, expect, it, vi } from 'vitest';
import { STORE_TIMEOUT_MS, createIdbSaveStore, type SaveRecord } from '../../src/storage/saveStore';
import { FakeIndexedDb } from './fakeIndexedDb';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function browser() {
  const idb = new FakeIndexedDb();
  return { idb, tab: () => createIdbSaveStore(idb.factory) };
}
const saves = (idb: FakeIndexedDb): unknown[] =>
  [...idb.slot.values()].map((r) => (r as SaveRecord).save);

describe('the save store', () => {
  it('starts empty and gives back what was written, typed arrays included', async () => {
    const idb = new FakeIndexedDb();
    const store = createIdbSaveStore(idb.factory);
    expect(await store.claim()).toEqual({ save: undefined, mine: true });
    const save = { n: 1, cells: new Uint8Array([0, 255]), list: new Float64Array([0.5]) };
    expect(await store.write(save)).toBe(true);
    expect(await createIdbSaveStore(idb.factory).claim()).toEqual({ save, mine: true });
    expect(idb.slot.size).toBe(1);
    expect(idb.opened).toBe(2);
  });

  it('counts only the writes of the tab opened last', async () => {
    const { idb, tab } = browser();
    const [older, newer] = [tab(), tab()];
    await older.claim();
    await older.write('one');
    expect((await newer.claim()).save).toBe('one');
    expect(await newer.write('two')).toBe(true);
    expect(await older.write('three')).toBe(false);
    expect((await tab().claim()).save).toBe('two');
    expect(idb.slot.size).toBe(1);
  });

  it('keeps the world of a tab if a later one leaves before it saved any', async () => {
    const { tab } = browser();
    const [older, newer] = [tab(), tab()];
    await older.claim();
    await newer.claim();
    expect(await older.write('one')).toBe(false);
    expect((await tab().claim()).save).toBe('one');
  });

  it('a later tab outranks an earlier one though the clock went back', async () => {
    const { tab } = browser();
    vi.spyOn(Date, 'now').mockReturnValueOnce(5000).mockReturnValue(1000);
    const [older, newer] = [tab(), tab()];
    await older.claim();
    await newer.claim();
    expect(await newer.write('two')).toBe(true);
    expect(await older.write('one')).toBe(false);
  });

  it('lands overlapping writes in the order of the calls', async () => {
    const { idb, tab } = browser();
    const store = tab();
    await store.claim();
    const writes = [1, 2, 3].map((n) => store.write(n));
    // Handed over within the call: nothing of the page has to run any more.
    expect(idb.db.transactions).toBe(4);
    expect(await Promise.all(writes)).toEqual([true, true, true]);
    expect(saves(idb)).toEqual([3]);
  });

  it('replaces the save, whatever the open tabs still write', async () => {
    const { tab } = browser();
    const [other, store] = [tab(), tab()];
    await other.claim();
    await store.claim();
    const pending = store.write('old');
    const replaced = store.replace('new');
    const late = [store.write('old again'), other.write('older')];
    await Promise.all([pending, replaced]);
    expect(await Promise.all(late)).toEqual([false, false]);
    expect((await tab().claim()).save).toBe('new');
  });

  it('a failed write or replacement changes nothing, and the next one works again', async () => {
    const { idb, tab } = browser();
    const store = tab();
    await store.claim();
    await store.write('one');
    const before = [...idb.slot];
    idb.db.quotaExceeded = true;
    await expect(store.write('two')).rejects.toThrow();
    await expect(store.replace('three')).rejects.toThrow();
    expect([...idb.slot]).toEqual(before);
    idb.db.quotaExceeded = false;
    // One that cannot even be handed over (functions cannot be stored).
    await expect(store.replace(() => 0)).rejects.toThrow();
    expect([...idb.slot]).toEqual(before);
    expect(await store.write('four')).toBe(true);
  });

  it('rejects where storage is missing, refused or hangs', async () => {
    // Node has no IndexedDB.
    await expect(createIdbSaveStore().claim()).rejects.toThrow('no IndexedDB');
    const idb = new FakeIndexedDb();
    idb.mode = 'fails';
    await expect(createIdbSaveStore(idb.factory).claim()).rejects.toThrow();
    vi.useFakeTimers();
    idb.mode = 'hangs';
    const opening = expect(createIdbSaveStore(idb.factory).claim()).rejects.toThrow('open');
    await vi.advanceTimersByTimeAsync(STORE_TIMEOUT_MS + 1);
    await opening;
    idb.mode = 'works';
    const store = createIdbSaveStore(idb.factory);
    const claim = store.claim();
    await vi.advanceTimersByTimeAsync(10);
    await claim;
    const before = [...idb.slot];
    idb.db.hanging = true;
    const replace = expect(store.replace('x')).rejects.toThrow('answer');
    await vi.advanceTimersByTimeAsync(STORE_TIMEOUT_MS + 1);
    await replace;
    // What was given up does not happen later after all.
    idb.db.hanging = false;
    void idb.db.run();
    await vi.advanceTimersByTimeAsync(10);
    expect([...idb.slot]).toEqual(before);
  });

  describe('a slot that can only be read', () => {
    /** A tab that found the save of another one and no room to take it over. */
    const cramped = async () => {
      const { idb, tab } = browser();
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const [owner, reader] = [tab(), tab()];
      await owner.claim();
      await owner.write('one');
      idb.db.quotaExceeded = true;
      expect(await reader.claim()).toEqual({ save: 'one', mine: false });
      await expect(reader.write('two')).rejects.toThrow();
      idb.db.quotaExceeded = false;
      return { idb, tab, owner, reader };
    };

    it('is taken over by the first write that succeeds', async () => {
      const { idb, owner, reader } = await cramped();
      expect(await Promise.all([reader.write('two'), reader.write('three')])).toEqual([true, true]);
      expect(saves(idb)).toEqual(['three']);
      expect(await owner.write('late')).toBe(false);
    });

    it('stays with its tab if that has saved more since', async () => {
      const { tab, owner, reader } = await cramped();
      expect(await owner.write('more')).toBe(true);
      expect(await reader.write('two')).toBe(false);
      expect(await owner.write('and more')).toBe(true);
      expect((await tab().claim()).save).toBe('and more');
    });

    it('stays with a tab that opened it since', async () => {
      const { tab, reader } = await cramped();
      const newer = tab();
      await newer.claim();
      expect(await reader.write('two')).toBe(false);
      expect(await newer.write('three')).toBe(true);
    });

    it('stays with a tab that opened it since, also before any world was saved', async () => {
      const { idb, tab } = browser();
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const [owner, reader, newer] = [tab(), tab(), tab()];
      await owner.claim();
      idb.db.quotaExceeded = true;
      expect(await reader.claim()).toEqual({ save: undefined, mine: false });
      idb.db.quotaExceeded = false;
      await newer.claim();
      // Only the turn tells: neither tab has saved anything.
      expect(await reader.write('two')).toBe(false);
      expect(await newer.write('three')).toBe(true);
      expect((await tab().claim()).save).toBe('three');
    });
  });

  it.each(['opening', 'reading'])('a claim given up while %s takes nothing over', async (when) => {
    const { idb, tab } = browser();
    const [owner, late] = [tab(), tab()];
    await owner.claim();
    await owner.write('one');
    const before = [...idb.slot];
    vi.useFakeTimers();
    if (when === 'opening') idb.openMs = 100;
    else idb.db.hanging = true;
    const quit = new AbortController();
    const claim = expect(late.claim(quit.signal)).rejects.toThrow('given up');
    await vi.advanceTimersByTimeAsync(50);
    quit.abort();
    idb.db.hanging = false;
    void idb.db.run();
    await vi.advanceTimersByTimeAsync(200);
    await claim;
    expect([...idb.slot]).toEqual(before);
    const write = owner.write('two');
    await vi.advanceTimersByTimeAsync(10);
    expect(await write).toBe(true);
  });

  describe('after the database was deleted', () => {
    const wiped = async () => {
      const { idb, tab } = browser();
      const [older, newer] = [tab(), tab()];
      await older.claim();
      await newer.claim();
      await newer.write('one');
      idb.deleteDatabase();
      return { idb, tab, older, newer };
    };

    it('the tab opened last still has the slot, whoever writes first', async () => {
      const { tab, older, newer } = await wiped();
      await older.write('old');
      expect(await newer.write('new')).toBe(true);
      expect(await older.write('old again')).toBe(false);
      expect((await tab().claim()).save).toBe('new');
    });

    it('a single write is enough to be found', async () => {
      const { tab, older, newer } = await wiped();
      await newer.write('new');
      await older.write('old');
      expect((await tab().claim()).save).toBe('new');
    });

    it('a tab opened after it outranks those before', async () => {
      const { tab, newer } = await wiped();
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10);
      const next = tab();
      expect((await next.claim()).save).toBeUndefined();
      expect(await next.write('next')).toBe(true);
      expect(await newer.write('new')).toBe(false);
    });
  });

  it('a replacement that is slow to land is not reported as failed', async () => {
    const idb = new FakeIndexedDb();
    const store = createIdbSaveStore(idb.factory);
    await store.claim();
    await store.write('old');
    let open = (): void => undefined;
    idb.db.commitGate = new Promise((resolve) => {
      open = resolve;
    });
    vi.useFakeTimers();
    let said = 'nothing';
    store.replace('new').then(
      () => (said = 'stored'),
      () => (said = 'failed'),
    );
    await vi.advanceTimersByTimeAsync(STORE_TIMEOUT_MS + 100);
    expect(said).toBe('nothing');
    open();
    await vi.advanceTimersByTimeAsync(10);
    expect(said).toBe('stored');
    expect(saves(idb)).toEqual(['new']);
  });
});
