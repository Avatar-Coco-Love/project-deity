import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import { elevationToMetres } from '../../src/shared/scale';
import { BIOME_NAMES } from '../../src/world/biomes';
import { biomeName, inspectPoint } from '../../src/world/inspect';
import {
  PLANET_FIELD_NAMES,
  createPlanetView,
  generatePlanet,
  type PlanetFieldInfo,
} from '../../src/world/planet';
import {
  createPlanetTerrain,
  planetDetailFor,
  type PlanetDetail,
} from '../../src/world/planetTerrain';
import { createTerrain } from '../../src/world/terrain';

const terrain = createTerrain('deity');
const info = (array: PlanetFieldInfo['array'], units = 'u'): PlanetFieldInfo => ({
  stage: 's',
  array,
  units,
  description: 'd',
});

describe('inspectPoint', () => {
  const p = latLonToVec3(0.4, -1.2);

  it('reports location, elevation (m) and terrain biome before the planet data', () => {
    const r = inspectPoint(p.x, p.y, p.z, terrain, null);
    expect(r.latDeg).toBeCloseTo((0.4 * 180) / Math.PI, 9);
    expect(r.lonDeg).toBeCloseTo((-1.2 * 180) / Math.PI, 9);
    expect(r.elevation).toBe(terrain.elevationAt(p.x, p.y, p.z));
    expect(r.elevationM).toBeCloseTo(elevationToMetres(r.elevation), 9);
    expect(r.biome).toBe(BIOME_NAMES[terrain.biomeAt(p.x, p.y, p.z)]);
    expect(r.biomeSource).toBe('terrain');
    expect(r.cell).toBeNull();
    expect(r.fields).toBeNull();
  });

  it('reports every registry field with the planet view (registry order)', () => {
    const view = createPlanetView(generatePlanet('deity', { gridN: 16 }));
    const r = inspectPoint(p.x, p.y, p.z, terrain, view);
    expect(r.cell).toBe(view.grid.cellOf(p.x, p.y, p.z));
    expect(r.fields?.map((f) => f.name)).toEqual([...PLANET_FIELD_NAMES]);
    const elev = r.fields?.find((f) => f.name === 'elevation');
    expect(elev?.interpolated).toBe(true);
    expect(elev?.value).toBeCloseTo(view.sample('elevation', p.x, p.y, p.z), 12);
  });

  it('reads integer fields as the cell value, reports missing and non-finite data as null', () => {
    const data = generatePlanet('deity', { gridN: 16 });
    const fields = data.fields as unknown as Record<string, unknown>;
    const flowTo = new Int32Array(data.cellCount).map((_, i) => i * 3);
    const biome = new Uint8Array(data.cellCount).fill(8); // Rainforest
    fields['flowTo'] = flowTo;
    fields['biome'] = biome;
    fields['precipitationAnnual'] = new Float32Array(data.cellCount).fill(NaN);
    const view = createPlanetView(data);
    const registry = {
      elevation: info('f32'),
      flowTo: info('i32', 'cell index'),
      biome: info('u8', 'Biome id'),
      precipitationAnnual: info('f32'),
      notYet: info('f32', 'm'), // in the registry but not in this data
    };
    const r = inspectPoint(p.x, p.y, p.z, terrain, view, registry);
    const cell = view.grid.cellOf(p.x, p.y, p.z);
    const byName = Object.fromEntries((r.fields ?? []).map((f) => [f.name, f]));
    expect(Object.keys(byName)).toEqual(Object.keys(registry));
    expect(byName['flowTo']).toMatchObject({ value: cell * 3, interpolated: false });
    expect(byName['biome']).toMatchObject({ value: 8, interpolated: false });
    expect(byName['precipitationAnnual']?.value).toBeNull();
    expect(byName['notYet']?.value).toBeNull();
    // The planet's biome field wins over the terrain's noise biome.
    expect(r.biome).toBe('Rainforest');
    expect(r.biomeSource).toBe('planet');
  });

  it('names unknown biome ids', () => {
    expect(biomeName(0)).toBe(BIOME_NAMES[0]);
    expect(biomeName(200)).toBe('#200');
  });
});

describe('inspectPoint with the real planet fields', () => {
  it('reads every field; lakeLevel falls back to the cell value at lake shores', () => {
    const view = createPlanetView(generatePlanet('deity', { gridN: 48 }));
    const lakeLevel = view.data.fields.lakeLevel;
    let lakeCell = -1;
    for (let c = 0; c < lakeLevel.length && lakeCell < 0; c++) {
      if (Number.isFinite(lakeLevel[c])) lakeCell = c;
    }
    const centers = view.grid.centers;
    const [x, y, z] = [centers[3 * lakeCell], centers[3 * lakeCell + 1], centers[3 * lakeCell + 2]];
    expect(lakeCell).toBeGreaterThanOrEqual(0);
    if (x === undefined || y === undefined || z === undefined) return;
    const r = inspectPoint(x, y, z, terrain, view);
    const lake = r.fields?.find((f) => f.name === 'lakeLevel');
    expect(lake?.value).toBeCloseTo(lakeLevel[lakeCell] as number, 5);
    expect(r.biomeSource).toBe('planet');
    expect(r.biome).toBe(BIOME_NAMES[view.data.fields.biome[lakeCell] as number]);
  });
});

describe('inspectPoint over drawn water (M2-09)', () => {
  it('reports the lake surface and water depth on a lake, nothing on dry land', () => {
    const view = createPlanetView(generatePlanet('deity', { gridN: 48 }));
    const planet = createPlanetTerrain(
      terrain,
      planetDetailFor(view.grid, view.data.fields as never, terrain, 'deity') as PlanetDetail,
    );
    const f = view.data.fields;
    const centers = view.grid.centers;
    const at = (c: number): [number, number, number] => [
      centers[3 * c] as number,
      centers[3 * c + 1] as number,
      centers[3 * c + 2] as number,
    ];
    let lakeCell = -1;
    let dryCell = -1;
    for (let c = 0; c < f.lakeId.length; c++) {
      if (lakeCell < 0 && (f.lakeId[c] as number) >= 0) lakeCell = c;
      if (dryCell < 0 && (f.elevation[c] as number) > 0.3 && f.river[c] === 0) dryCell = c;
    }
    expect(lakeCell).toBeGreaterThanOrEqual(0);
    const r = inspectPoint(...at(lakeCell), planet, view);
    expect(r.water?.kind).toBe('lake');
    expect(r.water?.levelM).toBeCloseTo(elevationToMetres(f.lakeLevel[lakeCell] as number), 3);
    expect(r.water?.depthM).toBeGreaterThan(1.4);
    expect((r.water?.levelM ?? 0) - (r.water?.depthM ?? 0)).toBeCloseTo(r.elevationM, 6);
    expect(inspectPoint(...at(dryCell), planet, view).water).toBeNull();
    // Lake water at the rim, where the planet cell is not a lake cell, is still a lake (M4-08).
    let rims = 0;
    for (let c = 0; c < f.lakeId.length; c++) {
      if ((f.lakeId[c] as number) < 0) continue;
      const [x, y, z] = at(c);
      for (let k = 0; k < 400; k++) {
        const r = 0.002 * (1 + (k % 25));
        const [dx, dy] = [r * Math.cos(k), r * Math.sin(k)];
        const len = Math.hypot(x + dx, y + dy, z);
        const p = [(x + dx) / len, (y + dy) / len, z / len] as const;
        if ((f.lakeId[view.grid.cellOf(...p)] as number) >= 0) continue;
        if (!(planet.lakeShoreDistanceAt(...p) > 0)) continue;
        const { water } = inspectPoint(...p, planet, view);
        if (!water) continue;
        rims++;
        expect(water.kind).toBe('lake');
      }
    }
    expect(rims).toBeGreaterThan(0);
    // The noise terrain has no drawn water.
    expect(inspectPoint(...at(lakeCell), terrain, view).water).toBeNull();
  });
});
