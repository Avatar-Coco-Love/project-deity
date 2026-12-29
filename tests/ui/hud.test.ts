import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TAP } from '../../src/render/cameraFeel';
import type { TimeSpeed } from '../../src/shared/commands';
import { FAITH_UNITS } from '../../src/sim/faith';
import { faithGoal } from '../../src/ui/faithFormat';
import { createFaithReadout } from '../../src/ui/faithReadout';
import { createHandControl } from '../../src/ui/handControl';
import { createDeveloperMode } from '../../src/ui/developerMode';
import { createEffigyPrompt } from '../../src/ui/effigyPrompt';
import { HandFlow } from '../../src/ui/handFlow';
import { createBottomCorner, guardClicks, guardWorld } from '../../src/ui/hud';
import { createMenu } from '../../src/ui/menu';
import { powerOffers } from '../../src/ui/powers';
import { createTimeControl } from '../../src/ui/timeControl';
import { FakeElement, type FakePage, createFakePage } from '../support/fakeDom';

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
  const setup = (search = '', speed: TimeSpeed = 1) => {
    const picked: TimeSpeed[] = [];
    const developer = createDeveloperMode({
      search,
      storage: () => ({ getItem: () => null, setItem: () => undefined }),
    });
    const clock = createTimeControl(
      { onSpeed: (s) => picked.push(s), developer },
      createBottomCorner('left'),
    );
    clock.update(0, speed, 0, 0, 0);
    return { clock, picked, developer };
  };
  const offered = () => page.find('time-speeds').children.map((b) => b.dataset['testid']);
  const forPlayers = [0, 1, 2, 4].map((s) => `time-speed-${s}`);
  const forDevelopers = [...forPlayers, 'time-speed-10', 'time-speed-100'];

  it('offers the fast speeds in developer mode only (M5-48)', () => {
    const { developer, picked, clock } = setup();
    expect(offered()).toEqual(forPlayers);
    page.tap('clock');
    page.tap('time-speed-4');
    clock.update(0, 4, 0, 0, 10);
    expect(page.find('time-speed').textContent).toBe('4\u00d7');
    developer.choose(true);
    expect(offered()).toEqual(forDevelopers);
    developer.choose(false);
    expect(offered()).toEqual(forPlayers);
    // A speed that players have too goes on.
    expect(picked).toEqual([4]);
  });

  it('goes on at the fastest player speed when developer mode goes off at a faster one', () => {
    const { developer, picked } = setup('?perf', 100);
    expect(offered()).toEqual(forDevelopers);
    expect(picked).toEqual([]);
    developer.choose(false);
    expect(picked).toEqual([4]);
  });

  it('does so too if the sim has not taken the fast speed yet', () => {
    const { developer, picked } = setup('?perf');
    page.tap('clock');
    page.tap('time-speed-10');
    developer.choose(false);
    expect(picked).toEqual([10, 4]);
  });

  it('keeps the speed of the address without developer mode, and offers the way back', () => {
    const { clock, picked } = setup('?speed=100', 100);
    expect(page.find('time-speed').textContent).toBe('100\u00d7');
    expect(offered()).toEqual(forPlayers);
    expect(picked).toEqual([]);
    page.tap('clock');
    page.tap('time-speed-1');
    clock.update(0, 1, 0, 0, 10);
    expect(picked).toEqual([1]);
    expect(page.find('time-speed-1').getAttribute('aria-pressed')).toBe('true');
  });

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
    worship: { praying: 0, visiting: 0, units: 0, hasPrayed: false, isNew: false, next: [] },
  });

  it('is an amount and a ring; a tap tells the rate and the next effigy', () => {
    const readout = createFaithReadout();
    readout.update(null, faithGoal(true, 100), 1, 0);
    expect(page.isShown('faith')).toBe(false);
    readout.update(faith(40), faithGoal(true, 100), 1, 0);
    expect(page.isShown('faith')).toBe(true);
    expect(page.isShown('faith-details')).toBe(false);
    expect(page.find('faith-amount').textContent).toBe('40');
    page.tap('faith-button');
    expect(page.isShown('faith-details')).toBe(true);
    expect(page.find('faith-rate').textContent).toBe('Your effigies: +15 / hour');
    expect(page.find('faith-next').textContent).toBe('Next effigy: 100 faith');
    expect(page.find('faith-when').textContent).toBe('In 3 min');
    readout.update(faith(100), faithGoal(true, 100), 1, 500);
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

  it.each(['before', 'after'])(
    'a touch beside the fan closes it and stays off the world: lifted %s the next frame',
    (when) => {
      const { hand, frame, tap } = setup();
      expect(shields()).toHaveLength(0);
      tap('hand');
      const [shield] = shields();
      if (!shield) throw new Error('The world is not shielded');
      page.send('pointerdown', shield, { pointerId: 7 });
      expect(hand.isOpen).toBe(false);
      if (when === 'after') frame();
      // The finger may still drag.
      expect(shields()).toEqual([shield]);
      page.send('pointerup', shield, { pointerId: 7 });
      frame();
      expect(shields()).toHaveLength(0);
    },
  );

  it('put away by keyboard, the focus stays on the hand', () => {
    const { hand, frame, tap } = setup();
    tap('hand');
    tap('power-raiseLand');
    page.find('power-away').focus();
    page.send('click', page.find('power-away'));
    frame();
    expect(hand.power).toBeNull();
    expect(page.focused).toBe(page.find('hand'));
  });

  it('Escape with the menu open and a power on closes only the menu', () => {
    const { hand, frame, tap } = setup();
    createMenu();
    tap('hand');
    tap('power-raiseLand');
    page.tap('menu');
    page.send('keydown', page.body, { key: 'Escape' });
    frame();
    expect(page.isShown('menu-page')).toBe(false);
    expect(hand.power).toBe('raiseLand');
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

describe('touches that are not meant for the world (M5-54)', () => {
  const at = (pointerId: number, timeStamp: number, clientX = 100, clientY = 100) => ({
    pointerId,
    timeStamp,
    clientX,
    clientY,
  });
  const setup = () => {
    const [world, button] = [new FakeElement(), new FakeElement()];
    page.body.append(world, button);
    guardWorld(world as unknown as HTMLElement);
    page.send('pointerdown', button, at(1, 1000));
    page.send('pointerup', button, at(1, 1050));
    return { world, button };
  };

  it('the second tap of a double tap on a control that is gone', () => {
    const { world } = setup();
    expect(page.send('pointerdown', world, at(2, 1050 + TAP.doubleMs))).toBe(false);
    page.send('pointerup', world, at(2, 1400));
    // The next one is meant.
    expect(page.send('pointerdown', world, at(3, 1500))).toBe(true);
    expect(world.dispatched).toEqual([]);
  });

  it('but not a press elsewhere, or a moment later, or after another on the world', () => {
    const far = setup();
    expect(page.send('pointerdown', far.world, at(2, 1060, 100 + TAP.doublePx + 1))).toBe(true);
    const late = setup();
    expect(page.send('pointerdown', late.world, at(2, 1051 + TAP.doubleMs))).toBe(true);
    const quick = setup();
    page.send('pointerdown', quick.world, at(2, 1060, 300));
    page.send('pointerup', quick.world, at(2, 1100, 300));
    expect(page.send('pointerdown', quick.world, at(3, 1150))).toBe(true);
  });

  it("two fingers right after are both the world's", () => {
    const { world } = setup();
    expect(page.send('pointerdown', world, at(2, 1200))).toBe(false);
    page.send('pointermove', world, at(2, 1230, 95));
    expect(page.send('pointerdown', world, at(3, 1250, 220))).toBe(true);
    expect(world.dispatched).toMatchObject([
      { type: 'pointerdown', pointerId: 2, clientX: 95, clientY: 100 },
    ]);
  });
});

describe('a button that was not there for the first tap (M5-55)', () => {
  let guard: { dispose(): void };
  beforeEach(() => {
    guard = guardClicks();
  });
  afterEach(() => guard.dispose());

  type Tap = readonly [on: FakeElement, t: number, x?: number];
  const at = (t: number, x: number, pointerId: number) => ({
    ...{ pointerId, timeStamp: t, clientX: x, clientY: 800, detail: 1 },
  });
  const press = ([on, t, x = 200]: Tap, id = 1) => {
    page.send('pointerdown', on, at(t - 40, x, id));
    page.send('pointerup', on, at(t, x, id));
  };
  const click = ([on, t, x = 200]: Tap, id = 1) => page.send('click', on, at(t, x, id));

  it('does not answer the question the first tap asked', () => {
    const onConfirm = vi.fn();
    const world = new FakeElement('canvas');
    page.body.append(world);
    const prompt = createEffigyPrompt({ onConfirm, onCancel: () => undefined });
    // Effigy in the hand: a tap on the world asks, right under the finger.
    press([world, 1000]);
    prompt.update({ kind: 'confirm', text: 'Here?' }, null);
    const confirm = page.find('effigy-confirm');
    press([confirm, 1200]);
    click([confirm, 1200]);
    expect(onConfirm).not.toHaveBeenCalled();
    press([confirm, 3000]);
    click([confirm, 3000]);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    // The keyboard always means it.
    page.send('click', confirm, { ...at(3010, 0, 1), detail: 0 });
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it('a double tap opens the menu, or closes it, and presses nothing under it', () => {
    const menu = createMenu();
    const [button, cross] = [page.find('menu'), page.find('menu-close')];
    press([button, 1000]);
    click([button, 1000]);
    press([cross, 1200]);
    click([cross, 1200]);
    expect(menu.isOpen).toBe(true);
    // Both presses arrive before the first click, as in a slow frame.
    press([cross, 5000]);
    press([cross, 5110], 2);
    click([cross, 5000]);
    expect(menu.isOpen).toBe(false);
    click([button, 5110], 2);
    expect(menu.isOpen).toBe(false);
  });

  it('but the same button twice, another one beside it, or a later tap count', () => {
    const [a, b] = [new FakeElement('button'), new FakeElement('button')];
    page.body.append(a, b);
    const taps: Tap[] = [
      [a, 1000],
      [a, 1150],
      [b, 1300, 200 + TAP.doublePx + 1],
      [a, 1341 + TAP.doubleMs, 200 + TAP.doublePx + 1],
    ];
    for (const tap of taps) {
      press(tap);
      expect(click(tap)).toBe(true);
    }
  });
});
