import { describe, expect, it } from 'vitest';
import { CAMERA_STOPS, RANK_ZOOM, stopsWithin } from '../../src/render/cameraFeel';
import {
  comeDownView,
  headingTo,
  nearestHome,
  rangeWithin,
  zoomLimitM,
} from '../../src/render/zoomLimit';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import { PLANET_RADIUS_M as M } from '../../src/shared/scale';
import type { SurfacePoint } from '../../src/shared/types';
import type { SimView } from '../../src/sim';
import { OPENING } from '../../src/sim/opening/params';

const HOME = latLonToVec3(0.42, 1.2);
type Of = Parameters<typeof zoomLimitM>[0];
const world = (rank: Of['rank'], isZoomWhole = false, home: SurfacePoint | null = HOME): Of => ({
  rank,
  rules: { isZoomWhole, startsWithEffigy: false },
  settlements: [{ home }] as unknown as SimView['settlements'],
});

describe('how far the camera can rise (M5-39)', () => {
  it('goes by the rank; not in worlds from before, nor while nobody has a home', () => {
    const { whisper, village } = RANK_ZOOM.limitM;
    expect(whisper).toBeLessThan(village);
    expect(zoomLimitM(world('whisper'))).toBe(whisper);
    expect(zoomLimitM(world('village'))).toBe(village);
    expect(zoomLimitM(world('village', true))).toBe(Infinity);
    expect(zoomLimitM(world('village', false, null))).toBe(Infinity);
    expect(zoomLimitM({ ...world('whisper'), settlements: [] })).toBe(Infinity);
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

  it('comes down to the effigy nearest to the village, which lies aside; later to the village', () => {
    const from = latLonToVec3(0.4, 1.2);
    expect(headingTo(from, latLonToVec3(0.41, 1.2))).toBeCloseTo(0, 6);
    expect(headingTo(from, latLonToVec3(0.4, 1.201))).toBeCloseTo(Math.PI / 2, 2);
    expect(headingTo(from, latLonToVec3(0.4, 1.199))).toBeCloseTo(-Math.PI / 2, 2);
    const view = (rank: Of['rank'], metres: number, effigies = [0.3, 0.4]) =>
      comeDownView({
        rank,
        settlements: [{ home: latLonToVec3(0.4 + metres / M, 1.2) }],
        effigies: effigies.map((lat) => ({ position: latLonToVec3(lat, 1.2) })),
      } as unknown as Parameters<typeof comeDownView>[0]);
    const northM = ({ at }: ReturnType<typeof view>): number => (Math.asin(at?.y ?? NaN) - 0.4) * M;
    const { along, mostM, aside } = RANK_ZOOM.look;
    expect(northM(view('whisper', 100))).toBeCloseTo(100 * along, 3);
    // A far village does not take the view past the effigy.
    expect(northM(view('whisper', 540))).toBeCloseTo(mostM, 3);
    expect(view('whisper', 540).heading).toBeCloseTo(aside, 6);
    expect(northM(view('village', 540))).toBeCloseTo(540, 3);
    expect(northM(view('whisper', 540, []))).toBeCloseTo(540, 3);
    expect(comeDownView({ rank: 'whisper', settlements: [], effigies: [] })).toEqual({});
  });

  it('knows the way to the nearest village that stands', () => {
    const near = latLonToVec3(0.1, 0.1);
    const settlements = [
      { home: null },
      { home: HOME },
      { home: near },
    ] as unknown as Of['settlements'];
    const found = nearestHome({ settlements }, latLonToVec3(0.1 + 700 / M, 0.1));
    expect(found?.home).toBe(near);
    expect(found?.metres).toBeCloseTo(700, 3);
    expect(nearestHome({ settlements: [] }, near)).toBeNull();
  });
});

it('the opening looks for woods where the first look comes from (M5-40)', () => {
  expect(OPENING.effigy.view.aside).toBe(RANK_ZOOM.look.aside);
  const back = RANK_ZOOM.limitM.whisper * Math.sin(RANK_ZOOM.look.tilt) - RANK_ZOOM.look.mostM;
  expect(Math.max(...OPENING.effigy.view.behindM)).toBeGreaterThan(back);
});
