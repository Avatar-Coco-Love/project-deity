import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { FRAME_TRIANGLE_BUDGET, VEGETATION_TRIANGLE_RESERVE } from '../../../src/render/vegetation';
import { STATUE_WIDE_M } from '../../../src/render/effigies';
import { createPlanetUniforms } from '../../../src/render/planetMaterials';
import {
  BIRD_CLEARANCE_M,
  MARKER_TRIANGLES,
  WILDLIFE_TRIANGLE_CAP,
  createWildlifeLayer,
  placeQuality,
  wildlifeBudget,
  type WildlifeFrame,
  type WildlifeLayer,
} from '../../../src/render/wildlife/layer';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import { HerdState, MAX_HERDS, SPECIES, type WildlifeView } from '../../../src/sim/wildlife';
import { createSurfaceSample, type SurfaceSample } from '../../../src/world/chunkSurface';
import { unitAt, viewOf, type TestHerd } from './helpers';

const M = PLANET_RADIUS_M;
const EMPTY_SAMPLE: Readonly<SurfaceSample> = createSurfaceSample();
type Ground = (east: number, north: number) => Partial<SurfaceSample> & { heightM?: number };

interface Harness {
  readonly layer: WildlifeLayer;
  readonly camera: THREE.PerspectiveCamera;
  /** `dt` seconds per frame, `rate` times real time (0 paused). */
  run(
    view: WildlifeView | null,
    seconds: number,
    over?: Partial<WildlifeFrame>,
    dt?: number,
    rate?: number,
  ): void;
  /** Puts the camera `range` metres from the origin. */
  look(range: number): void;
  /** Drawn animals of a pool (0 quadrupeds, 1 birds, 2 fish): metres east, north, up. */
  animals(pool: number): { east: number; north: number; up: number; fade: number }[];
}

/** A layer over a flat patch around +Z, seen from `range` metres above and south of it. */
function harness(ground: Ground, range = 60): Harness {
  const fill = (x: number, y: number, z: number, out: SurfaceSample): void => {
    const { heightM = 5, ...rest } = ground((x / z) * M, (y / z) * M);
    const r = 1 + heightM / M;
    Object.assign(out, EMPTY_SAMPLE, { r, nx: x, ny: y, nz: z, seaDepthM: -heightM }, rest);
  };
  const scratch = createSurfaceSample();
  const layer = createWildlifeLayer({
    radius: 1,
    uniforms: createPlanetUniforms(1, { x: 0, y: 0, z: 1 }),
    surfaceAt: (x, y, z, _season, _rise, out) => (fill(x, y, z, out), true),
    surfaceHeight: (x, y, z) => {
      fill(x, y, z, scratch);
      return Math.max(0, scratch.r - 1 + Math.max(0, scratch.localDepthM) / M);
    },
  });
  const camera = new THREE.PerspectiveCamera(50, 0.6, 1e-5, 10);
  camera.up.set(0, 0, 1);
  const look = (from: number): void => {
    camera.position.set(0, (-0.8 * from) / M, 1 + (0.6 * from) / M);
    camera.lookAt(0, 0, 1);
    camera.updateMatrixWorld();
  };
  look(range);
  let now = 0;
  let tick = 100;
  return {
    layer,
    camera,
    look,
    run(view, seconds, over = {}, dt = 1 / 30, rate = 1) {
      for (let s = 0; s < seconds; s += dt) {
        now += dt;
        tick += 10 * dt * rate;
        layer.update({
          camera,
          width: 480,
          height: 800,
          view,
          renderTick: tick,
          nowS: now,
          dt,
          budget: WILDLIFE_TRIANGLE_CAP,
          ground: 0,
          show: 'all',
          ...over,
        });
      }
    },
    animals(pool) {
      const mesh = layer.object.children[pool] as THREE.Mesh;
      if (!mesh.visible) return [];
      const g = mesh.geometry as THREE.InstancedBufferGeometry;
      const p = g.getAttribute('iPos').array;
      const f = g.getAttribute('iFacing').array;
      return Array.from({ length: g.instanceCount }, (_, i) => {
        const x = camera.position.x + (p[4 * i] as number) / M;
        const y = camera.position.y + (p[4 * i + 1] as number) / M;
        const z = camera.position.z + (p[4 * i + 2] as number) / M;
        return {
          east: (x / z) * M,
          north: (y / z) * M,
          up: (Math.hypot(x, y, z) - 1) * M,
          fade: f[4 * i + 3] as number,
        };
      });
    },
  };
}

const herd = (species: string, size: number, over: Partial<TestHerd> = {}): TestHerd => ({
  id: 9,
  species,
  size,
  ...over,
});

describe('wildlife layer: near', () => {
  it('draws a small herd one to one, standing on the drawn ground', () => {
    const h = harness((east) => ({ heightM: 20 + 0.1 * east }));
    h.run(viewOf([herd('deer', 12)]), 3);
    const drawn = h.animals(0);
    expect(drawn).toHaveLength(12);
    // All there, and no longer fading.
    for (let i = 0; i < 5; i++) {
      h.run(viewOf([herd('deer', 12)]), 0.05);
      for (const a of h.animals(0)) expect(a.fade).toBe(1);
    }
    // Float32 metres relative to the camera: millimetres.
    for (const a of drawn) expect(a.up).toBeCloseTo(20 + 0.1 * a.east, 1);
    expect(h.layer.stats.drawCalls).toBe(1);
    expect(h.layer.stats.dots).toBe(0);
  });

  it('never draws land animals in the sea, a lake or a river, and keeps them drawn beside it', () => {
    const river: Ground = (east) =>
      Math.abs(east - 4) < 5 ? { localDepthM: 1.5, flow: 1 } : { localDepthM: -1 };
    const sea: Ground = (east) => ({ heightM: -0.4 * east });
    const ribbon: Ground = (_, north) => ({ ribbon: Math.abs(north) < 6 ? 1 : 0 });
    const wet = [
      (e: number) => Math.abs(e - 4) < 5,
      (e: number) => e > 0,
      (_: number, n: number) => Math.abs(n) < 6,
    ];
    [river, sea, ribbon].forEach((ground, k) => {
      const h = harness(ground);
      const view = viewOf([herd('bison', 20)]);
      let least = Infinity;
      for (let i = 0; i < 60; i++) {
        h.run(view, 0.1);
        for (const a of h.animals(0)) expect(wet[k]?.(a.east, a.north)).toBe(false);
        if (i > 30) least = Math.min(least, h.animals(0).length);
      }
      expect(least).toBeGreaterThanOrEqual(12);
    });
  });

  it('draws no land animals where there is only water', () => {
    const h = harness(() => ({ heightM: -10 }));
    h.run(viewOf([herd('wolf', 6)]), 2);
    expect(h.animals(0)).toHaveLength(0);
  });

  it('keeps fish under the surface of deep enough water', () => {
    const h = harness((east) => ({ heightM: -0.3 * (east + 20) }));
    h.run(viewOf([herd('herring', 300)]), 3);
    const fish = h.animals(2);
    expect(fish.length).toBeGreaterThan(30);
    for (const f of fish) {
      expect(f.up).toBeLessThan(-0.1);
      expect(f.up).toBeGreaterThan(-2);
      expect(0.3 * (f.east + 20)).toBeGreaterThan(0.99);
    }
    const lake = harness(() => ({ heightM: 5, localDepthM: 4 }));
    lake.run(viewOf([herd('trout', 60)]), 3);
    expect(lake.animals(2).length).toBeGreaterThan(20);
    for (const f of lake.animals(2)) {
      expect(f.up).toBeLessThan(9);
      expect(f.up).toBeGreaterThan(7);
    }
  });

  it('flies birds clear of steep ground', () => {
    const height = (n: number): number => 30 + 60 * Math.max(0, Math.sin(n / 25));
    const h = harness((_, north) => ({ heightM: height(north) }));
    const view = viewOf([herd('starling', 200)]);
    for (let i = 0; i < 40; i++) {
      h.run(view, 0.1);
      for (const b of h.animals(1)) {
        expect(b.up).toBeGreaterThan(height(b.north) + BIRD_CLEARANCE_M - 0.6);
      }
    }
    expect(h.animals(1).length).toBeGreaterThan(20);
  });

  // One test per species: twenty simulated minutes at four ranges each.
  it.each([
    ['deer', 0, 5],
    ['starling', 1, 5],
    ['gull', 1, 5],
    ['goose', 1, 5],
    ['herring', 2, -30],
  ] as const)(
    'only scales a formation when the camera zooms, however long the session: %s',
    (species, pool, heightM) => {
      let scaled = 0;
      for (const range of [40, 80, 160, 320]) {
        const h = harness(() => ({ heightM }), range);
        const view = viewOf([herd(species, 30)]);
        h.run(view, 1200, {}, 0.25);
        h.run(view, 2, {}, 0.25, 0);
        const before = h.animals(pool);
        h.look(1.03 * range);
        h.run(view, 1 / 30, {}, 1 / 30, 0);
        const after = h.animals(pool);
        expect(after).toHaveLength(before.length);
        before.forEach((p, i) => {
          const q = after[i] as typeof p;
          const moved = Math.hypot(q.east - p.east, q.north - p.north);
          // sqrt(1.03) = 1.5 % farther from the centre at most; positions are exact to ~2 cm.
          expect(moved).toBeLessThan(0.017 * Math.hypot(p.east, p.north) + 0.05);
          if (moved > 0.06) scaled++;
        });
      }
      expect(scaled).toBeGreaterThan(0);
    },
  );

  it('fades animals in when the camera turns to a group that is near already', () => {
    const h = harness(() => ({}), 200);
    const view = viewOf([herd('deer', 24)]);
    h.camera.lookAt(0, -1, 1);
    h.camera.updateMatrixWorld();
    h.run(view, 3);
    expect(h.animals(0)).toHaveLength(0);
    h.look(200);
    let most = 0;
    for (let i = 0; i < 30; i++) {
      h.run(view, 1 / 30);
      const fades = h.animals(0).map((a) => a.fade);
      const sum = fades.reduce((a, b) => a + b, 0);
      // 10 members a frame at 2.5 / s each: never a block of animals at once.
      expect(sum - most).toBeLessThan(2.1);
      most = sum;
    }
    expect(most).toBe(24);
  });

  it('judges places by medium', () => {
    const s = (over: Partial<SurfaceSample>): SurfaceSample => ({
      ...createSurfaceSample(),
      ...over,
    });
    expect(placeQuality('land', s({ seaDepthM: -3 }))).toBe(1);
    expect(placeQuality('land', s({ seaDepthM: 0.1 }))).toBe(0);
    expect(placeQuality('land', s({ seaDepthM: -3, localDepthM: 0.1 }))).toBe(0);
    expect(placeQuality('sea', s({ seaDepthM: 5, tempC: 10 }))).toBe(1);
    expect(placeQuality('sea', s({ seaDepthM: 5, tempC: -30 }))).toBe(0);
    expect(placeQuality('sea', s({ seaDepthM: 0.5 }))).toBe(0);
    expect(placeQuality('lake', s({ seaDepthM: 5 }))).toBe(0);
    expect(placeQuality('lake', s({ seaDepthM: -80, localDepthM: 5 }))).toBe(1);
  });
});

describe('wildlife layer: far and between', () => {
  it('shows a dot from afar and crossfades to animals', () => {
    const view = viewOf([herd('deer', 12)]);
    const h = harness(() => ({}), 5000);
    h.run(view, 3);
    expect(h.layer.stats).toMatchObject({
      dots: 1,
      animalGroups: 0,
      dotTriangles: 2,
      drawCalls: 1,
    });
    h.camera.position.set(0, -50 / M, 1 + 40 / M);
    h.camera.updateMatrixWorld();
    h.run(view, 0.3);
    // Halfway: both.
    expect(h.layer.stats).toMatchObject({ dots: 1, animalGroups: 1 });
    for (const a of h.animals(0)) expect(a.fade).toBeLessThan(0.8);
    h.run(view, 1);
    expect(h.layer.stats).toMatchObject({ dots: 0, animalGroups: 1 });
  });

  it('never shows a dot through the planet', () => {
    const h = harness(() => ({}), 5000);
    h.camera.position.set(0, 0, -2);
    h.camera.lookAt(0, 0, 0);
    h.camera.updateMatrixWorld();
    h.run(viewOf([herd('deer', 12)]), 3);
    expect(h.layer.stats).toMatchObject({ groups: 1, dots: 0, drawCalls: 0 });
  });

  it('draws nothing without a view, while hidden, and only dots over a wildlife overlay', () => {
    const view = viewOf([herd('deer', 12)]);
    const h = harness(() => ({}));
    h.run(null, 1);
    expect(h.layer.stats).toMatchObject({ groups: 0, drawCalls: 0, triangles: 0 });
    h.run(view, 2, { show: 'none' });
    expect(h.layer.object.visible).toBe(false);
    expect(h.layer.stats).toMatchObject({ drawCalls: 0, triangles: 0 });
    h.run(view, 2, { show: 'dots' });
    expect(h.layer.stats).toMatchObject({ animalGroups: 0, dots: 1 });
  });

  it('picks the group under a thumb', () => {
    const h = harness(() => ({}), 5000);
    h.run(viewOf([herd('deer', 12)]), 3);
    expect(h.layer.pick(240 + 15, 400 - 10)?.id).toBe(9);
    expect(h.layer.pick(240 + 60, 400)).toBeNull();
    // Behind a hill 1 km in front of the camera.
    expect(h.layer.pick(240, 400, 1000 / M)).toBeNull();
    expect(h.layer.positionOf(9)?.z).toBeCloseTo(1, 6);
    expect(h.layer.positionOf(10)).toBeNull();
  });
});

describe('wildlife layer: what stands in the way (M5-68)', () => {
  type Drawn = { east: number; north: number; fade: number };
  /** Members keep their order while all are drawn. */
  const farthestStep = (a: readonly Drawn[], b: readonly Drawn[]): number =>
    Math.max(
      ...a.map((p, i) =>
        Math.hypot(p.east - (b[i] as Drawn).east, p.north - (b[i] as Drawn).north),
      ),
    );
  const at = (east: number, north: number) => {
    const [x, y, z] = unitAt(east, north);
    return { x, y, z };
  };
  const ring = [
    { at: at(0, 0), radiusM: 1.4 },
    ...Array.from({ length: 7 }, (_, i) => {
      const a = (2 * Math.PI * i) / 7;
      return { at: at(16 * Math.cos(a), 16 * Math.sin(a)), radiusM: 4.8 };
    }),
  ];
  const nearest = (h: Harness): number =>
    Math.min(
      ...h.animals(0).flatMap((p) =>
        ring.map(({ at: f, radiusM }) => {
          return Math.hypot(p.east - (f.x / f.z) * M, p.north - (f.y / f.z) * M) - radiusM;
        }),
      ),
    );

  it.each([1, 4, 100])('a herd passes through a village without a hut or a jump: %ix', (rate) => {
    const h = harness(() => ({}), 90);
    h.layer.setFeet(ring);
    // Antelopes at 2.2 m/s: 22 m a step, right through the middle.
    const from = (k: number) => herd('antelope', 24, { east: -60 + 22 * k, north: 1 });
    h.run(viewOf([from(0)]), 3, {}, 1 / 30, 0);
    let tick = 100;
    let before = h.animals(0);
    expect(before).toHaveLength(24);
    for (let k = 1; k <= 6; k++) {
      const view = viewOf([from(k)], [from(k - 1)], tick);
      tick += 100;
      const dt = Math.min(1 / 30, 10 / rate / 4);
      for (let s = 0; s < 10 / rate - 1e-9; s += dt) {
        h.run(view, dt / 2, {}, dt, rate);
        const now = h.animals(0);
        expect(now).toHaveLength(24);
        for (const a of now) expect(a.fade).toBe(1);
        expect(nearest(h)).toBeGreaterThan(0);
        // As fast as the herd at that speed, and some steps to the side.
        expect(farthestStep(before, now)).toBeLessThan((4 + 5 * rate) * dt);
        before = now;
      }
    }
  });

  it('goes round an effigy at the water, also while the river sweeps animals aside', () => {
    // A river right behind it: who comes too near is pulled to the herd, past the statue.
    const h = harness((_, north) => (north > 5 && north < 60 ? { ribbon: 1 } : {}), 90);
    const statue = at(0, 0);
    h.layer.setFeet([{ at: statue, radiusM: STATUE_WIDE_M }]);
    const from = (k: number) => herd('antelope', 36, { east: -50 + 22 * k, north: -6 });
    h.run(viewOf([from(0)]), 3, {}, 1 / 30, 0);
    let tick = 100;
    for (let k = 1; k <= 5; k++) {
      const view = viewOf([from(k)], [from(k - 1)], tick);
      tick += 100;
      for (let s = 0; s < 10; s += 1 / 30) {
        h.run(view, 1 / 60);
        for (const p of h.animals(0)) {
          expect(Math.hypot(p.east, p.north)).toBeGreaterThan(STATUE_WIDE_M);
        }
      }
    }
  });

  it('a hut set down in a resting herd is left at a walk, and the way back is open', () => {
    const h = harness(() => ({}), 60);
    const view = viewOf([herd('deer', 14, { state: HerdState.Resting })]);
    h.run(view, 3);
    h.layer.setFeet([{ at: at(0, 0), radiusM: 5 }]);
    let before = h.animals(0);
    for (let k = 0; k < 90; k++) {
      h.run(view, 1 / 60);
      const now = h.animals(0);
      expect(farthestStep(before, now)).toBeLessThan(6 / 30);
      before = now;
    }
    for (const p of before) expect(Math.hypot(p.east, p.north)).toBeGreaterThan(5);
    h.layer.setFeet([]);
    h.run(view, 12);
    expect(Math.min(...h.animals(0).map((p) => Math.hypot(p.east, p.north)))).toBeLessThan(4);
  });

  it('animals make way for people near the camera, not at a blur nor from afar', () => {
    const view = viewOf([herd('deer', 14, { state: HerdState.Sleeping })]);
    const closest = (range: number, rate: number): number => {
      const h = harness(() => ({}), range);
      h.run(view, 3);
      const target = h.animals(0)[3] as Drawn;
      const { x, y, z } = at(target.east, target.north);
      const people = { count: 1, at: Float64Array.of(x, y, z) };
      h.run(view, 2, { people }, 1 / 30, rate);
      return Math.min(
        ...h.animals(0).map((p) => Math.hypot(p.east - target.east, p.north - target.north)),
      );
    };
    expect(closest(60, 1)).toBeGreaterThan(1.5);
    expect(closest(60, 100)).toBeLessThan(0.2);
    expect(closest(320, 1)).toBeLessThan(0.2);
  });

  it('a sleeping herd stands still and lies down; one that wakes gets up and goes', () => {
    const h = harness(() => ({}), 60);
    const asleep = viewOf([herd('deer', 14, { state: HerdState.Sleeping })]);
    h.run(asleep, 6);
    const a = h.animals(0);
    h.run(asleep, 5);
    expect(farthestStep(a, h.animals(0))).toBeLessThan(0.01);
    const lying = h.animals(0).filter((p) => p.up < 4.5).length;
    expect(lying).toBeGreaterThan(8);
    h.run(viewOf([herd('deer', 14)]), 6);
    expect(h.animals(0).filter((p) => p.up < 4.95)).toEqual([]);
    expect(farthestStep(a, h.animals(0))).toBeGreaterThan(0.3);
  });
});

describe('wildlife warm-up', () => {
  const concealed = (layer: WildlifeLayer): void => {
    expect(layer.object.visible).toBe(false);
    expect(layer.stats).toMatchObject({ groups: 0, triangles: 0, dots: 0, drawCalls: 0 });
    expect(layer.reservedTriangles).toBe(0);
    expect(layer.shown()).toEqual([]);
    expect(layer.positionOf(1)).toBeNull();
    for (let x = 0; x <= 400; x += 40) {
      for (let y = 0; y <= 800; y += 40) expect(layer.pick(x, y)).toBeNull();
    }
  };

  it('shows none of its groups between slices, wherever it stops, and can be given up', () => {
    // A clock that jumps makes every slice a single step: all of them are looked at.
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 100));
    const h = harness(() => ({}));
    let slices = 0;
    while (!h.layer.warmUp(new THREE.Vector3(0, 0, 2), () => {})) {
      concealed(h.layer);
      slices++;
    }
    concealed(h.layer);
    expect(slices).toBeGreaterThan(40);
    const cut = harness(() => ({}));
    for (let i = 0; i < 15; i++) cut.layer.warmUp(new THREE.Vector3(0, 0, 2), () => {});
    cut.layer.stopWarmUp();
    now.mockRestore();
    concealed(cut.layer);
    const view = viewOf([herd('deer', 12)]);
    const cold = harness(() => ({}));
    cut.run(view, 2);
    cold.run(view, 2);
    expect(cut.animals(0)).toEqual(cold.animals(0));
  });

  it('uses every program once, in slices, and leaves nothing behind', () => {
    const h = harness(() => ({}));
    const drawn = new Set<string>();
    let done = false;
    for (let i = 0; i < 1000 && !done; i++) {
      done = h.layer.warmUp(new THREE.Vector3(0, 0, 2), (object) => {
        expect(object.visible).toBe(true);
        for (const m of object.children) if (m.visible) drawn.add(m.name);
      });
      concealed(h.layer);
    }
    expect(done).toBe(true);
    expect([...drawn].sort()).toEqual([
      'wildlife-bird',
      'wildlife-fish',
      'wildlife-markers',
      'wildlife-quadruped',
    ]);
    expect(h.layer.object.visible).toBe(false);
    expect(h.layer.shown()).toEqual([]);
    // Real ground again: no land animals on open water.
    const sea = harness(() => ({ heightM: -10 }));
    while (!sea.layer.warmUp(new THREE.Vector3(0, 0, 2), () => {}));
    sea.run(viewOf([herd('deer', 12)]), 2);
    expect(sea.animals(0)).toHaveLength(0);
    // And the same picture as without a warm-up.
    const cold = harness(() => ({}));
    const view = viewOf([herd('deer', 12)]);
    h.run(view, 2);
    cold.run(view, 2);
    expect(h.animals(0)).toEqual(cold.animals(0));
  });
});

describe('wildlife budget', () => {
  it('is what terrain and reserve leave, capped; dots of all groups fit the reserve', () => {
    const of = (terrain: number): number =>
      wildlifeBudget(FRAME_TRIANGLE_BUDGET, VEGETATION_TRIANGLE_RESERVE, terrain);
    expect(of(0)).toBe(WILDLIFE_TRIANGLE_CAP);
    expect(of(147_000)).toBe(1000);
    expect(of(150_000)).toBe(0);
    // Sky, clouds, rain and the pin take ~200 of the reserve.
    expect(MARKER_TRIANGLES * MAX_HERDS + 200).toBeLessThanOrEqual(VEGETATION_TRIANGLE_RESERVE);
  });

  it('is never exceeded by a crowd; what does not fit stays a dot', () => {
    // Every species twelve times within ~200 m.
    const crowd = Array.from({ length: 12 * SPECIES.length }, (_, i) => {
      const s = SPECIES[i % SPECIES.length];
      return herd(s?.key ?? '', 900, { id: i + 1, east: (i % 14) * 14 - 90, north: i - 60 });
    });
    const h = harness((east) => (east > 0 ? { heightM: 5 } : { heightM: -9 }), 200);
    const view = viewOf(crowd);
    for (const budget of [WILDLIFE_TRIANGLE_CAP, 3000, 500, 0]) {
      for (let i = 0; i < 30; i++) {
        h.run(view, 0.05, { budget });
        expect(h.layer.stats.triangles).toBeLessThanOrEqual(budget);
        expect(h.layer.reservedTriangles).toBeGreaterThanOrEqual(h.layer.stats.triangles);
        expect(h.layer.stats.drawCalls).toBeLessThanOrEqual(4);
      }
      expect(h.layer.stats.dotTriangles).toBeLessThanOrEqual(MARKER_TRIANGLES * MAX_HERDS);
    }
    // All but those outside the picture, which keep their state.
    expect(h.layer.stats.dots).toBeGreaterThan(crowd.length - 5);
  });
});
