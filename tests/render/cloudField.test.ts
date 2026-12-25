import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  CLOUD_ALTITUDE,
  CLOUD_FIELD_GLSL,
  CLOUD_SHADOW_GLSL,
  CLOUD_SHADOW_STRENGTH,
  CLOUD_SHADOW_SUN_START,
  cloudDensity,
  cloudShadow,
  cloudThickness,
  shadowPoint,
} from '../../src/render/cloudField';
import { createCloudLayer } from '../../src/render/clouds';
import { createPlanetUniforms, createTerrainMaterial } from '../../src/render/planetMaterials';
import type { WeatherSnapshot, WeatherView } from '../../src/sim/weather/view';
import { glslFunction } from './glslEval';

const shell = 1 + CLOUD_ALTITUDE;
const unit = (x: number, y: number, z: number): [number, number, number] => {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
};

describe('cloud shadows', () => {
  it('fall from the point where the sunbeam passes the clouds', () => {
    const p: [number, number, number] = [0, 1.01, 0];
    expect(shadowPoint(p, [0, 1, 0], shell)).toEqual([0, 1, 0]);
    for (const sun of [unit(1, 1, 0), unit(1, 0.1, 0.5), unit(0, 0.03, -1)]) {
      const n = shadowPoint(p, sun, shell);
      expect(Math.hypot(...n)).toBeCloseTo(1, 12);
      // On the beam: from the ground to that point is along the sun.
      const to = unit(n[0] * shell - p[0], n[1] * shell - p[1], n[2] * shell - p[2]);
      to.forEach((x, i) => expect(x).toBeCloseTo(sun[i] as number, 9));
    }
  });

  it('are thrown farther by a lower sun, and fade before it sets', () => {
    const away = (elevation: number): number =>
      shadowPoint([0, 1, 0], unit(1, elevation, 0), shell)[0];
    expect(away(0.2)).toBeGreaterThan(away(1));
    expect(cloudShadow(0.95, 1)).toBeCloseTo(0.95 * CLOUD_SHADOW_STRENGTH, 12);
    expect(cloudShadow(0.95, CLOUD_SHADOW_SUN_START)).toBe(0);
    expect(cloudShadow(0.95, -1)).toBe(0);
    expect(cloudShadow(0, 1)).toBe(0);
  });

  it('are the same in the shader', () => {
    const point = glslFunction(CLOUD_SHADOW_GLSL, 'shadowPoint');
    const shadow = glslFunction(CLOUD_SHADOW_GLSL, 'cloudShadow');
    const density = glslFunction(CLOUD_FIELD_GLSL, 'cloudDensity');
    const thickness = glslFunction(CLOUD_FIELD_GLSL, 'cloudThickness');
    for (let i = 0; i <= 20; i++) {
      const v = i / 20;
      const [p, sun] = [unit(v, 1, 0.2), unit(0.3, 1 - v, v)];
      const got = point(p, sun, shell) as number[];
      shadowPoint(p, sun, shell).forEach((x, k) => expect(got[k]).toBeCloseTo(x, 9));
      expect(shadow(0.6, 2 * v - 1)).toBeCloseTo(cloudShadow(0.6, 2 * v - 1), 9);
      expect(density(0.4, v)).toBeCloseTo(cloudDensity(0.4, v), 9);
      expect(thickness(v, 0.3, 1 - v)).toBeCloseTo(cloudThickness(v, 0.3, 1 - v), 9);
    }
  });

  it('read the very field that the cloud layer draws, the opening included', () => {
    const planet = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
    const layer = createCloudLayer(planet);
    const drawn = (layer.mesh.material as THREE.ShaderMaterial).uniforms;
    const ground = createTerrainMaterial(planet).uniforms;
    const snapshot = (level: number): WeatherSnapshot =>
      ({
        textureWidth: 2,
        textureHeight: 1,
        texture: new Uint8Array(8).fill(level),
      }) as unknown as WeatherSnapshot;
    const view = (a: WeatherSnapshot, b: WeatherSnapshot): WeatherView =>
      ({ previous: a, current: b }) as WeatherView;
    const same = (): void => {
      for (const name of ['uCloudA', 'uCloudB', 'uBlend', 'uKeep', 'uDrift']) {
        expect(ground[name]).toBe(drawn[name]);
      }
    };
    const texels = (name: string): unknown => {
      const t = ground[name]?.value as THREE.DataTexture | null;
      return t && (t.image as { data: Uint8Array }).data[0];
    };
    expect(texels('uCloudA')).toBeNull();
    const [one, two, three] = [snapshot(1), snapshot(2), snapshot(3)];
    layer.setView(view(one, two));
    expect([texels('uCloudA'), texels('uCloudB')]).toEqual([1, 2]);
    layer.setView(view(two, three));
    expect([texels('uCloudA'), texels('uCloudB')]).toEqual([2, 3]);
    layer.setClearing(1);
    expect((ground['uKeep']?.value as THREE.Vector2).y).toBe(0);
    layer.update(new THREE.PerspectiveCamera(), 0.25, 100);
    expect(ground['uBlend']?.value).toBe(0.25);
    expect(ground['uDrift']?.value).toBeCloseTo(0.4, 9);
    same();
    // Without weather there are no clouds, and so no shadows; it can come back.
    layer.setView(null);
    expect(texels('uCloudB')).toBeNull();
    layer.setView(view(two, three));
    expect([texels('uCloudA'), texels('uCloudB')]).toEqual([2, 3]);
  });
});
