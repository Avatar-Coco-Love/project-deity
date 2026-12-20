import { describe, expect, it } from 'vitest';
import type { WeatherEvent } from '../../src/shared/events';
import { createWeatherModel, resampleClimate } from '../../src/sim/weather';
import type { PlanetData } from '../../src/world/planet/planetData';
import { createPlanetGrid } from '../../src/world/planetGrid';
import { createWeatherClient, type WeatherWorkerLike } from '../../src/workers/weatherClient';
import type {
  WeatherUpdateMessage,
  WeatherWorkerRequest,
  WeatherWorkerResponse,
} from '../../src/workers/weatherProtocol';
import {
  SNAPSHOT_INTERVAL_MS,
  createWeatherWorkerHandler,
} from '../../src/workers/weatherWorkerHandler';
import { TEST_PARAMS, syntheticPlanet } from '../sim/weather/helpers';

/** A fake clock and macrotask queue; `msPerCall` is how far each `now()` call advances. */
function fakeRuntime(msPerCall: number) {
  let t = 0;
  const tasks: { at: number; fn: () => void }[] = [];
  return {
    deps: {
      now: () => (t += msPerCall),
      schedule: (fn: () => void, ms: number) => tasks.push({ at: t + Math.max(0, ms), fn }),
    },
    /** Runs queued tasks in time order until none are left. */
    drain(limit = 1e6) {
      for (let k = 0; k < limit && tasks.length > 0; k++) {
        tasks.sort((a, b) => a.at - b.at);
        const task = tasks.shift() as { at: number; fn: () => void };
        t = Math.max(t, task.at);
        task.fn();
      }
    },
  };
}

const planet = syntheticPlanet();
const START = 24000;

function runHandler(msPerCall: number, targets: number[]) {
  const rt = fakeRuntime(msPerCall);
  const out: WeatherWorkerResponse[] = [];
  const handler = createWeatherWorkerHandler((m) => out.push(m), rt.deps);
  handler({ type: 'init', seed: 'deity', startTick: START, planet, params: TEST_PARAMS });
  for (const tick of targets) {
    handler({ type: 'advance', tick });
    rt.drain(3);
  }
  rt.drain();
  return out;
}

describe('weather worker handler (in-process)', () => {
  const target = START + 4000;

  it('replies ready, then updates up to the target with the same events as the model', () => {
    const out = runHandler(1, [target]);
    expect(out[0]?.type).toBe('ready');
    const updates = out.filter((m): m is WeatherUpdateMessage => m.type === 'update');
    expect(updates.length).toBeGreaterThan(2);
    expect(updates[updates.length - 1]?.step).toBe(target / 10);
    expect(updates.some((u) => u.snapshot?.step === target / 10)).toBe(true);
    const events = updates.flatMap((u) => u.events);

    const model = createWeatherModel({
      seed: 'deity',
      grid: createPlanetGrid(16),
      climate: resampleClimate(planet, 16),
      planet,
      startStep: START / 10,
      params: TEST_PARAMS,
    });
    const direct: WeatherEvent[] = [];
    while (model.step < target / 10) direct.push(...model.advance());
    expect(events).toEqual(direct);
  });

  it('is independent of timing and of how targets arrive', () => {
    const a = runHandler(1, [target]);
    const b = runHandler(7, [START + 13, START + 900, START + 905, START + 2500, target]);
    const last = (o: WeatherWorkerResponse[]) =>
      o.filter((m): m is WeatherUpdateMessage => m.type === 'update' && !!m.snapshot).pop();
    expect(b.flatMap((m) => (m.type === 'update' ? m.events : []))).toEqual(
      a.flatMap((m) => (m.type === 'update' ? m.events : [])),
    );
    expect(last(b)?.snapshot?.texture).toEqual(last(a)?.snapshot?.texture);
    expect(last(b)?.snapshot?.fields.temperature).toEqual(last(a)?.snapshot?.fields.temperature);
    // Snapshots are rate-limited in real time, but the last state always arrives.
    expect(last(b)?.step).toBe(target / 10);
    expect(SNAPSHOT_INTERVAL_MS).toBeGreaterThan(0);
  });

  it('reports errors instead of throwing', () => {
    const out: WeatherWorkerResponse[] = [];
    const rt = fakeRuntime(1);
    const handler = createWeatherWorkerHandler((m) => out.push(m), rt.deps);
    handler({
      type: 'init',
      seed: 1,
      startTick: 0,
      planet: { ...planet, gridN: 30 },
      params: TEST_PARAMS,
    });
    expect(out[0]?.type).toBe('error');
  });
});

describe('weather client', () => {
  it('drives a worker and exposes events, view and stats', () => {
    const rt = fakeRuntime(1);
    const posted: WeatherWorkerRequest['type'][] = [];
    let views = 0;
    let ready = -1;
    const fake: WeatherWorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(msg) {
        posted.push(msg.type);
        handler(msg);
      },
      terminate() {},
    };
    const handler = createWeatherWorkerHandler(
      (m) => fake.onmessage?.({ data: m } as MessageEvent<WeatherWorkerResponse>),
      rt.deps,
    );
    const client = createWeatherClient({
      seed: 'deity',
      startTick: START,
      params: TEST_PARAMS,
      createWorker: () => fake,
      onView: () => views++,
      onReady: (ms) => (ready = ms),
    });
    expect(client.getView()).toBeNull();
    expect(client.advanceTo(START + 5)).toEqual([]);
    const grid = createPlanetGrid(32);
    const data = {
      gridN: 32,
      grid: { areas: grid.areas },
      fields: {
        elevation: planet.elevation,
        temperatureSpring: planet.temperature[0],
        temperatureSummer: planet.temperature[1],
        temperatureAutumn: planet.temperature[2],
        temperatureWinter: planet.temperature[3],
        precipitationSpring: planet.precipitation[0],
        precipitationSummer: planet.precipitation[1],
        precipitationAutumn: planet.precipitation[2],
        precipitationWinter: planet.precipitation[3],
        precipitationAnnual: planet.precipitationAnnual,
        flowTo: planet.flowTo,
        river: planet.river,
      },
    } as unknown as PlanetData;
    client.setPlanet(data);
    expect(ready).toBeGreaterThan(0);
    expect(client.getView()?.current.step).toBe(START / 10);
    // The step index only advances every 10 ticks: one post per new step.
    client.advanceTo(START + 3000);
    client.advanceTo(START + 3001);
    expect(posted.filter((p) => p === 'advance').length).toBe(2);
    expect(client.stats.lagSteps).toBe(300);
    rt.drain();
    expect(client.stats.lagSteps).toBe(0);
    expect(client.stats.step).toBe((START + 3000) / 10);
    expect(Number.isFinite(client.stats.stepMs)).toBe(true);
    expect(client.getView()?.current.step).toBe((START + 3000) / 10);
    expect(views).toBeGreaterThan(1);
    const events = client.advanceTo(START + 3001);
    expect(Array.isArray(events)).toBe(true);
    expect(client.advanceTo(START + 3001)).toEqual([]);
    client.dispose();
    expect(fake.onmessage).toBeNull();
  });
});
