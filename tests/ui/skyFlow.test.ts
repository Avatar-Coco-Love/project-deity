import { describe, expect, it } from 'vitest';
import type { SkyMiracleKind } from '../../src/shared/commands';
import type { CommandRejectionReason } from '../../src/shared/events';
import { REFUSAL_MS } from '../../src/ui/effigyFlow';
import { SkyFlow } from '../../src/ui/skyFlow';

function setup() {
  const s = { reason: null as CommandRejectionReason | null, cast: [] as [string, string][] };
  const flow = new SkyFlow<string>({
    check: () => s.reason,
    cast: (kind, place) => s.cast.push([kind, place]),
  });
  return { s, flow };
}

describe('SkyFlow (M5-37)', () => {
  it('sends at once, as often as it is tapped, and asks nothing', () => {
    const { s, flow } = setup();
    flow.send('lightning', 'hill', 0);
    flow.send('lightning', 'hill', 10);
    flow.send('rain', null, 20);
    expect(s.cast).toEqual([
      ['lightning', 'hill'],
      ['lightning', 'hill'],
    ]);
    expect([flow.view.kind, flow.mark]).toEqual(['none', null]);
  });

  it('says why not, marks the place, and forgets it after a while or with the next use', () => {
    const { s, flow } = setup();
    s.reason = 'limit';
    flow.send('rain', 'hill', 100);
    expect(s.cast).toEqual([]);
    expect(flow.view).toEqual({ kind: 'refusal', text: 'It is already raining here.' });
    expect(flow.mark).toEqual({ place: 'hill', refused: true });
    flow.update(99 + REFUSAL_MS);
    expect(flow.view.kind).toBe('refusal');
    flow.update(100 + REFUSAL_MS);
    expect([flow.view.kind, flow.mark]).toEqual(['none', null]);
    flow.send('rain', 'hill', 0);
    flow.used();
    expect(flow.view.kind).toBe('none');
  });

  it('a refusal by the sim has no place', () => {
    const { flow } = setup();
    flow.refused('lightning', 'faith', 0);
    expect(flow.view).toEqual({
      kind: 'refusal',
      text: 'Not enough faith. Lightning costs 10.',
    });
    expect(flow.mark).toBeNull();
  });

  it('has words for every reason', () => {
    const { s, flow } = setup();
    const reasons = ['invalid', 'fog', 'noEffigy', 'notReady', 'faith', 'limit', 'full'] as const;
    for (const kind of ['rain', 'lightning'] as SkyMiracleKind[]) {
      for (s.reason of reasons) {
        flow.send(kind, 'x', 0);
        expect(flow.view.kind === 'refusal' && flow.view.text).toMatch(/^[A-Z].{8,70}\.$/);
      }
    }
  });
});
