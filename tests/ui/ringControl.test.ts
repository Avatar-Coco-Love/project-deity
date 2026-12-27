import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TAP } from '../../src/render/cameraFeel';
import { GestureTracker } from '../../src/render/gestures';
import type { ShapeLandKind } from '../../src/shared/commands';
import { FAITH_UNITS } from '../../src/sim/faith';
import { createHandControl } from '../../src/ui/handControl';
import { HandFlow } from '../../src/ui/handFlow';
import { createBottomCorner, guardWorld, isWorldCovered } from '../../src/ui/hud';
import { createMenu } from '../../src/ui/menu';
import { powerOffers } from '../../src/ui/powers';
import { createRingControl } from '../../src/ui/ringControl';
import { RingFlow } from '../../src/ui/ringFlow';
import { ShapeFlow } from '../../src/ui/shapeFlow';
import { FakeElement, type FakePage, createFakePage } from '../support/fakeDom';

let page: FakePage;
beforeEach(() => {
  vi.useFakeTimers();
  page = createFakePage();
});
afterEach(() => {
  // What is still open must not be so for the next test.
  for (let i = 0; i < 3; i++) page.send('keydown', page.body, { key: 'Escape' });
  vi.useRealTimers();
});

/**
 * The world under fingers, the hand and the ring, put together as in `main.ts`: whatever costs faith
 * ends up in `spent`.
 */
function setup() {
  const world = new FakeElement();
  page.body.append(world);
  const spent: { kind: ShapeLandKind; place: string }[] = [];
  const asked: string[] = [];
  const offers = () =>
    powerOffers({ units: 500 * FAITH_UNITS, perHour: 15, effigyCost: 100 }, 1, 1);
  guardWorld(world as unknown as HTMLElement, () => ring.isOpen);

  const shape = new ShapeFlow<string>({
    cost: 5,
    pick: (x, y) => `${x},${y}`,
    check: () => null,
    cast: (kind, place) => {
      spent.push({ kind, place });
      shape.answered(kind, null, now);
    },
  });
  const hand = new HandFlow({
    offers,
    onPower: (power) => {
      const kind = power?.id === 'raiseLand' || power?.id === 'lowerLand' ? power.id : null;
      shape.use(kind);
      tracker.holdDrags = kind !== null;
    },
  });
  const handControl = createHandControl(
    {
      onPress: () => hand.press(),
      onChoose: (id) => hand.choose(id, now),
      onPutAway: () => hand.putAway(),
      onClose: () => hand.close(),
    },
    createBottomCorner('right'),
  );
  const ring = new RingFlow<string>({
    offers,
    barredAt: () => null,
    nothingAt: () => '',
    onChoose: (id, place) => {
      if (id === 'placeEffigy') asked.push(place);
      else {
        hand.take(id);
        shape.dab(place);
      }
    },
  });
  const show = () => control.update(ring.at, ring.items);
  const control = createRingControl({
    onChoose: (id) => {
      ring.choose(id, now);
      show();
    },
    onClose: () => {
      ring.close();
      show();
    },
    onFocusLost: () => handControl.focus(),
  });
  const tracker = new GestureTracker((intent) => {
    if (intent.type === 'tap' && shape.power) shape.tap(intent.x, intent.y);
    if (intent.type === 'holdMove') ring.slide(intent.x, intent.y, intent.t);
    if (intent.type === 'holdEnd') {
      if (intent.isLift) ring.lift(intent.t, now);
      else ring.close();
      show();
    }
    if (intent.type !== 'hold' || isWorldCovered()) return;
    if (shape.power) return;
    ring.open(`${intent.x},${intent.y}`, intent, control.areas, now);
    show();
    if (ring.isOpen) tracker.keepHold();
  });
  type E = { pointerId: number; clientX: number; clientY: number; timeStamp: number };
  const on = (type: string, fn: (e: E) => void) =>
    world.addEventListener(type, fn as unknown as Parameters<FakeElement['addEventListener']>[1]);
  on('pointerdown', (e) =>
    tracker.pointerDown(e.pointerId, e.clientX, e.clientY, e.timeStamp, now),
  );
  on('pointermove', (e) => tracker.pointerMove(e.pointerId, e.clientX, e.clientY, e.timeStamp));
  on('pointerup', (e) => tracker.pointerUp(e.pointerId, e.clientX, e.clientY, e.timeStamp));

  let now = 1000;
  let shield: FakeElement | null = null;
  const frame = () => {
    shape.update(now, true);
    hand.update(now);
    handControl.update(true, hand.offers, hand.power);
    ring.update(now);
    show();
    tracker.update(now);
  };
  frame();
  /** What a new finger at that point of the world meets. */
  const under = () => {
    shield =
      page.body.children.find(
        (e) => e.dataset['testid'] === 'shield' && e.style['display'] !== 'none',
      ) ?? null;
    return shield ?? world;
  };
  const finger = (type: string, x: number, y: number, pointerId = 1, target: FakeElement = world) =>
    page.send(type, target, { pointerId, clientX: x, clientY: y, timeStamp: now });
  const wait = (ms: number) => {
    for (let t = 0; t < ms; t += 20) {
      now += 20;
      vi.advanceTimersByTime(20);
      frame();
    }
  };
  /** Finger 1 comes down and rests until it is a hold. */
  const hold = (x = 200, y = 430) => {
    finger('pointerdown', x, y);
    wait(TAP.holdMs + 20);
  };
  const spot = (id: string) => {
    const item = ring.items?.find(({ offer }) => offer.power.id === id);
    if (!item || !ring.at) throw new Error(`No ${id} in the ring`);
    return [ring.at.x + item.at.x, ring.at.y + item.at.y] as const;
  };
  /** A tap at a point of the page: on whatever lies there. */
  const tap = (x: number, y: number, target: FakeElement = under(), pointerId = 1) => {
    finger('pointerdown', x, y, pointerId, target);
    now += 30;
    finger('pointerup', x, y, pointerId, target);
    if (target !== world) page.send('click', target);
  };
  const button = (id: string) => page.find(id);
  return {
    ...{ world, ring, hand, spent, asked, tracker, control },
    ...{ finger, wait, hold, spot, tap, button, under },
  };
}

describe('the ring under real gestures (M5-55)', () => {
  it('hold, lift, tap Raise: one dab at the held place, and Raise stays on', () => {
    const t = setup();
    t.hold();
    expect(page.isShown('power-ring')).toBe(true);
    expect(isWorldCovered()).toBe(true);
    t.finger('pointerup', 200, 430);
    t.wait(1000);
    expect(t.ring.isOpen).toBe(true);
    expect(t.spent).toEqual([]);
    t.tap(...t.spot('raiseLand'), t.button('ring-raiseLand'));
    t.wait(2000);
    expect(t.spent).toEqual([{ kind: 'raiseLand', place: '200,430' }]);
    expect(t.hand.power).toBe('raiseLand');
    expect(isWorldCovered()).toBe(false);
  });

  it('hold, slide to Lower, lift: the same', () => {
    const t = setup();
    t.hold();
    const [x, y] = t.spot('lowerLand');
    for (let i = 1; i <= 8; i++) {
      t.finger('pointermove', 200 + ((x - 200) * i) / 8, 430 + ((y - 430) * i) / 8);
      t.wait(20);
    }
    t.wait(200);
    t.finger('pointerup', x, y);
    t.wait(2000);
    expect(t.spent).toEqual([{ kind: 'lowerLand', place: '200,430' }]);
    expect(t.hand.power).toBe('lowerLand');
  });

  it('Effigy asks for the held place and spends nothing', () => {
    const t = setup();
    t.hold();
    t.finger('pointerup', 200, 430);
    t.tap(...t.spot('placeEffigy'), t.button('ring-placeEffigy'));
    t.wait(1000);
    expect([t.asked, t.spent, t.hand.power]).toEqual([['200,430'], [], null]);
  });

  it.each(['tapped', 'slid to'])('a second tap where a power was %s costs nothing', (how) => {
    const t = setup();
    t.hold();
    const at = t.spot('raiseLand');
    if (how === 'tapped') {
      t.finger('pointerup', 200, 430);
      t.tap(...at, t.button('ring-raiseLand'));
    } else {
      t.finger('pointermove', ...at);
      t.wait(200);
      t.finger('pointerup', ...at);
    }
    // At once, before any frame.
    expect(t.under()).toBe(t.world);
    t.tap(...at);
    t.wait(2000);
    expect(t.spent).toHaveLength(1);
    // Later it is meant.
    t.tap(...at);
    t.wait(1000);
    expect(t.spent).toHaveLength(2);
  });

  it('a tap beside it only closes it, also when down and up fall into one frame', () => {
    const t = setup();
    t.hold();
    t.finger('pointerup', 200, 430);
    const shield = t.under();
    expect(shield).not.toBe(t.world);
    t.tap(200, 700, shield);
    expect([t.ring.isOpen, isWorldCovered()]).toEqual([false, false]);
    t.tap(200, 700);
    t.wait(2000);
    expect([t.spent, t.asked, t.hand.power]).toEqual([[], [], null]);
  });

  it('a slow frame: the slide and the lift arrive together, and nothing is chosen', () => {
    const t = setup();
    t.hold();
    const at = t.spot('raiseLand');
    t.finger('pointermove', ...at);
    t.finger('pointerup', ...at);
    t.wait(1000);
    expect([t.ring.isOpen, t.spent]).toEqual([true, []]);
  });

  it('a press lifted within a slow frame never opens it', () => {
    const t = setup();
    t.finger('pointerdown', 200, 430);
    t.finger('pointerup', 200, 430);
    t.wait(1000);
    expect(t.ring.isOpen).toBe(false);
  });

  it('a second finger closes it; what the first does then is nothing', () => {
    const t = setup();
    t.hold();
    const at = t.spot('raiseLand');
    t.finger('pointerdown', 100, 700, 2, t.under());
    expect(t.ring.isOpen).toBe(false);
    t.finger('pointermove', ...at);
    t.wait(300);
    t.finger('pointerup', ...at);
    t.finger('pointerup', 100, 700, 2, t.under());
    t.wait(1000);
    expect([t.spent, t.asked, isWorldCovered()]).toEqual([[], [], false]);
  });

  it('a finger that was down before something else opened means nothing', () => {
    const t = setup();
    createMenu();
    t.finger('pointerdown', 200, 430);
    page.tap('menu');
    t.wait(1000);
    expect(t.ring.isOpen).toBe(false);
  });

  it('Escape closes it first, then the menu under it; the keyboard goes on from the hand', () => {
    const t = setup();
    t.hold();
    t.finger('pointerup', 200, 430);
    // The Tab key goes to its powers.
    expect(page.focused).toBe(page.find('power-ring'));
    page.find('ring-raiseLand').focus();
    page.send('keydown', page.body, { key: 'Escape' });
    expect(t.ring.isOpen).toBe(false);
    expect(page.focused).toBe(page.find('hand'));
    // Pressed with the keyboard, both may be open.
    page.send('click', page.find('hand'));
    t.wait(20);
    const menu = createMenu();
    page.send('click', page.find('menu'));
    page.send('keydown', page.body, { key: 'Escape' });
    expect([menu.isOpen, t.hand.isOpen]).toEqual([false, true]);
    page.send('keydown', page.body, { key: 'Escape' });
    expect(t.hand.isOpen).toBe(false);
  });

  it('closes when the phone is turned', () => {
    const t = setup();
    t.hold();
    page.send('resize', page.body);
    expect(t.ring.isOpen).toBe(false);
  });

  it('says what cannot be done there, in words', () => {
    const { control } = setup();
    const offers = powerOffers({ units: 0, perHour: 15, effigyCost: 100 }, 1, 1);
    const items = offers.map((offer, i) => ({
      offer,
      at: { x: 0, y: -112 },
      isBarred: i === 0,
      isOver: false,
    }));
    control.update({ x: 200, y: 430 }, items);
    const label = (id: string) => page.find(id).getAttribute('aria-label');
    expect(label('ring-raiseLand')).toBe('Raise, 5 faith, not here');
    expect(label('ring-placeEffigy')).toBe('Effigy, 100 faith, not enough faith');
    for (const { button } of [{ button: page.find('ring-lowerLand') }]) {
      expect(Number.parseInt(button.style['width'] ?? '')).toBeGreaterThanOrEqual(44);
    }
  });
});
