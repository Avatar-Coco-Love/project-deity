import { describe, expect, it } from 'vitest';
import { EffigyFlow, HINT_TEXT, REFUSAL_MS } from '../../src/ui/effigyFlow';
import type { CommandRejectionReason } from '../../src/shared/events';
import { rejectionText } from '../../src/ui/rejectionText';

const newFlow = (cost = 50) => new EffigyFlow<string>(() => cost);

describe('effigy flow', () => {
  it('hint, hold, confirm once, built', () => {
    const flow = newFlow();
    expect(flow.view(true)).toEqual({ kind: 'hint', text: HINT_TEXT });
    expect(flow.view(false).kind).toBe('none');
    flow.hold('hill', null, 0);
    expect(flow.view(true).kind).toBe('confirm');
    expect(flow.mark).toEqual({ place: 'hill', refused: false });
    expect(flow.confirm()).toBe('hill');
    // A second tap on the button sends nothing; the mark stays until the sim answers.
    expect(flow.confirm()).toBeNull();
    expect(flow.view(true).kind).toBe('none');
    expect(flow.mark).toEqual({ place: 'hill', refused: false });
    flow.answered(null, 10);
    expect(flow.mark).toBeNull();
  });

  it('a tap elsewhere or cancel closes the question; only that tap is used up', () => {
    const flow = newFlow();
    expect(flow.tap()).toBe(false);
    flow.hold('hill', null, 0);
    expect(flow.tap()).toBe(true);
    expect(flow.confirm()).toBeNull();
    expect(flow.tap()).toBe(false);
    flow.hold('hill', null, 0);
    flow.cancel();
    expect(flow.confirm()).toBeNull();
  });

  it('a refused place says why for a while and offers nothing', () => {
    const flow = newFlow();
    flow.hold('sea', 'ocean', 100);
    expect(flow.view(true)).toEqual({ kind: 'refusal', text: rejectionText('ocean', 50) });
    expect(flow.mark).toEqual({ place: 'sea', refused: true });
    expect(flow.confirm()).toBeNull();
    flow.update(100 + REFUSAL_MS - 1);
    expect(flow.view(true).kind).toBe('refusal');
    flow.update(100 + REFUSAL_MS);
    expect(flow.view(true).kind).toBe('hint');
    flow.hold('sea', 'ocean', 100);
    expect(flow.tap()).toBe(false);
    expect(flow.mark).toBeNull();
  });

  it('shows the refusal of the sim after a confirmation; a hold on nothing closes', () => {
    const flow = newFlow();
    flow.hold('hill', null, 0);
    flow.confirm();
    flow.hold('other', null, 5);
    expect(flow.mark?.place).toBe('hill');
    flow.answered('occupied', 10);
    expect(flow.view(false)).toEqual({ kind: 'refusal', text: rejectionText('occupied', 50) });
    flow.hold('hill', null, 20);
    flow.hold(null, null, 30);
    expect(flow.view(false).kind).toBe('none');
  });

  it('names the price in the question, and what is needed when faith is short', () => {
    const flow = newFlow(1500);
    flow.hold('hill', null, 0);
    expect(flow.view(false)).toEqual({
      kind: 'confirm',
      text: 'Raise an effigy here for 1,500 faith?',
    });
    flow.hold('hill', 'faith', 0);
    expect(flow.view(false)).toEqual({
      kind: 'refusal',
      text: 'Not enough faith. An effigy costs 1,500.',
    });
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
    const texts = Object.keys(all).map((r) => rejectionText(r as CommandRejectionReason, 9950));
    expect(new Set(texts).size).toBe(texts.length);
    for (const t of texts) expect(t.length).toBeLessThan(60);
  });
});
