/**
 * Small LRU map (insertion-ordered `Map`, touch = re-insert). Eviction is explicit via
 * {@link LruCache.trim} so callers can protect entries that are in use; the evicted value is
 * handed to `onEvict` (e.g. to dispose GPU buffers). Pure, no three.js.
 */
export class LruCache<K, V> {
  readonly capacity: number;
  readonly #map = new Map<K, V>();
  readonly #onEvict: (key: K, value: V) => void;

  constructor(capacity: number, onEvict: (key: K, value: V) => void = () => undefined) {
    if (!Number.isInteger(capacity) || capacity < 0) {
      throw new RangeError(`capacity must be an integer >= 0, got ${capacity}`);
    }
    this.capacity = capacity;
    this.#onEvict = onEvict;
  }

  get size(): number {
    return this.#map.size;
  }

  has(key: K): boolean {
    return this.#map.has(key);
  }

  /** Returns the value without changing its recency. */
  peek(key: K): V | undefined {
    return this.#map.get(key);
  }

  /** Returns the value and marks it most recently used. */
  get(key: K): V | undefined {
    const v = this.#map.get(key);
    if (v !== undefined) {
      this.#map.delete(key);
      this.#map.set(key, v);
    }
    return v;
  }

  /** Inserts or replaces (the replaced value is evicted) as most recently used. Does not trim. */
  set(key: K, value: V): void {
    const old = this.#map.get(key);
    if (old !== undefined) {
      this.#map.delete(key);
      if (old !== value) this.#onEvict(key, old);
    }
    this.#map.set(key, value);
  }

  /**
   * Evicts least recently used entries until `size <= capacity`, skipping entries for which
   * `keep(key, value)` is true. Returns the number evicted.
   */
  trim(keep: (key: K, value: V) => boolean = () => false): number {
    let excess = this.#map.size - this.capacity;
    let evicted = 0;
    if (excess <= 0) return 0;
    for (const [k, v] of this.#map) {
      if (excess <= 0) break;
      if (keep(k, v)) continue;
      this.#map.delete(k);
      this.#onEvict(k, v);
      excess--;
      evicted++;
    }
    return evicted;
  }

  /** Evicts everything. */
  clear(): void {
    const entries = [...this.#map];
    this.#map.clear();
    for (const [k, v] of entries) this.#onEvict(k, v);
  }

  keys(): IterableIterator<K> {
    return this.#map.keys();
  }
}
