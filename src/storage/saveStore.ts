/**
 * Where the saved world is kept (M4-05): one slot in IndexedDB. Knows nothing of what is in it; the
 * rules of when to read and write are in `saveSlot.ts`. See docs/ARCHITECTURE.md, "Save system".
 */

/**
 * The slot. Every tab has a token of its own and writes only under that name; the slot belongs to
 * the tab that claimed it last, and what others write is never read.
 */
export interface SaveStore {
  /** Makes `token` the owner and returns the save (as it is, unchecked), undefined if none. */
  claim(token: string): Promise<unknown>;
  /**
   * Writes `save` for `token`; false if the slot belongs to another by now. Writes land in the
   * order of the calls. Once the store is open the write is handed over before this returns, so it
   * survives the page.
   */
  write(token: string, save: unknown): Promise<boolean>;
  /** Makes `token` the owner of a slot holding `save` instead of whatever is in it, or changes nothing. */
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

  /**
   * Runs `work` in a transaction of its own; resolves with what its result function says once
   * everything is stored. `last`: `work` issues all its requests at once.
   */
  const run = async <T>(work: (slot: IDBObjectStore) => () => T, last = false): Promise<T> => {
    const conn =
      db ??
      (await (opening ??= open().finally(() => {
        opening = null;
      })));
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = conn.transaction(SLOT, 'readwrite');
        const giveUp = (err: unknown): void => {
          reject(err instanceof Error ? err : new Error(String(err)));
          try {
            tx.abort();
          } catch {
            // Already committing.
          }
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

  return {
    claim: (token) =>
      run((slot) => {
        let save: unknown;
        const owner = slot.get(OWNER_KEY);
        owner.onsuccess = () => {
          const found = slot.get(saveKey(String(owner.result)));
          found.onsuccess = () => {
            save = found.result;
            // Also away with what other tabs wrote after they lost the slot.
            slot.clear();
            if (save !== undefined) slot.put(save, saveKey(token));
            slot.put(token, OWNER_KEY);
          };
        };
        return () => save;
      }),
    write: (token, save) =>
      run((slot) => {
        slot.put(save, saveKey(token));
        const owner = slot.get(OWNER_KEY);
        return () => owner.result === token;
      }, true),
    replace: (token, save) =>
      run((slot) => {
        slot.clear();
        slot.put(save, saveKey(token));
        slot.put(token, OWNER_KEY);
        return () => undefined;
      }),
  };
}
