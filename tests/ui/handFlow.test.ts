import { describe, expect, it } from 'vitest';
import { FAITH_UNITS } from '../../src/sim/faith';
import { REFUSAL_MS } from '../../src/ui/effigyFlow';
import { HandFlow } from '../../src/ui/handFlow';
import { type PowerId, powerOffers } from '../../src/ui/powers';

function setup(amount = 1000) {
  const s = { amount, effigies: 1, on: [] as (PowerId | null)[] };
  const hand = new HandFlow({
    offers: () =>
      powerOffers({ units: s.amount * FAITH_UNITS, perHour: 15, effigyCost: 100 }, s.effigies, 1),
    onPower: (power) => s.on.push(power?.id ?? null),
  });
  const choose = (id: PowerId, nowMs = 0) => {
    if (!hand.isOpen) hand.press();
    hand.choose(id, nowMs);
  };
  return { s, hand, choose };
}

describe('HandFlow', () => {
  it('opens and closes the fan', () => {
    const { s, hand } = setup();
    expect(hand.offers).toBeNull();
    hand.press();
    expect(hand.isOpen).toBe(true);
    expect(hand.offers).toHaveLength(3);
    hand.press();
    expect(hand.isOpen).toBe(false);
    hand.press();
    hand.close();
    expect(hand.isOpen).toBe(false);
    expect(s.on).toEqual([]);
  });

  it('becomes the power that is chosen, changes to another, and is put away', () => {
    const { s, hand, choose } = setup();
    choose('raiseLand');
    expect([hand.isOpen, hand.power]).toEqual([false, 'raiseLand']);
    // The fan may be looked at with a power on.
    hand.press();
    hand.close();
    expect(hand.power).toBe('raiseLand');
    choose('lowerLand');
    hand.putAway();
    hand.putAway();
    expect(hand.power).toBeNull();
    expect(s.on).toEqual(['raiseLand', 'lowerLand', null]);
  });

  it('the power that is on, chosen again, is put away', () => {
    const { s, hand, choose } = setup();
    choose('raiseLand');
    choose('raiseLand');
    expect(hand.power).toBeNull();
    // Also when there is no faith left for it.
    choose('raiseLand');
    s.amount = 0;
    choose('raiseLand');
    expect(hand.power).toBeNull();
    expect(hand.view(true).kind).toBe('none');
  });

  it('too dear: says so for a while, and what was on stays on', () => {
    const { s, hand, choose } = setup(50);
    choose('raiseLand');
    choose('placeEffigy', 100);
    expect([hand.isOpen, hand.power]).toEqual([false, 'raiseLand']);
    expect(s.on).toEqual(['raiseLand']);
    expect(hand.view(false)).toEqual({
      kind: 'refusal',
      text: 'Not enough faith. An effigy costs 100. Enough in 3 min.',
    });
    hand.update(100 + REFUSAL_MS - 1);
    expect(hand.view(false).kind).toBe('refusal');
    hand.update(100 + REFUSAL_MS);
    expect(hand.view(false).kind).toBe('none');
    choose('placeEffigy', 100);
    hand.press();
    expect(hand.view(false).kind).toBe('none');
  });

  it('takes a power chosen in the ring, and closes its fan (M5-55)', () => {
    const { s, hand } = setup();
    hand.press();
    hand.take('raiseLand');
    expect([hand.isOpen, hand.power]).toEqual([false, 'raiseLand']);
    // Never puts it away, as choosing it again in the fan would.
    hand.take('raiseLand');
    hand.take('rain');
    expect(s.on).toEqual(['raiseLand']);
  });

  it('what it said gives way as soon as the player uses the world', () => {
    const { hand, choose } = setup(50);
    choose('raiseLand');
    choose('placeEffigy');
    hand.used();
    expect(hand.view(true).kind).toBe('none');
    expect(hand.power).toBe('raiseLand');
  });

  it('what is not offered cannot be chosen, nor anything while the fan is closed', () => {
    const { s, hand, choose } = setup();
    hand.choose('raiseLand', 0);
    choose('rain');
    expect(hand.power).toBeNull();
    s.effigies = 0;
    choose('raiseLand');
    expect(hand.power).toBeNull();
    expect(s.on).toEqual([]);
  });

  it('a power goes when it is no longer offered, but not when faith runs out', () => {
    const { s, hand, choose } = setup();
    choose('lowerLand');
    s.amount = 0;
    hand.update(0);
    expect(hand.power).toBe('lowerLand');
    s.effigies = 0;
    hand.update(0);
    expect(hand.power).toBeNull();
    expect(s.on).toEqual(['lowerLand', null]);
  });

  it('tells what to do with the effigy; shaping has a hint of its own', () => {
    const { hand, choose } = setup();
    choose('placeEffigy');
    expect(hand.view(true)).toMatchObject({ kind: 'hint' });
    expect(hand.view(false).kind).toBe('none');
    hand.press();
    expect(hand.view(true).kind).toBe('none');
    hand.choose('raiseLand', 0);
    expect(hand.view(true).kind).toBe('none');
  });
});
