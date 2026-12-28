import { describe, expect, it } from 'vitest';
import { FAITH_UNITS } from '../../src/sim/faith';
import { REFUSAL_MS } from '../../src/ui/effigyFlow';
import { type PowerId, powerOffers } from '../../src/ui/powers';
import { RingFlow, SLIDE_REST_MS } from '../../src/ui/ringFlow';

const AREA = { left: 8, right: 404, top: 58, bottom: 852 };
const AT = { x: 206, y: 430 };

function setup(amount = 1000) {
  const s = {
    amount,
    effigies: 1,
    bars: {} as Partial<Record<PowerId, string>>,
    chosen: [] as [PowerId, string][],
  };
  const ring = new RingFlow<string>({
    offers: () =>
      powerOffers({ units: s.amount * FAITH_UNITS, perHour: 15, effigyCost: 100 }, s.effigies, 1),
    barredAt: (id) => s.bars[id] ?? null,
    nothingAt: (place) => `Nothing at ${place}.`,
    onChoose: (id, place) => s.chosen.push([id, place]),
  });
  const open = (place = 'here') => ring.open(place, AT, [AREA], 0);
  /** Where a power is on the page. */
  const spot = (id: PowerId) => {
    const item = ring.items?.find(({ offer }) => offer.power.id === id);
    if (!item) throw new Error(`No ${id} in the ring`);
    return { x: AT.x + item.at.x, y: AT.y + item.at.y };
  };
  const over = () => ring.items?.find((i) => i.isOver)?.offer.power.id ?? null;
  return { s, ring, open, spot, over };
}

describe('RingFlow (M5-55)', () => {
  it('opens on a hold with the powers and marks the place; a tap chooses for that place', () => {
    const { s, ring, open } = setup();
    expect([ring.items, ring.mark, ring.at]).toEqual([null, null, null]);
    expect(open('hill')).toBe(true);
    expect(ring.items?.map(({ offer }) => offer.power.id)).toEqual([
      'raiseLand',
      'lowerLand',
      'placeEffigy',
      'rain',
      'lightning',
    ]);
    expect(ring.mark).toEqual({ place: 'hill', refused: false });
    expect(ring.at).toEqual(AT);
    ring.choose('placeEffigy', 0);
    expect(s.chosen).toEqual([['placeEffigy', 'hill']]);
    expect([ring.isOpen, ring.mark, ring.view.kind]).toEqual([false, null, 'none']);
    // Once only: a second tap finds nothing.
    ring.choose('placeEffigy', 0);
    expect(s.chosen).toHaveLength(1);
  });

  it('lifting without a choice leaves it open, also after trembling', () => {
    const { s, ring, open } = setup();
    open();
    for (let i = 0; i < 20; i++) ring.slide(AT.x + (i % 2 ? 9 : -9), AT.y - (i % 3) * 6, i * 50);
    ring.lift(1000, 1000);
    expect(ring.isOpen).toBe(true);
    ring.close();
    expect([ring.isOpen, s.chosen]).toEqual([false, []]);
  });

  it('a finger that slides to a power and rests there chooses it by lifting', () => {
    const { s, ring, open, spot, over } = setup();
    open();
    const at = spot('lowerLand');
    ring.slide((AT.x + at.x) / 2, (AT.y + at.y) / 2, 0);
    expect(over()).toBeNull();
    ring.slide(at.x + 20, at.y - 10, 50);
    expect(over()).toBe('lowerLand');
    // It may tremble there, also over the edge.
    ring.slide(at.x + 45, at.y, 100);
    expect(over()).toBe('lowerLand');
    ring.lift(50 + SLIDE_REST_MS, 0);
    expect(s.chosen).toEqual([['lowerLand', 'here']]);
  });

  it('one that only passes, leaves again, or rolls onto it with the lift does not', () => {
    const { s, ring, open, spot, over } = setup();
    open();
    const at = spot('raiseLand');
    ring.slide(at.x, at.y, 100);
    ring.lift(100, 100);
    expect([ring.isOpen, over()]).toEqual([true, null]);
    ring.slide(at.x, at.y, 200);
    ring.lift(199 + SLIDE_REST_MS, 0);
    ring.slide(at.x, at.y, 1000);
    ring.slide(AT.x, AT.y, 3000);
    expect(over()).toBeNull();
    ring.lift(4000, 4000);
    expect([ring.isOpen, s.chosen]).toEqual([true, []]);
  });

  it('from one power to the next the rest begins anew', () => {
    const { s, ring, open, spot, over } = setup();
    open();
    const [a, b] = [spot('raiseLand'), spot('placeEffigy')];
    ring.slide(a.x, a.y, 0);
    ring.slide(b.x, b.y, 1000);
    expect(over()).toBe('placeEffigy');
    ring.lift(1010, 0);
    expect(s.chosen).toEqual([]);
  });

  it('too dear: says what is missing, for a while, and nothing is cast', () => {
    const { s, ring, open } = setup(50);
    open();
    expect(ring.items?.map(({ offer }) => offer.isAffordable)).toEqual([
      ...[true, true, false],
      ...[true, true],
    ]);
    // What came in meanwhile counts.
    s.amount = 100;
    expect(ring.items?.[2]?.offer.isAffordable).toBe(true);
    s.amount = 50;
    ring.choose('placeEffigy', 100);
    expect(s.chosen).toEqual([]);
    expect(ring.view).toEqual({
      kind: 'refusal',
      text: 'Not enough faith. An effigy costs 100. Enough in 3 min.',
    });
    ring.update(100 + REFUSAL_MS - 1);
    expect(ring.view.kind).toBe('refusal');
    ring.update(100 + REFUSAL_MS);
    expect(ring.view.kind).toBe('none');
  });

  it('a power that cannot be used there is marked, and says why when chosen', () => {
    const { s, ring, open } = setup();
    s.bars = { placeEffigy: 'Too steep.' };
    expect(open()).toBe(true);
    expect(ring.items?.map((i) => i.isBarred)).toEqual([false, false, true, false, false]);
    ring.choose('placeEffigy', 0);
    expect(ring.view).toEqual({ kind: 'refusal', text: 'Too steep.' });
    expect(ring.mark).toEqual({ place: 'here', refused: true });
    ring.used();
    expect([ring.view.kind, ring.mark, s.chosen]).toEqual(['none', null, []]);
  });

  it('where nothing can be done it says why instead of opening', () => {
    const { s, ring, open } = setup();
    s.bars = { raiseLand: 'Fog.', lowerLand: 'Fog.', placeEffigy: 'Fog too.', rain: 'Fog.' };
    s.bars.lightning = 'Fog.';
    expect(open('fog')).toBe(false);
    expect([ring.isOpen, ring.view, ring.mark]).toEqual([
      false,
      { kind: 'refusal', text: 'Nothing at fog.' },
      { place: 'fog', refused: true },
    ]);
    // The next hold is a new one.
    s.bars = {};
    expect(open()).toBe(true);
    expect(ring.view.kind).toBe('none');
  });

  it('before the first effigy it offers just that; it closes when the last is lost', () => {
    const { s, ring, open } = setup();
    s.effigies = 0;
    open();
    expect(ring.items).toHaveLength(1);
    ring.close();
    s.effigies = 1;
    open();
    ring.update(0);
    expect(ring.isOpen).toBe(true);
    s.effigies = 0;
    ring.update(0);
    expect(ring.isOpen).toBe(false);
  });
});
