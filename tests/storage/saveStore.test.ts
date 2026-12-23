import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OWNER_KEY,
  STORE_TIMEOUT_MS,
  createIdbSaveStore,
  saveKey,
} from '../../src/storage/saveStore';
import { FakeIndexedDb } from './fakeIndexedDb';

afterEach(() => vi.useRealTimers());

describe('the save store', () => {
  it('starts empty and gives back what was written, typed arrays included', async () => {
    const idb = new FakeIndexedDb();
    const store = createIdbSaveStore(idb.factory);
    expect(await store.claim('a')).toBeUndefined();
    const save = { n: 1, cells: new Uint8Array([0, 255]), list: new Float64Array([0.5]) };
    expect(await store.write('a', save)).toBe(true);
    expect(await createIdbSaveStore(idb.factory).claim('b')).toEqual(save);
    expect([...idb.slot.keys()].sort()).toEqual([OWNER_KEY, saveKey('b')]);
    expect(idb.opened).toBe(2);
  });

  it('keeps the writes of a tab that lost the slot away from it', async () => {
    const idb = new FakeIndexedDb();
    const [older, newer] = [createIdbSaveStore(idb.factory), createIdbSaveStore(idb.factory)];
    await older.claim('older');
    await older.write('older', 'one');
    expect(await newer.claim('newer')).toBe('one');
    expect(await newer.write('newer', 'two')).toBe(true);
    expect(await older.write('older', 'three')).toBe(false);
    expect(await createIdbSaveStore(idb.factory).claim('next')).toBe('two');
    expect(idb.slot.size).toBe(2);
  });

  it('lands overlapping writes in the order of the calls, also before the store is open', async () => {
    const idb = new FakeIndexedDb();
    const store = createIdbSaveStore(idb.factory);
    const claimed = store.claim('a');
    const writes = [1, 2, 3].map((n) => store.write('a', n));
    await claimed;
    expect(await Promise.all(writes)).toEqual([true, true, true]);
    expect(idb.slot.get(saveKey('a'))).toBe(3);
    // Handed over within the call: nothing of the page has to run any more.
    const before = idb.db.transactions;
    void store.write('a', 4);
    expect(idb.db.transactions).toBe(before + 1);
  });

  it('replaces the save for a new owner, whatever the old one still writes', async () => {
    const idb = new FakeIndexedDb();
    const store = createIdbSaveStore(idb.factory);
    await store.claim('a');
    const pending = store.write('a', 'old');
    const replaced = store.replace('b', 'new');
    const late = store.write('a', 'old again');
    await Promise.all([pending, replaced]);
    expect(await late).toBe(false);
    expect(await store.claim('c')).toBe('new');
  });

  it('a failed write or replacement changes nothing, and the next one works again', async () => {
    const idb = new FakeIndexedDb();
    const store = createIdbSaveStore(idb.factory);
    await store.claim('a');
    await store.write('a', 'one');
    idb.db.quotaExceeded = true;
    await expect(store.write('a', 'two')).rejects.toThrow();
    await expect(store.replace('b', 'three')).rejects.toThrow();
    expect(idb.slot.get(saveKey('a'))).toBe('one');
    expect(idb.slot.get(OWNER_KEY)).toBe('a');
    idb.db.quotaExceeded = false;
    // One that cannot even be handed over (functions cannot be stored).
    await expect(store.replace('b', () => 0)).rejects.toThrow();
    expect(idb.slot.get(saveKey('a'))).toBe('one');
    expect(await store.write('a', 'four')).toBe(true);
  });

  it('rejects where storage is missing, refused or hangs', async () => {
    // Node has no IndexedDB.
    await expect(createIdbSaveStore().claim('a')).rejects.toThrow('no IndexedDB');
    const idb = new FakeIndexedDb();
    idb.mode = 'fails';
    await expect(createIdbSaveStore(idb.factory).claim('a')).rejects.toThrow();
    vi.useFakeTimers();
    idb.mode = 'hangs';
    const opening = expect(createIdbSaveStore(idb.factory).claim('a')).rejects.toThrow('open');
    await vi.advanceTimersByTimeAsync(STORE_TIMEOUT_MS + 1);
    await opening;
    idb.mode = 'works';
    const store = createIdbSaveStore(idb.factory);
    const claim = store.claim('a');
    await vi.advanceTimersByTimeAsync(10);
    await claim;
    idb.db.hanging = true;
    const replace = expect(store.replace('b', 'x')).rejects.toThrow('answer');
    await vi.advanceTimersByTimeAsync(STORE_TIMEOUT_MS + 1);
    await replace;
    // What was given up does not happen later after all.
    idb.db.hanging = false;
    void idb.db.run();
    await vi.advanceTimersByTimeAsync(10);
    expect(idb.slot.get(OWNER_KEY)).toBe('a');
  });
});
