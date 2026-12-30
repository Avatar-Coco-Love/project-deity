import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { Vec3 } from '../../src/shared/math';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import { InstancePool } from '../../src/render/instancing';
import {
  OCCLUSION_FAR_M,
  OCCLUSION_GLSL,
  OCCLUSION_NEAR_M,
  drawnOcclusion,
} from '../../src/render/groundOcclusion';
import { ambientColor, sunlightColor } from '../../src/render/atmosphere';
import { createEffigyLayer } from '../../src/render/effigies';
import { createBuildingLayer } from '../../src/render/buildings';
import { createPeopleLayer } from '../../src/render/people/layer';
import { createPlanetUniforms, createTerrainMaterial } from '../../src/render/planetMaterials';
import { QUALITY_DEFINE } from '../../src/render/quality';
import {
  BLOB_GLSL,
  BLOB_TRIANGLES,
  SHADOW_CAST_FRAGMENT,
  SHADOW_DEFINE,
  SHADOW_GLSL,
  SHADOW_MAP_SIZE,
  SHADOW_RANGE_FULL_M,
  SHADOW_RANGE_GONE_M,
  SHADOW_STRENGTH,
  SHADOW_TRIANGLES,
  blobDarkness,
  blobDrawn,
  blobLight,
  easeReach,
  lightAxes,
  shadowExtent,
  shadowPush,
  shadowRings,
  shadowShare,
  shadowStrength,
  shadowsLeft,
  snapShadowCentre,
} from '../../src/render/shadowFormulas';
import {
  PLACE_STRIDE,
  type ShadowCaster,
  type ShadowLayer,
  createShadowLayer,
  drawnCaster,
} from '../../src/render/shadows';
import { createVegetationLayer } from '../../src/render/vegetation';
import { createWildlifeLayer } from '../../src/render/wildlife/layer';
import { evalGlsl, glslFunction, glslValueOf } from './glslEval';

const unit = (x: number, y: number, z: number): Vec3 => {
  const l = Math.hypot(x, y, z);
  return { x: x / l, y: y / l, z: z / l };
};
const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const SUN = unit(0.5, 0.2, 0.8);
const smoothstep = (a: unknown, b: unknown, x: unknown): number => {
  const [e0, e1, v] = [a, b, x] as [number, number, number];
  const t = Math.min(1, Math.max(0, (v - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

describe('rules of the shadows', () => {
  it('fade with the sun and the height, without a jump, down to nothing', () => {
    expect(shadowStrength(1, 8)).toBe(SHADOW_STRENGTH);
    expect(shadowStrength(0.5, SHADOW_RANGE_FULL_M)).toBe(SHADOW_STRENGTH);
    for (const [sun, range] of [
      [0.05, 60],
      [0, 60],
      [-0.6, 60],
      [1, SHADOW_RANGE_GONE_M],
      [1, 5000],
    ] as const) {
      expect(shadowStrength(sun, range)).toBe(0);
    }
    let [bySun, byRange] = [0, SHADOW_STRENGTH];
    for (let i = 0; i <= 500; i++) {
      const s = shadowStrength(i / 500, 60);
      const r = shadowStrength(1, i);
      expect(s).toBeGreaterThanOrEqual(bySun);
      expect(r).toBeLessThanOrEqual(byRange);
      expect(Math.max(s - bySun, byRange - r)).toBeLessThan(0.02);
      [bySun, byRange] = [s, r];
    }
  });

  it('live on what everything else leaves', () => {
    const left = (...drawn: number[]): number =>
      shadowsLeft({ budget: 150_000, reserve: 2000, drawn });
    expect(left()).toBe(148_000);
    expect(left(90_000, 0, 1320, 50_000)).toBe(6680);
    expect(left(100_000.5, 40_000)).toBe(7999);
    expect(left(100_000, 48_000)).toBe(0);
    expect(left(100_000, 60_000)).toBe(0);
  });

  it('reach nearer and farther slowly, whatever the frame rate', () => {
    expect(easeReach(NaN, 80, 0.016)).toBe(80);
    for (const goal of [20, 120]) {
      let r = 80;
      let last = r;
      for (let i = 0; i < 60; i++) {
        r = easeReach(r, goal, 1 / 60);
        expect(Math.sign(r - last)).toBe(Math.sign(goal - 80));
        expect(Math.abs(r - last)).toBeLessThan(0.0051 * last);
        last = r;
      }
      // On its way after a second, there after some.
      expect(Math.abs(r - 80)).toBeGreaterThan(15);
      expect(Math.abs(r - goal)).toBeGreaterThan(5);
      for (let i = 0; i < 900; i++) r = easeReach(r, goal, 1 / 60);
      expect(r).toBeCloseTo(goal, 1);
    }
    // A frame that took long moves it no farther than one of a thirtieth.
    expect(easeReach(80, 20, 0.25)).toBe(easeReach(80, 20, 1 / 30));
    expect(easeReach(0, 100, 1 / 30)).toBeGreaterThan(0);
  });

  it('keep the size of the map until the camera is clearly nearer or farther', () => {
    let e = shadowExtent(8);
    expect(e).toBe(64);
    let changes = 0;
    for (let range = 8; range <= SHADOW_RANGE_GONE_M; range++) {
      const next = shadowExtent(range, e);
      if (next !== e) changes++;
      e = next;
    }
    expect(e).toBe(256);
    expect(changes).toBe(4);
    // To and fro over a border: it does not follow.
    const border = Array.from({ length: 400 }, (_, i) => i).find(
      (r) => shadowExtent(r + 1) > shadowExtent(r),
    ) as number;
    const wide = shadowExtent(border + 1);
    expect(shadowExtent(border, wide)).toBe(wide);
    expect(shadowExtent(border - 30, wide)).toBeLessThan(wide);
  });

  it('find how far a budget reaches', () => {
    shadowRings.clear();
    expect(shadowRings.reach(0)).toBe(1);
    for (let i = 0; i < 100; i++) shadowRings.add(i / 50, 10);
    // What is beyond the reach does not count.
    expect(shadowRings.reach(500)).toBe(1);
    const r = shadowRings.reach(250);
    expect(r).toBeGreaterThan(0.45);
    expect(r).toBeLessThanOrEqual(0.5);
    expect(shadowRings.reach(5)).toBe(0);
  });

  it('are the same in GLSL and TypeScript', () => {
    const uShadow = [0.7, 40, 90, 0.2];
    const share = glslFunction(SHADOW_GLSL, 'shadowShare', { smoothstep, uShadow });
    for (const away of [0, 40, 55, 89, 90, 500]) {
      expect(share(away)).toBeCloseTo(shadowShare(0.7, 40, 90, away), 9);
    }
    expect(share(90)).toBe(0);
    const sqrt = (x: unknown): number => Math.sqrt(x as number);
    const push = glslFunction(SHADOW_GLSL, 'shadowPush', { sqrt, uShadow });
    for (const facing of [0, 0.3, 1]) {
      expect(push(facing)).toBeCloseTo(shadowPush(0.2, facing), 9);
    }
    const [min, max] = [Math.min, Math.max] as unknown as [() => number, () => number];
    const drawn = glslFunction(BLOB_GLSL, 'blobDrawn', { sqrt, min, max });
    for (const high of [0.06, 0.2, 0.7, 1]) expect(drawn(high)).toBeCloseTo(blobDrawn(high), 9);
    const ao = glslFunction(OCCLUSION_GLSL, 'drawnOcclusion', { smoothstep });
    for (const away of [0, OCCLUSION_NEAR_M, 1300, OCCLUSION_FAR_M]) {
      expect(ao(0.6, away, 0.25)).toBeCloseTo(drawnOcclusion(0.6, away, 0.25), 9);
    }
    expect(drawnOcclusion(1, OCCLUSION_FAR_M, 0)).toBe(0);
    // Ground that is dark for its canopy already is not darkened again.
    expect(drawnOcclusion(1, 0, 1)).toBe(0);
  });

  it('look up each place in the map where it falls, with its own depth', () => {
    const asked: (readonly number[])[] = [];
    const place = [0.2, -0.4, 0.6, 1];
    const globals = {
      ...{ uShadow: [0.7, 40, 90, 0.2], uShadowMap: 0, uSunDir: 0, uPlanetRadius: 1 },
      ...{ shadowAway: () => 10, shadowShare: () => 0.7, shadowPush: () => 0 },
      ...{ shadowPlace: () => place, dot: () => 0.5, clamp: (x: unknown) => x as number },
      vec3: (...v: unknown[]) => v as number[],
      texture: (_map: unknown, at: unknown) => (asked.push(at as number[]), 0.25),
    };
    const world = [0, 0, 1];
    const model = glslFunction(SHADOW_GLSL, 'modelShadow', globals)(world, [0, 0, 1]);
    expect(model).toBeCloseTo(0.7 * 0.75, 9);
    expect(asked).toHaveLength(1);
    [0.6, 0.3, 0.8].forEach((v, k) => expect(asked[0]?.[k]).toBeCloseTo(v, 9));
    asked.length = 0;
    expect(glslFunction(SHADOW_GLSL, 'groundShadow', globals)(world)).toBeCloseTo(0.7 * 0.75, 9);
    expect(asked).toHaveLength(4);
    // Around the place, evenly, within a texel and a bit; the depth is the place's own.
    [0.6, 0.3, 0.8].forEach((v, k) => {
      const at = asked.map((a) => a[k] as number);
      expect(at.reduce((sum, x) => sum + x, 0) / 4).toBeCloseTo(v, 9);
      const off = Math.max(...at.map((x) => Math.abs(x - v)));
      if (k === 2) expect(off).toBeLessThan(1e-9);
      else expect(off).toBeCloseTo(0.9 / SHADOW_MAP_SIZE, 9);
    });
  });

  it('blobs together are no darker than one, and lighter as the sun sinks', () => {
    const dark = (high: number, cover: number): number => {
      const { sun, sky } = blobLight(high);
      return blobDarkness(sun, sky, SHADOW_STRENGTH, cover);
    };
    for (const cover of [1, 2, 7]) {
      expect(1 - (1 - dark(0.8, cover)) ** cover).toBeCloseTo(dark(0.8, 0.1), 9);
    }
    expect(dark(0.2, 1)).toBeLessThan(dark(0.9, 1));
  });

  it('have blobs as dark as the shadows of the map beside them, wherever sun and clouds are', () => {
    const screen = (c: number): number =>
      c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
    const drawn = glslFunction(BLOB_GLSL, 'blobDarkness', {
      pow: (a, b) => (a as number) ** (b as number),
      max: Math.max as unknown as () => number,
    });
    for (const strength of [0.3, SHADOW_STRENGTH]) {
      for (const high of [0.12, 0.2, 0.4, 0.7, 1]) {
        for (const cloud of [0, 0.5]) {
          const [sun, sky] = [sunlightColor(high), ambientColor(high)];
          // Dry grass, as the terrain lights it.
          const shown = (share: number): number =>
            [0.4, 0.38, 0.1].reduce((sum, c, k) => {
              const bySun = (1 - cloud) * (1 - share) * high * (sun[k] as number);
              return sum + screen(c * (bySun + (sky[k] as number))) / 3;
            }, 0);
          const light = blobLight(high);
          const of = [light.sun * (1 - cloud), light.sky, strength, 1] as const;
          expect(drawn(...of)).toBeCloseTo(blobDarkness(...of), 6);
          const blob = shown(0) * (1 - blobDarkness(...of));
          expect(Math.abs(blob - shown(strength)), `sun ${high}`).toBeLessThan(0.02);
        }
      }
    }
  });

  it('have blobs under clouds as light as those shadows', () => {
    const layer = createShadowLayer({
      ...{ radius: 1, uniforms: createPlanetUniforms(1, SUN), casters: () => [] },
    });
    const { vertexShader } = (layer.object as THREE.Mesh).material as THREE.ShaderMaterial;
    expect(vertexShader).toContain(
      'blobDarkness(uLight.x * (1.0 - cloudShade(iPos.xyz)), uLight.y, uShadow.x, iCover)',
    );
    layer.dispose();
  });
});

describe('the place of the map', () => {
  const m = 1 / PLANET_RADIUS_M;
  const texel = 0.25 * m;
  /** Where `p` falls within its texel, for a map around `c`. */
  const within = (p: Vec3, c: Vec3, sun: Vec3): [number, number] => {
    const { across, along } = lightAxes(sun);
    const d = { x: p.x - c.x, y: p.y - c.y, z: p.z - c.z };
    const frac = (v: number): number => v - Math.floor(v);
    return [frac(dot(d, across) / texel), frac(dot(d, along) / texel)];
  };
  const apart = (a: number, b: number): number => {
    const d = Math.abs(a - b);
    return Math.min(d, 1 - d);
  };

  it('has axes across the light', () => {
    for (const sun of [SUN, unit(-1, 0.4, 0.01), unit(0, -0.39, -1)]) {
      const { across, along } = lightAxes(sun);
      for (const [a, b] of [
        [across, sun],
        [along, sun],
        [across, along],
      ] as const) {
        expect(dot(a, b)).toBeCloseTo(0, 12);
      }
      expect(dot(across, across)).toBeCloseTo(1, 12);
      expect(dot(along, along)).toBeCloseTo(1, 12);
    }
  });

  it('moves by whole texels as the camera pans, so nothing swims, and stays with the target', () => {
    const tree = unit(0.3, 0.31, 0.9);
    let target = tree;
    let c = snapShadowCentre(null, target, SUN, texel);
    const at = within(tree, c, SUN);
    for (let i = 1; i <= 200; i++) {
      target = unit(0.3 + i * 0.13 * m, 0.31 - i * 0.07 * m, 0.9);
      c = snapShadowCentre(c, target, SUN, texel);
      const now = within(tree, c, SUN);
      expect(apart(now[0], at[0])).toBeLessThan(1e-3);
      expect(apart(now[1], at[1])).toBeLessThan(1e-3);
      const off = { x: c.x - target.x, y: c.y - target.y, z: c.z - target.z };
      expect(Math.hypot(off.x, off.y, off.z)).toBeLessThan(0.71 * texel);
    }
    // Turning the camera does not move the target, so nothing moves at all.
    expect(snapShadowCentre(c, target, SUN, texel)).toEqual(c);
  });

  it('does not slide over the ground as the sun moves', () => {
    const target = unit(0.3, 0.31, 0.9);
    const beside = { x: target.x + 40 * m, y: target.y, z: target.z };
    let sun = SUN;
    let c = snapShadowCentre(null, target, sun, texel);
    const before = within(beside, c, sun);
    // A frame of a day of 16 minutes at 60 fps.
    const a = (2 * Math.PI) / (960 * 60);
    sun = { x: sun.x + a * sun.z, y: sun.y, z: sun.z - a * sun.x };
    c = snapShadowCentre(c, target, sun, texel);
    const after = within(beside, c, sun);
    // 40 m from the middle: far less than a texel. (About the planet's centre it would be 3.)
    expect(apart(before[0], after[0])).toBeLessThan(0.05);
    expect(apart(before[1], after[1])).toBeLessThan(0.05);
  });
});

/** A caster of `count` things in rows of 10, 4 m apart, around `at`. */
function field(
  at: Vec3,
  count: number,
  material = new THREE.ShaderMaterial(),
): ShadowCaster & { taken: number[] } {
  const m = 1 / PLANET_RADIUS_M;
  const pool = new InstancePool({
    ...{ name: 'field', geometry: new THREE.BoxGeometry(), material, capacity: 8 },
    attributes: [{ name: 'iPos', itemSize: 4, type: 'float32' }],
  });
  const { across, along } = lightAxes(at);
  const places = new Float64Array(PLACE_STRIDE * count);
  const side = Math.ceil(Math.sqrt(count));
  for (let i = 0; i < count; i++) {
    const [e, n] = [((i % side) - side / 2) * 4 * m, (Math.floor(i / side) - side / 2) * 4 * m];
    places[4 * i] = at.x + e * across.x + n * along.x;
    places[4 * i + 1] = at.y + e * across.y + n * along.y;
    places[4 * i + 2] = at.z + e * across.z + n * along.z;
    places[4 * i + 3] = 2;
  }
  const taken: number[] = [];
  return {
    ...{ pool, places, taken },
    gather: () => ((taken.length = 0), count),
    take: (i) => {
      taken.push(i);
      pool.reserve(1);
    },
  };
}

/** A renderer that only counts what it is asked for. */
function fakeRenderer(): { renderer: THREE.WebGLRenderer; renders: () => number } {
  let renders = 0;
  const renderer = {
    ...{ setRenderTarget: () => undefined, compile: () => undefined },
    render: () => void renders++,
  } as unknown as THREE.WebGLRenderer;
  return { renderer, renders: () => renders };
}

describe('shadow layer', () => {
  const at = SUN;
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(at.x, at.y, at.z).multiplyScalar(1 + 40 / PLANET_RADIUS_M);
  const setUp = (
    count: number,
  ): {
    uniforms: ReturnType<typeof createPlanetUniforms>;
    layer: ShadowLayer;
    caster: ReturnType<typeof field>;
    frame: (rangeM?: number, show?: boolean, left?: number) => number;
    renders: () => number;
  } => {
    const uniforms = createPlanetUniforms(1, unit(SUN.x + 0.3, SUN.y, SUN.z));
    const caster = field(at, count);
    const layer = createShadowLayer({ radius: 1, uniforms, casters: () => [caster] });
    const { renderer, renders } = fakeRenderer();
    /** Returns the triangles that are left for them, 0 without shadows. */
    const frame = (rangeM = 40, show = true, left = 50_000): number => {
      const more = { camera: camera.position, dt: 0.02, left: () => left };
      layer.update({ target: at, rangeM, show, ...more });
      layer.render(renderer, camera);
      return layer.stats.left;
    };
    return { uniforms, layer, caster, frame, renders };
  };

  it('low costs nothing, and the setting can be changed both ways', () => {
    const { uniforms, layer, frame, renders } = setUp(50);
    const values = uniforms.values;
    for (let turn = 0; turn < 2; turn++) {
      expect(frame()).toBe(0);
      expect(renders()).toBe(turn);
      expect(values.uShadow.value.x).toBe(0);
      expect(values.uShadowMap.value).toBeNull();
      expect(layer.object.visible).toBe(false);
      expect(layer.stats).toMatchObject({ strength: 0, triangles: 0, drawCalls: 0, blobs: 0 });
      uniforms.quality.set('high');
      expect(frame()).toBe(50_000);
      expect(renders()).toBe(turn + 1);
      expect(values.uShadow.value.x).toBe(SHADOW_STRENGTH);
      expect(values.uShadowMap.value).toBeInstanceOf(THREE.DepthTexture);
      expect(values.uShadowMap.value?.image.width).toBe(SHADOW_MAP_SIZE);
      expect(layer.stats.triangles).toBe(50 * 12);
      uniforms.quality.set('low');
    }
    layer.dispose();
  });

  it('draws no pass by night, high up and where nothing is shown', () => {
    const { uniforms, layer, frame, renders } = setUp(50);
    uniforms.quality.set('high');
    expect(frame(SHADOW_RANGE_GONE_M)).toBe(0);
    expect(frame(40, false)).toBe(0);
    uniforms.setSunDirection({ x: -SUN.x, y: -SUN.y, z: -SUN.z });
    expect(frame()).toBe(0);
    expect(renders()).toBe(0);
    expect(uniforms.values.uShadow.value.x).toBe(0);
    layer.dispose();
  });

  it('puts the nearest into the map and gives the rest blobs, within the share', () => {
    const { uniforms, layer, caster, frame } = setUp(1600);
    uniforms.quality.set('high');
    for (let i = 0; i < 50; i++) frame(200);
    const { triangles, blobs, casters, reachM } = layer.stats;
    expect(triangles + 2 * blobs).toBeLessThanOrEqual(SHADOW_TRIANGLES);
    expect(12 * casters).toBeGreaterThan(0.7 * (SHADOW_TRIANGLES - BLOB_TRIANGLES));
    expect(2 * blobs).toBeGreaterThan(0.6 * BLOB_TRIANGLES);
    expect(caster.pool.triangles).toBe(triangles);
    // All in the map are nearer to its middle than any left out of it.
    const c = uniforms.values.uShadowAt.value;
    const away = (i: number): number =>
      PLANET_RADIUS_M *
      Math.hypot(...[c.x, c.y, c.z].map((v, k) => (caster.places[4 * i + k] as number) - v));
    const inside = new Set(caster.taken);
    const all = Array.from({ length: 1600 }, (_, i) => i);
    expect(Math.min(...all.filter((i) => !inside.has(i)).map(away))).toBeGreaterThan(reachM);
    // It ends softly before that.
    const { y: near, z: far } = uniforms.values.uShadow.value;
    expect(near).toBeLessThan(far);
    expect(far).toBeCloseTo(reachM, 9);
    layer.dispose();
  });

  it('never uses more than is left, down to nothing', () => {
    const { uniforms, layer, frame } = setUp(1600);
    uniforms.quality.set('high');
    for (const left of [50_000, 4000, 900, 0, -500, 2500]) {
      frame(200, true, left);
      const { triangles, blobs } = layer.stats;
      expect(triangles + 2 * blobs).toBeLessThanOrEqual(Math.max(0, left));
      if (left > 0) expect(Math.min(triangles, blobs)).toBeGreaterThan(0);
    }
    layer.dispose();
  });

  it('looks along the sunlight: what is nearer to the sun is nearer in the map', () => {
    const { uniforms, layer, frame } = setUp(4);
    uniforms.quality.set('high');
    frame();
    const { uShadowView, uShadowAt, uSunDir, uShadow } = uniforms.values;
    const place = (v: THREE.Vector3): THREE.Vector3 => v.clone().applyMatrix4(uShadowView.value);
    const sun = uSunDir.value;
    expect(place(sun.clone().multiplyScalar(10 / PLANET_RADIUS_M)).z).toBeLessThan(0);
    const { across } = lightAxes(sun);
    const texel = new THREE.Vector3(across.x, across.y, across.z).multiplyScalar(
      uShadow.value.w / PLANET_RADIUS_M,
    );
    const p = place(texel);
    expect(p.x).toBeCloseTo(2 / SHADOW_MAP_SIZE, 9);
    expect(p.y).toBeCloseTo(0, 9);
    expect(p.z).toBeCloseTo(0, 9);
    expect(uShadowAt.value.distanceTo(new THREE.Vector3(at.x, at.y, at.z))).toBeLessThan(
      1 / PLANET_RADIUS_M,
    );
    layer.dispose();
  });

  it('takes what stands on screen as it is there, whole where the camera looks through it', () => {
    const attributes = [
      { name: 'iPos', itemSize: 4, type: 'float32' },
      { name: 'iFacing', itemSize: 4, type: 'float32' },
    ] as const;
    const material = new THREE.ShaderMaterial({ defines: { [QUALITY_DEFINE]: 1, PLAN: 2 } });
    const geometry = new THREE.BoxGeometry();
    const from = [0, 1].map(
      () => new InstancePool({ name: 'p', geometry, material, attributes, capacity: 4 }),
    );
    from.forEach((pool, k) => {
      pool.begin();
      for (let i = 0; i < 2; i++) {
        const o = 4 * pool.reserve(1);
        pool.array('iPos').set([10 * k + i, 0, 0, 1], o);
        pool.array('iFacing').set([1, 0, 0, 0.4], o);
      }
      pool.end();
    });
    let shown = true;
    let asked = 0;
    const caster = drawnCaster(
      {
        ...{ name: 's', from, material, attributes, isShown: () => shown },
        shape: () => (asked++, { geometry }),
        ...{ blobM: () => 3, whole: { name: 'iFacing', itemSize: 4, at: 3 } },
      },
      1,
    );
    expect(caster.gather(at, 100, { x: 1, y: 0, z: 0 })).toBe(4);
    // Its coarse shape is worked out with the first shadow, once.
    expect(asked).toBe(0);
    const places = [0, 1, 2, 3].map((i) => caster.places[4 * i]);
    [0, 1, 10, 11].forEach((e, i) => expect(places[i]).toBeCloseTo(1 + e / PLANET_RADIUS_M, 12));
    caster.pool.begin();
    caster.take(3);
    caster.pool.end();
    expect(caster.pool.count).toBe(1);
    expect(asked).toBe(1);
    expect(Array.from(caster.pool.array('iPos').slice(0, 4))).toEqual([11, 0, 0, 1]);
    expect(caster.pool.array('iFacing')[3]).toBe(1);
    shown = false;
    expect(caster.gather(at, 100, { x: 1, y: 0, z: 0 })).toBe(0);
    const { defines } = caster.pool.mesh.material as THREE.ShaderMaterial;
    expect(defines).toEqual({ PLAN: 2, [SHADOW_DEFINE]: '' });
  });
});

describe('what casts', () => {
  const uniforms = createPlanetUniforms(1, SUN);
  const surface = { surfaceAt: () => ({}) as never, surfaceHeight: () => 0 };
  const layers = {
    effigies: createEffigyLayer({ radius: 1, uniforms, ...surface, groundShare: () => 1 }),
    buildings: createBuildingLayer({ radius: 1, uniforms, ...surface }),
    people: createPeopleLayer({ radius: 1, uniforms, ...surface }),
    animals: createWildlifeLayer({ radius: 1, uniforms, ...surface }),
    trees: createVegetationLayer({ radius: 1, uniforms }),
  };
  const materials = Object.entries(layers).flatMap(([name, { casters }]) =>
    casters.map((c) => [name, c.pool.mesh.material as THREE.ShaderMaterial] as const),
  );

  it('is effigies, buildings, people, land animals and birds, and trees: at most 8 draw calls', () => {
    expect(materials.map(([name]) => name)).toEqual([
      ...['effigies', 'buildings', 'people', 'animals', 'animals', 'trees'],
    ]);
  });

  it('is drawn by the vertex shader of what is seen, so it moves as that does', () => {
    for (const [name, m] of materials) {
      const visible: THREE.ShaderMaterial[] = [];
      layers[name as keyof typeof layers].object.traverse((o) => {
        const seen = (o as THREE.Mesh).material;
        if (seen instanceof THREE.ShaderMaterial) visible.push(seen);
      });
      const isTwin = (v: THREE.ShaderMaterial): boolean =>
        v.vertexShader === m.vertexShader &&
        Object.keys(v.uniforms).join() === Object.keys(m.uniforms).join() &&
        // The very same values; only the table of the vertices is a coarse one (shadowShapes.test.ts).
        Object.entries(m.uniforms).every(([k, u]) => u === v.uniforms[k] || k === 'uMesh');
      expect(visible.some(isTwin), name).toBe(true);
      expect(m.fragmentShader).toBe(SHADOW_CAST_FRAGMENT);
      expect(m.defines).toHaveProperty(SHADOW_DEFINE);
      expect(m.defines).not.toHaveProperty(QUALITY_DEFINE);
    }
  });

  it('is nothing that the fog hides', () => {
    const grain = 0;
    const isGone = (vCast: number): unknown =>
      evalGlsl('vCast < 0.995 && vCast <= grain', { vCast, grain });
    expect(SHADOW_CAST_FRAGMENT).toContain('if (vCast < 0.995 && vCast <= grain) discard;');
    expect([isGone(0), isGone(1)]).toEqual([true, false]);
    for (const [name, m] of materials) {
      const scope = {
        ...{ fogValue: () => 0, up: 0, uTime: 9, iBorn: 0, iPos: [0, 0, 0, 1], smoothstep },
        ...{ vSeen: 1, iFacing: [1, 0, 0, 1], uFade: 0, cameraPosition: 0 },
        ...{ distanceFade: () => 1, length: () => 0 },
      };
      const life = (fogLife: number): unknown => {
        const all = { ...scope, fogLife: () => fogLife };
        // Trees shrink into the ground, the others are discarded.
        if (name === 'trees') return evalGlsl(glslValueOf(m.vertexShader, 'float fade ='), all);
        if (name === 'effigies') return evalGlsl('vSeen * fogLife(fogValue(up))', all);
        return evalGlsl(glslValueOf(m.vertexShader, '  vFade ='), all);
      };
      const there = { trees: 'world, 1.0', effigies: 'vWorld, vSeen * fogLife(fogValue(up))' };
      const cast = there[name as keyof typeof there] ?? 'vWorld, vFade';
      expect(m.vertexShader).toContain(`castShadow(${cast});`);
      expect(life(0), name).toBe(0);
      expect(life(1), name).toBe(1);
    }
    const layer = createShadowLayer({ radius: 1, uniforms, casters: () => [] });
    const blob = (layer.object as THREE.Mesh).material as THREE.ShaderMaterial;
    expect(blob.vertexShader).toContain('* fogLife(fogValue(up)) * dark;');
  });
});

describe('what takes shadows', () => {
  const uniforms = createPlanetUniforms(1, SUN);
  const terrain = createTerrainMaterial(uniforms).fragmentShader;
  const trees = createVegetationLayer({ radius: 1, uniforms }).object.children[0] as THREE.Mesh;
  const plant = (trees.material as THREE.ShaderMaterial).fragmentShader;

  it('loses sunlight only: the light of the sky, the fires and the moon stays', () => {
    const night = { sun: 0, vWorld: 0, n: 0, modelShadow: () => 0.85, groundShadow: () => 0.85 };
    const scope = { ...night, over: 0, cameraPosition: 0, rd: 0, oceanEntry: 0, worldPos: 0 };
    for (const source of [terrain, plant]) {
      const line = glslValueOf(source, 'sun = sun *');
      expect(evalGlsl(`sun * ${line}`, scope)).toBe(0);
      expect(evalGlsl(`sun * ${line}`, { ...scope, sun: 2 })).toBeCloseTo(0.3, 9);
    }
  });

  it('is asked for in the lit branch of the terrain only, not on a map overlay', () => {
    const lit = terrain.indexOf('sun = sun *');
    expect(terrain.lastIndexOf('uOverlay > 0.5', lit)).toBeGreaterThan(0);
    expect(terrain.slice(terrain.lastIndexOf('uOverlay > 0.5', lit), lit)).toContain('} else {');
  });
});
