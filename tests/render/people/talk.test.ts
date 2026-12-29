import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PRAYED_FOR } from '../../../src/sim/worship';
import { createPeopleLayer, focalPx } from '../../../src/render/people/layer';
import { MAX_SIGNS, SIGN_S } from '../../../src/render/people/signs';
import { createPlanetUniforms } from '../../../src/render/planetMaterials';
import { type EventId, Reading } from '../../../src/shared/chronicle';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import type { StoryToldEvent } from '../../../src/shared/events';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import type { EntityId } from '../../../src/shared/types';
import {
  type People,
  ReadingReason,
  type Walk,
  type Whereabouts,
  createWalkPose,
  generateGroup,
  metresBetween,
  walkPose,
} from '../../../src/sim';
import { Act, Block } from '../../../src/sim/daily';

const M = PLANET_RADIUS_M;
const at = (east: number, north = 0) => latLonToVec3(north / M, east / M);
const { people } = generateGroup({ seed: 5, tick: 0, size: 40 });
const ids = people.persons.map((p) => p.id);
const [a, b, c] = ids as [EntityId, EntityId, EntityId];
const story = 7 as EventId;

const AT_EASE = {
  indoors: false,
  doing: { act: Act.Stroll, block: Block.Free, why: null },
  needs: [0, 0, 0, 0, 0],
  thought: null,
} as const;
const onWay = (id: EntityId, walk: Walk): Whereabouts => ({ id, walk, faces: null, ...AT_EASE });
const stand = (id: EntityId, east: number, north = 0): Whereabouts => ({
  ...onWay(id, { path: [at(east, north)], startTick: 0, speed: 1 }),
  faces: at(east, north + 50),
});
const talk = (
  teller: EntityId,
  listener: EntityId,
  heard: StoryToldEvent['heard'] = 'new',
  reading: Reading = Reading.Wonder,
): StoryToldEvent => ({
  ...{ type: 'StoryTold', teller, listener, event: story, reading, heard, tick: 0 },
});
/** `id` believes the story to be `reading`. */
const believing = (id: EntityId, reading: Reading): People => ({
  ...people,
  persons: people.persons.map((p) =>
    p.id !== id
      ? p
      : {
          ...p,
          beliefs: [
            {
              ...{ event: story, reading, certainty: 50, from: null, hops: 0, tick: 0, grown: 0 },
              why: ReadingReason.Common,
            },
          ],
        },
  ),
});

/** Level ground; the camera `up` metres over (0, 0), looking down, north up. */
function setup(folk = people) {
  let life = 1;
  const layer = createPeopleLayer({
    radius: 1,
    uniforms: createPlanetUniforms(1, { x: 0, y: 0, z: 1 }),
    surfaceAt(x, y, z, _season, _rise, out) {
      Object.assign(out, { r: 1, nx: x, ny: y, nz: z });
      return true;
    },
    surfaceHeight: () => 0,
    lifeAt: () => life,
  });
  const camera = new THREE.PerspectiveCamera(60, 0.5, 1e-5, 100);
  let tick = 0;
  const frame = (
    whereabouts: readonly Whereabouts[],
    { up = 60, dt = 1 / 60, rate = 1, show = true } = {},
  ): void => {
    tick += dt * 10 * rate;
    camera.position.set(0, 0, 1 + up / M);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const size = { width: 400, height: 800 };
    layer.update({
      ...{ camera, ...size, people: folk, whereabouts, renderTick: tick, dt, budget: 1e6, show },
    });
  };
  const run = (w: readonly Whereabouts[], seconds: number, options = {}): void => {
    for (let i = 0; i < Math.round(60 * seconds); i++) frame(w, options);
  };
  const signs = () => layer.shown().flatMap(({ id, sign }) => (sign ? [{ id, ...sign }] : []));
  const mesh = layer.object.children[2] as THREE.Mesh;
  const opacities = () =>
    Array.from(
      { length: layer.stats.signs },
      (_, i) => mesh.geometry.getAttribute('iMark').getZ(i) as number,
    );
  const of = (id: EntityId) => {
    const found = layer.shown().find((p) => p.id === id);
    if (!found) throw new Error('not drawn');
    const [x, y, z] = found.at;
    return { ...found, at: { x, y, z } };
  };
  const facing = (id: EntityId): [number, number] => {
    const i = layer.shown().findIndex((p) => p.id === id);
    const face = (layer.object.children[0] as THREE.Mesh).geometry.getAttribute('iFacing');
    return [face.getX(i), face.getY(i)];
  };
  return {
    ...{ layer, camera, frame, run, signs, mesh, opacities, of, facing },
    tick: () => tick,
    setLife: (x: number) => (life = x),
  };
}

describe('which talks show a sign', () => {
  const two = [stand(a, 0), stand(b, 4)];

  it('news: over the teller, with their reading', () => {
    const { layer, frame, signs, mesh } = setup();
    frame(two);
    expect(mesh.visible).toBe(false);
    layer.talked(talk(a, b, 'new', Reading.Wrath));
    frame(two);
    expect(signs()).toEqual([{ id: a, reading: Reading.Wrath, turned: false }]);
    expect(mesh.visible).toBe(true);
    expect(layer.stats.signs).toBe(1);
  });

  it('a mind that changed: over the listener too, with what they think now', () => {
    const { layer, frame, signs } = setup(believing(b, Reading.Neglect));
    layer.talked(talk(a, b, 'turned', Reading.Wrath));
    frame(two);
    expect(signs()).toContainEqual({ id: a, reading: Reading.Wrath, turned: false });
    expect(signs()).toContainEqual({ id: b, reading: Reading.Neglect, turned: true });
  });

  it('not those that change nothing or only make surer', () => {
    const { layer, frame, signs, facing } = setup();
    for (const heard of ['surer', 'unmoved', 'doubted'] as const) layer.talked(talk(a, b, heard));
    for (let i = 0; i < 30; i++) frame(two);
    expect(signs()).toEqual([]);
    expect(facing(a)[1]).toBeGreaterThan(0.99);
  });

  it('one at a time; a changed mind comes before what they told', () => {
    const { layer, run, signs } = setup(believing(a, Reading.Mercy));
    layer.talked(talk(a, b, 'new', Reading.Wrath));
    run(two, 1);
    layer.talked(talk(a, c, 'new', Reading.Wonder));
    run(two, 1);
    expect(signs().filter((s) => s.id === a)).toMatchObject([{ reading: Reading.Wrath }]);
    layer.talked(talk(b, a, 'turned', Reading.Mercy));
    run(two, SIGN_S - 0.5);
    expect(signs().find((s) => s.id === a)).toMatchObject({ reading: Reading.Mercy, turned: true });
    run(two, 1);
    expect(signs()).toEqual([]);
  });

  it('nobody in a hut, under the fog, far away or while people are hidden', () => {
    const { layer, frame, run, signs, setLife } = setup();
    layer.talked(talk(a, b));
    layer.talked(talk(b, a));
    frame([stand(a, 0), { ...stand(b, 4), indoors: true }]);
    expect(signs().map((s) => s.id)).toEqual([a]);
    setLife(0);
    frame(two);
    expect(layer.stats.signs).toBe(0);
    run(two, SIGN_S);
    layer.talked(talk(a, b));
    frame(two);
    expect(signs()).toEqual([]);
    run(two, SIGN_S);
    setLife(1);
    layer.talked(talk(a, b));
    frame(two, { up: 300 });
    expect(signs()).toEqual([]);
    run(two, SIGN_S);
    layer.talked(talk(a, b));
    frame(two, { show: false });
    frame(two);
    expect(signs()).toEqual([]);
    expect(layer.stats.signs).toBe(0);
  });

  it('fades where it is when somebody goes in, and does not come back', () => {
    const { layer, frame, run, signs, opacities } = setup();
    const inside = [{ ...stand(a, 0), indoors: true }, stand(b, 4)];
    layer.talked(talk(a, b));
    run(two, 2);
    frame(inside);
    expect(signs()).toEqual([]);
    run(inside, 0.1);
    expect(opacities()[0]).toBeGreaterThan(0.3);
    expect(opacities()[0]).toBeLessThan(0.8);
    run(inside, 0.3);
    expect(layer.stats.signs).toBe(0);
    run(two, 0.5);
    expect(layer.stats.signs).toBe(0);
    // Gone at once, as at 100x: it stands for a while all the same, but is nobody's.
    layer.talked(talk(a, b));
    frame(two);
    run(inside, 1.4);
    expect(signs()).toEqual([]);
    expect(opacities()).toEqual([1]);
    run(inside, 0.5);
    expect(layer.stats.signs).toBe(0);
    // Nor does anybody get one at the door.
    layer.talked(talk(a, b));
    const door: Walk = { path: [at(0), at(1)], startTick: 0, speed: 0.01 };
    frame([{ ...onWay(a, { ...door, speed: 0.3 }), indoors: true }, stand(b, 4)]);
    expect(signs()).toEqual([]);
    frame([{ ...onWay(a, door), indoors: true }, stand(b, 4)]);
    expect(signs()).toHaveLength(1);
  });

  it('fades with distance', () => {
    const at = (up: number): number => {
      const { layer, run, opacities } = setup();
      layer.talked(talk(a, b));
      run(two, 1, { up });
      return opacities()[0] ?? 0;
    };
    expect(at(60)).toBe(1);
    const [near, middle, far] = [at(200), at(270), at(340)];
    expect(near).toBeGreaterThan(middle);
    expect(middle).toBeGreaterThan(0);
    expect(far).toBe(0);
  });
});

describe('many talks', () => {
  /** In a column to the north, the nearest to the camera last in the list. */
  const all = ids.map((id, i) => stand(id, 0, 1.5 * (ids.length - 1 - i)));

  it('show at most 12 signs, the nearest, and keep them as others come', () => {
    expect(MAX_SIGNS).toBe(12);
    const { layer, frame, run, signs, mesh } = setup();
    for (const id of ids) layer.talked(talk(id, a === id ? b : a));
    frame(all);
    const first = new Set(signs().map((s) => s.id));
    expect(first).toEqual(new Set(ids.slice(-MAX_SIGNS)));
    expect((mesh.geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(MAX_SIGNS);
    run(all, 2);
    expect(new Set(signs().map((s) => s.id))).toEqual(first);
    // The others are old news when these go.
    run(all, SIGN_S);
    expect(signs()).toEqual([]);
  });

  it('never flicker at 100x, and last as long as at 1x', () => {
    for (const rate of [1, 100]) {
      const { layer, frame, signs, opacities } = setup();
      const dt = 1 / 60;
      const since = new Map<number, number>();
      const lasted: number[] = [];
      let before = 0;
      frame(all);
      for (let i = 0; i < 60 * 20; i++) {
        // Everyone tells something once a game hour: 0.4 s at 100x.
        for (const [k, id] of ids.entries()) {
          if (rate === 100 ? (i + k) % 24 === 0 : (i + 61 * k) % 2400 === 0) {
            layer.talked(talk(id, a === id ? b : a, 'new', (i % 4) as Reading));
          }
        }
        frame(all, { rate, dt });
        const now = new Set(signs().map((s) => s.id));
        expect(now.size).toBeLessThanOrEqual(MAX_SIGNS);
        for (const id of now) if (!since.has(id)) since.set(id, i);
        for (const [id, start] of since) {
          if (now.has(id as EntityId)) continue;
          lasted.push((i - start) * dt);
          since.delete(id);
        }
        // No jump of all light together: each fades over 0.3 s.
        const light = opacities().reduce((s, o) => s + o, 0);
        expect(Math.abs(light - before)).toBeLessThanOrEqual(MAX_SIGNS * (dt / 0.3) + 1e-3);
        before = light;
      }
      expect(lasted.length).toBeGreaterThan(5);
      expect(Math.min(...lasted)).toBeGreaterThan(1.9);
      expect(Math.max(...lasted)).toBeLessThan(SIGN_S + 0.1);
    }
  });

  it('stay while the world is paused', () => {
    const { layer, run, signs } = setup();
    layer.talked(talk(a, b));
    run([stand(a, 0), stand(b, 4)], 2);
    run([stand(a, 0), stand(b, 4)], 60, { rate: 0 });
    expect(signs()).toHaveLength(1);
    run([stand(a, 0), stand(b, 4)], SIGN_S);
    expect(signs()).toEqual([]);
  });
});

describe('two who talk', () => {
  it('face each other where they stand, then turn back', () => {
    const { layer, run, facing } = setup();
    const two = [stand(a, 0), stand(b, 6)];
    run(two, 1);
    expect(facing(a)[1]).toBeGreaterThan(0.99);
    layer.talked(talk(a, b));
    run(two, 1.5);
    expect(facing(a)[0]).toBeGreaterThan(0.99);
    expect(facing(b)[0]).toBeLessThan(-0.99);
    run(two, 6);
    expect(facing(a)[1]).toBeGreaterThan(0.99);
  });

  it('stop on their way for a moment, and are where the sim has them soon after', () => {
    for (const rate of [1, 2, 4]) {
      const { layer, frame, of, tick, facing } = setup();
      // A bend 10 m on, and another walk that begins there and then while they are behind.
      const speed = 1.25;
      const first: Walk = { path: [at(0), at(0, 10)], startTick: 0, speed };
      const next: Walk = { path: [at(0, 10), at(200, 10)], startTick: 80, speed };
      const now = (): Whereabouts[] => [onWay(a, tick() + 1 >= 80 ? next : first), stand(b, -5, 6)];
      const pose = createWalkPose();
      let last: ReturnType<typeof of>['at'] | null = null;
      let longest = 0;
      let still = 0;
      let behind = 0;
      const dt = 1 / 60;
      let told = false;
      for (let i = 0; tick() < 200; i++) {
        if (!told && tick() > 60) {
          layer.talked(talk(a, b));
          told = true;
        }
        frame(now(), { rate, dt });
        const me = of(a);
        walkPose((now()[0] as Whereabouts).walk, tick(), pose);
        behind = Math.max(behind, metresBetween(me.at, pose));
        if (last) {
          const step = metresBetween(me.at, last);
          longest = Math.max(longest, step / (speed * rate * dt));
          if (step < 1e-6 && tick() > 1) {
            still += dt;
            if (still > 0.5 && rate === 1) expect(facing(a)[0]).toBeLessThan(-0.8);
          }
        }
        last = me.at;
      }
      expect(still).toBeGreaterThan(rate < 4 ? 1 : 0.5);
      expect(still).toBeLessThan(1.6);
      expect(behind).toBeLessThanOrEqual(3.01);
      // Never faster than a jog: no jump, also not from walk to walk.
      expect(longest).toBeLessThan(1.7);
      expect(of(a).lag).toBe(0);
      walkPose(next, tick(), pose);
      expect(metresBetween(of(a).at, pose)).toBeLessThan(0.01);
    }
  });

  it('are where the sim has them when shown again after a stop', () => {
    const { layer, frame, run, of, tick } = setup();
    const far = { path: [at(0), at(10)], startTick: 0, speed: 1 };
    run([onWay(a, far), stand(b, 4)], 1);
    layer.talked(talk(a, b));
    run([onWay(a, far), stand(b, 4)], 1);
    frame([onWay(a, far), stand(b, 4)], { show: false });
    const next: Walk = { path: [at(20), at(30)], startTick: tick(), speed: 1 };
    run([onWay(a, next), stand(b, 4)], 0.3);
    const pose = createWalkPose();
    walkPose(next, tick(), pose);
    expect(metresBetween(of(a).at, pose)).toBeLessThan(0.1);
  });

  it('do not stop where time runs fast', () => {
    const { layer, frame, of } = setup();
    const walk: Walk = { path: [at(0), at(500)], startTick: 0, speed: 1 };
    const w = [onWay(a, walk), stand(b, 3)];
    frame(w, { rate: 10 });
    layer.talked(talk(a, b));
    for (let i = 0; i < 20; i++) {
      frame(w, { rate: 10 });
      expect(of(a).lag).toBe(0);
    }
  });
});

describe('a tap on a sign', () => {
  const pickWith = (s: ReturnType<typeof setup>, isSeen = () => true) => {
    const view = { camera: s.camera, width: 400, height: 800 };
    return (x: number, y: number) => s.layer.pick(x, y, view, isSeen);
  };

  it('is one on the person, before those it covers, and names the story', () => {
    const s = setup();
    const pxPerM = focalPx(s.camera, 800) / 60;
    // b stands right where the sign of a is drawn.
    const two = [stand(a, 0), stand(b, 0, 22 / pxPerM)];
    s.run(two, 1);
    const pick = pickWith(s);
    expect(pick(200, 400 - 22)).toMatchObject({ id: b, onSign: false, story: null });
    s.layer.talked(talk(a, b));
    s.run(two, 1);
    expect(pick(200, 400 - 22)).toMatchObject({ id: a, onSign: true, story });
    expect(pick(200, 400)).toMatchObject({ id: a, story });
    // Within a thumb of it.
    s.frame([stand(a, 0)]);
    expect(pick(200, 400 - 50)).toMatchObject({ id: a, onSign: false, story });
    expect(pick(200, 400 - 75)).toBeNull();
    // Out of sight.
    expect(pickWith(s, () => false)(200, 400 - 22)).toBeNull();
  });
});

describe('cost', () => {
  it('is 2 triangles a sign, one call, nothing without any; and all is freed', () => {
    const { layer, frame, mesh } = setup();
    const all = ids.map((id, i) => stand(id, i % 6, Math.floor(i / 6)));
    frame(all);
    const { triangles } = layer.stats;
    for (const id of ids) layer.talked(talk(id, a === id ? b : a));
    frame(all);
    expect(layer.stats.triangles - triangles).toBe(2 * MAX_SIGNS);
    const freed: string[] = [];
    const { material, geometry } = mesh as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    geometry.addEventListener('dispose', () => freed.push('geometry'));
    material.addEventListener('dispose', () => freed.push('material'));
    const marks = material.uniforms.uMarks?.value as THREE.Texture;
    marks.addEventListener('dispose', () => freed.push('texture'));
    layer.dispose();
    expect(freed.sort()).toEqual(['geometry', 'material', 'texture']);
  });
});

describe('prayers (M5-38)', () => {
  const eid = (n: number) => n as EventId;
  const spots = [stand(a, 0), stand(b, 6)];

  it('a sign over who prays, until it is over; not the same ones after it', () => {
    const { layer, run, signs } = setup();
    const open = [{ person: a, event: eid(3) }];
    layer.setPrayers(open);
    run(spots, 4 * SIGN_S);
    expect(signs()).toEqual([{ id: a, reading: 'prayer', turned: false }]);
    layer.setPrayers([{ person: b, event: eid(4) }]);
    run(spots, 2);
    expect(signs().map((s) => s.id)).toEqual([b]);
    layer.setPrayers([]);
    run(spots, 2);
    expect(signs()).toEqual([]);
    expect(layer.stats.signs).toBe(0);
  });

  it('shows what they ask for (M5-58)', () => {
    for (const { need, sign } of PRAYED_FOR) {
      const { layer, run, signs } = setup();
      layer.setPrayers([{ person: a, event: eid(3), need }]);
      run(spots, 1);
      expect(signs()).toEqual([{ id: a, reading: sign, turned: false }]);
    }
    expect(new Set(PRAYED_FOR.map((p) => p.sign)).size).toBe(PRAYED_FOR.length);
  });

  it('makes room for what they tell, and is there again after it', () => {
    const { layer, run, signs } = setup();
    layer.setPrayers([{ person: a, event: eid(3) }]);
    run(spots, 1);
    layer.talked(talk(a, b));
    run(spots, 1);
    expect(signs()).toEqual([{ id: a, reading: Reading.Wonder, turned: false }]);
    run(spots, SIGN_S + 1);
    expect(signs()).toEqual([{ id: a, reading: 'prayer', turned: false }]);
  });

  it('comes back with who prayed, after they were away', () => {
    const { layer, run, signs } = setup();
    layer.setPrayers([{ person: a, event: eid(3) }]);
    run(spots, 1);
    run([{ ...stand(a, 0), indoors: true }, stand(b, 6)], 2);
    expect(signs()).toEqual([]);
    run(spots, 1);
    expect(signs().map((s) => s.id)).toEqual([a]);
  });
});
