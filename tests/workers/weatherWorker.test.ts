import { describe, expect, it, vi } from 'vitest';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import type { WeatherEvent } from '../../src/shared/events';
import { createInProcessWeather, createWeatherModel, resampleClimate } from '../../src/sim/weather';
import type { PlanetData } from '../../src/world/planet/planetData';
import { createPlanetGrid } from '../../src/world/planetGrid';
import {
  PATIENCE_MS,
  createWeatherClient,
  type WeatherWorkerLike,
} from '../../src/workers/weatherClient';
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
  const begin = { memory: null, places: [], planet, params: TEST_PARAMS };
  handler({ type: 'init', seed: 'deity', startTick: START, ...begin });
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
      memory: null,
      places: [],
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

describe('the reports of the sky over the settlements (M5-36)', () => {
  const at = latLonToVec3(0.35, 0.2);
  const places = [{ id: 1 as never, at, since: START }];
  const init = {
    type: 'init',
    seed: 'deity',
    startTick: START,
    planet,
    params: TEST_PARAMS,
  } as const;
  const inProcess = () => {
    const w = createInProcessWeather(
      createWeatherModel({
        seed: 'deity',
        grid: createPlanetGrid(16),
        climate: resampleClimate(planet, 16),
        planet,
        startStep: START / 10,
        params: TEST_PARAMS,
      }),
    );
    w.watch(places);
    w.advanceTo(START + 4000);
    return Array.from({ length: 9 }, (_, i) => w.reportDue(START + 500 + 400 * i));
  };
  const reports = (out: WeatherWorkerResponse[]) =>
    out.flatMap((m) => (m.type === 'progress' ? m.reports : []));

  it('are those of the model in one thread, however the steps are cut, and after a restart', () => {
    const whole = inProcess();
    expect(whole[1]?.places).toHaveLength(1);
    for (const ms of [1, 7]) {
      const out: WeatherWorkerResponse[] = [];
      const rt = fakeRuntime(ms);
      const handler = createWeatherWorkerHandler((m) => out.push(m), rt.deps);
      handler({ ...init, memory: null, places: [] });
      handler({ type: 'watch', places });
      handler({ type: 'advance', tick: START + 4000 });
      rt.drain();
      expect(reports(out).slice(0, 9)).toEqual(whole);
      const last = out.filter((m) => m.type === 'progress').pop();
      expect(last).toMatchObject({ step: (START + 4000) / 10 });
      // Never that it is farther than its reports: the sim would take the hour for an ordinary one.
      let told = 0;
      for (const m of out) {
        if (m.type === 'progress') told = m.step;
        if (m.type === 'update') expect(m.step).toBeLessThanOrEqual(told);
      }
    }
    // Opened again half an hour after the third: caught up before it is ready, without old events.
    const out: WeatherWorkerResponse[] = [];
    const rt = fakeRuntime(1);
    const handler = createWeatherWorkerHandler((m) => out.push(m), rt.deps);
    const startTick = START + 1400;
    handler({ ...init, startTick, memory: whole[2]?.memory ?? null, places });
    expect(out.find((m) => m.type === 'progress')).toMatchObject({ step: startTick / 10 });
    const early = out.flatMap((m) => (m.type === 'update' ? m.events : []));
    expect(early).toEqual([]);
    handler({ type: 'advance', tick: START + 4000 });
    rt.drain();
    expect(reports(out).slice(0, 6)).toEqual(whole.slice(3));
  });

  /** A client whose worker says only what the test makes it say. */
  function quiet(clock: { t: number }) {
    const sent: WeatherWorkerRequest[] = [];
    const fake: WeatherWorkerLike & { ended: boolean } = {
      ended: false,
      onmessage: null,
      onerror: null,
      postMessage: (m) => void sent.push(m),
      terminate() {
        this.ended = true;
      },
    };
    const client = createWeatherClient({
      ...{ seed: 'deity', startTick: START, params: TEST_PARAMS },
      createWorker: () => fake,
      now: () => clock.t,
    });
    const say = (data: WeatherWorkerResponse) =>
      fake.onmessage?.({ data } as MessageEvent<WeatherWorkerResponse>);
    return { client, fake, sent, say };
  }
  const data = (): PlanetData => {
    const none = new Float32Array(1);
    const fields = new Proxy({}, { get: () => none });
    return { gridN: 32, grid: { areas: none }, fields } as unknown as PlanetData;
  };
  const due = START + 500;

  it('are waited for by the sim while the worker is alive, and by nobody without one', () => {
    const { client, sent, say } = quiet({ t: 0 });
    client.watch(places);
    // No planet yet, so no weather.
    expect(client.reportDue(due)).toEqual({ tick: START + 400, places: [], memory: null });
    client.setPlanet(data());
    expect(sent[0]).toMatchObject({ type: 'init', places, memory: null });
    expect(client.reportDue(due - 1)).toBeNull();
    expect(client.reportDue(due)).toBeUndefined();
    const report = { tick: START + 400, places: [], memory: { tick: START + 400, cells: null } };
    say({ type: 'progress', step: due / 10, reports: [report] });
    expect(client.reportDue(due)).toBe(report);
    expect(client.reportDue(due + 400)).toBeUndefined();
    client.watch([]);
    expect(sent.at(-1)).toEqual({ type: 'watch', places: [] });
  });

  it('are waited for as long as the worker says anything', () => {
    const clock = { t: 0 };
    const { client, say } = quiet(clock);
    client.setPlanet(data());
    for (let i = 0; i < 4; i++) {
      for (let ms = 0; ms < 0.7 * PATIENCE_MS; ms += 100) {
        expect(client.reportDue(due)).toBeUndefined();
        clock.t += 100;
      }
      say({ type: 'progress', step: START / 10 + i, reports: [] });
    }
    expect(client.reportDue(due)).toBeUndefined();
  });

  it('are ordinary ones after a failure, an error or a long silence', () => {
    const quietly = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ordinary = { tick: START + 400, places: [], memory: null };
    const clock = { t: 0 };
    const crashed = quiet(clock);
    crashed.client.setPlanet(data());
    crashed.fake.onerror?.({ message: 'out of memory' } as ErrorEvent);
    expect(crashed.fake.ended).toBe(true);
    expect(crashed.client.reportDue(due)).toEqual(ordinary);

    const refused = quiet(clock);
    refused.client.setPlanet(data());
    refused.say({ type: 'error', message: 'no' });
    expect(refused.client.reportDue(due)).toEqual(ordinary);

    const silent = quiet(clock);
    silent.client.setPlanet(data());
    let frames = 0;
    // An hour with the page hidden counts as one frame.
    expect(silent.client.reportDue(due)).toBeUndefined();
    clock.t += 3_600_000;
    while (silent.client.reportDue(due) === undefined) {
      clock.t += 16;
      if (++frames > 1e4) throw new Error('it waits for ever');
    }
    expect(frames * 16).toBeGreaterThan(PATIENCE_MS - 500);
    expect(frames * 16).toBeLessThan(PATIENCE_MS + 500);
    expect(silent.fake.ended).toBe(true);
    expect(silent.client.reportDue(due + 400)).toMatchObject({ tick: START + 800 });
    // It stays that way, also with the next planet.
    silent.client.setPlanet(data());
    expect(silent.client.reportDue(due + 800)).toMatchObject({ tick: START + 1200 });

    const none = createWeatherClient({
      ...{ seed: 1, startTick: START, params: TEST_PARAMS },
      createWorker: () => {
        throw new Error('blocked');
      },
    });
    none.setPlanet(data());
    expect(none.reportDue(due)).toEqual(ordinary);
    expect(quietly).toHaveBeenCalledTimes(4);
    quietly.mockRestore();
  });
});
