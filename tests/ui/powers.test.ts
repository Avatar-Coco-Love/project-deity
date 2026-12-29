import { describe, expect, it } from 'vitest';
import { FAITH_UNITS } from '../../src/sim/faith';
import { DISC_PX, fanPlaces } from '../../src/ui/fanLayout';
import { BOTTOM_ROW_PX } from '../../src/ui/hud';
import { POWERS, type Power, powerOffers, powersIn } from '../../src/ui/powers';

const faith = (amount: number) => ({
  units: amount * FAITH_UNITS,
  perHour: 15,
  effigyCost: 100,
});
const names = (amount: number, effigies: number, powers: readonly Power[] = POWERS) =>
  powerOffers(faith(amount), effigies, 1, powers).map((o) => o.power.name);

describe('the table of powers', () => {
  it('shows a power as soon as it has a price', () => {
    expect(names(1000, 3)).toEqual(['Raise', 'Lower', 'Effigy', 'Rain', 'Lightning']);
    const planned = POWERS.map((p) => (p.id === 'rain' ? { ...p, cost: null } : p));
    expect(names(1000, 3, planned)).toEqual(['Raise', 'Lower', 'Effigy', 'Lightning']);
  });

  it('offers only the effigy until one stands', () => {
    expect(names(100, 0)).toEqual(['Effigy']);
  });

  it('tells the price, and why and how long not', () => {
    const [raise, , effigy] = powerOffers(faith(40), 1, 1);
    expect(raise).toMatchObject({ cost: 5, isAffordable: true, refusal: '' });
    expect(effigy).toMatchObject({
      cost: 100,
      isAffordable: false,
      refusal: 'Not enough faith. An effigy costs 100. Enough in 3 min.',
    });
    expect(powerOffers(faith(4), 1, 0)[0]?.refusal).toBe(
      'Not enough faith. Shaping land costs 5. Time stands still.',
    );
  });

  it('lights the ones that would help, whether there is faith for them or not (M5-45)', () => {
    const lit = (amount: number) =>
      powerOffers(faith(amount), 1, 1, POWERS, ['raiseLand', 'lowerLand'])
        .filter((o) => o.isCalled)
        .map((o) => o.power.name);
    expect(lit(1000)).toEqual(['Raise', 'Lower']);
    expect(lit(0)).toEqual(['Raise', 'Lower']);
    expect(powerOffers(faith(1000), 1, 1).some((o) => o.isCalled)).toBe(false);
  });

  it('names fit on a button, ids are unique', () => {
    expect(new Set(POWERS.map((p) => p.id)).size).toBe(POWERS.length);
    for (const p of POWERS) expect(p.name.length).toBeLessThanOrEqual(9);
  });
});

describe('the fan', () => {
  it.each([1, 2, 3, 4, 5])('%d powers: apart, off the hand, on the smallest screens', (count) => {
    const places = fanPlaces(count);
    expect(places).toHaveLength(count);
    for (const [i, a] of places.entries()) {
      expect(Math.hypot(a.x, a.y)).toBeGreaterThan((DISC_PX + BOTTOM_ROW_PX) / 2 + 8);
      // The arc stands DISC_PX / 2 + 10 px from the edges of a screen 360 px wide or high.
      for (const way of [-a.x, -a.y]) {
        expect(way).toBeGreaterThanOrEqual(0);
        expect(way + DISC_PX + 10).toBeLessThan(360);
      }
      for (const b of places.slice(i + 1)) {
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(DISC_PX + 4);
      }
    }
    // The clock ends 115 px from the left and 64 px over the bottom; the hand stands 40 px from both.
    for (const { x, y } of places) {
      const isBeside = 360 - 40 + x - DISC_PX / 2 > 115;
      expect(isBeside || -y - DISC_PX / 2 > 24).toBe(true);
    }
  });
});

describe('powers of a world (M5-39)', () => {
  it('leave out further effigies until the god may raise them', () => {
    expect(powersIn({ canRaiseEffigies: true })).toEqual(POWERS);
    const without = powersIn({ canRaiseEffigies: false }).map((p) => p.id);
    expect(without).toEqual(POWERS.map((p) => p.id).filter((id) => id !== 'placeEffigy'));
  });
});
