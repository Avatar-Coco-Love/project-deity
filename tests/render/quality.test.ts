import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createEffigyLayer } from '../../src/render/effigies';
import { createPlanetUniforms, createTerrainMaterial } from '../../src/render/planetMaterials';
import { QUALITY_DEFINE, createQualitySwitch } from '../../src/render/quality';
import { createVegetationLayer } from '../../src/render/vegetation';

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
  /vCloudShade|cloudShade|rippleSlope|causticWeb|leafLight|shine\(|wetSand|uCloudA|pxPerDist/;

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
    expect(materials).toHaveLength(5);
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
