import { describe, expect, it } from 'vitest';
import { EffigyFlow, HINT_TEXT, REFUSAL_MS } from '../../src/ui/effigyFlow';
import { REJECTION_TEXT } from '../../src/ui/rejectionText';

describe('effigy flow', () => {
  it('hint, hold, confirm once, built', () => {
    const flow = new EffigyFlow<string>();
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
    const flow = new EffigyFlow<string>();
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
    const flow = new EffigyFlow<string>();
    flow.hold('sea', 'ocean', 100);
    expect(flow.view(true)).toEqual({ kind: 'refusal', text: REJECTION_TEXT.ocean });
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
    const flow = new EffigyFlow<string>();
    flow.hold('hill', null, 0);
    flow.confirm();
    flow.hold('other', null, 5);
    expect(flow.mark?.place).toBe('hill');
    flow.answered('occupied', 10);
    expect(flow.view(false)).toEqual({ kind: 'refusal', text: REJECTION_TEXT.occupied });
    flow.hold('hill', null, 20);
    flow.hold(null, null, 30);
    expect(flow.view(false).kind).toBe('none');
  });

  it('every refusal has a short text of its own', () => {
    const texts = Object.values(REJECTION_TEXT);
    expect(new Set(texts).size).toBe(texts.length);
    for (const t of texts) expect(t.length).toBeLessThan(60);
  });
});
