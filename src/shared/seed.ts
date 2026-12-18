/**
 * World seed handling. The seed fully determines the generated base planet (docs/ARCHITECTURE.md).
 * A seed is an integer or a string; strings are hashed by `createRng` (see `rng.ts`).
 */

/** Seed used when none is given (e.g. no `?seed=` URL parameter). */
export const DEFAULT_WORLD_SEED = 'deity';

/** Longest accepted seed string; longer values are truncated. */
export const MAX_SEED_LENGTH = 64;

/**
 * Parses a world seed from a URL query string (`location.search`), e.g. `?seed=42` or
 * `?seed=atlantis`. Decimal integers become numbers (so `?seed=42` matches `createTerrain(42)`);
 * anything else is used as a string. Missing or blank values give {@link DEFAULT_WORLD_SEED}.
 */
export function parseWorldSeed(search: string): number | string {
  const raw = new URLSearchParams(search).get('seed')?.trim().slice(0, MAX_SEED_LENGTH) ?? '';
  if (raw === '') return DEFAULT_WORLD_SEED;
  if (/^\d{1,9}$/.test(raw)) return Number(raw);
  return raw;
}
