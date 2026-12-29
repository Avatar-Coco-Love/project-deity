import { describe, expect, it } from 'vitest';
import { SWIPE_PX, type SwipeStart, dragOf, swipeOf } from '../../src/ui/swipe';

const start = (over: Partial<SwipeStart> = {}): SwipeStart => ({
  ...{ x: 200, y: 500, isFull: false, onHead: false, isAtTop: false, isAtEnd: false },
  ...over,
});
const by = (dx: number, dy: number) => ({ x: 200 + dx, y: 500 + dy });

describe('a swipe on the card of a person (M5-09)', () => {
  it('opens the sheet upward, and closes sheet and card downward', () => {
    expect(swipeOf(start({ onHead: true }), by(0, -80))).toBe('expand');
    expect(swipeOf(start({ onHead: true }), by(0, 80))).toBe('close');
    expect(swipeOf(start({ onHead: true, isFull: true }), by(0, 80))).toBe('collapse');
    expect(swipeOf(start({ onHead: true, isFull: true }), by(0, -80))).toBeNull();
  });

  it('leaves the text to be scrolled until it comes to an end', () => {
    expect(swipeOf(start(), by(0, -200))).toBeNull();
    expect(swipeOf(start({ isAtEnd: true }), by(0, -200))).toBe('expand');
    expect(swipeOf(start({ isFull: true }), by(0, 200))).toBeNull();
    expect(swipeOf(start({ isFull: true, isAtTop: true }), by(0, 200))).toBe('collapse');
    // Whoever reads the small card and scrolls back too far does not lose it.
    expect(swipeOf(start({ isAtTop: true }), by(0, 200))).toBeNull();
  });

  it('is neither a tap nor a way to the side', () => {
    const head = start({ onHead: true });
    expect(swipeOf(head, by(0, 1 - SWIPE_PX))).toBeNull();
    expect(swipeOf(head, by(-100, -80))).toBeNull();
  });

  it('draws the card along a little, only where it leads on', () => {
    const head = start({ onHead: true });
    expect(dragOf(head, by(0, -50))).toBe(-20);
    expect(Math.abs(dragOf(head, by(0, -5000)))).toBeLessThan(100);
    expect(dragOf(start(), by(0, -50))).toBe(0);
  });
});
