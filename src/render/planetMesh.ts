import * as THREE from 'three';
import type { ChunkMeshData } from '../world/faceMesh';

/** Uploads pure chunk mesh data (from `src/world/faceMesh.ts`) into a BufferGeometry. */
export function chunkMeshToGeometry(data: ChunkMeshData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  if (data.colors) geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}
