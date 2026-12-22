import { describe, expect, it } from 'vitest';
import {
  AMBIENT_KINDS,
  type AmbientKind,
  type AmbientMoment,
  momentWeight,
  ramp,
  siteWeight,
  spotWeight,
} from '../../../src/render/ambient/kinds';
import { AMBIENT_ATTRIBUTES } from '../../../src/render/ambient/materials';
import { MAX_PER_CELL, STRIDE } from '../../../src/render/ambient/population';
import { AMBIENT_VERTICES_EACH, shapeTexels } from '../../../src/render/ambient/shapes';
import { Biome } from '../../../src/world/biomes';
import { SITE } from './helpers';

const kind = (key: string): AmbientKind => {
  const k = AMBIENT_KINDS.find((one) => one.key === key);
  if (!k) throw new Error(key);
  return k;
};
const NOON: AmbientMoment = { sun: 0.8, precipitationMm: 0, snow: 0, windMps: 3, airC: 20 };
const NIGHT: AmbientMoment = { ...NOON, sun: -0.6 };
const DRY = { waterDepthM: -5, river: 0, slope: 0.05 };
const INSECTS = ['butterfly', 'dragonfly', 'firefly'];
const BIRDS = ['bird', 'gull'];

describe('ambient kinds', () => {
  it('ramps run either way', () => {
    expect(ramp([0, 2], -1)).toBe(0);
    expect(ramp([0, 2], 1)).toBe(0.5);
    expect(ramp([2, 0], 0)).toBe(1);
    expect(ramp([2, 0], 3)).toBe(0);
  });

  it('no insects in rain, snow, cold or a gale', () => {
    for (const key of INSECTS) {
      const out = key === 'firefly' ? NIGHT : NOON;
      const at = (m: Partial<AmbientMoment>): number => momentWeight(kind(key), { ...out, ...m });
      expect(at({})).toBe(1);
      expect(at({ precipitationMm: 1 })).toBe(0);
      expect(at({ precipitationMm: 30 })).toBe(0);
      expect(at({ snow: 1 })).toBe(0);
      expect(at({ airC: 2 })).toBe(0);
      expect(at({ windMps: 20 })).toBe(0);
    }
  });

  it('butterflies and dragonflies by day, fireflies by night', () => {
    expect(momentWeight(kind('butterfly'), NIGHT)).toBe(0);
    expect(momentWeight(kind('dragonfly'), NIGHT)).toBe(0);
    expect(momentWeight(kind('firefly'), NOON)).toBe(0);
    for (let sun = -1; sun <= 1; sun += 0.01) {
      const m = { ...NOON, sun };
      expect(momentWeight(kind('butterfly'), m) * momentWeight(kind('firefly'), m)).toBe(0);
    }
  });

  it('no birds at night or in a downpour', () => {
    for (const key of BIRDS) {
      expect(momentWeight(kind(key), NOON)).toBe(1);
      expect(momentWeight(kind(key), NIGHT)).toBe(0);
      expect(momentWeight(kind(key), { ...NOON, sun: 0 })).toBe(0);
      expect(momentWeight(kind(key), { ...NOON, precipitationMm: 20 })).toBe(0);
    }
  });

  it('fish only in shallow, clear water', () => {
    const fish = kind('fish');
    const depth = (waterDepthM: number): number => spotWeight(fish, { ...DRY, waterDepthM });
    expect(depth(-1)).toBe(0);
    expect(depth(0.3)).toBe(0);
    expect(depth(1.5)).toBe(1);
    expect(depth(6)).toBe(0);
    expect(spotWeight(fish, { waterDepthM: 1.5, river: 1, slope: 0 })).toBe(0);
    const sea = { ...SITE, biome: Biome.Ocean, openWater: 1, seaside: 1 };
    expect(siteWeight(fish, sea)).toBe(1);
    expect(siteWeight(fish, { ...sea, marsh: 1 })).toBe(0);
    expect(siteWeight(fish, { ...sea, exposure: 1 })).toBe(0);
    expect(siteWeight(fish, { ...sea, temperatureC: -5 })).toBe(0);
    expect(siteWeight(fish, SITE)).toBe(0);
  });

  it('each keeps to its places', () => {
    expect(siteWeight(kind('butterfly'), SITE)).toBe(1);
    expect(siteWeight(kind('butterfly'), { ...SITE, biome: Biome.Desert })).toBe(0);
    expect(siteWeight(kind('butterfly'), { ...SITE, grass: 0 })).toBe(0);
    expect(spotWeight(kind('butterfly'), { ...DRY, waterDepthM: 1 })).toBe(0);
    expect(siteWeight(kind('dragonfly'), SITE)).toBe(0);
    expect(siteWeight(kind('dragonfly'), { ...SITE, freshWater: 1 })).toBe(1);
    const forest = { ...SITE, biome: Biome.Forest, tree: 0.6 };
    expect(siteWeight(kind('leaf'), forest)).toBe(0);
    expect(siteWeight(kind('leaf'), { ...forest, autumn: 1 })).toBe(1);
    expect(siteWeight(kind('leaf'), { ...forest, autumn: 1, tree: 0 })).toBe(0);
    expect(siteWeight(kind('gull'), SITE)).toBe(0);
    expect(siteWeight(kind('bird'), { ...SITE, seaside: 1 })).toBe(0);
  });

  it('lets nothing live on unknown values', () => {
    expect(siteWeight(kind('butterfly'), { ...SITE, temperatureC: NaN })).toBe(0);
    expect(momentWeight(kind('bird'), { ...NOON, sun: NaN })).toBe(0);
  });

  it('has a registry the shader and the buffers can hold', () => {
    expect(new Set(AMBIENT_KINDS.map((k) => k.key)).size).toBe(AMBIENT_KINDS.length);
    let ground = 0;
    for (const k of AMBIENT_KINDS) {
      // Whole numbers, or the wrapping clock would make things jump.
      expect(Number.isInteger(k.cycles) && k.cycles > 0).toBe(true);
      const most = Math.ceil(k.perCell) * k.members[1];
      if (k.motion === 'fly') expect(most).toBeLessThanOrEqual(MAX_PER_CELL);
      else ground += most;
      const texels = shapeTexels(k.shape);
      expect(texels.length).toBe(8 * AMBIENT_VERTICES_EACH);
      expect(texels.every(Number.isFinite)).toBe(true);
    }
    expect(ground).toBeLessThanOrEqual(MAX_PER_CELL);
    expect(AMBIENT_ATTRIBUTES.reduce((s, a) => s + a.itemSize, 0)).toBe(STRIDE);
  });
});
