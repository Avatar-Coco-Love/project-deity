import { describe, expect, it } from 'vitest';
import type { ShapeLandKind } from '../../src/shared/commands';
import type { CommandRejectionReason } from '../../src/shared/events';
import { REFUSAL_MS } from '../../src/ui/effigyFlow';
import { shapeRejectionText } from '../../src/ui/rejectionText';
import { DAB_MS, SETTLE_MS, ShapeFlow } from '../../src/ui/shapeFlow';

function setup() {
  const s = {
    reason: null as CommandRejectionReason | null,
    cast: [] as string[],
    picks: 0,
  };
  const flow = new ShapeFlow<string>({
    cost: 5,
    pick: (x, y) => {
      s.picks++;
      return x < 0 ? null : `${x},${y}`;
    },
    check: () => s.reason,
    cast: (kind, place) => s.cast.push(`${kind}@${place}`),
  });
  return { s, flow };
}

describe('ShapeFlow', () => {
  it('one power at a time, or none', () => {
    const { flow } = setup();
    flow.use('raiseLand');
    flow.use('lowerLand');
    expect(flow.power).toBe('lowerLand');
    flow.use(null);
    expect(flow.power).toBeNull();
  });

  it('one dab at a chosen place, nothing more, and only with a power on (M5-55)', () => {
    const { s, flow } = setup();
    flow.dab('hill');
    flow.update(0, true);
    expect(s.cast).toEqual([]);
    flow.use('raiseLand');
    flow.dab('hill');
    for (let t = 0; t < 3000; t += 16) {
      flow.update(t, true);
      if (s.cast.length > 0) flow.answered('raiseLand', null, t);
    }
    expect(s.cast).toEqual(['raiseLand@hill']);
    expect(flow.power).toBe('raiseLand');
  });

  it('without a power a hold does nothing', () => {
    const { s, flow } = setup();
    flow.start(1, 1, 0);
    flow.update(0, true);
    expect(s.cast).toEqual([]);
    expect(flow.brush).toBeNull();
  });

  it('casts at once, then at a fixed pace, never before the answer', () => {
    const { s, flow } = setup();
    flow.use('raiseLand');
    flow.start(1, 1, 1000);
    flow.update(1000, true);
    expect(s.cast).toEqual(['raiseLand@1,1']);
    flow.update(5000, true); // the sim is slow, or asleep
    expect(s.cast).toHaveLength(1);
    flow.answered('raiseLand', null, 5000);
    flow.update(5000, true);
    expect(s.cast).toHaveLength(2);
    flow.answered('raiseLand', null, 5010);
    flow.update(5000 + DAB_MS - 1, true);
    expect(s.cast).toHaveLength(2);
    flow.update(5000 + DAB_MS, true);
    expect(s.cast).toHaveLength(3);
  });

  it('a tap is one dab, also right after another, and none without a power', () => {
    const { s, flow } = setup();
    flow.tap(1, 1);
    flow.use('raiseLand');
    flow.update(0, true);
    expect(s.cast).toEqual([]);
    flow.tap(1, 1);
    flow.update(10, true);
    flow.answered('raiseLand', null, 20);
    flow.tap(2, 2);
    flow.update(30, true);
    expect(s.cast).toEqual(['raiseLand@1,1']);
    for (let t = 10 + DAB_MS; t < 2000; t += 16) {
      flow.update(t, true);
      flow.answered('raiseLand', null, t);
    }
    expect(s.cast).toEqual(['raiseLand@1,1', 'raiseLand@2,2']);
    expect(flow.brush).toBeNull();
  });

  it('a tap that waits is forgotten with its power', () => {
    const { s, flow } = setup();
    flow.use('raiseLand');
    flow.tap(1, 1);
    flow.use('lowerLand');
    flow.update(0, true);
    expect(s.cast).toEqual([]);
  });

  it('a refused tap says why', () => {
    const { s, flow } = setup();
    flow.use('raiseLand');
    s.reason = 'fog';
    flow.tap(1, 1);
    flow.update(0, true);
    expect(s.cast).toEqual([]);
    expect(flow.view(true)).toEqual({
      kind: 'refusal',
      text: shapeRejectionText('raiseLand', 'fog', 5),
    });
  });

  it('waits for the ground to be drawn, but not forever', () => {
    const { s, flow } = setup();
    flow.use('raiseLand');
    flow.start(1, 1, 0);
    flow.update(0, true);
    flow.answered('raiseLand', null, 10);
    flow.update(DAB_MS + SETTLE_MS - 1, false);
    expect(s.cast).toHaveLength(1);
    flow.update(DAB_MS + SETTLE_MS, false);
    expect(s.cast).toHaveLength(2);
  });

  it('a still finger keeps its place; a moved one is looked up again', () => {
    const { s, flow } = setup();
    flow.use('lowerLand');
    flow.start(1, 1, 0);
    for (let t = 0; t < 2000; t += 16) {
      flow.update(t, true);
      flow.answered('lowerLand', null, t);
    }
    expect(s.picks).toBe(1);
    flow.move(7, 8);
    flow.update(2100, true);
    expect(s.picks).toBe(2);
    expect(flow.brush).toEqual({ place: '7,8', kind: 'lowerLand', refused: false });
    expect(s.cast.at(-1)).toBe('lowerLand@7,8');
  });

  it('nothing is cast off the planet or after the finger is gone', () => {
    const { s, flow } = setup();
    flow.use('raiseLand');
    flow.start(-1, 0, 0);
    flow.update(0, true);
    expect(s.cast).toEqual([]);
    flow.move(3, 3);
    flow.end();
    flow.update(1000, true);
    expect(s.cast).toEqual([]);
    expect(flow.brush).toBeNull();
  });

  it('a refusal stays put while the finger rests on it, goes with the next dab', () => {
    const { s, flow } = setup();
    flow.use('raiseLand');
    s.reason = 'faith';
    flow.start(1, 1, 0);
    const texts = new Set<string>();
    for (let t = 0; t < 3 * REFUSAL_MS; t += 16) {
      flow.update(t, true);
      texts.add(JSON.stringify(flow.view(true)));
    }
    expect(texts.size).toBe(1);
    expect(s.cast).toEqual([]);
    expect(flow.brush?.refused).toBe(true);
    s.reason = null;
    const t = 3 * REFUSAL_MS + DAB_MS;
    flow.update(t, true);
    flow.answered('raiseLand', null, t);
    expect(flow.view(true)).toEqual({ kind: 'none' });
    expect(flow.brush?.refused).toBe(false);
  });

  it('a refusal by the sim itself is shown too, and fades', () => {
    const { flow } = setup();
    flow.use('raiseLand');
    flow.start(1, 1, 0);
    flow.update(0, true);
    flow.answered('raiseLand', 'occupied', 50);
    flow.end();
    flow.update(60, true);
    expect(flow.view(false)).toMatchObject({ kind: 'refusal' });
    flow.update(50 + REFUSAL_MS, true);
    expect(flow.view(false)).toEqual({ kind: 'none' });
  });

  it('the hint tells how, until the first dab', () => {
    const { flow } = setup();
    flow.use('lowerLand');
    expect(flow.view(true)).toEqual({
      kind: 'hint',
      text: 'Tap land to lower it, or draw with one finger. Two fingers move the view.',
    });
    expect(flow.view(false)).toEqual({ kind: 'none' });
    flow.start(1, 1, 0);
    flow.update(0, true);
    flow.answered('lowerLand', null, 10);
    flow.end();
    expect(flow.view(true)).toEqual({ kind: 'none' });
  });

  it('every refusal has a short text of its own', () => {
    const all: Record<CommandRejectionReason, true> = {
      invalid: true,
      notReady: true,
      fog: true,
      ocean: true,
      lake: true,
      river: true,
      steep: true,
      occupied: true,
      noEffigy: true,
      rank: true,
      limit: true,
      full: true,
      faith: true,
      gone: true,
      far: true,
      cutOff: true,
    };
    for (const kind of ['raiseLand', 'lowerLand'] satisfies ShapeLandKind[]) {
      const texts = Object.keys(all).map((r) =>
        shapeRejectionText(kind, r as CommandRejectionReason, 5),
      );
      expect(new Set(texts).size).toBe(texts.length);
      for (const t of texts) expect(t.length).toBeLessThan(60);
    }
  });
});
