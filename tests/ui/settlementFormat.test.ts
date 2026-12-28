import { describe, expect, it } from 'vitest';
import { RESOURCES, type Store, flowOf, newSky, storeOf } from '../../src/sim/settlements';
import {
  createNoSiteNews,
  settledNotice,
  skyText,
  storesText,
  villageRankNotice,
} from '../../src/ui/settlementFormat';

const hands = { adults: 10, children: 0 };
/** Stores for so many days of each resource. */
const stores = (...days: number[]): { stores: Store[] } => ({
  stores: RESOURCES.map((r, i) => {
    const perDay = flowOf(r, 0, hands).room / r.roomDays;
    const stock = perDay * (days[i] ?? 0);
    return storeOf(stock, flowOf(r, stock, hands));
  }),
});

describe('texts about a settlement', () => {
  it('tell how long the stores last, never more than they do', () => {
    expect(storesText(stores(10, 2, 1))).toBe('Food for 10 days, water for 2 days, wood for 1 day');
    expect(storesText(stores(4.99, 0.5, 0))).toBe(
      'Food for 4 days, water for less than a day, no wood',
    );
    const nobody = { adults: 0, children: 0 };
    const idle = RESOURCES.map((r) => storeOf(5, flowOf(r, 5, nobody)));
    expect(storesText({ stores: idle })).toBe('Food to spare, water to spare, wood to spare');
  });

  it('tell of a sky out of the ordinary (M5-36)', () => {
    const sky = newSky(0);
    expect(skyText(sky, 9e4)).toBeNull();
    expect(skyText({ ...sky, dry: 9600 }, 9700)).toBe('A dry spell');
    expect(skyText({ ...sky, dry: 9600 }, 9600 * 2)).toBe('A dry spell for 1 day');
    expect(skyText({ ...sky, dry: 9600 }, 9600 * 4.5)).toBe('A dry spell for 3 days');
    expect(skyText({ ...sky, dry: 1, rain: 2 }, 100)).toBe('Heavy rain');
    expect(skyText({ ...sky, storm: 2, rain: 2 }, 100)).toBe('A storm');
  });

  it('tell that people came', () => {
    expect(settledNotice(36, true).text).toMatch(/^36 people came to your effigy/);
    expect(settledNotice(1, true).text).toMatch(/^1 person came/);
    expect(settledNotice(36, false).text).toMatch(/^36 people found a new home/);
  });

  it('tell what a whisper sees, and once that the god has grown (M5-39)', () => {
    expect(settledNotice(36, true, true).text).toMatch(/only a whisper.*smoke of their village/);
    const rise = (): void => undefined;
    expect(villageRankNotice(rise).action).toEqual({ label: 'Rise', run: rise });
    expect(villageRankNotice(null).action).toBeUndefined();
  });

  it('tell once that there is no place, however often the search starts again', () => {
    const news = createNoSiteNews();
    const dabs = Array.from({ length: 10 }, () => ['coming', 'noSite', 'noSite'] as const).flat();
    expect([null, 'coming', ...dabs].filter((s) => news.update(s as never))).toHaveLength(1);
    // Another wait, much later.
    expect([null, 'coming', 'noSite'].map((s) => news.update(s as never))).toEqual([
      false,
      false,
      true,
    ]);
    const known = createNoSiteNews();
    known.told = true;
    expect(['coming', 'noSite'].some((s) => known.update(s as never))).toBe(false);
  });
});
