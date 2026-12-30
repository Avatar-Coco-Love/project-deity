import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createEffigyLayer } from '../../src/render/effigies';
import { createPlanetUniforms, createTerrainMaterial } from '../../src/render/planetMaterials';
import { QUALITY_DEFINE, createQualitySwitch } from '../../src/render/quality';
import { CLOUD_ALTITUDE, CLOUD_SHADOW_GLSL, shadowPoint } from '../../src/render/cloudField';
import { RIPPLE_FRESH } from '../../src/render/ripples';
import { createVegetationLayer } from '../../src/render/vegetation';
import { evalGlsl, glslFunction, glslValueOf } from './glslEval';

/** What the shader compiler sees of `source`: only `#ifdef QUALITY_HIGH` blocks are resolved. */
function compiled(source: string, high: boolean): string {
  const out: string[] = [];
  let skip = 0;
  const open: boolean[] = [];
  for (const line of source.split('\n')) {
    if (/^\s*#if/.test(line)) {
      const ours = line.trim() === `#ifdef ${QUALITY_DEFINE}`;
      open.push(ours);
      if (ours && !high) skip++;
    } else if (/^\s*#else/.test(line) && open.at(-1)) skip += high ? 1 : -1;
    else if (/^\s*#endif/.test(line)) {
      if (open.pop()) skip = 0;
    } else if (!skip) out.push(line);
  }
  return out.join('\n');
}

const EFFECTS =
  /vCloudShade|cloudShade|rippleSlope|causticWeb|leafLight|shine\(|wetSand|uCloudA|pxPerDist|uShadowMap|vOcclusion|(?:ground|model)Shadow/;

describe('quality switch', () => {
  it('defines the effects for high only, and recompiles on a change', () => {
    const q = createQualitySwitch();
    const own = q.add({ defines: { PLAN: 1 } as Record<string, unknown>, needsUpdate: false });
    expect(own).toEqual({ defines: { PLAN: 1 }, needsUpdate: false });
    q.set('low');
    expect(own.needsUpdate).toBe(false);
    q.set('high');
    expect(own).toEqual({ defines: { PLAN: 1, [QUALITY_DEFINE]: 1 }, needsUpdate: true });
    const late: { defines?: Record<string, unknown>; needsUpdate: boolean } = {
      needsUpdate: false,
    };
    expect(q.add(late).defines).toEqual({ [QUALITY_DEFINE]: 1 });
    q.set('low');
    expect(own.defines).toEqual({ PLAN: 1 });
    expect(q.level).toBe('low');
  });

  it('low leaves nothing of the effects in any shader', () => {
    const uniforms = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
    const materials: THREE.ShaderMaterial[] = [createTerrainMaterial(uniforms)];
    const layers = [
      createVegetationLayer({ radius: 1, uniforms }).object,
      createEffigyLayer({ radius: 1, uniforms, surfaceHeight: () => 0, groundShare: () => 1 })
        .object,
    ];
    for (const layer of layers) {
      layer.traverse((o) => {
        const m = (o as THREE.Mesh).material;
        if (m instanceof THREE.ShaderMaterial && m.name !== 'effigy-beacons') materials.push(m);
      });
    }
    expect(materials).toHaveLength(6);
    for (const m of materials) {
      expect(m.defines).not.toHaveProperty(QUALITY_DEFINE);
      for (const source of [m.vertexShader, m.fragmentShader]) {
        expect(compiled(source, false)).not.toMatch(EFFECTS);
        expect(compiled(source, true)).toMatch(EFFECTS);
        expect(source).not.toMatch(/\bNaN\b|\$\{/);
      }
      // Every uniform the clouds' shadows read is there when it is switched on.
      expect(m.uniforms).toMatchObject({ uCloudA: {}, uKeep: {}, uDrift: {}, uFogMap: {} });
    }
    uniforms.quality.set('high');
    for (const m of materials) expect(m.defines).toHaveProperty(QUALITY_DEFINE);
  });
});

describe('light effects in the shaders', () => {
  const uniforms = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
  const terrain = createTerrainMaterial(uniforms).fragmentShader;
  const mix = (a: unknown, b: unknown, t: unknown): number =>
    (a as number) + ((b as number) - (a as number)) * (t as number);

  it('take the shadow of the clouds from the sunlight on ground and plants', () => {
    const plants: string[] = [];
    createVegetationLayer({ radius: 1, uniforms }).object.traverse((o) => {
      const m = (o as THREE.Mesh).material;
      if (m instanceof THREE.ShaderMaterial) plants.push(m.fragmentShader);
    });
    expect(plants.length).toBeGreaterThan(0);
    for (const source of [terrain, ...plants]) {
      expect(evalGlsl(glslValueOf(source, 'sun *='), { vCloudShade: 0.3 })).toBeCloseTo(0.7, 9);
    }
  });

  it('look the clouds up on the way to the sun', () => {
    const [p, sun] = [
      [0, 1.01, 0],
      [0.6, 0.8, 0],
    ] as [[number, number, number], [number, number, number]];
    const n = evalGlsl(glslValueOf(CLOUD_SHADOW_GLSL, 'highp vec3 n ='), {
      shadowPoint: glslFunction(CLOUD_SHADOW_GLSL, 'shadowPoint'),
      p,
      uSunDir: sun,
      uPlanetRadius: 1,
    }) as number[];
    shadowPoint(p, sun, 1 + CLOUD_ALTITUDE).forEach((x, i) => expect(n[i]).toBeCloseTo(x, 9));
    expect(n[0]).toBeGreaterThan(0);
  });

  it('keep the caustics off beds under a river colour or murk', () => {
    const caustic = (river: number, murk: number) =>
      evalGlsl(glslValueOf(terrain, 'float caustic ='), {
        causticAmount: () => 0.5,
        local: false,
        localDepthM: 0,
        seaDepthM: 2,
        pxM: 0.1,
        cosSun: 1,
        river,
        vShore: [0, murk],
      });
    expect(caustic(0, 0)).toBe(0.5);
    expect(caustic(1, 0)).toBe(0);
    expect(caustic(0, 1)).toBe(0);
  });

  it('ripple the sea in full, lakes and rivers less, without a jump at a mouth', () => {
    const force = (local: boolean, vFlow: number, river: number) =>
      evalGlsl(glslValueOf(terrain, 'float strength ='), { mix, local, vFlow, river });
    expect(force(false, 0, 0)).toBeCloseTo(1, 9);
    expect(force(true, 0, 0)).toBeCloseTo(RIPPLE_FRESH, 9);
    expect(force(true, 1, 1)).toBeCloseTo(RIPPLE_FRESH, 9);
    // A river painted on dry ground, and the water of a mouth on either side of the switch.
    expect(force(false, 1, 1)).toBeCloseTo(RIPPLE_FRESH, 9);
    expect(force(true, 2, 0)).toBeCloseTo(1, 9);
  });

  it('place the ripples of a painted river on the ground, not on the sea sphere below', () => {
    const entry = (path: number, oceanEntry: number) =>
      evalGlsl(glslValueOf(terrain, 'float entry ='), { path, oceanEntry, tFrag: 0.02 }) as number;
    // Dry ground: the sphere is behind the ground, or missed by the ray.
    expect(entry(0, 0.03)).toBe(0.02);
    expect(entry(0, 0)).toBe(0.02);
    expect(entry(0.005, 0.015)).toBe(0.015);
    // Decided before the ribbon lends the ground a path, and used for place and pixel width alike
    // (reading `oceanEntry` there would throw).
    expect(terrain.indexOf('float entry =')).toBeLessThan(
      terrain.indexOf('path = max(path, river'),
    );
    const scope = {
      entry: 0.02,
      PLANET_RADIUS_M: 6371,
      uPlanetRadius: 1,
      cameraPosition: [0, 0, 1.03],
      rd: [0, 0, -1],
      pxPerDist: 0.001,
      cosV: 1,
      ripplePixel: (px: unknown) => px as number,
    };
    const at = evalGlsl(glslValueOf(terrain, 'highp vec3 at ='), scope) as number[];
    expect(at[2]).toBeCloseTo(1.01 * 6371, 6);
    expect(evalGlsl(glslValueOf(terrain, 'float surfPxM ='), scope)).toBeCloseTo(0.12742, 9);
  });
});
