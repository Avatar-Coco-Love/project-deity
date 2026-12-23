import { describe, expect, it } from 'vitest';
import {
  DOUBLE_TAP_INTERVAL_MS,
  FLING_MAX_SPEED,
  GestureTracker,
  HOLD_MS,
  POINTER_STOPPED_MS,
  TAP_SLOP_PX,
  estimateVelocity,
  type GestureIntent,
  type GestureIntentType,
} from '../../src/render/gestures';

function setup(): { g: GestureTracker; out: GestureIntent[] } {
  const out: GestureIntent[] = [];
  return { g: new GestureTracker((i) => out.push(i)), out };
}

function ofType<T extends GestureIntentType>(
  out: readonly GestureIntent[],
  type: T,
): Extract<GestureIntent, { type: T }>[] {
  return out.filter((i): i is Extract<GestureIntent, { type: T }> => i.type === type);
}

/** One-finger drag from (x0, y0) by (dx, dy) over `ms`, sampled every 16 ms; returns end time. */
function drag(
  g: GestureTracker,
  id: number,
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  t0: number,
  ms: number,
): number {
  const steps = Math.max(1, Math.round(ms / 16));
  for (let s = 1; s <= steps; s++) {
    g.pointerMove(id, x0 + (dx * s) / steps, y0 + (dy * s) / steps, t0 + (ms * s) / steps);
  }
  return t0 + ms;
}

function sumDrag(out: readonly GestureIntent[]): { dx: number; dy: number } {
  return ofType(out, 'drag').reduce((a, d) => ({ dx: a.dx + d.dx, dy: a.dy + d.dy }), {
    dx: 0,
    dy: 0,
  });
}

describe('estimateVelocity', () => {
  it('uses only samples within the window', () => {
    const v = estimateVelocity(
      [
        { t: 0, x: 0, y: 0 },
        { t: 200, x: 500, y: 0 },
        { t: 250, x: 550, y: 10 },
        { t: 300, x: 600, y: 20 },
      ],
      300,
    );
    expect(v.vx).toBeCloseTo(1000); // 100 px / 0.1 s
    expect(v.vy).toBeCloseTo(200);
  });

  it('falls back to the previous sample on slow frames', () => {
    const samples = [
      { t: 0, x: 0, y: 0 },
      { t: 70, x: 30, y: 0 },
      { t: 140, x: 60, y: 0 },
    ];
    expect(estimateVelocity(samples, 180).vx).toBeCloseTo(30 / 0.07);
    expect(
      estimateVelocity(
        [
          { t: 0, x: 0, y: 0 },
          { t: 250, x: 9, y: 0 },
        ],
        260,
      ),
    ).toEqual({ vx: 0, vy: 0 });
  });

  it('is zero when the pointer stopped before release', () => {
    const samples = [
      { t: 0, x: 0, y: 0 },
      { t: 40, x: 100, y: 0 },
    ];
    expect(estimateVelocity(samples, 50).vx).toBeCloseTo(2500);
    expect(estimateVelocity(samples, 40 + POINTER_STOPPED_MS + 1)).toEqual({ vx: 0, vy: 0 });
  });

  it('is zero with fewer than two recent samples and capped when huge', () => {
    expect(estimateVelocity([], 0)).toEqual({ vx: 0, vy: 0 });
    expect(estimateVelocity([{ t: 0, x: 0, y: 0 }], 0)).toEqual({ vx: 0, vy: 0 });
    const fast = estimateVelocity(
      [
        { t: 0, x: 0, y: 0 },
        { t: 1, x: 1000, y: 0 },
      ],
      1,
    );
    expect(Math.hypot(fast.vx, fast.vy)).toBeCloseTo(FLING_MAX_SPEED);
  });
});

describe('GestureTracker', () => {
  it('one-finger drag emits grab, drags summing to the movement, then a fling release', () => {
    const { g, out } = setup();
    g.pointerDown(1, 100, 100, 0);
    const t = drag(g, 1, 100, 100, 150, -30, 0, 150);
    g.pointerUp(1, 250, 70, t);
    expect(out[0]).toEqual({ type: 'grab', x: 100, y: 100 });
    const sum = sumDrag(out);
    expect(sum.dx).toBeCloseTo(150);
    expect(sum.dy).toBeCloseTo(-30);
    const [release] = ofType(out, 'release');
    expect(release?.vx).toBeCloseTo(1000, -1); // 150 px in 0.15 s
    expect(release?.vy).toBeCloseTo(-200, -1);
    expect(ofType(out, 'tap')).toHaveLength(0);
  });

  it('a pause before lift-off gives no fling', () => {
    const { g, out } = setup();
    g.pointerDown(1, 0, 0, 0);
    const t = drag(g, 1, 0, 0, 300, 0, 0, 100);
    g.pointerUp(1, 300, 0, t + POINTER_STOPPED_MS + 20);
    expect(ofType(out, 'release')[0]).toEqual({ type: 'release', vx: 0, vy: 0 });
  });

  it('detects a tap, not a drag fling', () => {
    const { g, out } = setup();
    g.pointerDown(1, 50, 60, 0);
    g.pointerMove(1, 53, 62, 40);
    g.pointerUp(1, 53, 62, 80);
    expect(ofType(out, 'tap')).toEqual([{ type: 'tap', x: 50, y: 60 }]);
    expect(ofType(out, 'release')[0]).toEqual({ type: 'release', vx: 0, vy: 0 });
  });

  it('a press moving more than the slop is not a tap', () => {
    const { g, out } = setup();
    g.pointerDown(1, 0, 0, 0);
    g.pointerMove(1, TAP_SLOP_PX + 2, 0, 50);
    g.pointerMove(1, 0, 0, 100);
    g.pointerUp(1, 0, 0, 120);
    expect(ofType(out, 'tap')).toHaveLength(0);
  });

  it('a long press is a hold, not a tap', () => {
    const { g, out } = setup();
    g.pointerDown(1, 10, 10, 0);
    g.update(HOLD_MS - 1);
    expect(ofType(out, 'hold')).toHaveLength(0);
    g.update(HOLD_MS);
    g.update(HOLD_MS + 100);
    expect(ofType(out, 'hold')).toEqual([{ type: 'hold', x: 10, y: 10 }]);
    g.pointerUp(1, 10, 10, HOLD_MS + 200);
    expect(ofType(out, 'tap')).toHaveLength(0);
  });

  describe('hold (M4-02)', () => {
    const held = (out: readonly GestureIntent[]): number => ofType(out, 'hold').length;

    it('does not fire once the press moved, even if the finger comes back', () => {
      const { g, out } = setup();
      g.pointerDown(1, 10, 10, 0);
      g.pointerMove(1, 10 + TAP_SLOP_PX + 1, 10, 100);
      g.pointerMove(1, 10, 10, 200);
      g.update(HOLD_MS + 500);
      expect(held(out)).toBe(0);
      expect(g.press(300)).toBeNull();
    });

    it('tolerates a trembling finger and reports where it is', () => {
      const { g, out } = setup();
      g.pointerDown(1, 10, 10, 0);
      g.pointerMove(1, 14, 7, 100);
      g.update(HOLD_MS);
      expect(ofType(out, 'hold')).toEqual([{ type: 'hold', x: 14, y: 7 }]);
    });

    it('does not fire after a second finger, also when it is lifted again', () => {
      const { g, out } = setup();
      g.pointerDown(1, 10, 10, 0);
      g.pointerDown(2, 90, 90, 100);
      g.update(HOLD_MS + 100);
      g.pointerUp(2, 90, 90, HOLD_MS + 200);
      g.update(2 * HOLD_MS + 300);
      expect(held(out)).toBe(0);
    });

    it('does not fire after a cancel or an early lift', () => {
      const { g, out } = setup();
      g.pointerDown(1, 10, 10, 0);
      g.pointerCancel(1, 100);
      g.update(HOLD_MS + 100);
      g.pointerDown(1, 10, 10, 2000);
      g.pointerUp(1, 10, 10, 2100);
      g.update(2000 + 2 * HOLD_MS);
      expect(held(out)).toBe(0);
    });

    it('counts from when the page received the press, so a late lift is still a tap', () => {
      const { g, out } = setup();
      // A 700 ms frame: the press arrives late, the lift is still in the queue.
      g.pointerDown(1, 10, 10, 0, 700);
      g.update(710);
      g.pointerUp(1, 10, 10, 60);
      expect(held(out)).toBe(0);
      expect(ofType(out, 'tap')).toHaveLength(1);
      g.pointerDown(1, 10, 10, 2000, 2700);
      g.update(2700 + HOLD_MS);
      expect(held(out)).toBe(1);
    });

    it('press() follows the way to a hold, and ends with it', () => {
      const { g } = setup();
      expect(g.press(0)).toBeNull();
      g.pointerDown(1, 10, 20, 0);
      expect(g.press(HOLD_MS / 2)).toEqual({ x: 10, y: 20, progress: 0.5 });
      g.update(HOLD_MS);
      expect(g.press(HOLD_MS)).toBeNull();
    });
  });

  it('detects a double-tap; slow or distant second taps are single taps', () => {
    const fast = setup();
    fast.g.pointerDown(1, 100, 100, 0);
    fast.g.pointerUp(1, 100, 100, 60);
    fast.g.pointerDown(2, 105, 98, 60 + DOUBLE_TAP_INTERVAL_MS - 50);
    fast.g.pointerUp(2, 105, 98, 60 + DOUBLE_TAP_INTERVAL_MS);
    expect(ofType(fast.out, 'tap')).toHaveLength(1);
    expect(ofType(fast.out, 'doubleTap')).toHaveLength(1);

    const slow = setup();
    slow.g.pointerDown(1, 100, 100, 0);
    slow.g.pointerUp(1, 100, 100, 60);
    slow.g.pointerDown(2, 100, 100, 60 + DOUBLE_TAP_INTERVAL_MS + 50);
    slow.g.pointerUp(2, 100, 100, 60 + DOUBLE_TAP_INTERVAL_MS + 100);
    expect(ofType(slow.out, 'tap')).toHaveLength(2);
    expect(ofType(slow.out, 'doubleTap')).toHaveLength(0);

    const far = setup();
    far.g.pointerDown(1, 100, 100, 0);
    far.g.pointerUp(1, 100, 100, 60);
    far.g.pointerDown(2, 300, 100, 150);
    far.g.pointerUp(2, 300, 100, 200);
    expect(ofType(far.out, 'doubleTap')).toHaveLength(0);
  });

  it('a third quick tap starts a new pair instead of another double-tap', () => {
    const { g, out } = setup();
    for (let i = 0; i < 3; i++) {
      g.pointerDown(1, 0, 0, i * 150);
      g.pointerUp(1, 0, 0, i * 150 + 50);
    }
    expect(ofType(out, 'doubleTap')).toHaveLength(1);
    expect(ofType(out, 'tap')).toHaveLength(2);
  });

  it('pinch reports the distance ratio', () => {
    const { g, out } = setup();
    g.pointerDown(1, 100, 200, 0);
    g.pointerDown(2, 200, 200, 10);
    g.pointerMove(1, 50, 200, 30);
    g.pointerMove(2, 250, 200, 40);
    const scale = ofType(out, 'pinch').reduce((a, p) => a * p.scale, 1);
    expect(scale).toBeCloseTo(2); // 100 px -> 200 px apart
    const sum = sumDrag(out);
    expect(sum.dx).toBeCloseTo(0); // symmetric pinch: midpoint back where it started
    g.pointerUp(1, 50, 200, 50);
    g.pointerUp(2, 250, 200, 60);
    expect(ofType(out, 'tap')).toHaveLength(0);
    expect(ofType(out, 'release').at(-1)).toEqual({ type: 'release', vx: 0, vy: 0 });
  });

  it('2 -> 1 finger transition does not jump', () => {
    const { g, out } = setup();
    g.pointerDown(1, 100, 100, 0);
    g.pointerDown(2, 300, 100, 10);
    g.pointerMove(2, 320, 100, 30);
    g.pointerUp(1, 100, 100, 40);
    out.length = 0;
    g.pointerMove(2, 325, 103, 56);
    expect(ofType(out, 'drag')).toEqual([{ type: 'drag', dx: 5, dy: 3 }]);
    expect(ofType(out, 'pinch')).toHaveLength(0);
  });

  it('ignores a third pointer and unknown pointers', () => {
    const { g, out } = setup();
    g.pointerDown(1, 0, 0, 0);
    g.pointerDown(2, 100, 0, 0);
    g.pointerDown(3, 50, 50, 0);
    expect(g.pointerCount).toBe(2);
    g.pointerMove(3, 80, 80, 10);
    g.pointerMove(9, 80, 80, 10);
    expect(ofType(out, 'drag')).toHaveLength(0);
  });

  it('cancel gives no tap and no fling', () => {
    const { g, out } = setup();
    g.pointerDown(1, 0, 0, 0);
    drag(g, 1, 0, 0, 200, 0, 0, 80);
    g.pointerCancel(1, 80);
    expect(ofType(out, 'release')).toEqual([{ type: 'release', vx: 0, vy: 0 }]);
    expect(ofType(out, 'tap')).toHaveLength(0);
    expect(g.pointerCount).toBe(0);
  });
});

describe('a hold that keeps its pointer (holdDrags, M4-04)', () => {
  const held = () => {
    const t = setup();
    t.g.holdDrags = true;
    t.g.pointerDown(1, 100, 100, 0);
    t.g.update(HOLD_MS);
    return t;
  };

  it('moves are holdMove, not drag, and the lift is no fling and no tap', () => {
    const { g, out } = held();
    drag(g, 1, 100, 100, 160, 0, HOLD_MS, 160);
    g.pointerUp(1, 260, 100, HOLD_MS + 170);
    expect(ofType(out, 'drag')).toEqual([]);
    expect(ofType(out, 'holdMove').at(-1)).toMatchObject({ x: 260, y: 100 });
    expect(ofType(out, 'holdEnd')).toHaveLength(1);
    expect(ofType(out, 'tap')).toEqual([]);
    for (const r of ofType(out, 'release')) expect(r).toMatchObject({ vx: 0, vy: 0 });
  });

  it('a drag begun before the hold still turns the world', () => {
    const { g, out } = setup();
    g.holdDrags = true;
    g.pointerDown(1, 100, 100, 0);
    drag(g, 1, 100, 100, 80, 0, 0, 100);
    g.update(HOLD_MS + 200);
    expect(ofType(out, 'hold')).toEqual([]);
    expect(sumDrag(out).dx).toBeGreaterThan(50);
  });

  it('a second finger ends it and pinches from there', () => {
    const { g, out } = held();
    g.pointerDown(2, 200, 100, HOLD_MS + 50);
    expect(ofType(out, 'holdEnd')).toHaveLength(1);
    g.pointerMove(2, 300, 100, HOLD_MS + 80);
    expect(ofType(out, 'pinch').length).toBeGreaterThan(0);
    expect(ofType(out, 'holdMove')).toEqual([]);
    g.pointerUp(2, 300, 100, HOLD_MS + 90);
    g.pointerMove(1, 140, 100, HOLD_MS + 120);
    expect(ofType(out, 'holdMove')).toEqual([]);
    expect(ofType(out, 'holdEnd')).toHaveLength(1);
  });

  it('a cancelled pointer ends it', () => {
    const { g, out } = held();
    g.pointerCancel(1, HOLD_MS + 10);
    expect(ofType(out, 'holdEnd')).toHaveLength(1);
  });

  it('without it a hold leaves the pointer to the drag, as before', () => {
    const { g, out } = setup();
    g.pointerDown(1, 100, 100, 0);
    g.update(HOLD_MS);
    drag(g, 1, 100, 100, 80, 0, HOLD_MS, 100);
    g.pointerUp(1, 180, 100, HOLD_MS + 100);
    expect(ofType(out, 'hold')).toHaveLength(1);
    expect(sumDrag(out).dx).toBeGreaterThan(50);
    expect(ofType(out, 'holdMove')).toEqual([]);
    expect(ofType(out, 'holdEnd')).toEqual([]);
  });
});
