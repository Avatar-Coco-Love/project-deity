/**
 * A small IndexedDB in memory for the save store's tests: databases shared by connections (tabs),
 * out-of-line keys, transactions that run one after the other in creation order, apply all or
 * nothing, and finish by themselves once no request is left. Values are cloned like in a browser.
 */

type Records = Map<number, unknown>;

const sorted = (r: Records): [number, unknown][] => [...r].sort(([a], [b]) => a - b);

interface FakeRequest {
  result: unknown;
  error: DOMException | null;
  onsuccess: (() => void) | null;
}

export class FakeTransaction {
  oncomplete: (() => void) | null = null;
  onabort: (() => void) | null = null;
  error: DOMException | null = null;
  #db: FakeDatabase;
  #name: string;
  #todo: { req: FakeRequest; run: (records: Records) => unknown }[] = [];
  #state: 'active' | 'committing' | 'done' = 'active';

  constructor(db: FakeDatabase, name: string, mode: IDBTransactionMode) {
    this.#readonly = mode === 'readonly';
    this.#db = db;
    this.#name = name;
  }

  readonly #readonly: boolean;

  objectStore() {
    const ask = (run: (records: Records) => unknown, write = true): FakeRequest => {
      if (this.#state !== 'active') throw new DOMException('', 'TransactionInactiveError');
      if (write && this.#readonly) throw new DOMException('', 'ReadOnlyError');
      const req: FakeRequest = { result: undefined, error: null, onsuccess: null };
      this.#todo.push({ req, run });
      return req;
    };
    return {
      getAll: () => ask((r) => structuredClone(sorted(r).map(([, v]) => v)), false),
      getAllKeys: () => ask((r) => sorted(r).map(([k]) => k), false),
      put: (value: unknown, key: number) => {
        const copy = structuredClone(value);
        return ask((r) => {
          if (this.#db.quotaExceeded) throw new DOMException('', 'QuotaExceededError');
          r.set(key, copy);
        });
      },
      clear: () => ask((r) => r.clear()),
    };
  }

  commit(): void {
    if (this.#state !== 'active') throw new DOMException('', 'InvalidStateError');
    this.#state = 'committing';
  }

  abort(): void {
    if (this.#state !== 'active') throw new DOMException('', 'InvalidStateError');
    this.#state = 'done';
    setTimeout(() => this.onabort?.());
  }

  /** Runs to the end. The database calls it when the transactions before it are through. */
  async execute(): Promise<void> {
    const records = new Map(this.#db.stores.get(this.#name));
    await new Promise((resolve) => setTimeout(resolve));
    for (let next = this.#todo.shift(); next; next = this.#todo.shift()) {
      if (this.#state === 'done') return;
      try {
        next.req.result = next.run(records);
        // An exception in a handler ends the transaction too.
        next.req.onsuccess?.();
      } catch (err) {
        this.error = err as DOMException;
        this.#state = 'done';
        this.onabort?.();
        return;
      }
      await Promise.resolve();
    }
    if (this.#state === 'done') return;
    this.#state = 'committing';
    await this.#db.commitGate;
    this.#state = 'done';
    // A database deleted meanwhile takes everything with it.
    if (this.#db.stores.has(this.#name)) this.#db.stores.set(this.#name, records);
    this.oncomplete?.();
  }
}

export class FakeDatabase {
  readonly stores = new Map<string, Records>();
  quotaExceeded = false;
  /** While set, transactions wait. */
  hanging = false;
  /** A commit under way waits for this. */
  commitGate: Promise<void> | null = null;
  /** Transactions that ran or wait. */
  transactions = 0;
  #queue: FakeTransaction[] = [];
  #running = false;

  begin(name: string, mode: IDBTransactionMode): FakeTransaction {
    const tx = new FakeTransaction(this, name, mode);
    this.transactions++;
    this.#queue.push(tx);
    void this.run();
    return tx;
  }

  async run(): Promise<void> {
    if (this.#running || this.hanging) return;
    this.#running = true;
    for (let tx = this.#queue.shift(); tx; tx = this.#queue.shift()) await tx.execute();
    this.#running = false;
  }
}

/** The `indexedDB` of one browser. */
export class FakeIndexedDb {
  readonly db = new FakeDatabase();
  mode: 'works' | 'fails' | 'hangs' = 'works';
  opened = 0;
  /** Opening takes this long (ms). */
  openMs = 0;

  /** As the `IDBFactory` the store expects. */
  get factory(): IDBFactory {
    return { open: () => this.#open() } as unknown as IDBFactory;
  }

  /** The records of the only object store. */
  get slot(): Records {
    return [...this.db.stores.values()][0] ?? new Map<number, unknown>();
  }

  readonly #connections = new Set<{ onversionchange: (() => void) | null }>();

  /** `deleteDatabase`: the open connections hear of it, close, and everything is gone. */
  deleteDatabase(): void {
    for (const conn of this.#connections) conn.onversionchange?.();
    this.#connections.clear();
    this.db.stores.clear();
  }

  #open() {
    const { db } = this;
    let closed = false;
    const conn = {
      createObjectStore: (name: string) => db.stores.set(name, new Map()),
      transaction: (name: string, mode: IDBTransactionMode) => {
        if (closed) throw new DOMException('', 'InvalidStateError');
        return db.begin(name, mode);
      },
      close: () => {
        closed = true;
      },
      onclose: null,
      onversionchange: null as (() => void) | null,
    };
    const req = {
      result: conn,
      error: null as DOMException | null,
      onsuccess: null as (() => void) | null,
      onerror: null as (() => void) | null,
      onupgradeneeded: null as (() => void) | null,
    };
    this.opened++;
    setTimeout(() => {
      if (this.mode === 'hangs') return;
      if (this.mode === 'fails') {
        req.error = new DOMException('', 'InvalidStateError');
        req.onerror?.();
        return;
      }
      if (db.stores.size === 0) req.onupgradeneeded?.();
      this.#connections.add(conn);
      req.onsuccess?.();
    }, this.openMs);
    return req;
  }
}
