import { describe, expect, it, vi } from 'vitest';
import {
  WILDLIFE_PLANET_FIELDS,
  createWildlifeModel,
  herdSnapshotOf,
  populationsOf,
  wildlifePlanetInputs,
} from '../../src/sim/wildlife';
import type { PlanetData } from '../../src/world/planet';
import { createWildlifeClient, type WildlifeWorkerLike } from '../../src/workers/wildlifeClient';
import type {
  WildlifeUpdateMessage,
  WildlifeWorkerRequest,
  WildlifeWorkerResponse,
} from '../../src/workers/wildlifeProtocol';
import { createWildlifeWorkerHandler } from '../../src/workers/wildlifeWorkerHandler';
import { TEST_PARAMS, syntheticFields } from '../sim/wildlife/helpers';

const { gridN, fields } = syntheticFields();
const START = 24_000;
const TARGET = START + 9_000;

/** A handler on a fake clock where every `now()` call takes `msPerCall`. */
function fakeWorker(msPerCall: number, post: (m: WildlifeWorkerResponse) => void) {
  let t = 0;
  const tasks: { at: number; fn: () => void }[] = [];
  const handle = createWildlifeWorkerHandler(post, {
    now: () => (t += msPerCall),
    schedule: (fn, ms) => tasks.push({ at: t + Math.max(0, ms), fn }),
  });
  const drain = (limit = 1e6): void => {
    for (let k = 0; k < limit && tasks.length > 0; k++) {
      tasks.sort((a, b) => a.at - b.at);
      const task = tasks.shift() as { at: number; fn: () => void };
      t = Math.max(t, task.at);
      task.fn();
    }
  };
  return { handle, drain };
}

function runHandler(msPerCall: number, targets: number[]): WildlifeWorkerResponse[] {
  const out: WildlifeWorkerResponse[] = [];
  const { handle, drain } = fakeWorker(msPerCall, (m) => out.push(m));
  for (const name of WILDLIFE_PLANET_FIELDS) {
    handle({ type: 'fields', fields: { [name]: fields[name] } });
  }
  handle({ type: 'init', seed: 'deity', startTick: START, gridN, params: TEST_PARAMS });
  for (const tick of targets) {
    handle({ type: 'advance', tick });
    drain(2);
  }
  drain();
  return out;
}

const updates = (out: WildlifeWorkerResponse[]): WildlifeUpdateMessage[] =>
  out.filter((m): m is WildlifeUpdateMessage => m.type === 'update');

describe('wildlife worker handler (in-process)', () => {
  it('reaches the same state as the model whatever the timing', () => {
    const model = createWildlifeModel({
      seed: 'deity',
      planet: wildlifePlanetInputs(gridN, fields),
      startStep: START / TEST_PARAMS.stepTicks,
      params: TEST_PARAMS,
    });
    while (model.tick < TARGET) model.advance();
    for (const [ms, targets] of [
      [1, [TARGET]],
      [9, [START + 130, START + 5_000, START + 4_000, TARGET]],
    ] as const) {
      const out = runHandler(ms, [...targets]);
      expect(out[0]?.type).toBe('ready');
      const list = updates(out);
      const last = list[list.length - 1] as WildlifeUpdateMessage;
      expect(last.step).toBe(TARGET / TEST_PARAMS.stepTicks);
      expect(last.herds).toEqual(herdSnapshotOf(model));
      const populations = list.filter((u) => u.populations).pop()?.populations;
      expect(populations).toEqual(populationsOf(model));
      expect(last.stepMs).toBeGreaterThan(0);
    }
  });

  it('never goes back to an earlier target', () => {
    const out: WildlifeWorkerResponse[] = [];
    const { handle, drain } = fakeWorker(1, (m) => out.push(m));
    handle({ type: 'fields', fields });
    handle({ type: 'init', seed: 'deity', startTick: START, gridN, params: TEST_PARAMS });
    handle({ type: 'advance', tick: START + 2_000 });
    handle({ type: 'advance', tick: START + 500 });
    drain();
    expect(updates(out).pop()?.tick).toBe(START + 2_000);
  });

  it('reports missing fields as an error message', () => {
    const out: WildlifeWorkerResponse[] = [];
    fakeWorker(1, (m) => out.push(m)).handle({ type: 'init', seed: 1, startTick: 0, gridN });
    expect(out).toEqual([
      { type: 'error', message: expect.stringContaining('elevation') as string },
    ]);
  });
});

describe('wildlife client', () => {
  it('sends one field copy per task, posts new steps only, and builds the view', () => {
    const sent: WildlifeWorkerRequest[] = [];
    const later: (() => void)[] = [];
    const terminate = vi.fn();
    const worker: WildlifeWorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage: (m) => {
        sent.push(m);
        handle(m);
      },
      terminate,
    };
    const { handle, drain } = fakeWorker(1, (data) =>
      worker.onmessage?.({ data } as MessageEvent<WildlifeWorkerResponse>),
    );
    const onReady = vi.fn();
    const client = createWildlifeClient({
      seed: 'deity',
      startTick: START,
      params: TEST_PARAMS,
      createWorker: () => worker,
      defer: (task) => later.push(task),
      onReady,
    });
    client.advanceTo(START);
    expect(client.getView()).toBeNull();
    client.setPlanet({ gridN, fields } as unknown as PlanetData);
    expect(sent.map((m) => m.type)).toEqual(['advance']); // nothing copied yet
    for (let task = later.shift(); task; task = later.shift()) {
      const before = sent.length;
      task();
      expect(sent.length - before).toBe(1);
    }
    expect(sent.filter((m) => m.type === 'fields').length).toBe(WILDLIFE_PLANET_FIELDS.length);
    expect(fields.elevation.length).toBeGreaterThan(0); // copies: the planet keeps its arrays
    expect(sent[sent.length - 1]?.type).toBe('init');
    drain();
    expect(onReady).toHaveBeenCalledTimes(1);
    const first = client.getView();
    expect(first?.current.tick).toBe(START);

    const count = sent.length;
    for (let t = START + 1; t <= START + 250; t++) client.advanceTo(t);
    expect(sent.length - count).toBe(2);
    drain();
    const view = client.getView();
    expect(view).not.toBe(first);
    expect(view?.current.step).toBe(START / 100 + 2);
    expect(view?.current.populations).toBe(first?.current.populations); // unchanged: shared
    expect(client.stats.lagSteps).toBe(0);
    client.dispose();
    expect(terminate).toHaveBeenCalled();
  });
});
