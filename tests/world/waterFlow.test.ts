import { describe, expect, it } from 'vitest';
import {
  FLOW_LAKE,
  FLOW_RIVER,
  FLOW_SEA,
  lakeShare,
  riverShare,
  waterKindOfFlow,
} from '../../src/world/waterFlow';

describe('water flow scale (M3-25)', () => {
  it('splits all water between lake and river, and none of a mouth to a lake', () => {
    expect([lakeShare(FLOW_LAKE), riverShare(FLOW_LAKE)]).toEqual([1, 0]);
    expect([lakeShare(FLOW_RIVER), riverShare(FLOW_RIVER)]).toEqual([0, 1]);
    expect([lakeShare(FLOW_SEA), riverShare(FLOW_SEA)]).toEqual([0, 0]);
    for (let t = 0; t <= 1; t += 0.05) {
      const inlet = FLOW_LAKE + (FLOW_RIVER - FLOW_LAKE) * t;
      expect(lakeShare(inlet) + riverShare(inlet)).toBeCloseTo(1, 12);
      const mouth = FLOW_RIVER + (FLOW_SEA - FLOW_RIVER) * t;
      expect(lakeShare(mouth)).toBe(0);
      expect(riverShare(mouth)).toBeCloseTo(1 - t, 12);
    }
  });

  it('names the water with the larger share', () => {
    expect([0, 0.4, 0.6, 1, 1.4, 1.6, 2].map(waterKindOfFlow)).toEqual([
      'lake',
      'lake',
      'river',
      'river',
      'river',
      'ocean',
      'ocean',
    ]);
  });
});
