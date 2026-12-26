import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { inject } from 'vitest';
import { type PlanetData, generatePlanet } from '../../src/world/planet';

/**
 * `generatePlanet(seed, { gridN })` for tests that need a planet but do not test the generation.
 * The first caller in a run generates it, later ones (in any file) read its bytes from the run's
 * folder (`globalSetup.ts`). Every call returns its own copy, so a test may change what it gets.
 *
 * Tests of the generator itself (determinism, hashes, time, progress) must call `generatePlanet`.
 */
export function sharedPlanet(seed: number | string, gridN: number): PlanetData {
  const name = `${typeof seed}-${encodeURIComponent(seed)}-${gridN}`;
  const file = join(inject('planetDir'), name);
  if (existsSync(file)) return ownArrays(deserialize(readFileSync(file)) as PlanetData);
  const data = generatePlanet(seed, { gridN });
  // Renamed when complete, so another worker never reads half a planet.
  const part = `${file}.${crypto.randomUUID()}`;
  writeFileSync(part, serialize(data));
  renameSync(part, file);
  return data;
}

/** `deserialize` returns arrays that share one buffer; a generated planet's do not. */
function ownArrays<T>(value: T): T {
  if (ArrayBuffer.isView(value)) return (value as unknown as Uint8Array).slice() as unknown as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, ownArrays(v)])) as T;
}
