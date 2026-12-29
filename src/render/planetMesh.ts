import * as THREE from 'three';
import { TEMPERATURE_SCALE, skirtDrops, type ChunkMeshData } from '../world/faceMesh';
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
  // Skirt drop (M3-10 flag, M3-11 depth): 0 on the grid, > 0 on skirt vertices (world units below
  // their edge vertex), so the shader knows the water depth at the chunk edge above a skirt.
  geometry.setAttribute('skirt', new THREE.BufferAttribute(skirtDrops(data), 1));
  // Vegetation (M3-04 data, M3-05 canopy tint): plant cover and tree cover, normalized bytes;
  // zeros = bare (the noise terrain, overlays).
  geometry.setAttribute(
    'vegetation',
    new THREE.BufferAttribute(data.vegetation ?? new Uint8Array(vertexCount * 2), 2, true),
  );
  // Ambient occlusion (M3-32): normalized bytes; zeros = open.
  geometry.setAttribute(
    'occlusion',
    new THREE.BufferAttribute(data.occlusion ?? new Uint8Array(vertexCount), 1, true),
  );
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

const P = new THREE.Vector3();
const BOX = new THREE.Box3();

/**
 * Bounding sphere of a chunk whose relief the fog may flatten (M4-01): around the true vertices and
 * their places at sea level (a skirt vertex: its drop below it). The vertex shader draws every
 * vertex on the line between the two, so this holds for any fog, also right after a reveal.
 */
export function fogBoundingSphere(geometry: THREE.BufferGeometry, radius: number): THREE.Sphere {
  const position = geometry.getAttribute('position');
  const skirt = geometry.getAttribute('skirt');
  const flat = (i: number): THREE.Vector3 =>
    P.fromBufferAttribute(position, i).setLength(radius - skirt.getX(i));
  BOX.makeEmpty();
  for (let i = 0; i < position.count; i++) {
    BOX.expandByPoint(P.fromBufferAttribute(position, i)).expandByPoint(flat(i));
  }
  const sphere = new THREE.Sphere();
  BOX.getCenter(sphere.center);
  let r2 = 0;
  for (let i = 0; i < position.count; i++) {
    r2 = Math.max(r2, sphere.center.distanceToSquared(P.fromBufferAttribute(position, i)));
    r2 = Math.max(r2, sphere.center.distanceToSquared(flat(i)));
  }
  sphere.radius = Math.sqrt(r2);
  return sphere;
}
