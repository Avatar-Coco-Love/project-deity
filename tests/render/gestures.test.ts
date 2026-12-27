import { describe, expect, it } from 'vitest';
import { GLIDE, TAP, TWO_FINGERS } from '../../src/render/cameraFeel';
import {
  GestureTracker,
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
    expect(estimateVelocity(samples, 40 + GLIDE.restMs + 1)).toEqual({ vx: 0, vy: 0 });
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
    expect(Math.hypot(fast.vx, fast.vy)).toBeCloseTo(GLIDE.maxPxPerS);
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
    g.pointerUp(1, 300, 0, t + GLIDE.restMs + 20);
    expect(ofType(out, 'release')[0]).toMatchObject({ vx: 0, vy: 0 });
  });

  it('detects a tap, not a drag fling', () => {
    const { g, out } = setup();
    g.pointerDown(1, 50, 60, 0);
    g.pointerMove(1, 53, 62, 40);
    g.pointerUp(1, 53, 62, 80);
    expect(ofType(out, 'tap')).toEqual([{ type: 'tap', x: 50, y: 60 }]);
    expect(ofType(out, 'release')[0]).toMatchObject({ vx: 0, vy: 0 });
  });

  it('a press moving more than the slop is not a tap', () => {
    const { g, out } = setup();
    g.pointerDown(1, 0, 0, 0);
    g.pointerMove(1, TAP.slopPx + 2, 0, 50);
    g.pointerMove(1, 0, 0, 100);
    g.pointerUp(1, 0, 0, 120);
    expect(ofType(out, 'tap')).toHaveLength(0);
  });

  it('a long press is a hold, not a tap', () => {
    const { g, out } = setup();
    g.pointerDown(1, 10, 10, 0);
    g.update(TAP.holdMs - 1);
    expect(ofType(out, 'hold')).toHaveLength(0);
    g.update(TAP.holdMs);
    g.update(TAP.holdMs + 100);
    expect(ofType(out, 'hold')).toEqual([{ type: 'hold', x: 10, y: 10 }]);
    g.pointerUp(1, 10, 10, TAP.holdMs + 200);
    expect(ofType(out, 'tap')).toHaveLength(0);
  });

  describe('hold (M4-02)', () => {
    const held = (out: readonly GestureIntent[]): number => ofType(out, 'hold').length;

    it('does not fire once the press moved, even if the finger comes back', () => {
      const { g, out } = setup();
      g.pointerDown(1, 10, 10, 0);
      g.pointerMove(1, 10 + TAP.slopPx + 1, 10, 100);
      g.pointerMove(1, 10, 10, 200);
      g.update(TAP.holdMs + 500);
      expect(held(out)).toBe(0);
      expect(g.press(300)).toBeNull();
    });

    it('tolerates a trembling finger and reports where it is', () => {
      const { g, out } = setup();
      g.pointerDown(1, 10, 10, 0);
      g.pointerMove(1, 14, 7, 100);
      g.update(TAP.holdMs);
      expect(ofType(out, 'hold')).toEqual([{ type: 'hold', x: 14, y: 7 }]);
    });

    it('does not fire after a second finger, also when it is lifted again', () => {
      const { g, out } = setup();
      g.pointerDown(1, 10, 10, 0);
      g.pointerDown(2, 90, 90, 100);
      g.update(TAP.holdMs + 100);
      g.pointerUp(2, 90, 90, TAP.holdMs + 200);
      g.update(2 * TAP.holdMs + 300);
      expect(held(out)).toBe(0);
    });

    it('does not fire after a cancel or an early lift', () => {
      const { g, out } = setup();
      g.pointerDown(1, 10, 10, 0);
      g.pointerCancel(1, 100);
      g.update(TAP.holdMs + 100);
      g.pointerDown(1, 10, 10, 2000);
      g.pointerUp(1, 10, 10, 2100);
      g.update(2000 + 2 * TAP.holdMs);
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
      g.update(2700 + TAP.holdMs);
      expect(held(out)).toBe(1);
    });

    it('press() follows the way to a hold, and ends with it', () => {
      const { g } = setup();
      expect(g.press(0)).toBeNull();
      g.pointerDown(1, 10, 20, 0);
      expect(g.press(TAP.holdMs / 2)).toEqual({ x: 10, y: 20, progress: 0.5 });
      g.update(TAP.holdMs);
      expect(g.press(TAP.holdMs)).toBeNull();
    });
  });

  it('detects a double-tap; slow or distant second taps are single taps', () => {
    const fast = setup();
    fast.g.pointerDown(1, 100, 100, 0);
    fast.g.pointerUp(1, 100, 100, 60);
    fast.g.pointerDown(2, 105, 98, 60 + TAP.doubleMs - 50);
    fast.g.pointerUp(2, 105, 98, 60 + TAP.doubleMs);
    expect(ofType(fast.out, 'tap')).toHaveLength(1);
    expect(ofType(fast.out, 'doubleTap')).toHaveLength(1);

    const slow = setup();
    slow.g.pointerDown(1, 100, 100, 0);
    slow.g.pointerUp(1, 100, 100, 60);
    slow.g.pointerDown(2, 100, 100, 60 + TAP.doubleMs + 50);
    slow.g.pointerUp(2, 100, 100, 60 + TAP.doubleMs + 100);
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

  it('2 -> 1 finger transition does not jump', () => {
    const { g, out } = setup();
    g.pointerDown(1, 100, 100, 0);
    g.pointerDown(2, 300, 100, 10);
    g.pointerMove(2, 340, 100, 30);
    g.pointerUp(1, 100, 100, 40);
    out.length = 0;
    g.pointerMove(2, 345, 103, 56);
    expect(ofType(out, 'drag')).toEqual([
      { type: 'drag', x: 345, y: 103, dx: 5, dy: 3, isClear: true },
    ]);
    expect(ofType(out, 'fingers')).toHaveLength(0);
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
    expect(ofType(out, 'release')).toEqual([{ type: 'release', x: 200, y: 0, vx: 0, vy: 0 }]);
    expect(ofType(out, 'tap')).toHaveLength(0);
    expect(g.pointerCount).toBe(0);
  });
});

describe('a hold whose listener keeps its pointer (keepHold, M5-55)', () => {
  const setupKeeping = (keeps: boolean) => {
    const out: GestureIntent[] = [];
    const g = new GestureTracker((i) => {
      out.push(i);
      if (i.type === 'hold' && keeps) g.keepHold();
    });
    g.pointerDown(1, 100, 100, 0);
    g.update(TAP.holdMs);
    return { g, out };
  };

  it('moves are told with their time and do not drag; the lift says that it is one', () => {
    const { g, out } = setupKeeping(true);
    g.pointerMove(1, 180, 60, 600);
    g.pointerUp(1, 200, 50, 640);
    expect(ofType(out, 'drag')).toEqual([]);
    expect(ofType(out, 'holdMove')).toEqual([
      { type: 'holdMove', x: 180, y: 60, t: 600 },
      { type: 'holdMove', x: 200, y: 50, t: 640 },
    ]);
    expect(ofType(out, 'holdEnd')).toEqual([{ type: 'holdEnd', t: 640, isLift: true }]);
    expect(ofType(out, 'release')).toMatchObject([{ vx: 0, vy: 0 }]);
    expect(ofType(out, 'tap')).toEqual([]);
  });

  it('a second finger and a cancel end it, but are no lift', () => {
    const two = setupKeeping(true);
    two.g.pointerDown(2, 200, 200, 700);
    expect(ofType(two.out, 'holdEnd')).toEqual([{ type: 'holdEnd', t: 700, isLift: false }]);
    const lost = setupKeeping(true);
    lost.g.pointerCancel(1, 700);
    expect(ofType(lost.out, 'holdEnd')).toEqual([{ type: 'holdEnd', t: 700, isLift: false }]);
  });

  it('unless it is kept, the world is still dragged on after a hold', () => {
    const { g, out } = setupKeeping(false);
    g.pointerMove(1, 180, 60, 600);
    expect(ofType(out, 'drag')).toHaveLength(1);
    expect(ofType(out, 'holdMove')).toEqual([]);
    // Nor can it be kept once it is over, or before it is one.
    g.pointerUp(1, 180, 60, 700);
    g.pointerDown(1, 100, 100, 2000);
    g.keepHold();
    g.pointerMove(1, 180, 60, 2100);
    expect(ofType(out, 'drag')).toHaveLength(2);
  });
});

describe('a hold that keeps its pointer (holdDrags, M4-04)', () => {
  const held = () => {
    const t = setup();
    t.g.holdDrags = true;
    t.g.pointerDown(1, 100, 100, 0);
    t.g.update(TAP.holdMs);
    return t;
  };

  it('moves are holdMove, not drag, and the lift is no fling and no tap', () => {
    const { g, out } = held();
    drag(g, 1, 100, 100, 160, 0, TAP.holdMs, 160);
    g.pointerUp(1, 260, 100, TAP.holdMs + 170);
    expect(ofType(out, 'drag')).toEqual([]);
    expect(ofType(out, 'holdMove').at(-1)).toMatchObject({ x: 260, y: 100 });
    expect(ofType(out, 'holdEnd')).toHaveLength(1);
    expect(ofType(out, 'tap')).toEqual([]);
    for (const r of ofType(out, 'release')) expect(r).toMatchObject({ vx: 0, vy: 0 });
  });

  it('a finger that moves at once draws too, and never moves the camera (M5-54)', () => {
    const { g, out } = setup();
    g.holdDrags = true;
    g.pointerDown(1, 100, 100, 0);
    drag(g, 1, 100, 100, 80, 0, 0, TAP.drawMs - 20);
    g.update(TAP.drawMs - 1);
    expect(out.map((i) => i.type)).toEqual(['grab']);
    expect(g.press(TAP.drawMs - 1)).toBeNull();
    g.update(TAP.drawMs);
    expect(ofType(out, 'hold')).toEqual([{ type: 'hold', x: 180, y: 100 }]);
    drag(g, 1, 180, 100, 60, 0, TAP.drawMs, 80);
    g.pointerUp(1, 240, 100, TAP.drawMs + 90);
    expect(ofType(out, 'drag')).toEqual([]);
    expect(ofType(out, 'holdMove').length).toBeGreaterThan(0);
    expect(ofType(out, 'holdEnd')).toHaveLength(1);
  });

  it('two fingers that land one after the other only move the camera', () => {
    const { g, out } = setup();
    g.holdDrags = true;
    g.pointerDown(1, 100, 100, 0);
    g.pointerMove(1, 85, 100, 40);
    g.pointerDown(2, 200, 100, TAP.drawMs - 10);
    for (let t = 160; t < 700; t += 16) {
      g.pointerMove(1, 85 - t / 20, 100, t);
      g.pointerMove(2, 200 + t / 10, 100, t);
      g.update(t + 1);
    }
    g.pointerUp(2, 270, 100, 710);
    g.update(1500);
    g.pointerUp(1, 50, 100, 1510);
    expect(ofType(out, 'fingers').some((i) => i.scale > 1)).toBe(true);
    for (const type of ['hold', 'tap', 'holdMove'] as const) expect(ofType(out, type)).toEqual([]);
  });

  it('taps in a row are all taps: no flight, no zoom', () => {
    const { g, out } = setup();
    g.holdDrags = true;
    for (const t of [0, 150, 300]) {
      g.pointerDown(1, 100, 100, t);
      g.update(t + 20);
      g.pointerUp(1, 100, 100, t + 50);
    }
    expect(ofType(out, 'tap')).toHaveLength(3);
    expect(ofType(out, 'doubleTap')).toEqual([]);
    // A flick too short to draw does nothing.
    g.pointerDown(1, 100, 100, 1000);
    drag(g, 1, 100, 100, 90, 0, 1000, 60);
    g.pointerUp(1, 190, 100, 1070);
    expect(out.at(-1)).toMatchObject({ type: 'release', vx: 0, vy: 0 });
    expect(ofType(out, 'tap')).toHaveLength(3);
  });

  it('a second finger ends it and pinches from there', () => {
    const { g, out } = held();
    g.pointerDown(2, 200, 100, TAP.holdMs + 50);
    expect(ofType(out, 'holdEnd')).toHaveLength(1);
    g.pointerMove(2, 300, 100, TAP.holdMs + 80);
    g.pointerMove(2, 310, 100, TAP.holdMs + 85);
    g.update(TAP.holdMs + 86);
    expect(ofType(out, 'fingers').some((i) => i.scale > 1)).toBe(true);
    expect(ofType(out, 'holdMove')).toEqual([]);
    g.pointerUp(2, 310, 100, TAP.holdMs + 90);
    g.pointerMove(1, 140, 100, TAP.holdMs + 120);
    expect(ofType(out, 'holdMove')).toEqual([]);
    expect(ofType(out, 'holdEnd')).toHaveLength(1);
  });

  it('a cancelled pointer ends it', () => {
    const { g, out } = held();
    g.pointerCancel(1, TAP.holdMs + 10);
    expect(ofType(out, 'holdEnd')).toHaveLength(1);
  });

  it('without it a hold leaves the pointer to the drag, as before', () => {
    const { g, out } = setup();
    g.pointerDown(1, 100, 100, 0);
    g.update(TAP.holdMs);
    drag(g, 1, 100, 100, 80, 0, TAP.holdMs, 100);
    g.pointerUp(1, 180, 100, TAP.holdMs + 100);
    expect(ofType(out, 'hold')).toHaveLength(1);
    expect(sumDrag(out).dx).toBeGreaterThan(50);
    expect(ofType(out, 'holdMove')).toEqual([]);
    expect(ofType(out, 'holdEnd')).toEqual([]);
  });
});

describe('two fingers (M5-53)', () => {
  type Way = (share: number) => [ax: number, ay: number, bx: number, by: number];
  /** Two fingers along `way` (px from their places, 0..1), as a browser tells of them. */
  function play(way: Way, steps = 30, from = [150, 500, 260, 380] as const) {
    const { g, out } = setup();
    const [ax, ay, bx, by] = from;
    g.pointerDown(1, ax, ay, 0);
    g.pointerDown(2, bx, by, 0);
    for (let i = 1; i <= steps; i++) {
      const [px, py, qx, qy] = way(i / steps);
      g.pointerMove(1, ax + px, ay + py, i * 16);
      g.pointerMove(2, bx + qx, by + qy, i * 16);
      g.update(i * 16 + 1);
    }
    const all = ofType(out, 'fingers');
    const sum = (key: 'dx' | 'dy' | 'tilt' | 'twist'): number =>
      all.reduce((a, i) => a + i[key], 0);
    return {
      ...{ g, out, all, tilt: sum('tilt'), twist: sum('twist'), dx: sum('dx'), dy: sum('dy') },
      scale: all.reduce((a, i) => a * i.scale, 1),
    };
  }
  /** Both fingers turned about their middle by `rad`, and that far apart. */
  const turnedBy =
    (rad: number, wider = 1): Way =>
    (s) => {
      const [hx, hy] = [55, -60];
      const k = 1 + (wider - 1) * s;
      const [c, d] = [Math.cos(rad * s) * k, Math.sin(rad * s) * k];
      const [x, y] = [hx * c - hy * d - hx, hx * d + hy * c - hy];
      return [-x, -y, x, y];
    };

  it('a pinch only zooms, by the distance ratio less what was needed to begin', () => {
    const p = play(turnedBy(0, 2));
    const apart = Math.hypot(110, 120);
    expect(p.scale).toBeLessThan(2);
    expect(p.scale).toBeGreaterThan((2 * apart) / (apart + 2 * TWO_FINGERS.pinchPx));
    expect([p.tilt, p.twist]).toEqual([0, 0]);
    expect(p.all.every((i) => i.carries)).toBe(true);
    expect(play(turnedBy(0, 0.5)).scale).toBeLessThan(0.6);
  });

  it('a twist only turns, clockwise positive', () => {
    for (const rad of [0.8, -0.8]) {
      const p = play(turnedBy(rad));
      expect(p.twist / rad).toBeGreaterThan(0.7);
      expect(p.twist / rad).toBeLessThan(1);
      expect([p.tilt, p.scale]).toEqual([0, 1]);
    }
    // Across the seam of the angle, and all the way round.
    expect(play(turnedBy(4), 90).twist).toBeGreaterThan(3.7);
  });

  it('a slide of both up or down only tilts, sideways it moves the ground', () => {
    for (const steps of [1, 3, 30]) {
      const up = play((s) => [0, -120 * s, 0, -110 * s], steps + 1);
      expect(up.tilt).toBeGreaterThan(50);
      expect([up.twist, up.scale]).toEqual([0, 1]);
      expect(up.all.some((i) => i.carries)).toBe(false);
    }
    expect(play((s) => [4 * s, 120 * s, -4 * s, 120 * s]).tilt).toBeLessThan(-90);
    const side = play((s) => [120 * s, 10 * s, 115 * s, 12 * s]);
    expect([side.tilt, side.twist, side.scale]).toEqual([0, 0, 1]);
    expect(side.dx).toBeGreaterThan(90);
    expect(side.all.every((i) => i.carries && i.slides)).toBe(true);
  });

  it('a tilt is alone until a finger lifts; pinch, twist and slide join each other (M5-64)', () => {
    // First up, then far apart, then sideways and round.
    const later = (s: number, from: number): number => Math.max(0, s - from) / (1 - from);
    const tilt = play((s) => {
      const w = later(s, 0.3) * 120;
      return [-w, -100 * s, w, -100 * s - w];
    }, 60);
    expect(tilt.tilt).toBeGreaterThan(100);
    expect([tilt.scale, tilt.twist]).toEqual([1, 0]);
    expect(tilt.all.some((i) => i.carries || i.slides)).toBe(false);
    // Lifted and put down again they may mean something else.
    tilt.out.length = 0;
    tilt.g.pointerUp(1, 30, 400, 1000);
    tilt.g.pointerDown(1, 150, 500, 1010);
    for (let i = 1; i <= 10; i++) {
      tilt.g.pointerMove(1, 150 - 6 * i, 500 + 6 * i, 1010 + 16 * i);
      tilt.g.update(1011 + 16 * i);
    }
    expect(ofType(tilt.out, 'fingers').some((i) => i.scale > 1)).toBe(true);
    // A pinch that then goes up and down with the hand never tilts.
    const pinch = play((s) => {
      const w = Math.min(1, 3 * s) * 50;
      const y = -later(s, 0.3) * 200;
      return [-w, y + w, w, y - w];
    }, 60);
    expect(pinch.scale).toBeGreaterThan(1.3);
    expect(pinch.tilt).toBe(0);
    const slide = play((s) => {
      const w = later(s, 0.4) * 60;
      return [100 * s - w, w, 100 * s + w, -w];
    }, 60);
    expect(slide.dx).toBeGreaterThan(60);
    expect(slide.scale).toBeGreaterThan(1.2);
    expect(slide.all.some((i) => i.slides && i.scale !== 1)).toBe(true);
  });

  it('waits while none is clear: one finger may begin a tilt before the other (M5-64)', () => {
    const tilt = play((s) => [0, -140 * Math.max(0, s - 0.15), 0, -140 * s]);
    expect(tilt.tilt).toBeGreaterThan(50);
    expect(tilt.all.every((i) => i.scale === 1 && i.twist === 0 && !i.carries)).toBe(true);
    // A quick one: 460 px/s, the second finger 100 ms later, also if they part a little meanwhile.
    for (const part of [0, 6]) {
      const late = play((s) => [-part * s, -220 * Math.max(0, s - 0.21), part * s, -220 * s]);
      expect(late.tilt).toBeGreaterThan(80);
      expect(late.all.every((i) => i.scale === 1 && i.twist === 0 && !i.carries)).toBe(true);
    }
    // A pinch with one finger at rest, or a hand that goes up meanwhile, still is one.
    expect(play((s) => [0, 0, 90 * s, -90 * s]).scale).toBeGreaterThan(1.3);
    const moving = play((s) => [-60 * s, 20 * s, 60 * s, -100 * s]);
    expect(moving.scale).toBeGreaterThan(1.3);
    expect(moving.tilt).toBe(0);
  });

  it('nothing begins before its own dead zone', () => {
    const f = TWO_FINGERS;
    expect(play((s) => [0, 0, (f.pinchPx - 1) * s, 0]).all).toEqual([]);
    expect(play(turnedBy(((f.twistDeg - 0.5) * Math.PI) / 180)).all).toEqual([]);
    expect(play((s) => [0, -(f.tiltPx - 1) * s, 0, -(f.tiltPx - 1) * s]).all).toEqual([]);
    // One finger that rests is no tilt.
    expect(play((s) => [0, 0, 0, 90 * s]).tilt).toBe(0);
  });

  it('several go on at once if each is clear, a trembling one does not join in', () => {
    const both = play(turnedBy(0.9, 1.8));
    expect(both.scale).toBeGreaterThan(1.4);
    expect(both.twist).toBeGreaterThan(0.5);
    const pinch = play(turnedBy(((TWO_FINGERS.twistDeg + 3) * Math.PI) / 180, 2));
    expect(pinch.twist).toBe(0);
    expect(pinch.scale).toBeGreaterThan(1.6);
  });

  it('a gesture begins with no jump: what is told grows from nothing', () => {
    for (const way of [turnedBy(0, 2), turnedBy(1), ((s) => [0, -90 * s, 0, -90 * s]) as Way]) {
      const [first] = play(way, 90).all;
      expect(Math.abs((first?.scale ?? 1) - 1)).toBeLessThan(0.02);
      expect(Math.abs(first?.twist ?? 0)).toBeLessThan(0.02);
      expect(Math.abs(first?.tilt ?? 0)).toBeLessThan(2);
    }
  });

  it('nothing jumps when fingers are lifted, put back, swapped or lost', () => {
    const { g, out } = play(turnedBy(0.5, 1.5));
    const calm = (): void => {
      for (const i of out) {
        if (i.type === 'drag') expect(Math.hypot(i.dx, i.dy)).toBeLessThan(5);
        if (i.type === 'fingers') expect([i.scale, i.twist, i.tilt]).toEqual([1, 0, 0]);
        if (i.type === 'release') expect([i.vx, i.vy]).toEqual([0, 0]);
      }
      out.length = 0;
    };
    const at = (id: number): [number, number] => (id === 1 ? [130, 520] : [300, 330]);
    g.pointerMove(1, ...at(1), 600);
    g.pointerMove(2, ...at(2), 600);
    g.update(600);
    out.length = 0;
    // 2 -> 1, the other one stays; then a third finger far away takes its place.
    g.pointerUp(1, ...at(1), 610);
    g.pointerMove(2, 302, 331, 620);
    calm();
    g.pointerDown(3, 40, 800, 630);
    g.pointerMove(3, 42, 801, 640);
    g.update(641);
    calm();
    // Swapped: the first of the two goes, another comes.
    g.pointerUp(2, 302, 331, 650);
    g.pointerDown(4, 350, 100, 655);
    g.pointerMove(3, 43, 803, 660);
    g.pointerMove(4, 351, 102, 660);
    g.update(661);
    calm();
    g.pointerCancel(4, 670);
    g.pointerMove(3, 45, 804, 680);
    g.pointerCancel(3, 690);
    calm();
    expect(g.pointerCount).toBe(0);
  });

  it('the last finger of a pinch that leaves a moment later does not fling', () => {
    const { g, out } = play(turnedBy(0, 2));
    g.pointerUp(1, 95, 560, 490);
    g.pointerMove(2, 330, 300, 500);
    g.pointerMove(2, 350, 260, 510);
    g.pointerUp(2, 350, 260, 512);
    expect(ofType(out, 'release')).toMatchObject([{ vx: 0, vy: 0 }]);
  });
});

describe('double tap and slide (M5-53)', () => {
  const secondPress = () => {
    const t = setup();
    t.g.pointerDown(1, 100, 100, 0);
    t.g.pointerUp(1, 100, 100, 60);
    expect(ofType(t.out, 'tap')).toHaveLength(1);
    t.g.pointerDown(1, 104, 98, 160);
    t.out.length = 0;
    return t;
  };

  it('zooms by how far it goes up or down, from where it became clear, and flings nothing', () => {
    const { g, out } = secondPress();
    for (let i = 1; i <= 20; i++) g.pointerMove(1, 104, 98 + 10 * i, 160 + 16 * i);
    g.pointerUp(1, 104, 298, 490);
    g.update(2000);
    const zoom = ofType(out, 'slideZoom');
    expect(zoom[0]).toEqual({ type: 'slideZoom', x: 104, y: 98, dy: 0 });
    expect(zoom.reduce((a, i) => a + i.dy, 0)).toBe(180);
    expect(out.map((i) => i.type)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/^(drag|tap|doubleTap|hold)$/)]),
    );
    expect(ofType(out, 'release')).toMatchObject([{ vx: 0, vy: 0 }]);
    // The next tap is a first one again.
    g.pointerDown(1, 104, 298, 2100);
    g.pointerUp(1, 104, 298, 2150);
    expect(ofType(out, 'tap')).toHaveLength(1);
  });

  it('held still it is no hold, with a power on neither, and can still slide', () => {
    const { g, out } = secondPress();
    g.holdDrags = true;
    g.pointerMove(1, 106, 98, 200);
    g.update(160 + TAP.holdMs);
    expect(g.press(700)).toBeNull();
    expect(out).toEqual([]);
    g.pointerMove(1, 104, 150, 700);
    g.pointerMove(1, 104, 190, 716);
    g.pointerUp(1, 104, 190, 800);
    expect(out.map((i) => i.type)).toEqual(['slideZoom', 'slideZoom', 'release']);
  });

  it('a second finger makes two fingers of it', () => {
    const { g, out } = secondPress();
    g.pointerMove(1, 104, 150, 200);
    g.pointerDown(2, 250, 150, 210);
    g.pointerMove(2, 300, 150, 220);
    g.pointerMove(2, 320, 150, 236);
    g.update(240);
    expect(ofType(out, 'fingers').some((i) => i.scale > 1)).toBe(true);
  });
});
