/**
 * Where the saved world is kept (M4-05): one slot in IndexedDB. Knows nothing of what is in it; the
 * rules of when to read and write are in `saveSlot.ts`. See docs/ARCHITECTURE.md, "Save system".
 */

/**
 * The slot as one tab sees it. Every tab that opens it draws a turn, higher than any before, and
 * writes only its own record, whose key is that turn. The highest turn counts: a tab opened later
 * always outranks this one, in whatever order the two write.
 */
export interface SaveStore {
  /**
   * Reads the save (as it is, unchecked; undefined if none) and takes it over for this tab. Where
   * nothing can be written, e.g. on full storage, it is only read (`mine` false), and the first
   * {@link write} takes the slot over, if nothing was written to it in between. Once `signal` is
   * aborted it rejects and leaves the slot to the tab that has it, unless it is just being stored.
   */
  claim(signal?: AbortSignal): Promise<{ readonly save: unknown; readonly mine: boolean }>;
  /**
   * Writes `save`; false if the slot belongs to another tab by now. Writes land in the order of the
   * calls. Once the slot is claimed and open the write is handed over before this returns, so it
   * survives the page.
   */
  write(save: unknown): Promise<boolean>;
  /**
   * Puts `save` in the slot instead of whatever is in it, over all tabs that are open now, this one
   * included. Or rejects and changes nothing.
   */
  replace(save: unknown): Promise<void>;
}

/** What is stored under a turn. */
export interface SaveRecord {
  /** Counts the writes of the turn: another number, another state. */
  readonly rev: number;
  /** Undefined while a world just begun was not saved yet. */
  readonly save: unknown;
}

const SAVE_DB = 'deity-save';
const DB_VERSION = 1;
const SLOT = 'slot';

/** The record that counts (turn 0: none), and the highest turn drawn. */
interface Found extends SaveRecord {
  readonly top: number;
  readonly turn: number;
}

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
    {
      mode = 'readwrite',
      last = false,
      signal,
    }: { mode?: IDBTransactionMode; last?: boolean; signal?: AbortSignal | undefined } = {},
  ): Promise<T> => {
    const conn = db ?? (await connect());
    if (signal?.aborted) throw new Error('given up');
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
        signal?.addEventListener('abort', () => giveUp(new Error('given up')), { once: true });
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

  /** The turn of this tab, null before it has one. */
  let turn: number | null = null;
  /** The record found where the slot could only be read. */
  let seen: Found | null = null;
  let entering: Promise<boolean> | null = null;
  let rev = 0;

  /** Finds the record that counts, then lets `then` go on in the same transaction. */
  const read = (slot: IDBObjectStore, then?: (found: Found) => void): (() => Found) => {
    let found: Found = { top: 0, turn: 0, rev: 0, save: undefined };
    const keys = slot.getAllKeys();
    const values = slot.getAll();
    values.onsuccess = () => {
      const turns = keys.result as number[];
      const top = Math.max(0, ...turns);
      // The world saved last, though a tab opened later may have left before it saved one.
      const records = values.result as (SaveRecord | undefined)[];
      let best = -1;
      turns.forEach((t, i) => {
        if (records[i]?.save !== undefined && t > (turns[best] ?? 0)) best = i;
      });
      const { rev = 0, save } = records[best] ?? {};
      found = { top, turn: turns[best] ?? 0, rev, save };
      then?.(found);
    };
    return () => found;
  };

  /** Leaves `save` as the only record, under a new turn, which it returns. */
  const settle = (slot: IDBObjectStore, top: number, save: unknown): number => {
    // The time, so that even after the slot was deleted a later tab gets a higher turn.
    const next = Math.max(top + 1, Date.now());
    slot.clear();
    slot.put({ rev, save } satisfies SaveRecord, next);
    return next;
  };

  /** The first write of a tab that could only read: false if the slot is not as it was then. */
  const enter = async (save: unknown): Promise<boolean> => {
    rev++;
    turn = await run((slot) => {
      let mine: number | null = null;
      read(slot, (now) => {
        // An empty slot has nothing to lose: it was deleted, or never held a world.
        const same = now.turn === seen?.turn && now.rev === seen.rev && now.top === seen.top;
        if (same || now.top === 0) mine = settle(slot, now.top, save);
      });
      return () => mine;
    });
    return turn !== null;
  };

  return {
    async claim(signal) {
      // What does not open cannot be read either.
      if (!db) await connect();
      try {
        const [save, mine] = await run(
          (slot) => {
            let next = 0;
            const found = read(slot, ({ top, save }) => {
              next = settle(slot, top, save);
            });
            return () => [found().save, next] as const;
          },
          { signal },
        );
        turn = mine;
        return { save, mine: true };
      } catch (err) {
        if (signal?.aborted) throw err;
        console.warn('[save] the slot can only be read', err);
        seen = await run((slot) => read(slot), { mode: 'readonly' });
        return { save: seen.save, mine: false };
      }
    },
    write(save) {
      if (turn === null) {
        if (!entering) {
          entering = enter(save).finally(() => {
            entering = null;
          });
          return entering;
        }
        return entering.then((mine) => mine && this.write(save));
      }
      const mine = turn;
      return run(
        (slot) => {
          slot.put({ rev: ++rev, save } satisfies SaveRecord, mine);
          const turns = slot.getAllKeys();
          return () => (turns.result as number[]).every((t) => t <= mine);
        },
        { last: true },
      );
    },
    replace: (save) =>
      run((slot) => {
        read(slot, ({ top }) => settle(slot, top, save));
        return () => undefined;
      }),
  };
}
