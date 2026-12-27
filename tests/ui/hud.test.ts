import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimeSpeed } from '../../src/shared/commands';
import { FAITH_UNITS } from '../../src/sim/faith';
import { createFaithReadout } from '../../src/ui/faithReadout';
import { createHandControl } from '../../src/ui/handControl';
import { HandFlow } from '../../src/ui/handFlow';
import { createBottomCorner } from '../../src/ui/hud';
import { powerOffers } from '../../src/ui/powers';
import { createTimeControl } from '../../src/ui/timeControl';
import { type FakePage, createFakePage } from '../support/fakeDom';

let page: FakePage;
beforeEach(() => {
  vi.useFakeTimers();
  page = createFakePage();
});
afterEach(() => {
  vi.useRealTimers();
});

/** The shields that lie over the world now. */
const shields = () =>
  page.body.children.filter(
    (e) => e.dataset['testid'] === 'shield' && e.style['display'] !== 'none',
  );
const label = (id: string) => page.find(id).getAttribute('aria-label');

describe('the clock (M5-54)', () => {
  const setup = () => {
    const picked: TimeSpeed[] = [];
    const clock = createTimeControl({ onSpeed: (s) => picked.push(s) }, createBottomCorner('left'));
    clock.update(0, 1, 0, 0, 0);
    return { clock, picked };
  };

  it('shows the speeds after a tap, and takes one', () => {
    const { clock, picked } = setup();
    expect(page.isShown('time-panel')).toBe(false);
    expect(page.find('time-speed').textContent).toBe('1\u00d7');
    page.tap('clock');
    expect(page.isShown('time-panel')).toBe(true);
    expect(page.find('time-speed-1').getAttribute('aria-pressed')).toBe('true');
    page.tap('time-speed-0');
    expect(picked).toEqual([0]);
    expect(page.isShown('time-panel')).toBe(false);
    clock.update(0, 0, 0, 0, 10);
    expect(label('clock')).toContain('Pause');
  });

  it('closes on a second tap, a touch elsewhere and Escape', () => {
    const { picked } = setup();
    page.tap('clock');
    page.tap('clock');
    expect(page.isShown('time-panel')).toBe(false);
    page.tap('clock');
    page.tap(page.body);
    expect(page.isShown('time-panel')).toBe(false);
    page.tap('clock');
    page.send('keydown', page.body, { key: 'Escape' });
    expect(page.isShown('time-panel')).toBe(false);
    expect(page.focused).toBe(page.find('clock'));
    expect(picked).toEqual([]);
  });
});

describe('faith (M5-54)', () => {
  const faith = (amount: number) => ({
    units: amount * FAITH_UNITS,
    amount,
    perHour: 15,
    effigyCost: 100,
  });

  it('is an amount and a ring; a tap tells the rate and the next effigy', () => {
    const readout = createFaithReadout();
    readout.update(null, 1, 0);
    expect(page.isShown('faith')).toBe(false);
    readout.update(faith(40), 1, 0);
    expect(page.isShown('faith')).toBe(true);
    expect(page.isShown('faith-details')).toBe(false);
    expect(page.find('faith-amount').textContent).toBe('40');
    page.tap('faith-button');
    expect(page.isShown('faith-details')).toBe(true);
    expect(page.find('faith-rate').textContent).toBe('+15 / hour from your effigies');
    expect(page.find('faith-next').textContent).toBe('Next effigy: 100 faith');
    expect(page.find('faith-when').textContent).toBe('In 3 min');
    readout.update(faith(100), 1, 500);
    expect(page.find('faith-when').textContent).toBe('Can be raised now');
    page.tap('faith-button');
    expect(page.isShown('faith-details')).toBe(false);
  });
});

describe('the hand (M5-54)', () => {
  const setup = (amount = 40) => {
    const hand = new HandFlow({
      offers: () =>
        powerOffers({ units: amount * FAITH_UNITS, perHour: 15, effigyCost: 100 }, 1, 1),
      onPower: () => undefined,
    });
    const control = createHandControl(
      {
        onPress: () => hand.press(),
        onChoose: (id) => hand.choose(id, 0),
        onPutAway: () => hand.putAway(),
        onClose: () => hand.close(),
      },
      createBottomCorner('right'),
    );
    const frame = () => control.update(true, hand.offers, hand.power);
    frame();
    const tap = (id: string) => {
      page.tap(id);
      frame();
    };
    return { hand, frame, tap };
  };

  it('fans out, becomes the power, and shows how to put it away', () => {
    const { hand, tap } = setup();
    expect(label('hand')).toBe('Powers');
    expect(page.isShown('power-away')).toBe(false);
    tap('hand');
    expect(page.isShown('power-fan')).toBe(true);
    expect(label('power-raiseLand')).toBe('Raise, 5 faith');
    expect(label('power-placeEffigy')).toBe('Effigy, 100 faith, not enough faith');
    tap('power-raiseLand');
    expect(page.isShown('power-fan')).toBe(false);
    expect(label('hand')).toBe('Powers: Raise is on');
    expect(label('power-away')).toBe('Put Raise away');
    expect(page.isShown('power-away')).toBe(true);
    tap('hand');
    expect(page.isShown('power-away')).toBe(false);
    expect(page.find('power-raiseLand').getAttribute('aria-pressed')).toBe('true');
    tap('hand');
    tap('power-away');
    expect(hand.power).toBeNull();
    expect(page.isShown('power-away')).toBe(false);
  });

  it('a touch beside the fan closes it and stays off the world until long after', () => {
    const { hand, frame, tap } = setup();
    expect(shields()).toHaveLength(0);
    tap('hand');
    const [shield] = shields();
    if (!shield) throw new Error('The world is not shielded');
    page.send('pointerdown', shield, { pointerId: 7 });
    frame();
    expect(hand.isOpen).toBe(false);
    // The finger may still drag, and tap a second time.
    expect(shields()).toEqual([shield]);
    page.send('pointerup', shield, { pointerId: 7 });
    expect(shields()).toEqual([shield]);
    vi.runAllTimers();
    expect(shields()).toHaveLength(0);
  });

  it('Escape closes the fan first, then puts the power away', () => {
    const { hand, frame, tap } = setup();
    tap('hand');
    tap('power-lowerLand');
    tap('hand');
    page.send('keydown', page.body, { key: 'Escape' });
    frame();
    expect([hand.isOpen, hand.power]).toEqual([false, 'lowerLand']);
    page.send('keydown', page.body, { key: 'Escape' });
    expect(hand.power).toBeNull();
  });
});
