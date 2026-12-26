import { describe, expect, it } from 'vitest';
import {
  type PlanetData,
  PLANET_FIELD_NAMES,
  generatePlanet,
  planetTransferables,
} from '../../src/world/planet';
import { sharedPlanet } from './sharedPlanet';

const arrays = (p: PlanetData): unknown[] => [
  ...PLANET_FIELD_NAMES.map((name) => p.fields[name]),
  ...Object.values(p.grid),
];

describe('sharedPlanet', () => {
  it.each(['deity', 7, '7'])('is the generated planet, whoever asks first (seed %j)', (seed) => {
    const fresh = generatePlanet(seed, { gridN: 8 });
    sharedPlanet(seed, 8);
    const read = sharedPlanet(seed, 8);
    expect(Object.keys(read).sort()).toEqual(Object.keys(fresh).sort());
    expect(read).toEqual(fresh);
    // Equal bytes and array types, NaN and -0 included.
    expect(arrays(read)).toStrictEqual(arrays(fresh));
  });

  it('gives every caller its own copy, with a buffer per array as from the generator', () => {
    const a = sharedPlanet('deity', 8);
    const before = a.fields.elevation[0];
    a.fields.elevation.fill(9);
    const b = sharedPlanet('deity', 8);
    expect(b.fields.elevation[0]).toBe(before);
    const buffers = planetTransferables(b);
    expect(new Set(buffers).size).toBe(buffers.length);
    structuredClone(b, { transfer: buffers });
    expect(sharedPlanet('deity', 8).fields.elevation[0]).toBe(before);
  });
});
