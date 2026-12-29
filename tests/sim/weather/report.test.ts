import { beforeAll, describe, expect, it } from 'vitest';
import {
  DRY_SUMMER,
  type HourReport,
  REPORT_DELAY_TICKS,
  type WeatherMemory,
  createInProcessWeather,
  createWeatherModel,
  hourDue,
  ordinaryHour,
  resampleClimate,
} from '../../../src/sim/weather';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import { createPlanetGrid } from '../../../src/world/planetGrid';
import { TEST_PARAMS, syntheticPlanet } from './helpers';

const planet = syntheticPlanet();
const grid = createPlanetGrid(16);
const climate = resampleClimate(planet, 16);
const START = 24_130;
const weather = (memory: WeatherMemory | null = null) =>
  createInProcessWeather(
    createWeatherModel({
      ...{ seed: 'deity', grid, climate, planet, params: TEST_PARAMS },
      startStep: Math.floor((memory?.tick ?? START) / 10),
      cells: memory?.cells ?? null,
    }),
  );
const place = (id: number, lat: number, lon: number, since = START) => ({
  id: id as never,
  at: latLonToVec3(lat, lon),
  since,
});
const places = [place(1, 0.35, 0.2), place(2, -0.3, 2.4), place(3, 0.9, 0.4)];

/** What the sim would get tick by tick from `from` on. */
function reportsOf(w: ReturnType<typeof weather>, from: number, to: number): HourReport[] {
  const out: HourReport[] = [];
  for (let t = from; t < to; t++) {
    const report = w.reportDue(t + 1);
    if (report === undefined) throw new Error('nobody waits in one thread');
    if (report) out.push(report);
    w.advanceTo(t + 1);
  }
  return out;
}

describe('the reports of the weather (M5-36)', () => {
  let whole: HourReport[];
  beforeAll(() => {
    const w = weather();
    w.watch(places);
    whole = reportsOf(w, START, START + 12_000);
  });

  it('are due at a fixed time after each hour, which is never the first tick of a day', () => {
    expect(hourDue(REPORT_DELAY_TICKS)).toBe(0);
    expect(hourDue(REPORT_DELAY_TICKS - 1)).toBeNull();
    expect(hourDue(400 + REPORT_DELAY_TICKS)).toBe(400);
    expect(hourDue(400)).toBeNull();
    expect(whole.map((r) => r.tick)).toEqual(
      Array.from({ length: 30 }, (_, i) => 24_400 + 400 * i),
    );
  });

  it('tell of whole hours only, in whole numbers, by place', () => {
    // The first ended when they had been watched for less than an hour.
    expect(whole[0]?.places).toEqual([]);
    for (const { places: told } of whole.slice(1)) {
      expect(told.map((p) => p.id)).toEqual([1, 2, 3]);
      for (const p of told) {
        for (const n of [p.rain, p.fell, p.storm]) expect(Number.isInteger(n) && n >= 0).toBe(true);
      }
    }
    expect(new Set(whole.flatMap((r) => r.places.map((p) => p.rain))).size).toBeGreaterThan(20);
  });

  it('go on the same from the memory of any hour, whenever the world is opened again', () => {
    for (const [from, until] of [
      [3, 24_400 + 1200 + 377],
      [9, 24_400 + 3600 + 100],
    ] as const) {
      const memory = structuredClone(whole[from]?.memory ?? null);
      expect(memory?.cells).toHaveLength(2 * grid.cellCount);
      const again = weather(memory);
      again.watch(places);
      again.advanceTo(until);
      const rest = reportsOf(again, until, START + 12_000);
      expect(rest).toEqual(whole.filter((r) => r.tick + REPORT_DELAY_TICKS > until));
      expect(rest.length).toBeGreaterThan(15);
    }
  });

  it('begin with the same weather as before if it had no past yet', () => {
    const again = weather({ tick: START, cells: null });
    again.watch(places);
    again.advanceTo(START + 390);
    expect(reportsOf(again, START + 390, START + 1300)).toEqual(whole.slice(1, 3));
  });

  it('are ordinary for whoever has no weather, and refuse one of another grid', () => {
    expect(ordinaryHour(400)).toEqual({ tick: 400, places: [], memory: null });
    expect(() => weather({ tick: 24_400, cells: new Int16Array(12) })).toThrow(RangeError);
  });

  it('tell of little rain where the summer is dry, until it is over, and nowhere else (M5-40)', () => {
    const until = START + 6000;
    const w = weather();
    w.watch(places.map((p) => (p.id === places[0]?.id ? { ...p, dryUntil: until } : p)));
    const dry = reportsOf(w, START, START + 12_000);
    const fell = (all: HourReport[], i: number, from: number, to: number): number =>
      all.reduce((sum, { tick, places: at }) => {
        return tick > from && tick <= to ? sum + (at[i]?.rain ?? 0) : sum;
      }, 0);
    // At once, also in the hour that has already begun.
    const share = fell(dry, 0, START, until) / fell(whole, 0, START, until);
    expect(share).toBeGreaterThan(0.5 * DRY_SUMMER.rain);
    expect(share).toBeLessThan(2 * DRY_SUMMER.rain);
    expect(fell(dry, 0, until + 400, 1e9)).toBe(fell(whole, 0, until + 400, 1e9));
    for (const i of [1, 2]) expect(fell(dry, i, 0, 1e9)).toBe(fell(whole, i, 0, 1e9));
  });
});
