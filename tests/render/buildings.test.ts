import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  BUILDING_TRIANGLES,
  buildingMeshes,
  campSignShare,
  createBuildingLayer,
  hutPx,
} from '../../src/render/buildings';
import { focalPx } from '../../src/render/people/layer';
import { createPlanetUniforms } from '../../src/render/planetMaterials';
import { localPlane } from '../../src/shared/localPlane';
import { SETTLEMENT_MODELS } from '../../src/shared/models/settlement';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import type { EntityId } from '../../src/shared/types';
import { type VillageLayout, layoutVillage } from '../../src/sim/settlements';

const M = PLANET_RADIUS_M;
const home = { x: 0, y: 0, z: 1 };
const plane = localPlane(home);
const town = (houses: number): VillageLayout =>
  layoutVillage({
    world: { standingWaterAt: () => 'none', elevationM: () => 0 },
    settlement: 1 as EntityId,
    home,
    houses: Array.from({ length: houses }, (_, i) => (i + 1) as EntityId),
  });

/** Ground 100 m high that rises by `slope` to the east. */
function setup(slope = 0) {
  let extra = 0;
  const heightM = (x: number, z: number): number => 100 + extra + slope * Math.atan2(x, z) * M;
  const layer = createBuildingLayer({
    radius: 1,
    uniforms: createPlanetUniforms(1, { x: 0, y: 0, z: 1 }),
    surfaceAt(x, _y, z, _season, _rise, out) {
      out.r = 1 + heightM(x, z) / M;
      return true;
    },
    surfaceHeight: () => 0,
  });
  const camera = new THREE.PerspectiveCamera(88, 0.48);
  const frame = ({ up = 60, budget = 1e6, show = true } = {}): void => {
    camera.position.set(0, 0, 1 + (100 + up) / M);
    layer.update({
      camera,
      focal: focalPx(camera, 860),
      width: 412,
      height: 860,
      nowS: 1,
      budget,
      show,
    });
  };
  const array = (pool: number, name: string): Float32Array =>
    (layer.object.children[pool] as THREE.Mesh).geometry.getAttribute(name).array as Float32Array;
  return { layer, frame, array, heightM, lift: (m: number) => (extra = m) };
}

describe('building meshes', () => {
  it('hold a hut, a store and a fire; only what stands on the ground reaches down', () => {
    const m = buildingMeshes();
    expect(m.rows).toBe(3);
    (['home', 'storage', 'campfire'] as const).forEach((name, row) => {
      const used = 3 * SETTLEMENT_MODELS[name].triangles;
      let feet = 0;
      let glow = 0;
      for (let v = 0; v < m.vertexCount; v++) {
        const at = 4 * (2 * row * m.vertexCount + v);
        const [x, y, z, foot] = m.texels.subarray(at, at + 4) as unknown as number[];
        if (v >= used) expect([x, y, z]).toEqual([0, 0, 0]);
        else if (foot === 1) {
          feet++;
          expect(y).toBeLessThan(0.06);
        }
        glow += m.texels[at + 4 * m.vertexCount + 3] as number;
      }
      expect(feet).toBeGreaterThan(20);
      expect(glow > 0).toBe(name === 'campfire');
    });
  });
});

describe('the buildings of a settlement', () => {
  it('are drawn in three calls within their triangles, however many houses there are', () => {
    for (const houses of [1, 5, 40]) {
      const { layer, frame } = setup();
      layer.setVillages([town(houses)]);
      frame();
      expect(layer.object.children).toHaveLength(3);
      expect(layer.stats.buildings).toBe(Math.min(13, houses) + 2);
      expect(layer.stats.triangles).toBeLessThanOrEqual(BUILDING_TRIANGLES);
      expect(layer.reservedTriangles).toBe(layer.stats.triangles);
    }
  });

  it('take nothing from afar, while hidden or without triangles left', () => {
    const { layer, frame } = setup();
    layer.setVillages([town(5)]);
    for (const f of [{ up: 5000 }, { show: false }, { budget: 0 }]) {
      frame(f);
      expect(layer.reservedTriangles).toBe(0);
      expect(layer.object.children.some((c) => c.visible)).toBe(false);
    }
    frame({ budget: 1100 });
    expect(layer.stats.buildings).toBe(3);
    layer.setVillages([]);
    frame();
    expect(layer.stats.buildings).toBe(0);
  });

  it('stand level on a slope: no corner floats and no door is below the ground', () => {
    const { layer, frame, array, heightM, lift } = setup(0.25);
    const village = town(5);
    layer.setVillages([village]);
    frame();
    const check = (): void => {
      for (const b of layer.shown()) {
        const under = localPlane(b.at);
        let lowest = Infinity;
        for (let k = 0; k < 12; k++) {
          const p = under.at(3 * Math.cos(k), 3 * Math.sin(k));
          lowest = Math.min(lowest, heightM(p.x, p.z));
        }
        // The foot reaches half a metre below the lowest ground looked at.
        if (b.model !== 'campfire') expect(b.lowestM - 0.5).toBeLessThan(lowest + 0.05);
        const hut = village.huts.find((h) => h.at === b.at);
        if (hut) expect(b.floorM).toBeGreaterThanOrEqual(heightM(hut.door.x, hut.door.z) - 1e-3);
      }
    };
    check();
    const build = array(0, 'iBuild');
    for (let i = 0; i < 7; i++) expect(build[4 * i + 1]).toBeGreaterThan(0.5);
    // The god lifts the ground: within some frames they stand on it again.
    const before = layer.shown().map((b) => b.floorM);
    lift(8);
    for (let i = 0; i < 7; i++) frame();
    layer.shown().forEach((b, i) => expect(b.floorM - (before[i] as number)).toBeCloseTo(8, 1));
    check();
  });

  it('look at the fire, which burns only with wood', () => {
    const { layer, frame, array } = setup();
    const village = town(4);
    layer.setVillages([village]);
    frame();
    expect(layer.stats.fires).toBe(1);
    const [pos, facing, build] = ['iPos', 'iFacing', 'iBuild'].map((n) => array(0, n)) as [
      Float32Array,
      Float32Array,
      Float32Array,
    ];
    const fire: [number, number] = [0, 0];
    plane.locate(village.fire, fire);
    for (let i = 0; i < 6; i++) {
      if (build[4 * i] === 2) continue;
      const d = build[4 * i + 2] as number;
      // At the equator below the camera, x is east and y north.
      expect((pos[4 * i] as number) + d * (facing[4 * i] as number)).toBeCloseTo(fire[0], 0);
      expect((pos[4 * i + 1] as number) + d * (facing[4 * i + 1] as number)).toBeCloseTo(
        fire[1],
        0,
      );
    }
    const smoke = layer.object.children[2] as THREE.Mesh;
    expect(smoke.visible).toBe(true);
    // It rises from the fire.
    expect([...array(2, 'iPos').slice(0, 3)]).toEqual([...array(0, 'iPos').slice(0, 3)]);
    layer.setBurning(() => false);
    frame();
    expect(layer.stats.fires).toBe(0);
    expect(smoke.visible).toBe(false);
    expect(array(0, 'iBuild')[2]).toBeLessThan(0);
  });

  it('light the ground without a hard edge: what is cut off is invisible once encoded', () => {
    const { layer } = setup();
    const { fragmentShader } = (layer.object.children[1] as THREE.Mesh)
      .material as THREE.ShaderMaterial;
    const cut = /if \(a <= ([\d.]+)\) discard;/.exec(fragmentShader)?.[1];
    const { r } = new THREE.Color(Number(cut), 0, 0).convertLinearToSRGB();
    expect(255 * r).toBeLessThan(0.5);
  });

  it('let go of everything on the graphics card', () => {
    const { layer, frame } = setup();
    layer.setVillages([town(3)]);
    frame();
    const gone: string[] = [];
    layer.object.children.forEach((child, i) => {
      const { geometry, material } = child as THREE.Mesh;
      geometry.addEventListener('dispose', () => gone.push(`geometry ${i}`));
      (material as THREE.Material).addEventListener('dispose', () => gone.push(`material ${i}`));
    });
    layer.dispose();
    const each = ['0', '1', '2'];
    expect(gone.sort()).toEqual([
      ...each.map((i) => `geometry ${i}`),
      ...each.map((i) => `material ${i}`),
    ]);
  });

  it('are readable at village height, where the tent sign gives way to them', () => {
    const focal = focalPx(new THREE.PerspectiveCamera(88, 0.48), 860);
    expect(hutPx(130, focal)).toBeGreaterThan(18);
    expect(campSignShare(100, focal)).toBe(0);
    expect(campSignShare(150, focal)).toBeLessThan(1);
    for (const far of [250, 1000, 20_000]) expect(campSignShare(far, focal)).toBe(1);
  });
});
