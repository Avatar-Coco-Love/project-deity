import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  PEOPLE_TRIANGLES,
  TAP_PERSON_PX,
  type PeopleFrame,
  createPeopleLayer,
  focalPx,
  personPx,
} from '../../../src/render/people/layer';
import { lookOf, styleOf } from '../../../src/render/people/looks';
import { markStrength } from '../../../src/render/people/marks';
import { CYCLE_LEGS } from '../../../src/render/people/material';
import { PAINT, PART_COUNT, peopleMeshes } from '../../../src/render/people/meshes';
import { createPlanetUniforms } from '../../../src/render/planetMaterials';
import { latLonToVec3 } from '../../../src/shared/cubeSphere';
import { PERSON_LOOKS, PERSON_PART } from '../../../src/shared/models/settlement';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import {
  type Person,
  Skill,
  TICKS_PER_YEAR,
  type Walk,
  type Whereabouts,
  ageAt,
  generateGroup,
} from '../../../src/sim';
import { Act, Block } from '../../../src/sim/daily';

/** Out in the open, with nothing on their mind. */
const AT_EASE = {
  indoors: false,
  doing: { act: Act.Stroll, block: Block.Free, why: null },
  needs: [0, 0, 0, 0, 0],
  thought: null,
} as const;

const M = PLANET_RADIUS_M;
const at = (east: number, north = 0) => latLonToVec3(north / M, east / M);
const { people } = generateGroup({ seed: 5, tick: 0, size: 150 });
const [first] = people.persons as readonly [Person];

const stand = (id: Whereabouts['id'], east: number, north: number): Whereabouts => ({
  id,
  walk: { path: [at(east, north)], startTick: 0, speed: 1 },
  faces: at(east + 10, north),
  ...AT_EASE,
});
/** Everyone in rows, 3 m apart. */
const crowd = people.persons.map((p, i) => stand(p.id, 3 * (i % 15) - 21, 3 * Math.floor(i / 15)));

interface FrameOptions extends Partial<Pick<PeopleFrame, 'inHand' | 'dt' | 'budget' | 'show'>> {
  readonly up?: number;
  readonly rate?: number;
  readonly north?: number;
}

/** Ground 100 m high that rises by `slope` to the east. */
function setup(slope = 0) {
  const drawnAt = (x: number, z: number): number => 1 + (100 + slope * Math.atan2(x, z) * M) / M;
  const layer = createPeopleLayer({
    radius: 1,
    uniforms: createPlanetUniforms(1, { x: 0, y: 0, z: 1 }),
    surfaceAt(x, y, z, _season, _rise, out) {
      out.r = drawnAt(x, z);
      const n = new THREE.Vector3(x - slope * z, y, z + slope * x).normalize();
      out.nx = n.x;
      out.ny = n.y;
      out.nz = n.z;
      return true;
    },
    surfaceHeight: () => 100 / M,
  });
  const camera = new THREE.PerspectiveCamera(60, 0.5, 1e-5, 100);
  let tick = 0;
  /** `rate` times real time, the camera `up` metres over the ground at (0, 0), looking down. */
  const frame = (
    whereabouts: readonly Whereabouts[],
    {
      up = 60,
      dt = 1 / 60,
      rate = 1,
      budget = 1e6,
      show = true,
      north = 0,
      ...more
    }: FrameOptions = {},
  ): void => {
    tick += dt * 10 * rate;
    const c = at(0, north);
    const r = 1 + (100 + up) / M;
    camera.position.set(c.x * r, c.y * r, c.z * r);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    layer.update({
      camera,
      width: 400,
      height: 800,
      people,
      whereabouts,
      renderTick: tick,
      dt,
      budget,
      show,
      ...more,
    });
  };
  const array = (pool: number, name: string): Float32Array =>
    (layer.object.children[pool] as THREE.Mesh).geometry.getAttribute(name).array as Float32Array;
  return { layer, frame, array, camera };
}

describe('looks', () => {
  it('follow age and trade, and stay the same', () => {
    const born = (years: number): Person => ({ ...first, birth: -years * TICKS_PER_YEAR });
    const skilled = (skill: number): Person => ({
      ...born(30),
      skills: first.skills.map((_, i) => (i === skill ? 90 : 10)),
    });
    expect(lookOf(born(9), 0)).toBe('child');
    expect(lookOf(born(70), 0)).toBe('elder');
    expect(lookOf(skilled(Skill.Hunting), 0)).toBe('hunter');
    expect(lookOf(skilled(Skill.Foraging), 0)).toBe('gatherer');
    expect(lookOf(skilled(Skill.Building), 0)).toBe('villager');
    expect(styleOf(born(2), 0).size).toBeLessThan(styleOf(born(9), 0).size);
    expect(styleOf(born(9), 0).size).toBeLessThan(styleOf(born(15), 0).size);
    expect(styleOf(first, 0)).toEqual(styleOf(first, 0));
    expect(styleOf(first, 0)).toEqual(styleOf(first, 100));
  });

  it('are all there in a group, with clothes by house', () => {
    const styles = people.persons.map((p) => ({ p, s: styleOf(p, 0) }));
    expect(new Set(styles.map(({ s }) => s.look)).size).toBe(PERSON_LOOKS.length);
    expect(new Set(styles.map(({ s }) => s.skin)).size).toBeGreaterThan(2);
    for (const { p, s } of styles) {
      const relative = styles.find((o) => o.p.house === p.house);
      expect(s.cloth).toBe(relative?.s.cloth);
      expect(s.look === 'child').toBe(ageAt(p, 0) < 16);
    }
  });
});

describe('meshes', () => {
  it('hold every look in a row, padded with points without area', () => {
    for (const far of [false, true]) {
      const m = peopleMeshes(far);
      expect(m.rows).toBe(PERSON_LOOKS.length);
      expect(m.texels).toHaveLength(8 * m.rows * m.vertexCount);
      expect(m.texels.every(Number.isFinite)).toBe(true);
      expect(m.vertexCount / 3).toBeLessThanOrEqual(far ? 60 : 200);
      const paints = new Set<number>();
      for (let v = 0; v < m.vertexCount; v++) {
        paints.add(m.texels[4 * (m.vertexCount + v) + 3] as number);
      }
      for (const paint of [PAINT.Skin, PAINT.Cloth, PAINT.Hair]) expect(paints).toContain(paint);
    }
  });

  it('swing free arms, hardly one that holds a tool, not one that holds up a basket', () => {
    const { swing, pivots, legs } = peopleMeshes(false);
    const row = (look: (typeof PERSON_LOOKS)[number]) => PERSON_LOOKS.indexOf(look);
    const arms = (look: (typeof PERSON_LOOKS)[number]) =>
      Array.from(swing.subarray(3 * row(look), 3 * row(look) + 3));
    expect(arms('villager')).toEqual([0.5, 0.5, 0]);
    expect(arms('gatherer')).toEqual([0.5, 0, 0]);
    const [left, right, carried] = arms('hunter');
    expect(left).toBe(0.5);
    expect(right).toBeLessThan(0.2);
    // The spear turns with the hand that holds it.
    expect(carried).toBe(right);
    const pivot = (part: number) => {
      const i = 3 * (PART_COUNT * row('hunter') + part);
      return Array.from(pivots.subarray(i, i + 3));
    };
    expect(pivot(PERSON_PART.Carried)).toEqual(pivot(PERSON_PART.ArmRight));
    for (const leg of legs) expect(leg).toBeGreaterThan(0.4);
  });
});

describe('the shader', () => {
  it('hides people under the fog of war', () => {
    const { layer } = setup();
    // The signs of talk ask `lifeAt` (talk.test.ts).
    for (const mesh of layer.object.children.slice(0, 2)) {
      const { vertexShader, fragmentShader } = (mesh as THREE.Mesh)
        .material as THREE.ShaderMaterial;
      expect(vertexShader).toMatch(/vFade = [^;]*\* fogLife\(fogValue\(up\)\);/);
      expect(fragmentShader).toMatch(/vFade <= grain\) discard;/);
    }
  });
});

describe('people layer', () => {
  it('puts everyone with the feet on the drawn ground', () => {
    const { layer, frame, array, camera } = setup(0.3);
    const some = crowd.slice(0, 20);
    frame(some);
    expect(layer.stats.far).toBe(20);
    const iPos = array(1, 'iPos');
    for (let i = 0; i < 20; i++) {
      const p = [0, 1, 2].map(
        (k) => camera.position.getComponent(k) + (iPos[4 * i + k] as number) / M,
      ) as [number, number, number];
      const ground = 1 + (100 + 0.3 * Math.atan2(p[0], p[2]) * M) / M;
      expect((Math.hypot(...p) - ground) * M).toBeCloseTo(0, 2);
      // They look east, uphill.
      expect(array(1, 'iFacing')[4 * i]).toBeGreaterThan(0.99);
      expect(array(1, 'iMotion')[4 * i + 2]).toBeCloseTo(0.3, 2);
      expect(array(1, 'iMotion')[4 * i + 3]).toBeCloseTo(0, 2);
    }
  });

  it('draws 150 within its share in 2 calls (two more for signs of talk and dots), the nearest in full', () => {
    const { layer, frame } = setup();
    expect(layer.object.children).toHaveLength(4);
    frame(crowd, { up: 90, north: 15 });
    const { near, far, triangles } = layer.stats;
    expect(near + far).toBe(150);
    // Too small for the full version (M5-65: they are no longer drawn larger from afar).
    expect(near).toBe(0);
    expect(layer.stats.marks).toBe(150);
    expect(triangles).toBeLessThanOrEqual(PEOPLE_TRIANGLES);
    expect(layer.reservedTriangles).toBe(triangles);
    frame(crowd, { up: 25, north: 15 });
    expect(layer.stats.near).toBeGreaterThan(30);
    expect(layer.stats.marks).toBe(0);
    expect(layer.stats.triangles).toBeLessThanOrEqual(PEOPLE_TRIANGLES);
    expect(layer.reservedTriangles).toBe(PEOPLE_TRIANGLES);
    frame(crowd, { up: 90, north: 15, budget: 3000 });
    expect(layer.stats.triangles).toBeLessThanOrEqual(3000);
    expect(layer.stats.far).toBeGreaterThan(50);
    frame(crowd, { up: 90, budget: -5 });
    expect(layer.stats.triangles).toBe(0);
  });

  it('fades people in, and then they are there', () => {
    const { frame, array } = setup();
    const near = { up: 25 };
    frame([stand(first.id, 0, 0)], near);
    frame([stand(first.id, 0, 0)], near);
    expect(array(0, 'iFacing')[3]).toBeGreaterThan(0);
    expect(array(0, 'iFacing')[3]).toBeLessThan(0.1);
    for (let i = 0; i < 60; i++) frame([stand(first.id, 0, 0)], near);
    expect(array(0, 'iFacing')[3]).toBe(1);
  });

  it('draws and keeps nothing from afar or while hidden', () => {
    const { layer, frame } = setup();
    frame(crowd, { up: 400 });
    // All in the far version: only what they need.
    expect(layer.stats.far).toBe(150);
    expect(layer.reservedTriangles).toBe(layer.stats.triangles);
    expect(layer.reservedTriangles).toBeLessThan(7000);
    frame(crowd, { up: 5000 });
    expect(layer.stats.near + layer.stats.far).toBe(0);
    expect(layer.reservedTriangles).toBe(0);
    frame(crowd, { show: false });
    expect(layer.object.visible).toBe(false);
    expect(layer.reservedTriangles).toBe(0);
    frame([]);
    expect(layer.object.visible).toBe(false);
  });

  it('steps by the ground covered, stands still when paused, and turns without a jerk', () => {
    const { layer, frame, array } = setup();
    const walk: Walk = { path: [at(0), at(8), at(8, 40)], startTick: 0, speed: 1.25 };
    const w: Whereabouts = { id: first.id, walk, faces: null, ...AT_EASE };
    const up = 30;
    // Their ground is known from the first frame on, and so how near they are.
    frame([w], { up });
    frame([w], { up });
    const cycle = CYCLE_LEGS * (peopleMeshes(false).legs[array(0, 'iLook')[0] as number] as number);
    let steps = 0;
    let phase = array(0, 'iMotion')[0] as number;
    let face = [0, 1, 2].map((k) => array(0, 'iFacing')[k] as number);
    for (let i = 0; i < 600; i++) {
      frame([w], { up });
      const next = array(0, 'iMotion')[0] as number;
      steps += (next - phase + 2 * Math.PI) % (2 * Math.PI);
      phase = next;
      const now = [0, 1, 2].map((k) => array(0, 'iFacing')[k] as number);
      const turned = now.reduce((s, v, k) => s + v * (face[k] as number), 0);
      expect(turned).toBeGreaterThan(0.98);
      face = now;
    }
    expect(face[1]).toBeGreaterThan(0.99);
    expect(array(0, 'iMotion')[1]).toBeGreaterThan(0.99);
    const size = array(0, 'iPos')[3] as number;
    expect((steps / (2 * Math.PI)) * cycle * size).toBeCloseTo(12.5, 0);
    frame([w], { rate: 0, up });
    frame([w], { rate: 0, up });
    expect(array(0, 'iMotion')[0]).toBe(phase);
    expect(layer.stats.walking).toBe(1);
    // At 100x nobody's legs whirl.
    for (let i = 0; i < 3; i++) frame([w], { rate: 30, up });
    const late = array(0, 'iMotion')[0] as number;
    frame([w], { rate: 30, up });
    const turn = ((array(0, 'iMotion')[0] as number) - late + 2 * Math.PI) % (2 * Math.PI);
    expect(turn / (2 * Math.PI) / (1 / 60)).toBeLessThan(2.3);
  });
});

describe('who sleeps', () => {
  it('is not drawn once in the hut, and leaves the triangles to the plants', () => {
    const { layer, frame } = setup();
    const w = {
      ...stand(first.id, 0, 0),
      walk: { path: [at(0), at(6)], startTick: 0, speed: 3 },
      indoors: true,
      doing: { act: Act.Sleep, block: Block.Sleep, why: null },
    };
    frame([w], { up: 25 });
    frame([w], { up: 25 });
    expect(layer.stats.near).toBe(1);
    for (let i = 0; i < 12; i++) frame([w], { dt: 0.25, up: 25 });
    expect([layer.stats.near, layer.stats.far, layer.reservedTriangles]).toEqual([0, 0, 0]);
    // The same person outside is seen.
    frame([{ ...w, indoors: false }], { up: 25 });
    expect(layer.stats.near).toBe(1);
  });
});

describe('sizes on screen', () => {
  const phone = focalPx(new THREE.PerspectiveCamera(88, 0.48), 860);

  it('a person is ~90 px high from 8 m, and grows as everything else does (M5-65)', () => {
    expect(personPx(8, phone)).toBeGreaterThan(85);
    for (const m of [8, 20, 45, 60, 100, 130, 300])
      expect(personPx(m, phone) * m).toBeCloseTo(personPx(8, phone) * 8, 9);
  });

  it('is drawn at one size at every height, the steps too (M5-65)', () => {
    const { layer, frame, array } = setup();
    const size = styleOf(first, 0).size;
    for (const up of [8, 20, 45, 60, 100, 130, 200, 300]) {
      frame([stand(first.id, 0, 0)], { up });
      expect(layer.stats.near + layer.stats.far).toBe(1);
      expect(array(layer.stats.near ? 0 : 1, 'iPos')[3]).toBeCloseTo(size, 6);
    }
  });

  it('from afar a dot stands for them, and is gone near by and where the settlement has its sign', () => {
    const strength = (m: number): number => markStrength(personPx(m, phone));
    for (const m of [8, 25, 60, 90]) expect(strength(m)).toBe(0);
    for (const m of [130, 180, 240]) expect(strength(m)).toBeGreaterThan(0.85);
    expect(strength(400)).toBe(0);
    // It comes and goes softly.
    for (let m = 60; m < 450; m *= 1.01)
      expect(Math.abs(strength(m * 1.01) - strength(m))).toBeLessThan(0.08);
    // The village stop shows everybody, one way or the other.
    const { layer, frame } = setup();
    for (let i = 0; i < 40; i++) frame(crowd, { up: 180, dt: 1 / 30 });
    expect(layer.stats.marks).toBe(150);
    expect(layer.stats.triangles).toBeLessThanOrEqual(layer.reservedTriangles);
  });

  it('tells where somebody is drawn, for the camera that follows them (M5-65)', () => {
    const { layer, frame } = setup();
    const walk: Walk = { path: [at(0), at(40)], startTick: 0, speed: 1 };
    const w: Whereabouts = { id: first.id, walk, faces: null, ...AT_EASE };
    expect(layer.placeOf(first.id, 0)).toBeNull();
    for (let i = 0; i < 120; i++) frame([w], { up: 25 });
    const p = layer.placeOf(first.id, 20) as { x: number; z: number };
    expect(Math.atan2(p.x, p.z) * M).toBeCloseTo(2, 3);
    frame([{ ...w, indoors: true, walk: { ...walk, path: [at(0)] } }], { up: 25 });
    expect(layer.placeOf(first.id, 20)).toBeNull();
  });
});

describe('in the hand of the god (M5-58)', () => {
  const w = stand(first.id, 0, 0);
  const eastOf = ({ layer }: ReturnType<typeof setup>): number => {
    const p = layer.placeOf(first.id, 0) as { x: number; z: number };
    return Math.atan2(p.x, p.z) * M;
  };
  const held = (east: number, isDown = false) => ({
    inHand: { person: first.id, at: at(east), isDown },
    up: 60,
    // Also while the world stands still.
    rate: 0,
  });

  it('hangs over where the finger is, kicks, and comes down gently', () => {
    const s = setup();
    for (let i = 0; i < 60; i++) s.frame([w], { up: 60 });
    expect(s.layer.airOf(first.id)).toBe(0);
    s.frame([w], held(4));
    expect(s.layer.airOf(first.id)).toBeLessThan(1);
    for (let i = 0; i < 60; i++) s.frame([w], held(20));
    expect(eastOf(s)).toBeCloseTo(20, 2);
    const air = s.layer.airOf(first.id);
    expect(air).toBeGreaterThan(1);
    expect(air).toBeLessThan(7);
    const phase = s.array(0, 'iMotion')[0] ?? s.array(1, 'iMotion')[0];
    s.frame([w], held(20));
    expect(s.array(0, 'iMotion')[0]).not.toBe(phase);
    // Set down: a little lower with every frame, never at once.
    let before = air;
    for (let i = 0; i < 60; i++) {
      s.frame([stand(first.id, 20, 0)], i < 10 ? held(20, true) : { rate: 0 });
      const now = s.layer.airOf(first.id);
      expect(now).toBeLessThanOrEqual(before);
      expect(before - now).toBeLessThan(1.2);
      before = now;
    }
    expect(before).toBe(0);
  });

  it('is seen although there is nothing they look at', () => {
    const s = setup();
    for (let i = 0; i < 60; i++) s.frame([{ ...w, faces: null }], { up: 60 });
    const [x = 0, y = 0, z = 0] = s.array(0, 'iFacing');
    expect(Math.hypot(x, y, z)).toBeCloseTo(1, 5);
  });

  it('put back far away fades in there, and nobody else is touched', () => {
    const s = setup();
    const other = stand(people.persons[1]?.id as Whereabouts['id'], 2, 0);
    for (let i = 0; i < 60; i++) s.frame([w, other], { up: 60 });
    for (let i = 0; i < 60; i++) s.frame([w, other], held(30));
    s.frame([w, other], { rate: 0 });
    expect(eastOf(s)).toBeCloseTo(0, 3);
    expect(s.layer.airOf(first.id)).toBe(0);
    expect(s.layer.airOf(other.id)).toBe(0);
  });
});

describe('tapping', () => {
  const [a, b] = people.persons as readonly [Person, Person];
  const seen = () => true;
  const view = (camera: THREE.PerspectiveCamera) => ({ camera, width: 400, height: 800 });

  it('picks whoever is nearest within a thumb, at the place they are drawn', () => {
    const { layer, frame, camera } = setup();
    const pick = (x: number, y: number) => layer.pick(x, y, view(camera), seen);
    // Straight below the camera, and 5 m to the east: to the right, as north is up.
    frame([stand(a.id, 0, 0), stand(b.id, 5, 0)]);
    const pxPerM = focalPx(camera, 800) / 60;
    expect(pick(200, 400)).toMatchObject({ id: a.id });
    expect(pick(200, 400)?.px).toBeLessThan(0);
    expect(pick(200 + 5 * pxPerM, 400)?.id).toBe(b.id);
    expect(pick(200, 400 + 24)?.id).toBe(a.id);
    expect(pick(200, 400 + 70)).toBeNull();
    // Between two the nearer one.
    expect(pick(200 + 2 * pxPerM, 400)?.id).toBe(a.id);
    expect(pick(200 + 3.2 * pxPerM, 400)?.id).toBe(b.id);
  });

  it('never picks anyone in a hut, out of sight, too small or not drawn', () => {
    const { layer, frame, camera } = setup();
    const pick = (isSeen: Parameters<typeof layer.pick>[3] = seen) =>
      layer.pick(200, 400, view(camera), isSeen)?.id ?? null;
    frame([{ ...stand(a.id, 0, 0), indoors: true }]);
    expect(pick()).toBeNull();
    // Whoever is refused leaves the tap to the next one.
    frame([stand(a.id, 0, 0), stand(b.id, 1, 0)]);
    expect(pick()).toBe(a.id);
    const refused: number[] = [];
    const other = pick((at, from) => {
      refused.push(Math.hypot(from.x, from.y, from.z));
      return Math.atan2(at.x, at.z) * M > 0.5;
    });
    expect(other).toBe(b.id);
    // From the camera 60 m up to the middle of their body.
    expect(refused[0]).toBeGreaterThan(57);
    expect(refused[0]).toBeLessThan(60);
    expect(pick(() => false)).toBeNull();
    frame([stand(a.id, 0, 0)], { show: false });
    expect(pick()).toBeNull();
    frame([stand(a.id, 0, 0)], { budget: 0 });
    expect(pick()).toBeNull();
    const up = 450;
    frame([stand(a.id, 0, 0)], { up });
    expect(layer.shown()).toHaveLength(1);
    expect(personPx(up, focalPx(camera, 800))).toBeLessThan(TAP_PERSON_PX);
    expect(pick()).toBeNull();
  });
});
