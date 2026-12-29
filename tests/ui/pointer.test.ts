import { describe, expect, it } from 'vitest';
import type { Area } from '../../src/ui/fanLayout';
import { BOTTOM_ROW_PX, CARD_BOTTOM_PX } from '../../src/ui/hud';
import {
  ARROW_PX,
  LINE_ROOM,
  POINTER_INSETS,
  cardRoom,
  clearSpot,
  pointAt,
} from '../../src/ui/pointer';

const areaOf = (width: number, height: number): Area => ({
  left: POINTER_INSETS.left,
  top: POINTER_INSETS.top,
  right: width - POINTER_INSETS.right,
  bottom: height - POINTER_INSETS.bottom,
});
const unit = (dx: number, dy: number) => ({
  dx: Math.cos(Math.atan2(dy, dx)),
  dy: Math.sin(Math.atan2(dy, dx)),
});
const inSight = (x: number, y: number, width: number, height: number) => ({
  ...{ x, y, isInSight: true },
  ...unit(x - width / 2, y - height / 2),
});
const away = (turn: number) => ({
  ...{ x: 0, y: 0, isInSight: false },
  ...{ dx: Math.cos(turn), dy: Math.sin(turn) },
});

describe('what the guidance points at (M5-45)', () => {
  it('has a mark over it while it is in view', () => {
    expect(pointAt(inSight(200, 400, 412, 860), areaOf(412, 860), 412, 860)).toEqual({
      ...{ kind: 'mark', x: 200, y: 400 },
    });
  });

  it.each([
    [412, 860],
    [360, 640],
    [860, 412],
    [1440, 900],
  ])('else an arrow clear of all controls and of the line, at %i x %i', (width, height) => {
    const half = ARROW_PX / 2;
    for (let i = 0; i < 72; i++) {
      const place = away((i * Math.PI) / 36);
      const at = pointAt(place, areaOf(width, height), width, height);
      if (at.kind !== 'arrow') throw new Error('in view');
      expect(at.x - half).toBeGreaterThanOrEqual(0);
      expect(at.x + half).toBeLessThanOrEqual(width);
      // Faith, the believer and the menu: 44 px at 10 px from the top.
      expect(at.y - half).toBeGreaterThanOrEqual(54);
      expect(at.y + half).toBeLessThanOrEqual(height - BOTTOM_ROW_PX - 10);
      // The card is 380 px wide at most, 10 px from the left, and three rows are 83 px high.
      const isBeside = at.x - half >= Math.min(width - 10, 390);
      expect(isBeside || at.y + half <= height - CARD_BOTTOM_PX - 83).toBe(true);
      // It points where the place lies.
      expect(Math.cos(at.turn - (i * Math.PI) / 36)).toBeCloseTo(1);
    }
  });

  it('points at a place that a control or the line covers', () => {
    const area = areaOf(412, 860);
    const under = pointAt(inSight(200, 760, 412, 860), area, 412, 860);
    expect(under).toMatchObject({ kind: 'arrow', y: area.bottom - LINE_ROOM.height });
    expect(under.kind === 'arrow' && Math.sin(under.turn)).toBeGreaterThan(0.9);
    const high = pointAt(inSight(380, 20, 412, 860), area, 412, 860);
    expect(high).toMatchObject({ kind: 'arrow', y: area.top });
    // On a wide screen the line stands on the left only.
    expect(pointAt(inSight(700, 300, 860, 412), areaOf(860, 412), 860, 412).kind).toBe('mark');
    expect(pointAt(inSight(200, 300, 860, 412), areaOf(860, 412), 860, 412).kind).toBe('arrow');
  });

  it('does not jump when the place leaves the view', () => {
    const area = areaOf(412, 860);
    const inside = pointAt(inSight(area.right - 1, 300, 412, 860), area, 412, 860);
    const outside = pointAt(inSight(area.right + 1, 300, 412, 860), area, 412, 860);
    expect([inside.kind, outside.kind]).toEqual(['mark', 'arrow']);
    expect(Math.hypot(inside.x - outside.x, inside.y - outside.y)).toBeLessThan(3);
  });
});

describe('the mark over whom a card is about (M5-09)', () => {
  it.each([
    [412, 860, false],
    [860, 412, false],
    [1280, 800, false],
    [1280, 800, true],
  ])('is clear of the card at %i x %i (full: %s)', (width, height, isFull) => {
    const room = cardRoom(isFull, width, height);
    if (!room) throw new Error('no room');
    const area = areaOf(width, height);
    const half = ARROW_PX / 2;
    const top = area.bottom - room.height;
    for (let x = area.left; x <= area.right; x += 20) {
      for (let y = area.top; y <= area.bottom; y += 20) {
        const at = pointAt(inSight(x, y, width, height), area, width, height, room);
        const beside = at.x + half >= area.left + room.width;
        expect(beside || at.y <= Math.max(top, 0)).toBe(true);
        expect(at.x).toBeLessThanOrEqual(area.right);
      }
    }
  });

  it('is not there where the sheet covers all', () => {
    expect(cardRoom(true, 412, 860)).toBeNull();
  });

  it.each([
    [375, 667],
    [390, 664],
    [412, 860],
    [320, 568],
    [667, 375],
    [640, 360],
    [860, 412],
    [1280, 800],
  ])('has the camera show them beside the card at %i x %i', (width, height) => {
    const spot = clearSpot(width, height) ?? { x: 0, y: 0 };
    const at = { x: ((1 + spot.x) * width) / 2, y: ((1 - spot.y) * height) / 2 };
    // As in personPanel.ts.
    const card = Math.max(0.38 * height, Math.min(280, height - CARD_BOTTOM_PX - 64));
    if (width > 600) expect(at.x).toBeGreaterThanOrEqual(390 + 20);
    else expect(at.y).toBeLessThanOrEqual(height - CARD_BOTTOM_PX - card - 20);
    expect(at.y).toBeGreaterThan(POINTER_INSETS.top + 40);
    expect(at.x).toBeLessThan(width - 60);
    const room = cardRoom(false, width, height);
    if (!room) throw new Error('no room');
    // The mark is over their head, and no arrow leads into the card.
    const over = inSight(at.x, at.y - 20, width, height);
    expect(pointAt(over, areaOf(width, height), width, height, room).kind).toBe('mark');
  });
});
