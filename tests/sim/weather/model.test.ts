import { describe, expect, it } from 'vitest';
import type { WeatherEvent } from '../../../src/shared/events';
import { hashString } from '../../../src/shared/rng';
import { TICKS_PER_YEAR } from '../../../src/sim/clock/worldClock';
import { createSim } from '../../../src/sim/sim';
import {
  WEATHER_FIELD_NAMES,
  activeStorms,
  createInProcessWeather,
  createWeatherModel,
  resampleClimate,
  stormEnvelope,
  type WeatherModel,
  type WeatherParams,
} from '../../../src/sim/weather';
import { createPlanetGrid, type PlanetGrid } from '../../../src/world/planetGrid';
import { TEST_PARAMS, syntheticPlanet } from './helpers';

const planet = syntheticPlanet();
const grid16 = createPlanetGrid(16);
const climate = resampleClimate(planet, 16);

function model(
  startStep = 2400,
  params: WeatherParams = TEST_PARAMS,
  seed: number | string = 'deity',
  g: PlanetGrid = grid16,
  inputs = planet,
): WeatherModel {
  return createWeatherModel({
    seed,
    grid: g,
    climate: resampleClimate(inputs, params.gridN),
    planet: inputs,
    startStep,
    params,
  });
}

describe('resampleClimate', () => {
  it('area-averages the nested planet cells', () => {
    expect(climate.n).toBe(16);
    expect(climate.cellCount).toBe(6 * 16 * 16);
    // Area-weighted global means are preserved.
    let a = 0;
    let fine = 0;
    let coarse = 0;
    for (let c = 0; c < planet.areas.length; c++) {
      fine += (planet.areas[c] as number) * (planet.precipitationAnnual[c] as number);
      a += planet.areas[c] as number;
    }
    for (let c = 0; c < grid16.cellCount; c++) {
      coarse += (grid16.areas[c] as number) * (climate.precipAnnualRate[c] as number) * 365.25;
    }
    expect(coarse / fine).toBeCloseTo(1, 3);
    expect(a).toBeCloseTo(4 * Math.PI, 6);
    for (const v of climate.land) expect(v).toBeGreaterThanOrEqual(0);
    expect(Math.max(...climate.land)).toBe(1);
  });
});

describe('stored seasonal winds (M3-15)', () => {
  // Spring / autumn: 3 m/s toward the east; summer: 5 m/s toward the north; winter: toward south.
  const fill = (v: number): Float32Array => new Float32Array(planet.areas.length).fill(v);
  const windy = {
    ...planet,
    wind: {
      east: [fill(3), fill(0), fill(3), fill(0)],
      north: [fill(0), fill(5), fill(0), fill(-5)],
    },
  } as typeof planet;
  const meanWind = (m: WeatherModel): [number, number] => {
    let e = 0;
    let n = 0;
    for (let c = 0; c < m.fields.windEast.length; c++) {
      e += m.fields.windEast[c] as number;
      n += m.fields.windNorth[c] as number;
    }
    return [e / m.fields.windEast.length, n / m.fields.windNorth.length];
  };
  const stepAt = (f: number): number => Math.round((f * TICKS_PER_YEAR) / TEST_PARAMS.stepTicks);

  it('are area-averaged onto the weather grid', () => {
    const c = resampleClimate(windy, 16);
    expect(c.windEast?.[0][5]).toBeCloseTo(3, 5);
    expect(c.windNorth?.[3][100]).toBeCloseTo(-5, 5);
    expect(resampleClimate(planet, 16).windEast).toBeNull();
  });

  it('drive the base wind instead of the zonal bands', () => {
    const summer = model(stepAt(0.25), TEST_PARAMS, 'deity', grid16, windy);
    summer.advance();
    const [se, sn] = meanWind(summer);
    expect(sn).toBeGreaterThan(4);
    expect(Math.abs(se)).toBeLessThan(1);
    const winter = model(stepAt(0.75), TEST_PARAMS, 'deity', grid16, windy);
    winter.advance();
    expect(meanWind(winter)[1]).toBeLessThan(-4);
  });
});

describe('weather model', () => {
  const STEPS_PER_YEAR = 960;
  /** The default model run once for all tests that need years of weather. */
  const years = (() => {
    const m = model();
    const events: WeatherEvent[][] = [];
    return (n: number): { events: readonly WeatherEvent[]; model: WeatherModel } => {
      while (events.length < n) {
        const year: WeatherEvent[] = [];
        for (let k = 0; k < STEPS_PER_YEAR; k++) year.push(...m.advance());
        events.push(year);
      }
      return { events: events.slice(0, n).flat(), model: m };
    };
  })();

  it('is deterministic: same seed and steps give identical state and events', () => {
    const a = model();
    const b = model();
    const ea: WeatherEvent[] = [];
    const eb: WeatherEvent[] = [];
    for (let k = 0; k < 400; k++) ea.push(...a.advance());
    for (let k = 0; k < 400; k++) eb.push(...b.advance());
    expect(eb).toEqual(ea);
    expect(b.anomaly).toEqual(a.anomaly);
    for (const name of WEATHER_FIELD_NAMES) expect(b.fields[name]).toEqual(a.fields[name]);
    expect(b.rivers?.flowFactor).toEqual(a.rivers?.flowFactor);
    // A different seed gives different weather.
    const c = model(2400, TEST_PARAMS, 'other');
    for (let k = 0; k < 400; k++) c.advance();
    expect(c.anomaly).not.toEqual(a.anomaly);
  });

  it('does not depend on how the steps are batched (in-process system)', () => {
    const one = createInProcessWeather(model());
    const many = createInProcessWeather(model());
    const e1 = [...one.advanceTo(24000 + 3000)];
    const e2: WeatherEvent[] = [];
    for (let t = 24000; t <= 27000; t += 37) e2.push(...many.advanceTo(t));
    e2.push(...many.advanceTo(27000));
    expect(e2).toEqual(e1);
    const v1 = one.getView();
    const v2 = many.getView();
    expect(v1?.current.step).toBe(2700);
    expect(v2?.current.fields.cloud).toEqual(v1?.current.fields.cloud);
    expect(v2?.current.texture).toEqual(v1?.current.texture);
  });

  it('keeps fields in range', () => {
    const m = model();
    for (let k = 0; k < 200; k++) m.advance();
    const f = m.fields;
    for (let c = 0; c < grid16.cellCount; c++) {
      expect(f.cloud[c]).toBeGreaterThanOrEqual(0);
      expect(f.cloud[c]).toBeLessThanOrEqual(1);
      expect(f.precipitation[c]).toBeGreaterThanOrEqual(0);
      expect(f.humidity[c]).toBeGreaterThanOrEqual(0.05);
      expect(f.humidity[c]).toBeLessThanOrEqual(1);
      expect(f.storm[c]).toBeGreaterThanOrEqual(0);
      expect(f.storm[c]).toBeLessThanOrEqual(1);
      expect(Number.isFinite(f.temperature[c] as number)).toBe(true);
      expect(Math.hypot(f.windEast[c] as number, f.windNorth[c] as number)).toBeLessThan(60);
    }
  });

  it('normalises each latitude band to the climate precipitation at every step', () => {
    const m = model();
    for (let k = 0; k < 50; k++) m.advance();
    let p = 0;
    let c0 = 0;
    for (let c = 0; c < grid16.cellCount; c++) {
      p += (grid16.areas[c] as number) * (m.fields.precipitation[c] as number);
      c0 += (grid16.areas[c] as number) * (m.climatePrecip[c] as number);
    }
    expect(p / c0).toBeCloseTo(1, 5);
  });

  it('emits storm events in pairs with JSON-serializable payloads', () => {
    const { events } = years(3);
    const started = events.filter((e) => e.type === 'StormStarted');
    const ended = events.filter((e) => e.type === 'StormEnded');
    expect(started.length).toBeGreaterThan(0);
    expect(ended.length).toBeGreaterThan(0);
    for (const e of events) {
      expect(JSON.parse(JSON.stringify(e))).toEqual(e);
      const p = e.position;
      expect(Math.hypot(p.x, p.y, p.z)).toBeCloseTo(1, 5);
      expect(e.tick % TEST_PARAMS.stepTicks).toBe(0);
    }
    // Every storm ends at most once, after it started.
    const startTick = new Map(started.map((e) => [e.stormId, e.tick]));
    const seen = new Set<number>();
    for (const e of ended) {
      expect(seen.has(e.stormId)).toBe(false);
      seen.add(e.stormId);
      const s = startTick.get(e.stormId);
      if (s !== undefined) expect(e.tick).toBeGreaterThan(s);
    }
  });

  it('emits snowfall on a frozen planet', () => {
    const frozen = syntheticPlanet({ temperatureOffset: -40 });
    const m = model(2400, TEST_PARAMS, 'deity', grid16, frozen);
    const events: WeatherEvent[] = [];
    for (let k = 0; k < 2 * STEPS_PER_YEAR; k++) events.push(...m.advance());
    const snow = events.filter((e) => e.type === 'SnowfallStarted');
    expect(snow.length).toBeGreaterThan(0);
    // At most `maxEventsPerStep` per type and step.
    const perStep = new Map<number, number>();
    for (const e of snow) perStep.set(e.tick, (perStep.get(e.tick) ?? 0) + 1);
    expect(Math.max(...perStep.values())).toBeLessThanOrEqual(TEST_PARAMS.maxEventsPerStep);
  });

  it('emits droughts on wet land', () => {
    const { events, model: w } = years(6);
    expect(events.some((e) => e.type === 'DroughtStarted')).toBe(true);
    for (let c = 0; c < grid16.cellCount; c++) {
      if (w.drought[c] === 1) expect(w.droughtEma[c]).toBeLessThan(0.6);
    }
    // Close to 5 s with four suites at once on one machine.
  }, 30_000);

  it('starts from the forcing with no events at the cold start', () => {
    const m = model(1000);
    expect(m.step).toBe(1000);
    expect(m.tick).toBe(10000);
    // rain memory starts at the climate rate
    for (let c = 0; c < grid16.cellCount; c++) {
      expect(m.rainEma[c]).toBeCloseTo(Math.max(1e-3, m.climatePrecip[c] as number), 5);
    }
  });
});

describe('storms', () => {
  it('are a pure function of seed and time with a life envelope', () => {
    const h = hashString('deity');
    const a = activeStorms(h, 50_000, TEST_PARAMS);
    expect(activeStorms(h, 50_000, TEST_PARAMS)).toEqual(a);
    expect(a.length).toBeGreaterThan(3);
    for (const s of a) {
      expect(s.age).toBeGreaterThanOrEqual(0);
      expect(s.age).toBeLessThan(1);
      expect(Math.hypot(s.x, s.y, s.z)).toBeCloseTo(1, 9);
    }
    expect(stormEnvelope(0)).toBe(0);
    expect(stormEnvelope(0.4)).toBe(1);
    expect(stormEnvelope(1)).toBe(0);
    // A storm keeps its id and latitude and drifts with the wind.
    const b = activeStorms(h, 50_060, TEST_PARAMS);
    const s0 = a[0];
    const s1 = b.find((s) => s.id === s0?.id);
    expect(s1?.y).toBeCloseTo(s0?.y ?? 0, 9);
  });
});

describe('sim integration', () => {
  it('emits weather events through Sim.on at the tick their step is reached', () => {
    const weather = createInProcessWeather(model(2400));
    const sim = createSim({ seed: 'deity', startTick: 24000, weather, timeSpeed: 100 });
    const got: WeatherEvent[] = [];
    sim.on('StormStarted', (e) => got.push(e));
    sim.on('StormEnded', (e) => got.push(e));
    for (let k = 0; k < 2 * 9600; k++) sim.tick();
    expect(got.length).toBeGreaterThan(0);
    for (const e of got) expect(e.tick).toBeLessThanOrEqual(sim.getView().tick);
    expect(weather.getView()?.current.tick).toBe(sim.getView().tick - (sim.getView().tick % 10));
  });
});
