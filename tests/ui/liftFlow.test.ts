import { describe, expect, it } from 'vitest';
import type { Command } from '../../src/shared/commands';
import type { CommandRejectionReason } from '../../src/shared/events';
import type { EntityId, SurfacePoint } from '../../src/shared/types';
import type { Held } from '../../src/sim/hand';
import type { Point } from '../../src/ui/fanLayout';
import { REFUSAL_MS } from '../../src/ui/effigyFlow';
import { LIFT, LiftFlow, type LiftScreen, panLimitM } from '../../src/ui/liftFlow';

const BREN = { kind: 'person', id: 7 as EntityId, name: 'Bren' } as const;
const HELD = { kind: 'person', person: BREN.id } as const;
const SCREEN: LiftScreen = { width: 400, height: 800, cancel: { x: 200, y: 750 } };
const HER: Point = { x: 204, y: 396 };

/** A page on which the ground is what the finger points at: `x` and `y` of it are px. */
function page() {
  const sent: Command[] = [];
  let water = Infinity;
  /** Bren is lost, and home is this far right of the page; its sign is at `sign`. */
  let home = Infinity;
  let sign: Point | null = null;
  let isKnown = true;
  let asked = 0;
  let nowMs = 1000;
  const refusalAt = (at: SurfacePoint): CommandRejectionReason | null | undefined => {
    asked++;
    if (!isKnown) return undefined;
    return at.x > water ? 'lake' : null;
  };
  const flow = new LiftFlow({
    under: ({ x, y }) => (Math.hypot(x - HER.x, y - HER.y) < 24 ? BREN : null),
    placeOf: () => HER,
    groundAt: ({ x, y }) => (y < 100 ? null : { x, y, z: 0 }),
    homeAt: (_, { x, y }) =>
      sign && Math.hypot(x - sign.x, y - sign.y) <= LIFT.signPx ? { x: home, y: 0, z: 0 } : null,
    isHome: (_, at) => at.x >= home,
    refusalAt: (_, at) => refusalAt(at),
    send: (c) => sent.push(c),
  });
  return {
    flow,
    sent,
    asked: () => asked,
    lake: (from: number) => (water = from),
    lost: (from: number, at: Point | null = null) => ([home, sign] = [from, at]),
    known: (is: boolean) => (isKnown = is),
    now: () => nowMs,
    /** A frame of a sixtieth of a second; `held`: what the sim says. */
    frame: (held: Held | null = HELD) => {
      nowMs += 1000 / 60;
      return flow.update(nowMs, 1 / 60, held, SCREEN);
    },
  };
}
/** Bren hangs in the hand, over the finger at (200, 400). */
const carrying = () => {
  const p = page();
  p.flow.press({ x: 200, y: 400 }, true);
  p.flow.lift({ x: 200, y: 400 });
  p.frame();
  return p;
};

describe('the finger that lifts (M5-58)', () => {
  it('shows at once who will rise, and lifts nobody else', () => {
    const { flow, sent } = page();
    flow.press({ x: 210, y: 402 }, true);
    expect(flow.aim).toEqual(BREN);
    expect(flow.carried).toBeNull();
    expect(sent).toEqual([]);
    expect(flow.lift({ x: 210, y: 402 })).toBe(true);
    expect(flow.aim).toBeNull();
    expect(flow.carried).toEqual(BREN);
    expect(sent).toEqual([{ type: 'LiftPerson', person: BREN.id }]);
  });

  it('means the ground where nobody is, also if somebody walks there later', () => {
    const { flow, sent } = page();
    flow.press({ x: 60, y: 600 }, true);
    expect(flow.aim).toBeNull();
    // The same press, now on somebody.
    flow.press({ x: 204, y: 396 }, true);
    expect(flow.lift({ x: 204, y: 396 })).toBe(false);
    expect(sent).toEqual([]);
    // On a slow frame the hold comes before any press was seen.
    flow.press(null, true);
    expect(flow.lift({ x: 204, y: 396 })).toBe(true);
  });

  it('leaves alone a tap, a drag and a finger with a power on', () => {
    const { flow, sent } = page();
    flow.press({ x: 200, y: 400 }, true);
    flow.press(null, true);
    expect(flow.aim).toBeNull();
    flow.press({ x: 200, y: 400 }, false);
    expect(flow.aim).toBeNull();
    expect(sent).toEqual([]);
  });

  it('carries them over the finger, from where they stood', () => {
    const { flow, sent, frame, now } = carrying();
    // Nobody jumps because a finger is not quite on them.
    expect(flow.hanging).toEqual({ what: BREN, at: { ...HER, z: 0 }, isDown: false });
    flow.move({ x: 100, y: 300 });
    frame();
    const over = { x: 100, y: 300 - LIFT.overPx, z: 0 };
    expect(flow.landing).toEqual({ at: over, refused: false });
    flow.release(now());
    expect(sent.at(-1)).toEqual({ type: 'SetDownPerson', position: over });
    // They come down where they hang until the sim has them there.
    expect(flow.carried).toBeNull();
    expect(flow.hanging).toEqual({ what: BREN, at: over, isDown: true });
    frame();
    expect(flow.hanging).not.toBeNull();
    frame(null);
    expect(flow.hanging).toBeNull();
  });

  it('carries a tree the same way, with the commands of trees (M5-59)', () => {
    const FIR = { kind: 'tree', id: 70, name: 'Tree' } as const;
    const sent: Command[] = [];
    const asked: string[] = [];
    const flow = new LiftFlow({
      ...{ under: () => FIR, placeOf: () => HER, groundAt: ({ x, y }) => ({ x, y, z: 0 }) },
      ...{ homeAt: () => null, isHome: ({ kind }, at) => kind === 'tree' && at.x > 300 },
      refusalAt: ({ kind }) => (asked.push(kind), null),
      send: (c) => sent.push(c),
    });
    const frame = (t: number) => flow.update(t, 0.016, { kind: 'tree', tree: 70 }, SCREEN);
    expect(flow.lift({ x: 200, y: 400 })).toBe(true);
    frame(1000);
    flow.move({ x: 320, y: 400 });
    frame(1016);
    expect(flow.hanging?.what).toEqual(FIR);
    flow.release(1032);
    const position = { x: 320, y: 400 - LIFT.overPx, z: 0 };
    expect(sent).toEqual([
      { type: 'LiftTree', tree: 70 },
      { type: 'SetDownTree', position },
    ]);
    expect(new Set(asked)).toEqual(new Set(['tree']));
    // Let go on the way back it is put back.
    flow.update(1048, 0.016, null, SCREEN);
    flow.press(null, true);
    flow.lift({ x: 200, y: 400 });
    frame(1064);
    flow.cancel();
    expect(sent.at(-1)).toEqual({ type: 'SetDownTree', position: null });
  });

  it('goes on alone if both commands came in one tick', () => {
    const { flow, now, frame } = page();
    flow.lift({ x: 200, y: 400 });
    flow.release(now());
    for (let t = 0; t < LIFT.patienceMs + 50; t += 16) frame(null);
    expect(flow.hanging).toBeNull();
  });

  it('says where they cannot stand, before and after letting go', () => {
    const { flow, lake, frame, now } = carrying();
    lake(250);
    flow.move({ x: 320, y: 420 });
    for (let i = 0; i < 12; i++) frame();
    expect(flow.landing?.refused).toBe(true);
    expect(flow.view).toEqual({ kind: 'refusal', text: 'Nobody can stand in a lake.' });
    flow.release(now());
    flow.refused(false, 'lake', now());
    expect(flow.hanging).toBeNull();
    expect(flow.view.kind === 'refusal' && flow.view.text).toMatch(/lake\. Bren is back/);
    for (let t = 0; t < REFUSAL_MS + 50; t += 16) frame(null);
    expect(flow.view).toEqual({ kind: 'none' });
  });

  it('asks the sim only now and then', () => {
    const { flow, asked, frame } = carrying();
    for (let i = 0; i < 60; i++) {
      flow.move({ x: 200 + i, y: 400 });
      frame();
    }
    expect(asked()).toBeLessThanOrEqual(1000 / LIFT.askMs + 1);
  });

  it('puts them back: on the place for it, by Escape or a second finger, or when the sim says no', () => {
    const over = carrying();
    over.flow.move({ x: 215, y: 730 });
    // On the way there the camera stands still.
    expect(over.frame()).toBeNull();
    expect(over.flow.isOverCancel).toBe(true);
    expect(over.flow.landing).toBeNull();
    expect(over.flow.view).toMatchObject({ kind: 'hint' });
    over.flow.release(over.now());
    const other = carrying();
    other.flow.cancel();
    for (const { sent, flow } of [over, other]) {
      expect(sent.at(-1)).toEqual({ type: 'SetDownPerson', position: null });
      expect(flow.carried ?? flow.hanging).toBeNull();
    }
    const { flow, now } = carrying();
    flow.refused(true, 'gone', now());
    expect(flow.carried).toBeNull();
    expect(flow.view).toEqual({ kind: 'refusal', text: 'Bren is in the hut now.' });
    // Whoever is gone from the hand for any reason is not drawn there.
    const gone = carrying();
    gone.frame(null);
    expect(gone.flow.carried ?? gone.flow.hanging).toBeNull();
  });

  it('moves the camera at the edges, the faster the nearer', () => {
    const { flow, frame } = carrying();
    expect(frame()).toBeNull();
    const at = (x: number, y: number) => {
      flow.move({ x, y });
      return frame() ?? { x: 0, y: 0 };
    };
    expect(at(395, 400).x).toBeLessThan(at(370, 400).x);
    expect(at(370, 400).x).toBeLessThan(0);
    expect(at(5, 400).x).toBeGreaterThan(0);
    // They hang over the finger: the upper edge is theirs.
    expect(at(200, 70).y).toBeGreaterThan(0);
    expect(at(60, 790).y).toBeLessThan(0);
    expect(at(395, 400).x).toBeGreaterThan(-LIFT.panPxS / 30);
  });

  it('says that whoever is lost is home, wherever that is (M5-58)', () => {
    const { flow, lost, lake, frame, now, sent } = carrying();
    lost(300);
    flow.move({ x: 290, y: 500 });
    frame();
    expect(flow.isHome).toBe(false);
    expect(flow.view).toEqual({ kind: 'none' });
    flow.move({ x: 310, y: 500 });
    frame();
    expect(flow.isHome).toBe(true);
    expect(flow.view).toEqual({ kind: 'hint', text: 'Let go: Bren is home.' });
    // Never where they cannot stand.
    lake(305);
    for (let t = 0; t < LIFT.restMs + 50; t += 16) frame();
    expect(flow.isHome).toBe(false);
    expect(flow.view.kind).toBe('refusal');
    // The sign of the village counts under the finger, and under them.
    lake(Infinity);
    lost(300, { x: 100, y: 300 });
    for (const y of [300 + LIFT.signPx - 1, 300 + LIFT.overPx]) {
      flow.move({ x: 100, y });
      for (let i = 0; i < 12; i++) frame();
      expect(flow.isHome).toBe(true);
    }
    flow.release(now());
    expect(sent.at(-1)).toMatchObject({ position: { x: 300 } });
  });

  it('is not sent home by a village behind them while the finger only rests', () => {
    const { flow, lost, frame } = carrying();
    lost(300, { x: 200, y: 390 });
    flow.move({ x: 205, y: 401 });
    frame();
    expect(flow.isHome).toBe(false);
  });

  it('asks again soon if the answer is not known yet, and hardly while nothing moves', () => {
    const { flow, known, lake, asked, frame } = carrying();
    flow.move({ x: 320, y: 420 });
    lake(250);
    known(false);
    for (let i = 0; i < 12; i++) frame();
    expect(flow.landing?.refused).toBe(false);
    known(true);
    frame();
    expect(flow.landing?.refused).toBe(true);
    // The scene hands out the same place as long as neither finger nor camera moves.
    const same = { x: 1, y: 1, z: 0 };
    const still = new LiftFlow({
      ...{ under: () => BREN, placeOf: () => HER, groundAt: () => same, homeAt: () => null },
      ...{ isHome: () => false, send: () => undefined },
      refusalAt: () => (count++, null),
    });
    let count = 0;
    still.lift({ x: 200, y: 400 });
    for (let t = 1000; t < 2900; t += 16) still.update(t, 0.016, HELD, SCREEN);
    expect(count).toBe(2);
    expect(asked()).toBeGreaterThan(0);
  });

  it('moves the camera on no faster than one can follow, whatever a frame takes', () => {
    expect(panLimitM(60, 1 / 60) * 60).toBeCloseTo(36);
    expect(panLimitM(5, 1 / 60) * 60).toBeCloseTo(LIFT.panLeastMS);
    expect(panLimitM(60, 3)).toBeCloseTo(3.6);
  });

  it('keeps them over the last ground when the finger points at the sky', () => {
    const { flow, frame } = carrying();
    flow.move({ x: 200, y: 200 });
    frame();
    const last = flow.hanging?.at;
    flow.move({ x: 200, y: 120 });
    frame();
    expect(flow.hanging?.at).toEqual(last);
  });
});
