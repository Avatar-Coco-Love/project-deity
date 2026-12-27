import { describe, expect, it } from 'vitest';
import {
  ORDINARY,
  SKY,
  type Sky,
  newSky,
  readSky,
  skyAfter,
  thirstOf,
  waterShare,
} from '../../../src/sim/settlements';

const hours = (sky: Sky, count: number, hour: Partial<typeof ORDINARY>, from = 0): Sky => {
  let s = sky;
  for (let i = 1; i <= count; i++) s = skyAfter(s, { ...ORDINARY, ...hour }, from + 400 * i);
  return s;
};

describe('the sky over a settlement (M5-36)', () => {
  it('is dry after days without rain, by what is normal there; rain ends it', () => {
    const start = newSky(0);
    expect(hours(start, 24, { rain: 0 }).dry).toBeNull();
    const dry = hours(start, 40, { rain: 0 });
    expect(dry.dry).toBeGreaterThan(24 * 400);
    expect(thirstOf(dry)).toBeGreaterThan(60);
    expect(waterShare(dry)).toBeLessThan(0.4);
    // A desert has its ordinary weather all year, however little falls.
    expect(hours(start, 400, { rain: 100, fell: 0 })).toBe(start);
    // One shower does not end it, days of rain do.
    const wet = { rain: 300, fell: 60 };
    expect(hours(dry, 2, wet, 40 * 400).dry).toBe(dry.dry);
    expect(hours(dry, 24, wet, 40 * 400).dry).toBeNull();
  });

  it('is wet while much more falls than normal, if that is more than a drizzle', () => {
    const start = newSky(0);
    expect(hours(start, 1, { rain: 400, fell: SKY.rain.fell - 1 }).rain).toBeNull();
    const rain = hours(start, 1, { rain: 200, fell: 40 });
    expect(rain.rain).toBe(400);
    expect(waterShare(rain)).toBeGreaterThan(1);
    expect(hours(rain, 5, { rain: 110, fell: 20 }, 400).rain).toBe(400);
    expect(hours(rain, 1, { rain: 90, fell: 20 }, 400).rain).toBeNull();
  });

  it('is stormy from the first strong hour until it is calm', () => {
    const storm = hours(newSky(0), 1, { storm: 30 });
    expect(storm.storm).toBe(400);
    expect(hours(storm, 3, { storm: 10 }, 400).storm).toBe(400);
    expect(hours(storm, 1, { storm: 0 }, 400).storm).toBeNull();
    expect(hours(newSky(0), 5, { storm: 10 }).storm).toBeNull();
  });

  it('is read back as it was, and nothing else', () => {
    const sky = hours(newSky(100), 40, { rain: 3, storm: 50 }, 100);
    expect(readSky(structuredClone(sky), 20_000)).toEqual(sky);
    for (const bad of [
      null,
      {},
      { ...sky, wetness: NaN },
      { ...sky, wetness: -1 },
      { ...sky, wetness: 1e9 },
      { ...sky, dry: 20_001 },
      { ...sky, storm: undefined },
      { ...sky, since: 0.5 },
    ]) {
      expect(() => readSky(bad, 20_000)).toThrow(RangeError);
    }
  });
});
