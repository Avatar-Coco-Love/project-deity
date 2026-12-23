/**
 * Where the saved world is kept (M4-05): one slot in IndexedDB. Knows nothing of what is in it; the
 * rules of when to read and write are in `saveSlot.ts`. See docs/ARCHITECTURE.md, "Save system".
 */

/**
 * The slot. Every tab has a token of its own and writes only under that name; the slot belongs to
 * the tab that claimed it last, and what others write is never read.
 */
export interface SaveStore {
  /**
   * Returns the save (as it is, unchecked; undefined if none) and makes `token` the owner. Where
   * nothing can be written, e.g. on full storage, the save is only read: `owner` is then still the
   * one before (undefined if none).
   */
  claim(token: string): Promise<{ readonly save: unknown; readonly owner: string | undefined }>;
  /**
   * Writes `save` under `token` and returns the owner of the slot, for whom alone it counts. Writes
   * land in the order of the calls. Once the store is open the write is handed over before this
   * returns, so it survives the page.
   */
  write(token: string, save: unknown): Promise<string | undefined>;
  /**
   * Makes `token`, which has written, the owner if the slot has none (its database was deleted) or
   * still the one `from`. False: another tab has it.
   */
  take(token: string, from: string | undefined): Promise<boolean>;
  /**
   * Makes `token` the owner of a slot holding `save` instead of whatever is in it, or rejects and
   * changes nothing.
   */
  replace(token: string, save: unknown): Promise<void>;
}

export const SAVE_DB = 'deity-save';
const DB_VERSION = 1;
const SLOT = 'slot';
/** Key of the owner's token; its save is at {@link saveKey}. */
export const OWNER_KEY = 'owner';
export const saveKey = (token: string): string => `world:${token}`;

/** Storage that has not answered after this long (ms) is taken for broken. */
export const STORE_TIMEOUT_MS = 5000;

/** The slot in IndexedDB. `factory`: for tests. Every method rejects where storage does not work. */
export function createIdbSaveStore(factory?: IDBFactory): SaveStore {
  let db: IDBDatabase | null = null;
  let opening: Promise<IDBDatabase> | null = null;

  const open = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      // Reading `indexedDB` itself can throw where storage is forbidden.
      const idb = (factory ?? globalThis.indexedDB) as IDBFactory | undefined;
      if (!idb) throw new Error('no IndexedDB');
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        reject(new Error('IndexedDB does not open'));
      }, STORE_TIMEOUT_MS);
      const req = idb.open(SAVE_DB, DB_VERSION);
      req.onupgradeneeded = () => req.result.createObjectStore(SLOT);
      req.onerror = () => {
        clearTimeout(timer);
        reject(req.error ?? new Error('IndexedDB open failed'));
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        const opened = req.result;
        if (late) {
          opened.close();
          return;
        }
        const drop = (): void => {
          if (db === opened) db = null;
        };
        opened.onclose = drop;
        // A later version of the game wants to change the database: do not stand in its way.
        opened.onversionchange = () => {
          drop();
          opened.close();
        };
        db = opened;
        resolve(opened);
      };
    });

  /** One opening at a time, whoever asks. */
  const connect = (): Promise<IDBDatabase> =>
    (opening ??= open().finally(() => {
      opening = null;
    }));

  /**
   * Runs `work` in a transaction of its own; resolves with what its result function says once
   * everything is stored. `last`: `work` issues all its requests at once. A rejection means that
   * nothing was changed, except for a `last` one that hangs.
   */
  const run = async <T>(
    work: (slot: IDBObjectStore) => () => T,
    { mode = 'readwrite', last = false }: { mode?: IDBTransactionMode; last?: boolean } = {},
  ): Promise<T> => {
    const conn = db ?? (await connect());
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = conn.transaction(SLOT, mode);
        const giveUp = (err: unknown): void => {
          try {
            tx.abort();
          } catch {
            // Already committing: it may still land, so only its end tells. A regular save need not
            // wait for that, as a later one holds more.
            if (!last) return;
          }
          reject(err instanceof Error ? err : new Error(String(err)));
        };
        const timer = setTimeout(
          () => giveUp(new Error('IndexedDB does not answer')),
          STORE_TIMEOUT_MS,
        );
        let result: () => T;
        try {
          result = work(tx.objectStore(SLOT));
        } catch (err) {
          // Without this the requests made before the fault would still be carried out.
          clearTimeout(timer);
          giveUp(err);
          return;
        }
        tx.oncomplete = () => {
          clearTimeout(timer);
          resolve(result());
        };
        tx.onabort = () => {
          clearTimeout(timer);
          reject(tx.error ?? new Error('IndexedDB transaction aborted'));
        };
        // Not waiting for the answers lets it finish even if the page is closed now.
        if (last) tx.commit();
      });
    } catch (err) {
      // The connection may be dead (iOS cuts it in the background): the next call opens another.
      if (db === conn) db = null;
      conn.close();
      throw err;
    }
  };

  /** Reads the slot, then lets `then` go on in the same transaction. */
  const read = (slot: IDBObjectStore, then?: (save: unknown) => void) => {
    const found = { save: undefined as unknown, owner: undefined as string | undefined };
    const owner = slot.get(OWNER_KEY);
    owner.onsuccess = () => {
      found.owner = owner.result as string | undefined;
      const save = slot.get(saveKey(String(found.owner)));
      save.onsuccess = () => {
        found.save = save.result;
        then?.(found.save);
      };
    };
    return found;
  };

  return {
    async claim(token) {
      // What does not open cannot be read either.
      if (!db) await connect();
      try {
        return await run((slot) => {
          const found = read(slot, (save) => {
            // Also away with what other tabs wrote after they lost the slot.
            slot.clear();
            if (save !== undefined) slot.put(save, saveKey(token));
            slot.put(token, OWNER_KEY);
          });
          return () => ({ save: found.save, owner: token });
        });
      } catch (err) {
        console.warn('[save] the slot can only be read', err);
        return await run(
          (slot) => {
            const found = read(slot);
            return () => found;
          },
          { mode: 'readonly' },
        );
      }
    },
    write: (token, save) =>
      run(
        (slot) => {
          slot.put(save, saveKey(token));
          const owner = slot.get(OWNER_KEY);
          return () => owner.result as string | undefined;
        },
        { last: true },
      ),
    take: (token, from) =>
      run((slot) => {
        let mine = false;
        const owner = slot.get(OWNER_KEY);
        owner.onsuccess = () => {
          const now = owner.result as string | undefined;
          if (now !== undefined && now !== token && now !== from) return;
          const written = slot.get(saveKey(token));
          written.onsuccess = () => {
            // Deleted again since it was written: an owner without a save would hide the loss.
            if (written.result === undefined) {
              slot.transaction.abort();
              return;
            }
            mine = true;
            slot.put(token, OWNER_KEY);
            if (now !== undefined && now !== token) slot.delete(saveKey(now));
          };
        };
        return () => mine;
      }),
    replace: (token, save) =>
      run((slot) => {
        slot.clear();
        slot.put(save, saveKey(token));
        slot.put(token, OWNER_KEY);
        return () => undefined;
      }),
  };
}
