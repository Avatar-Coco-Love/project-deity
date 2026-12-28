import { describe, expect, it } from 'vitest';
import { CAMERA_STOPS, RANK_ZOOM, stopsWithin } from '../../src/render/cameraFeel';
import { headingTo, rangeWithin, whisperView, zoomLimitM } from '../../src/render/zoomLimit';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import type { SimView } from '../../src/sim';

type Of = Parameters<typeof zoomLimitM>[0];
const world = (rank: Of['rank'], isZoomWhole = false, persons = 1): Of => ({
  rank,
  rules: { isZoomWhole, startsWithEffigy: false },
  people: { persons: new Array(persons).fill({}) } as unknown as SimView['people'],
});

describe('how far the camera can rise (M5-39)', () => {
  it('goes by the rank; not in worlds from before, nor while nobody lives there', () => {
    const { whisper, village } = RANK_ZOOM.limitM;
    expect(whisper).toBeLessThan(village);
    expect(zoomLimitM(world('whisper'))).toBe(whisper);
    expect(zoomLimitM(world('village'))).toBe(village);
    expect(zoomLimitM(world('village', true))).toBe(Infinity);
    expect(zoomLimitM(world('whisper', false, 0))).toBe(Infinity);
    expect(RANK_ZOOM.riseToM).toBeLessThanOrEqual(village);
    // The compass has a height for each rank.
    expect(stopsWithin(whisper).map((s) => s.id)).toEqual(['ground']);
    expect(stopsWithin(village).map((s) => s.id)).toEqual(['ground', 'village']);
    expect(stopsWithin(Infinity)).toEqual(CAMERA_STOPS);
  });

  it('stops softly: free far below, never above, and the same in one step or in many', () => {
    expect(rangeWithin(100, 20, 60)).toBe(60);
    for (const wanted of [90, 130, 1000, 1e9]) {
      const once = rangeWithin(100, 20, wanted);
      expect(once).toBeLessThanOrEqual(100);
      expect(once).toBeGreaterThan(70);
      let range = 20;
      const step = (wanted / 20) ** (1 / 50);
      for (let i = 0; i < 50; i++) range = rangeWithin(100, range, range * step);
      expect(range).toBeCloseTo(once, 9);
    }
  });

  it('never holds back a way down, also from above the limit', () => {
    expect(rangeWithin(100, 100, 99)).toBe(99);
    expect(rangeWithin(100, 500, 400)).toBe(400);
    expect(rangeWithin(100, 500, 600)).toBe(500);
    expect(rangeWithin(Infinity, 500, 9000)).toBe(9000);
  });

  it('first shows the effigy nearest to the village, and the village beside it', () => {
    const from = latLonToVec3(0.4, 1.2);
    expect(headingTo(from, latLonToVec3(0.41, 1.2))).toBeCloseTo(0, 6);
    expect(headingTo(from, latLonToVec3(0.4, 1.201))).toBeCloseTo(Math.PI / 2, 2);
    expect(headingTo(from, latLonToVec3(0.4, 1.199))).toBeCloseTo(-Math.PI / 2, 2);
    const home = latLonToVec3(0.42, 1.2);
    const view = whisperView({
      settlements: [{ home }],
      effigies: [{ position: latLonToVec3(0.3, 1.2) }, { position: from }],
    } as unknown as Parameters<typeof whisperView>[0]);
    const { x, y, z } = view.at ?? { x: 0, y: 0, z: 0 };
    expect(Math.asin(y)).toBeCloseTo(0.4 + 0.02 * RANK_ZOOM.look.along, 9);
    expect(Math.atan2(x, z)).toBeCloseTo(1.2, 9);
    expect(view.heading).toBeCloseTo(RANK_ZOOM.look.aside, 9);
    expect(whisperView({ settlements: [], effigies: [] })).toEqual({});
  });
});
