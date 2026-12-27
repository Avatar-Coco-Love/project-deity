/** The sim with the real weather client and worker handler (M5-36): slow answers, and saves. */
import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import {
  FAITH_UNITS,
  type SaveData,
  type Sim,
  type SimWorld,
  captureSave,
  createFogGrid,
  createSim,
  readSave,
  savedSimOptions,
} from '../../src/sim';
import {
  DEFAULT_WEATHER_PARAMS,
  type WeatherSystem,
  createInProcessWeather,
  createWeatherModel,
  resampleClimate,
} from '../../src/sim/weather';
import type { PlanetData } from '../../src/world/planet';
import { createPlanetGrid } from '../../src/world/planetGrid';
import { type WeatherWorkerLike, createWeatherClient } from '../../src/workers/weatherClient';
import type { WeatherWorkerResponse } from '../../src/workers/weatherProtocol';
import { createWeatherWorkerHandler } from '../../src/workers/weatherWorkerHandler';
import { syntheticPlanet } from '../sim/weather/helpers';

const SEED = 'deity';
const START = 24_130;
const END = 26_650;
// The grid of the game, as a save holds no other.
const grid = createPlanetGrid(DEFAULT_WEATHER_PARAMS.gridN);
const planet = syntheticPlanet();
const four = (name: string, fields: readonly Float32Array[]) =>
  Object.fromEntries(
    ['Spring', 'Summer', 'Autumn', 'Winter'].map((s, i) => [`${name}${s}`, fields[i]]),
  );
const data = {
  gridN: planet.gridN,
  grid: { areas: planet.areas },
  fields: {
    elevation: planet.elevation,
    ...four('temperature', planet.temperature),
    ...four('precipitation', planet.precipitation),
    precipitationAnnual: planet.precipitationAnnual,
    flowTo: planet.flowTo,
    river: planet.river,
  },
} as unknown as PlanetData;
const land: SimWorld = {
  standingWaterAt: () => 'none',
  slopeAt: () => 0,
  elevationM: () => 100,
  elevationAfterEditM: () => 108,
  setTerrainEdits: () => undefined,
  fertilityAt: () => 0.5,
  freshWaterDistanceM: () => 500,
  temperatureC: () => 18,
};

/**
 * The client with the handler behind two queues, as between threads: `turn` does one thing at a
 * time, so the sim can ask between any two messages.
 */
function threads(startTick: number, memory: SaveData['weather']) {
  let t = 0;
  const queue: (() => void)[] = [];
  const worker: WeatherWorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage: (m) => void queue.push(() => handler(m)),
    terminate: () => undefined,
  };
  const handler = createWeatherWorkerHandler(
    (m) =>
      void queue.push(() => worker.onmessage?.({ data: m } as MessageEvent<WeatherWorkerResponse>)),
    { now: () => (t += 1), schedule: (fn) => void queue.push(fn) },
  );
  const client = createWeatherClient({
    ...{ seed: SEED, startTick, memory, now: () => 0 },
    createWorker: () => worker,
  });
  return { client, turn: () => queue.shift()?.() };
}

function fresh(weather: WeatherSystem): Sim {
  const sim = createSim({
    ...{ seed: SEED, startTick: START, fog: createFogGrid(), faithUnits: 1000 * FAITH_UNITS },
    weather,
  });
  sim.setWorld(land);
  sim.enqueue({ type: 'PlaceEffigy', position: latLonToVec3(0.35, 0.2) });
  return sim;
}
const state = (sim: Sim) => {
  const v = sim.getView();
  return { ...v, fog: { ...v.fog, version: 0 } };
};

describe('the sim and the weather worker', () => {
  it('come to the same as in one thread, with late answers and closed four times', () => {
    const whole = fresh(
      createInProcessWeather(
        createWeatherModel({
          ...{ seed: SEED, grid, planet, params: DEFAULT_WEATHER_PARAMS },
          climate: resampleClimate(planet, grid.n),
          startStep: START / 10,
        }),
      ),
    );
    let { client, turn } = threads(START, null);
    let sim = fresh(client);
    client.setPlanet(data);
    let waits = 0;
    // Within an hour, between its end and its report, right after the report, and once more.
    for (const stop of [24_330, 24_850, 25_301, 26_050, END]) {
      while (sim.getView().tick < stop) {
        const { tick } = sim.getView();
        sim.tick();
        if (sim.getView().tick === tick) waits++;
        // The worker gets far less done than it is asked for, but when the sim waits for it.
        if (sim.getView().tick % 7 === 0 || sim.getView().tick === tick) turn();
      }
      while (whole.getView().tick < stop) whole.tick();
      expect(state(sim), `${stop}`).toEqual(state(whole));
      if (stop === END) break;
      const save = captureSave({ view: sim.getView(), camera: null });
      const reading = readSave(structuredClone(save));
      if (reading.kind !== 'ok') throw new Error(reading.kind);
      const options = savedSimOptions(reading.save);
      ({ client, turn } = threads(reading.save.tick, reading.save.weather));
      sim = createSim({ ...options, weather: client });
      sim.setWorld(land);
      client.setPlanet(data);
    }
    expect(waits).toBeGreaterThan(10);
    // There was a weather to agree about.
    const { settlements, weatherMemory } = sim.getView();
    expect(weatherMemory?.tick).toBe(26_400);
    expect(settlements[0]?.sky.wetness).not.toBeCloseTo(1, 2);
  });
});
