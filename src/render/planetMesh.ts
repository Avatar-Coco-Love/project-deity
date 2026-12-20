import * as THREE from 'three';
import { TEMPERATURE_SCALE, type ChunkMeshData } from '../world/faceMesh';
import { NO_CLIMATE_TEMPERATURE } from '../world/terrainChunk';

/** Uploads pure chunk mesh data (from `src/world/faceMesh.ts`) into a BufferGeometry. */
export function chunkMeshToGeometry(data: ChunkMeshData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  if (data.colors) geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
  // Seasonal temperatures (M2-08, read by the terrain shader as floats). Always present: a
  // missing attribute would read as 0 C (snow everywhere), so meshes without climate get the
  // warm no-climate value.
  const vertexCount = data.positions.length / 3;
  const temperatures =
    data.temperatures ??
    new Int16Array(vertexCount * 4).fill(NO_CLIMATE_TEMPERATURE * TEMPERATURE_SCALE);
  geometry.setAttribute('seasonT', new THREE.BufferAttribute(temperatures, 4));
  // Lake and river water (M2-09): level (world units above the radius) and flow. Meshes without
  // it (the noise terrain, overlays) get level 0: only the sea is drawn there.
  geometry.setAttribute(
    'water',
    new THREE.BufferAttribute(data.water ?? new Float32Array(vertexCount * 2), 2),
  );
  // River ribbons (M3-10): weight and opacity, normalized bytes; zeros = no painted river.
  geometry.setAttribute(
    'ribbon',
    new THREE.BufferAttribute(data.ribbon ?? new Uint8Array(vertexCount * 2), 2, true),
  );
  // Shore (M3-02): surf strength and murk, normalized bytes; zeros = no foam, clear water.
  geometry.setAttribute(
    'shore',
    new THREE.BufferAttribute(data.shore ?? new Uint8Array(vertexCount * 2), 2, true),
  );
  // Skirt flag (M3-10): vertices after the res x res grid are the skirt (faceMesh layout).
  const skirt = new Uint8Array(vertexCount);
  skirt.fill(1, Math.min(vertexCount, data.resolution * data.resolution));
  geometry.setAttribute('skirt', new THREE.BufferAttribute(skirt, 1, true));
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}
