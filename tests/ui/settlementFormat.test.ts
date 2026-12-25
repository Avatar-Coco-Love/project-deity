import { describe, expect, it } from 'vitest';
import { RESOURCES, type Store, flowOf, storeOf } from '../../src/sim/settlements';
import { settledNotice, storesText } from '../../src/ui/settlementFormat';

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

  it('tell that people came', () => {
    expect(settledNotice(36).text).toMatch(/^36 people came/);
    expect(settledNotice(1).text).toMatch(/^1 person came/);
  });
});
