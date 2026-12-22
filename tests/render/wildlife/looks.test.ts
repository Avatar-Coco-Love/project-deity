import { describe, expect, it } from 'vitest';
import {
  ANIMAL_LOOKS,
  BODY_PLANS,
  DRAWN_ONE_TO_ONE,
  drawnCount,
  looksFor,
} from '../../../src/render/wildlife/looks';
import { MESH_STRIDE, buildAnimalMesh, buildMeshTable } from '../../../src/render/wildlife/meshes';
import { SPECIES, type SpeciesInfo } from '../../../src/sim/wildlife';

describe('animal looks', () => {
  it('cover exactly the species of the sim, with a body fit for their medium', () => {
    expect(Object.keys(ANIMAL_LOOKS).sort()).toEqual(SPECIES.map((s) => s.key).sort());
    looksFor().forEach((look, id) => {
      const { medium } = SPECIES[id] as SpeciesInfo;
      const plan = medium === 'air' ? 'bird' : medium === 'land' ? 'quadruped' : 'fish';
      expect(look.shape.plan).toBe(plan);
      expect(look.altitudeM > 0).toBe(medium === 'air');
      expect(look.maxDrawn).toBeGreaterThan(0);
    });
    expect(() => looksFor([{ ...(SPECIES[0] as SpeciesInfo), key: 'unicorn' }])).toThrow(/unicorn/);
  });

  it('are told apart: no two species share shape and colours', () => {
    const seen = new Set(looksFor().map((l) => JSON.stringify([l.shape, l.colors, l.lengthM])));
    expect(seen.size).toBe(SPECIES.length);
  });

  it('draw small groups one to one and large ones as a growing, capped part', () => {
    for (const n of [1, 6, DRAWN_ONE_TO_ONE]) expect(drawnCount(n, 40)).toBeCloseTo(n, 6);
    let before = 0;
    for (let n = 1; n < 3000; n += 13) {
      const c = drawnCount(n, 40);
      expect(c).toBeGreaterThanOrEqual(before);
      expect(c).toBeLessThanOrEqual(40);
      before = c;
    }
  });
});

describe('animal meshes', () => {
  it('share one topology per body plan and stay low-poly', () => {
    const most = { quadruped: 100, bird: 24, fish: 24 };
    for (const plan of BODY_PLANS) {
      const table = buildMeshTable(plan, looksFor());
      expect(table.triangles).toBeLessThanOrEqual(most[plan]);
      expect(table.vertexCount).toBe(3 * table.triangles);
      for (const look of looksFor()) {
        if (look.shape.plan !== plan) continue;
        const mesh = buildAnimalMesh(look);
        // Shorter ones (no horns) are padded in the table.
        expect(mesh.vertices.length).toBeLessThanOrEqual(table.vertexCount * MESH_STRIDE);
        expect(Array.from(mesh.vertices).every(Number.isFinite)).toBe(true);
      }
    }
  });

  it('stand on the ground', () => {
    for (const look of looksFor()) {
      if (look.shape.plan !== 'quadruped') continue;
      const { vertices } = buildAnimalMesh(look);
      let low = Infinity;
      for (let i = 1; i < vertices.length; i += MESH_STRIDE) {
        low = Math.min(low, vertices[i] as number);
      }
      // Hooves reach a little into it, for uneven ground.
      expect(low).toBeLessThanOrEqual(0);
      expect(low).toBeGreaterThan(-0.1);
    }
  });
});
