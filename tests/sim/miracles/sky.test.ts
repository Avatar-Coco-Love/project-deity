import { describe, expect, it } from 'vitest';
import type { SkyMiracleKind } from '../../../src/shared/commands';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import type { EventOf } from '../../../src/shared/events';
import { localPlane } from '../../../src/shared/localPlane';
import type { SurfacePoint, Tick } from '../../../src/shared/types';
import {
  Act,
  Author,
  EventKind,
  FAITH_UNITS,
  LIGHTNING,
  RAIN,
  Reading,
  type SaveData,
  type SettlementView,
  type Sim,
  type SimOptions,
  type SimWorld,
  TICKS_PER_DAY,
  captureSave,
  createFogGrid,
  createSim,
  createSimDriver,
  isFireLit,
  nextReport,
  readSave,
  savedSimOptions,
} from '../../../src/sim';
import {
  type HourReport,
  type PlaceHour,
  type WatchedPlace,
  type WeatherSystem,
  hourDue,
} from '../../../src/sim/weather';

const HERE = latLonToVec3(0.35, 1);
/** Sea on the other side of the planet. */
const SEA = latLonToVec3(-0.35, -2);
const land = (): SimWorld => ({
  standingWaterAt: (_x, _y, z) => (z < 0 ? 'ocean' : 'none'),
  slopeAt: () => 0,
  elevationM: () => 100,
  elevationAfterEditM: () => 108,
  setTerrainEdits: () => undefined,
  fertilityAt: () => 0.5,
  freshWaterDistanceM: () => 500,
  temperatureC: () => 18,
});

type Hour = Partial<Omit<PlaceHour, 'id'>>;
/** The same weather for everyone: that of the hour that ends then. */
function weatherOf(at: (end: Tick) => Hour): WeatherSystem {
  let watched: readonly WatchedPlace[] = [];
  return {
    advanceTo: () => [],
    watch: (places) => void (watched = places),
    reportDue(tick): HourReport | null {
      const end = hourDue(tick);
      if (end === null) return null;
      const hour = { rain: 100, fell: 5, storm: 0, ...at(end) };
      return { tick: end, places: watched.map(({ id }) => ({ id, ...hour })), memory: null };
    },
    getView: () => null,
    stats: { step: 0, lagSteps: 0, stepMs: NaN },
    dispose: () => undefined,
  };
}

const run = (sim: Sim, ticks: number): void => {
  for (let i = 0; i < ticks; i++) sim.tick();
};
const runTo = (sim: Sim, tick: Tick): void => run(sim, tick - sim.getView().tick);
const cast = (miracle: SkyMiracleKind, target: SurfacePoint) =>
  ({ type: 'CastMiracle', miracle, target }) as const;

function world(options: SimOptions = {}, faith = 1000): Sim {
  const sim = createSim({
    ...{ seed: 5, startTick: 0, fog: createFogGrid(), faithUnits: faith * FAITH_UNITS },
    ...options,
  });
  sim.setWorld(land());
  return sim;
}
/** With people, at tick 150. */
function village(options: SimOptions = {}): Sim {
  const sim = world(options);
  sim.enqueue({ type: 'PlaceEffigy', position: HERE });
  runTo(sim, 150);
  return sim;
}
const settled = (sim: Sim): SettlementView & { home: SurfacePoint } => {
  const [s] = sim.getView().settlements;
  if (!s?.home) throw new Error('nobody lives there');
  return { ...s, home: s.home };
};
const near = (sim: Sim, east: number, north = 0): SurfacePoint =>
  localPlane(settled(sim).home).at(east, north);
const hutsOf = (sim: Sim) => sim.getView().layouts.flatMap((l) => l.huts);
const kinds = (sim: Sim, kind: EventKind) =>
  sim.getView().chronicle.events.filter((e) => e.kind === kind);
const reopened = (sim: Sim, weather?: WeatherSystem): Sim => {
  const save = captureSave({ view: sim.getView(), camera: null }) as SaveData;
  const reading = readSave(structuredClone(save));
  if (reading.kind !== 'ok') throw new Error(JSON.stringify(reading));
  const again = createSim({ ...savedSimOptions(reading.save), ...(weather ? { weather } : {}) });
  again.setWorld(land());
  return again;
};
/** Everything but what is made anew with each sim. */
const state = (sim: Sim) => {
  const { fog, wildlife, weatherMemory, ...view } = sim.getView();
  return { ...view, fog: fog?.cells, wildlife: !!wildlife, memory: !!weatherMemory };
};

describe('asking for rain or lightning', () => {
  it.each(['rain', 'lightning'] as const)('%s: every refusal, in order, changes nothing', (m) => {
    const cost = m === 'rain' ? RAIN.cost : LIGHTNING.cost;
    const reasonOf = (sim: Sim, target: SurfacePoint) => {
      const reason = sim.check(cast(m, target));
      let told: string | null = null;
      const off = sim.on('CommandRejected', (e) => (told = e.reason));
      const before = state(sim);
      sim.enqueue(cast(m, target));
      sim.enqueue({ type: 'SetTimeSpeed', speed: 0 });
      sim.tick();
      off();
      // Asked first and applied, both say the same.
      expect(told).toBe(reason);
      if (reason) expect({ ...state(sim), timeSpeed: 1, paused: false }).toEqual(before);
      return reason;
    };
    expect(reasonOf(world(), { x: 0, y: NaN, z: 0 })).toBe('invalid');
    expect(reasonOf(createSim({ fog: createFogGrid() }), HERE)).toBe('notReady');
    expect(reasonOf(world(), HERE)).toBe('noEffigy');
    const poor = (left: number): Sim => {
      const sim = world({}, 50 + left);
      sim.enqueue({ type: 'PlaceEffigy', position: HERE });
      sim.enqueue({ type: 'SetTimeSpeed', speed: 0 });
      sim.tick();
      sim.enqueue({ type: 'SetTimeSpeed', speed: 1 });
      sim.tick();
      return sim;
    };
    // The fog comes before the price: nothing under it is told.
    expect(reasonOf(poor(0), latLonToVec3(1.2, 1))).toBe('fog');
    expect(reasonOf(poor(cost - 2), HERE)).toBe('faith');
    const rich = poor(cost + 1);
    expect(reasonOf(rich, HERE)).toBeNull();
    expect(rich.getView().faith.amount).toBeCloseTo(1, 1);
  });

  it('a shower where one falls already is refused, beside it not', () => {
    const sim = village();
    sim.enqueue(cast('rain', settled(sim).home));
    sim.tick();
    expect(sim.check(cast('rain', near(sim, RAIN.radiusM - 5)))).toBe('limit');
    expect(sim.check(cast('rain', near(sim, RAIN.radiusM + 5)))).toBeNull();
    expect(sim.check(cast('lightning', settled(sim).home))).toBeNull();
  });

  it('a new god can pay for two showers: enough to end a dry spell', () => {
    const sim = world({}, 100);
    sim.enqueue({ type: 'PlaceEffigy', position: HERE });
    sim.tick();
    expect(sim.getView().faith.amount).toBeGreaterThanOrEqual(2 * RAIN.cost);
    expect(RAIN.cost).toBe(2 * LIGHTNING.cost);
  });
});

describe('a shower', () => {
  it('rains at once, also while paused, and ends for all in one tick', () => {
    const sim = village();
    // At work: they give thanks for coming here before that.
    run(sim, 1500);
    sim.enqueue({ type: 'SetTimeSpeed', speed: 0 });
    sim.enqueue(cast('rain', near(sim, 100)));
    sim.tick();
    const from = sim.getView().tick;
    const [shower] = sim.getView().showers;
    expect(shower).toMatchObject({ from });
    const until = shower?.until ?? NaN;
    expect(until - from).toBeGreaterThan(1200);
    expect(until - from).toBeLessThanOrEqual(1600);
    const isWet = (): boolean => settled(sim).sky.rain !== null;
    expect(isWet()).toBe(true);
    expect(isFireLit(settled(sim).stocks, settled(sim).sky)).toBe(false);
    expect(kinds(sim, EventKind.Rain)).toHaveLength(1);
    sim.enqueue({ type: 'SetTimeSpeed', speed: 1 });
    runTo(sim, from + 400);
    const { whereabouts } = sim.getView();
    expect(whereabouts.filter((w) => w.doing.act === Act.Shelter).length).toBeGreaterThan(5);
    runTo(sim, until - 1);
    expect([isWet(), sim.getView().showers.length]).toEqual([true, 1]);
    sim.tick();
    expect([isWet(), sim.getView().showers.length]).toEqual([false, 0]);
  });

  it('wets the ground alike whenever it began: about 0.2', () => {
    const wetter = [0, 1, 250, 399].map((later) => {
      const [sim, dry] = [village(), village()];
      run(sim, later);
      sim.enqueue(cast('rain', settled(sim).home));
      for (const s of [sim, dry]) runTo(s, 3000);
      return settled(sim).sky.wetness - settled(dry).sky.wetness;
    });
    for (const w of wetter) expect(w).toBeCloseTo(wetter[0] as number, 1);
    expect(Math.min(...wetter)).toBeGreaterThan(0.15);
    expect(Math.max(...wetter)).toBeLessThan(0.25);
  });

  it('fills the store as natural rain does', () => {
    const [sim, dry] = [village(), village()];
    sim.enqueue(cast('rain', settled(sim).home));
    for (const s of [sim, dry]) run(s, 1200);
    const water = (s: Sim): number => settled(s).stocks[1] ?? NaN;
    expect(water(sim)).toBeGreaterThan(1.3 * water(dry));
  });

  it('out of reach of the village it is told as rain nearby, and nobody goes in', () => {
    const sim = village();
    sim.enqueue(cast('rain', near(sim, RAIN.radiusM + 60)));
    sim.tick();
    expect(settled(sim).sky.rain).toBeNull();
    expect(kinds(sim, EventKind.Rain)).toMatchObject([{ who: [null], numbers: [0] }]);
    expect(reopened(sim).getView().showers).toEqual(sim.getView().showers);
  });

  it('goes on across a save and ends in the same tick', () => {
    const whole = village();
    whole.enqueue(cast('rain', settled(whole).home));
    whole.enqueue(cast('lightning', near(whole, 60)));
    whole.tick();
    const until = whole.getView().showers[0]?.until ?? NaN;
    let parts = reopened(whole);
    for (const at of [200, 499, 500, 501, until - 1, until, until + 1]) {
      runTo(whole, at);
      runTo(parts, at);
      expect(state(parts), String(at)).toEqual(state(whole));
      parts = reopened(parts);
    }
    for (const s of [whole, parts]) runTo(s, 4000);
    expect(state(parts)).toEqual(state(whole));
    expect(whole.getView().showers).toEqual([]);
  });

  it('ends with a report of an hour', () => {
    for (const t of [0, 99, 100, 101, 499, 500, 12345]) {
      const at = nextReport(t);
      expect(hourDue(at)).not.toBeNull();
      expect(at - t).toBeGreaterThan(0);
      expect(at - t).toBeLessThanOrEqual(400);
    }
  });
});

describe('lightning', () => {
  it('scorches the ground for a year, and leaves no trace on water', () => {
    const fog = createFogGrid();
    fog.reveal(SEA, 0.1);
    const sim = village({ fog });
    const bolts: EventOf<'LightningStruck'>[] = [];
    sim.on('LightningStruck', (e) => bolts.push(e));
    const spot = near(sim, 80, 60);
    for (const at of [spot, SEA, spot]) sim.enqueue(cast('lightning', at));
    sim.tick();
    expect(bolts).toHaveLength(3);
    // Struck twice, one black place.
    expect(sim.getView().scorches).toMatchObject([{ house: null }]);
    expect(bolts[0]).toMatchObject({ type: 'LightningStruck', house: null });
    // Nothing the player's world is drawn from tells who sent it.
    expect(Object.keys(bolts[0] ?? {}).sort()).toEqual(['at', 'house', 'tick', 'type']);
    const { tick } = sim.getView();
    runTo(sim, tick + LIGHTNING.blackTicks - 2);
    expect(sim.getView().scorches).toHaveLength(1);
    run(sim, 3);
    expect(sim.getView().scorches).toEqual([]);
  }, 60_000);

  it('blackens the hut it is sent at or beside, and hurts nobody', () => {
    const sim = village();
    const [hut, other] = hutsOf(sim);
    if (!hut || !other) throw new Error('no huts');
    const count = sim.getView().people.persons.length;
    const beside = localPlane(hut.at).at(hut.radiusM + LIGHTNING.seeksM - 0.5, 0);
    sim.enqueue(cast('lightning', beside));
    sim.tick();
    const [scorch] = sim.getView().scorches;
    expect(hut.houses).toContain(scorch?.house);
    expect(scorch?.at).toEqual({ x: hut.at.x, y: hut.at.y, z: hut.at.z });
    expect(kinds(sim, EventKind.Lightning)).toMatchObject([
      { who: [settled(sim).id, scorch?.house], by: Author.God, numbers: [1] },
    ]);
    // Those who live there know of it.
    const { persons } = sim.getView().people;
    expect(persons).toHaveLength(count);
    const id = kinds(sim, EventKind.Lightning)[0]?.id;
    const ours = persons.filter((p) => p.house === scorch?.house && p.beliefs.length > 0);
    expect(ours.some((p) => p.beliefs.some((b) => b.event === id))).toBe(true);
  });

  it('a salvo is one story, greater than a single bolt; far off it is another', () => {
    const sim = village();
    for (const east of [60, 90, 120]) sim.enqueue(cast('lightning', near(sim, east)));
    sim.enqueue(cast('lightning', near(sim, 700)));
    sim.tick();
    expect(kinds(sim, EventKind.Lightning)).toMatchObject([
      { who: [settled(sim).id, null], numbers: [3] },
      { who: [null, null], numbers: [1] },
    ]);
  });
});

describe('storms strike by themselves', () => {
  const stormy = () => weatherOf(() => ({ storm: 60, rain: 300, fell: 80 }));
  const bolts = (sim: Sim) => {
    const all: { tick: Tick; at: SurfacePoint; house: unknown }[] = [];
    sim.on('LightningStruck', ({ tick, at, house }) => all.push({ tick, at, house }));
    return all;
  };

  it('now and then, near the village, and the same at every speed and across a save', () => {
    const days = 12;
    const one = village({ weather: stormy() });
    const seen = bolts(one);
    runTo(one, days * TICKS_PER_DAY);
    // 24 hours of storm a day, 8 % each.
    expect(seen.length).toBeGreaterThan(3);
    expect(seen.length).toBeLessThan(50);
    expect(seen.some((b) => b.house !== null)).toBe(true);
    const plane = localPlane(settled(one).home);
    for (const { at } of seen) {
      const p: [number, number] = [0, 0];
      plane.locate(at, p);
      expect(Math.hypot(...p)).toBeLessThan(LIGHTNING.storm.awayM[1] + 1);
    }
    for (const e of kinds(one, EventKind.Lightning)) {
      expect(e).toMatchObject({ by: Author.Nature });
      expect(e.who[0]).toBe(settled(one).id);
    }

    const fast = village({ weather: stormy() });
    const again = bolts(fast);
    fast.enqueue({ type: 'SetTimeSpeed', speed: 100 });
    fast.tick();
    const driver = createSimDriver(fast);
    while (fast.getView().tick < 6 * TICKS_PER_DAY) driver.frame(0.05);
    const until = fast.getView().tick;
    const saved = reopened(fast, stormy());
    const later = bolts(saved);
    runTo(saved, days * TICKS_PER_DAY);
    expect([...again.filter((b) => b.tick <= until), ...later]).toEqual(seen);
  }, 60_000);

  it('never without a storm', () => {
    const sim = village();
    const seen = bolts(sim);
    runTo(sim, 5 * TICKS_PER_DAY);
    expect(seen).toEqual([]);
    expect(kinds(sim, EventKind.Lightning)).toEqual([]);
  });
});

describe('miracle or nature: the same to those who see it', () => {
  /** What everyone makes of the first event of a kind. */
  const readings = (sim: Sim, kind: EventKind): Reading[] => {
    const id = kinds(sim, kind)[0]?.id;
    return sim
      .getView()
      .people.persons.flatMap((p) => p.beliefs.filter((b) => b.event === id))
      .map((b) => b.reading);
  };
  const isMixed = (all: readonly Reading[]): void => {
    expect(all.some((r) => r === Reading.Chance)).toBe(true);
    expect(all.some((r) => r !== Reading.Chance)).toBe(true);
  };

  it('lightning by day is wrath or wonder to some and chance to others, whoever sent it', () => {
    const god = village({ startTick: 0 });
    // Most are outdoors at some hour of the first day.
    runTo(god, 5000);
    god.enqueue(cast('lightning', near(god, 60)));
    god.tick();
    isMixed(readings(god, EventKind.Lightning));

    const nature = village({ weather: weatherOf(() => ({ storm: 60, rain: 300, fell: 80 })) });
    for (let i = 0; i < 40 * TICKS_PER_DAY; i++) {
      nature.tick();
      if (readings(nature, EventKind.Lightning).length > 5) break;
    }
    expect(kinds(nature, EventKind.Lightning)[0]?.by).toBe(Author.Nature);
    isMixed(readings(nature, EventKind.Lightning));
  }, 60_000);

  it('rain in a dry spell, of the god or of the sky, is told with the spell as its cause', () => {
    // With water for days, so that nobody prays: then the prayer is the cause (M5-38).
    const [DRY, AGAIN] = [2 * TICKS_PER_DAY, 4 * TICKS_PER_DAY];
    const dry = (end: Tick): Hour => (end > DRY ? {} : { rain: 0, fell: 0 });
    const god = village({ weather: weatherOf(dry) });
    runTo(god, DRY + 50);
    god.enqueue(cast('rain', settled(god).home));
    god.tick();
    const nature = village({
      weather: weatherOf((end) => (end > DRY ? { rain: 320, fell: 60 } : { rain: 0, fell: 0 })),
    });
    runTo(nature, DRY + 501);
    for (const [sim, by] of [
      [god, Author.God],
      [nature, Author.Nature],
    ] as const) {
      const [spell] = kinds(sim, EventKind.DrySpell);
      const [rain] = kinds(sim, EventKind.Rain);
      expect(rain).toMatchObject({ by, cause: spell?.id, who: [settled(sim).id] });
      expect(rain?.numbers[0]).toBeGreaterThan(60);
      isMixed(readings(sim, EventKind.Rain));
    }
    // It was told, so its end is not.
    runTo(god, AGAIN);
    expect(kinds(god, EventKind.DrySpellOver)).toEqual([]);
  });

  it('on an ordinary day natural rain is not told, and that of the god is a small thing', () => {
    const sim = village({
      weather: weatherOf((end) => (end > 2000 ? { rain: 300, fell: 60 } : {})),
    });
    runTo(sim, 2600);
    expect(settled(sim).sky.rain).not.toBeNull();
    expect(kinds(sim, EventKind.Rain)).toEqual([]);
    sim.enqueue(cast('rain', settled(sim).home));
    sim.tick();
    const [rain] = kinds(sim, EventKind.Rain);
    expect(rain).toMatchObject({ by: Author.God, numbers: [0], cause: null });
  });
});

describe('the end of a dry spell (M5-37)', () => {
  it('that no rain was told of is told once, and all who live there know', () => {
    const back = 4 * TICKS_PER_DAY;
    // Never much at a time.
    const sim = village({
      weather: weatherOf((end) => (end > back ? { rain: 140, fell: 40 } : { rain: 0, fell: 0 })),
    });
    runTo(sim, 9 * TICKS_PER_DAY);
    const [spell] = kinds(sim, EventKind.DrySpell);
    const over = kinds(sim, EventKind.DrySpellOver);
    expect(kinds(sim, EventKind.Rain)).toEqual([]);
    expect(over).toMatchObject([{ cause: spell?.id, by: Author.Nature }]);
    const told = sim
      .getView()
      .people.persons.flatMap((p) => p.beliefs.filter((b) => b.event === over[0]?.id));
    expect(told.length).toBeGreaterThan(10);
    expect(told.some((b) => b.reading === Reading.Mercy)).toBe(true);
    expect(told.some((b) => b.reading === Reading.Chance)).toBe(true);
  });
});
