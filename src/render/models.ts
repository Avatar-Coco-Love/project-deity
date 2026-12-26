/**
 * Decodes the settlement models (M5-31) into geometry: one merged mesh per model, with the part of
 * every vertex, so that a vertex shader can move the parts without further draw calls. See
 * docs/ARCHITECTURE.md, "Settlement models".
 */

import * as THREE from 'three';
import type { Model } from '../shared/models/model';
import { hexToLinearRgb } from '../world/biomes';

/** Three vertices per triangle, not indexed: facets are shaded by themselves. */
export interface ModelVertices {
  /** Metres in model space (x ahead, y up, z right), 3 per vertex. */
  readonly position: Float32Array;
  /** Linear colour and how much of it glows by itself, 4 per vertex, as `effigyGeometry()`. */
  readonly tint: Float32Array;
  /** Index into `Model.parts`, 1 per vertex. */
  readonly part: Float32Array;
  /** Index into `Model.materials`, 1 per vertex. */
  readonly material: Uint8Array;
}

const BYTES_PER_VERTEX = 6;

export function decodeModel(model: Model): ModelVertices {
  const bytes = Uint8Array.from(atob(model.mesh), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const vertices = 3 * model.triangles;
  const position = new Float32Array(3 * vertices);
  const tint = new Float32Array(4 * vertices);
  const part = new Float32Array(vertices);
  const materials = new Uint8Array(vertices);
  const colors = model.materials.map(({ color, glow }) => [
    ...hexToLinearRgb(Number.parseInt(color.slice(1), 16)),
    glow,
  ]);
  let v = 0;
  for (let at = 0; at < bytes.length;) {
    const [partIndex, material, vertexCount, triangleCount] = bytes.subarray(
      at,
      at + 4,
    ) as unknown as [number, number, number, number];
    const points = at + 4;
    const corners = points + BYTES_PER_VERTEX * vertexCount;
    at = corners + 3 * triangleCount;
    for (let i = corners; i < at; i++, v++) {
      const from = points + BYTES_PER_VERTEX * view.getUint8(i);
      for (let k = 0; k < 3; k++) position[3 * v + k] = view.getInt16(from + 2 * k, true) / 1000;
      tint.set(colors[material] ?? [], 4 * v);
      part[v] = partIndex;
      materials[v] = material;
    }
  }
  return { position, tint, part, material: materials };
}

/** Attributes `position` (metres), `tint` (linear colour, glow) and `part`. */
export function modelGeometry(model: Model): THREE.BufferGeometry {
  const { position, tint, part } = decodeModel(model);
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(position, 3));
  out.setAttribute('tint', new THREE.BufferAttribute(tint, 4));
  out.setAttribute('part', new THREE.BufferAttribute(part, 1));
  return out;
}

/** The pivots by part number, for a uniform array. */
export function modelPivots(model: Model): THREE.Vector3[] {
  return model.parts.map(({ pivot }) => new THREE.Vector3(...pivot));
}
