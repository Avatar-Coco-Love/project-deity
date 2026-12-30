import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { OCCLUSION_FAR_M } from '../../src/render/groundOcclusion';
import { OrbitCamera } from '../../src/render/orbitCamera';
import { createPlanetLod, terrainLeafCap } from '../../src/render/planetLod';
import { parseChunkKey } from '../../src/shared/chunk';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import { createSyncChunkBuilder } from '../../src/world/chunkBuilder';
import { OCCLUSION_MIN_LOD } from '../../src/world/occlusion';
import { createTerrainChunkBuild } from '../../src/world/terrainChunk';

describe('ambient occlusion on screen (M3-32)', () => {
  it('has faded out before the lods that carry none, so it ends at no edge', () => {
    const build = createTerrainChunkBuild({ seed: 'deity', radius: 1, resolution: 33 });
    const planet = createPlanetLod({
      ...{ radius: 1, maxHeight: 0.04, minHeight: -0.04 },
      builder: createSyncChunkBuilder(build, { maxPerPoll: 64, budgetMs: 1e9 }),
      material: new THREE.MeshBasicMaterial(),
    });
    const at = new THREE.Vector3();
    let seen = 0;
    for (const aspect of [0.46, 1.6]) {
      for (const distance of [1.5, 1.2, 1.1, 1.06, 1.03, 1.005]) {
        for (const pitch of [-1.2, 0.35]) {
          const half = Math.tan(THREE.MathUtils.degToRad(25));
          const fov = 2 * Math.atan(aspect >= 1 ? half : half / aspect);
          const camera = new THREE.PerspectiveCamera(THREE.MathUtils.radToDeg(fov), aspect, 0.1);
          const orbit = new OrbitCamera(camera, 1);
          orbit.state = { yaw: 0.3, pitch, distance, heading: 2.2 };
          camera.updateMatrixWorld();
          const cap = terrainLeafCap(orbit.groundBlend());
          let left = planet.update(camera, 800, cap).pending;
          for (let i = 0; i < 100 && left > 0; i++) left = planet.update(camera, 800, cap).pending;
          const frustum = new THREE.Frustum().setFromProjectionMatrix(
            new THREE.Matrix4().multiplyMatrices(
              camera.projectionMatrix,
              camera.matrixWorldInverse,
            ),
          );
          for (const mesh of planet.object.children as THREE.Mesh[]) {
            if (!mesh.visible || !mesh.name.startsWith('chunk-')) continue;
            if (parseChunkKey(mesh.name.slice(6)).lod >= OCCLUSION_MIN_LOD) continue;
            const position = mesh.geometry.getAttribute('position');
            for (let i = 0; i < position.count; i += 3) {
              at.fromBufferAttribute(position, i);
              if (!frustum.containsPoint(at)) continue;
              seen++;
              const metres = at.distanceTo(camera.position) * PLANET_RADIUS_M;
              if (metres < OCCLUSION_FAR_M) expect(metres).toBeGreaterThan(OCCLUSION_FAR_M);
            }
          }
        }
      }
    }
    expect(seen).toBeGreaterThan(1000);
    planet.dispose();
  });
});
