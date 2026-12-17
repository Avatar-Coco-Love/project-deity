/**
 * Seeded, deterministic random numbers. The ONLY source of randomness for sim and world code
 * (never `Math.random()`).
 *
 * - Generator: sfc32 (Small Fast Counting, 128-bit state, 32-bit integer ops).
 * - Seeding: a 32-bit seed is expanded into the 128-bit state with splitmix32, then 12 outputs are
 *   discarded to finish mixing.
 * - Streams: give every system its own stream via `rng.fork(label)`. A fork is derived from the
 *   parent's *seed* and the label only, never from the parent's current position, so forking does
 *   not advance the parent and adding a new system never changes other systems' sequences.
 *
 * Everything here is pure TypeScript (no DOM, no three.js) and safe to use in workers.
 */

const UINT32_RANGE = 0x1_0000_0000; // 2^32

/**
 * Serializable RNG state for save games: `[seed, a, b, c, d]`, all uint32.
 * `seed` is kept so that `fork()` still works after a restore; `a..d` are the sfc32 state words.
 */
export type RngState = readonly [seed: number, a: number, b: number, c: number, d: number];

/** Murmur3 32-bit finalizer: full avalanche of a 32-bit value. Returns a uint32. */
function fmix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * 32-bit string hash (FNV-1a over UTF-16 code units, then a murmur3 finalizer for avalanche).
 * Used to turn string seeds and fork labels into numbers. Returns a uint32.
 */
export function hashString(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return fmix32(h);
}

/**
 * Stateless integer hash combining any number of ints into a uint32 (murmur3-style).
 * Use for per-cell / per-chunk deterministic values, e.g. `hash32(seed, face, x, y)`.
 * Inputs are truncated to int32 (`x | 0`), so pass integers.
 */
export function hash32(...ints: number[]): number {
  let h = 0x9747b28c ^ ints.length;
  for (const n of ints) {
    let k = Math.imul(n | 0, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, 0x1b873593);
    h ^= k;
    h = (h << 13) | (h >>> 19);
    h = (Math.imul(h, 5) + 0xe6546b64) | 0;
  }
  return fmix32(h);
}

/** Like {@link hash32} but mapped to a float in [0, 1). */
export function hashToUnit(...ints: number[]): number {
  return hash32(...ints) / UINT32_RANGE;
}

/** Converts a seed (number or string) to a uint32. Numbers must be integers; they wrap mod 2^32. */
function seedToUint32(seed: number | string): number {
  if (typeof seed === 'string') return hashString(seed);
  if (!Number.isInteger(seed)) {
    throw new RangeError(`RNG seed must be an integer or a string, got ${seed}`);
  }
  // `>>> 0` is ToUint32, which wraps any integer (including > 2^53) mod 2^32.
  return seed >>> 0;
}

/** A seeded sfc32 random stream. Create with {@link createRng} or {@link Rng.create}. */
export class Rng {
  #seed: number;
  #a: number;
  #b: number;
  #c: number;
  #d: number;

  private constructor(seed: number, a: number, b: number, c: number, d: number) {
    this.#seed = seed >>> 0;
    this.#a = a | 0;
    this.#b = b | 0;
    this.#c = c | 0;
    this.#d = d | 0;
  }

  /** Creates a stream from an integer or string seed. */
  static create(seed: number | string): Rng {
    const s = seedToUint32(seed);
    // splitmix32 expands the 32-bit seed into four well-mixed state words.
    let sm = s;
    const next = (): number => {
      sm = (sm + 0x9e3779b9) | 0;
      let z = sm;
      z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
      z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
      return (z ^ (z >>> 15)) >>> 0;
    };
    const rng = new Rng(s, next(), next(), next(), next());
    for (let i = 0; i < 12; i++) rng.nextUint32();
    return rng;
  }

  /** Restores a stream saved with {@link Rng.getState}; it continues exactly where it left off. */
  static fromState(state: RngState): Rng {
    if (
      state.length !== 5 ||
      !state.every((n) => Number.isInteger(n) && n >= 0 && n < UINT32_RANGE)
    ) {
      throw new RangeError('Invalid RngState: expected 5 uint32 values [seed, a, b, c, d]');
    }
    const [seed, a, b, c, d] = state;
    return new Rng(seed, a, b, c, d);
  }

  /** The uint32 seed this stream was created from (forks derive from it). */
  get seed(): number {
    return this.#seed;
  }

  /** Next raw output, a uint32 in [0, 2^32). */
  nextUint32(): number {
    const a = this.#a;
    const b = this.#b;
    const c = this.#c;
    const d = this.#d;
    const t = (((a + b) | 0) + d) | 0;
    this.#d = (d + 1) | 0;
    this.#a = b ^ (b >>> 9);
    this.#b = (c + (c << 3)) | 0;
    this.#c = (((c << 21) | (c >>> 11)) + t) | 0;
    return t >>> 0;
  }

  /** Float in [0, 1) with 32 bits of precision. */
  next(): number {
    return this.nextUint32() / UINT32_RANGE;
  }

  /** Float in [min, max). */
  float(min: number, max: number): number {
    if (!(min <= max)) throw new RangeError(`float(): min (${min}) must be <= max (${max})`);
    return min + (max - min) * this.next();
  }

  /**
   * Uniform integer in [min, maxInclusive]. Unbiased (rejection sampling).
   * Both bounds must be integers and the range must span at most 2^32 values.
   */
  int(min: number, maxInclusive: number): number {
    if (!Number.isInteger(min) || !Number.isInteger(maxInclusive) || min > maxInclusive) {
      throw new RangeError(`int(): invalid range [${min}, ${maxInclusive}]`);
    }
    const range = maxInclusive - min + 1;
    if (range > UINT32_RANGE) throw new RangeError('int(): range larger than 2^32');
    // Largest multiple of `range` that fits in 2^32; draws at or above it are rejected.
    const limit = UINT32_RANGE - (UINT32_RANGE % range);
    let x = this.nextUint32();
    while (x >= limit) x = this.nextUint32();
    return min + (x % range);
  }

  /** True with probability `p` (default 0.5). */
  bool(p = 0.5): boolean {
    return this.next() < p;
  }

  /** Uniformly chosen element. Throws on an empty array. */
  pick<T>(arr: readonly T[]): T {
    if (arr.length === 0) throw new RangeError('pick(): array is empty');
    return arr[this.int(0, arr.length - 1)] as T;
  }

  /** Shuffles `arr` in place (Fisher-Yates) and returns it. */
  shuffle<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      const tmp = arr[i] as T;
      arr[i] = arr[j] as T;
      arr[j] = tmp;
    }
    return arr;
  }

  /**
   * Independent child stream derived from this stream's seed and `label`.
   * Does NOT advance this stream; the same label always yields the same child stream.
   */
  fork(label: string): Rng {
    return Rng.create(hash32(this.#seed, hashString(label)));
  }

  /** Serializable snapshot for save games. See {@link RngState}. */
  getState(): RngState {
    return [this.#seed, this.#a >>> 0, this.#b >>> 0, this.#c >>> 0, this.#d >>> 0];
  }
}

/** Creates a seeded stream. Shorthand for {@link Rng.create}. */
export function createRng(seed: number | string): Rng {
  return Rng.create(seed);
}
