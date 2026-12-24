import { describe, expect, it } from 'vitest';
import { elevationToMetres } from '../../src/shared/scale';
import { faceMeshTestColor } from './overlayHelpers';
import {
  CATEGORY_PALETTE,
  FISH_OVERLAY,
  FISH_OVERLAY_ID,
  LOG_OVERLAY_DECADES,
  RAMPS,
  RAMP_LUT_SIZE,
  TERRAIN_ELEVATION_OVERLAY,
  CURRENTS_OVERLAY_ID,
  WINDS_SUMMER_OVERLAY_ID,
  WINDS_WINTER_OVERLAY_ID,
  WIND_ARROW_MIN_SPEED,
  WIND_ARROW_REF_SPEED,
  createCategoricalColorFn,
  createOverlayColorFn,
  isCelsius,
  overlayChoices,
  overlayForPlanetField,
  overlayT,
  rampCss,
  rampLinearLut,
  rampSrgb,
  currentsOverlay,
  windsOverlay,
  type OverlaySpec,
} from '../../src/world/overlay';
import {
  DEPOSITS,
  PLANET_FIELD_INFO,
  PLANET_FIELD_NAMES,
  generatePlanet,
  type PlanetFieldInfo,
} from '../../src/world/planet';
import { PlanetGrid, createPlanetGrid } from '../../src/world/planetGrid';
import type { PlanetFieldArray } from '../../src/world/planet/planetData';
import type { ColorFn } from '../../src/world/faceMesh';
import { PLANT_TYPE_NAMES } from '../../src/world/vegetation';
import { computeTectonics } from '../../src/world/planet/tectonics';
import { type Terrain, createTerrain } from '../../src/world/terrain';

const f32 = (units = 'u', extra: Partial<PlanetFieldInfo> = {}): PlanetFieldInfo => ({
  stage: 's',
  array: 'f32',
  units,
  description: 'd',
  ...extra,
});

describe('ramps', () => {
  it('are well formed: ascending positions from 0 to 1, one color per stop', () => {
    for (const ramp of Object.values(RAMPS)) {
      expect(ramp.positions[0]).toBe(0);
      expect(ramp.positions.at(-1)).toBe(1);
      expect(ramp.colors).toHaveLength(ramp.positions.length);
      for (let i = 1; i < ramp.positions.length; i++) {
        expect(ramp.positions[i]).toBeGreaterThan(ramp.positions[i - 1] as number);
      }
    }
  });

  it('hit their end stops and clamp outside [0, 1]', () => {
    expect(rampCss('viridis', 0)).toBe('#440154');
    expect(rampCss('viridis', 1)).toBe('#fde725');
    expect(rampCss('viridis', -3)).toBe('#440154');
    expect(rampCss('viridis', 7)).toBe('#fde725');
    expect(rampCss('coolwarm', 0.5)).toBe('#f7f7f7');
  });

  it('viridis gets monotonically lighter (sequential)', () => {
    const lum = (t: number) => {
      const [r, g, b] = rampSrgb('viridis', t);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    for (let i = 1; i <= 20; i++) expect(lum(i / 20)).toBeGreaterThan(lum((i - 1) / 20));
  });

  it('coolwarm is blue below the centre and red above (diverging)', () => {
    const [r0, , b0] = rampSrgb('coolwarm', 0.1);
    const [r1, , b1] = rampSrgb('coolwarm', 0.9);
    expect(b0).toBeGreaterThan(r0);
    expect(r1).toBeGreaterThan(b1);
  });

  it('linear LUT matches the sRGB ramp converted to linear', () => {
    const lut = rampLinearLut('viridis');
    expect(lut).toHaveLength(RAMP_LUT_SIZE * 3);
    const [r] = rampSrgb('viridis', 1);
    expect(lut[3 * (RAMP_LUT_SIZE - 1)]).toBeCloseTo(((r + 0.055) / 1.055) ** 2.4, 6);
    expect(rampLinearLut('viridis')).toBe(lut); // cached
  });
});

describe('overlayT', () => {
  const lin: OverlaySpec = { ...TERRAIN_ELEVATION_OVERLAY, min: -2, max: 6 };
  it('maps linearly and clamps', () => {
    expect(overlayT(lin, -2)).toBe(0);
    expect(overlayT(lin, 2)).toBe(0.5);
    expect(overlayT(lin, 6)).toBe(1);
    expect(overlayT(lin, 100)).toBe(1);
    expect(overlayT(lin, -100)).toBe(0);
    expect(overlayT(lin, NaN)).toBeNaN();
    expect(overlayT({ ...lin, min: 3, max: 3 }, 3)).toBe(0.5);
  });
  it('maps log10 for log scale, zero and negatives to the bottom', () => {
    const log: OverlaySpec = { ...lin, scale: 'log', min: 1, max: 1000 };
    expect(overlayT(log, 1)).toBe(0);
    expect(overlayT(log, 10)).toBeCloseTo(1 / 3, 12);
    expect(overlayT(log, 1000)).toBe(1);
    expect(overlayT(log, 0.5)).toBe(0);
    // Non-positive values have no log: no data (the biome color shows through).
    expect(overlayT(log, 0)).toBeNaN();
    expect(overlayT(log, -5)).toBeNaN();
  });
  it('terrain overlay puts sea level at the ramp centre and shows metres', () => {
    expect(overlayT(TERRAIN_ELEVATION_OVERLAY, 0)).toBe(0.5);
    expect(TERRAIN_ELEVATION_OVERLAY.displayScale).toBeCloseTo(elevationToMetres(1), 9);
  });
});

describe('overlayForPlanetField', () => {
  it('uses the data range with a sequential ramp by default', () => {
    const spec = overlayForPlanetField('rain', f32('mm/yr'), new Float32Array([5, NaN, 2, 9]));
    expect(spec).toMatchObject({
      id: 'field:rain',
      label: 'rain',
      source: 'field',
      field: 'rain',
      ramp: 'viridis',
      scale: 'linear',
      min: 2,
      max: 9,
      units: 'mm/yr',
    });
  });

  it('uses a robust 1st-99th percentile range so outliers do not flatten the ramp', () => {
    const data = new Float32Array(100_000).map((_, i) => (i % 1000) / 1000);
    data[5] = 1e6;
    data[6] = -1e6;
    const spec = overlayForPlanetField('rain', f32('mm'), data);
    expect(spec?.min).toBeGreaterThanOrEqual(0);
    expect(spec?.min).toBeLessThan(0.05);
    expect(spec?.max).toBeGreaterThan(0.95);
    expect(spec?.max).toBeLessThanOrEqual(1);
  });

  it('centres °C fields on 0 with the diverging ramp', () => {
    const spec = overlayForPlanetField('temp', f32('°C'), new Float32Array([-12, 3, 30]));
    expect(spec).toMatchObject({ ramp: 'coolwarm', min: -30, max: 30, scale: 'linear' });
    expect(overlayT(spec as OverlaySpec, 0)).toBe(0.5);
    expect(isCelsius('degC')).toBe(true);
    expect(isCelsius('C')).toBe(true); // the M2-06 climate fields
    expect(isCelsius('cell index, -1 = ocean')).toBe(false);
    expect(isCelsius('mean annual temperature, ° C')).toBe(true);
    expect(isCelsius('m^3/s')).toBe(false);
  });

  it('uses log scale from the smallest positive value when hinted (discharge)', () => {
    const spec = overlayForPlanetField(
      'discharge',
      f32('m^3/s', { scale: 'log' }),
      new Float32Array([0, 0.5, 20, 4000]),
    );
    expect(spec).toMatchObject({ scale: 'log', min: 0.5, max: 4000 });
    // At most LOG_OVERLAY_DECADES decades below the maximum.
    const wide = overlayForPlanetField(
      'discharge',
      f32('km^2', { scale: 'log' }),
      new Float32Array([1e-9, 3, 1000]),
    );
    expect(wide?.min).toBeCloseTo(1000 * 10 ** -LOG_OVERLAY_DECADES, 9);
    // No positive values: falls back to linear.
    expect(
      overlayForPlanetField('d', f32('x', { scale: 'log' }), new Float32Array([0, 0]))?.scale,
    ).toBe('linear');
  });

  it('skips integer fields and missing data', () => {
    const intInfo: PlanetFieldInfo = { ...f32(), array: 'i32' };
    expect(overlayForPlanetField('flowTo', intInfo, new Int32Array(4))).toBeNull();
    expect(overlayForPlanetField('x', f32(), undefined)).toBeNull();
  });

  it('lists terrain height, then every Float32 and categorical registry field in the data', () => {
    expect(overlayChoices(null).map((o) => o.id)).toEqual(['terrain']);
    const data = generatePlanet('deity', { gridN: 8 });
    const real = overlayChoices(data);
    const f32Names = PLANET_FIELD_NAMES.filter(
      (n) => PLANET_FIELD_INFO[n].array === 'f32' || PLANET_FIELD_INFO[n].categorical,
    );
    // M3-03: the ocean currents overlay (SST anomaly + arrows) right after terrain height.
    // M3-15: the seasonal winds overlays (pressure + wind arrows) after it.
    expect(real.map((o) => o.id)).toEqual([
      'terrain',
      'currents',
      'winds-summer',
      'winds-winter',
      // M5-01: the fishing grounds, and the field with a name for players before the others.
      FISH_OVERLAY_ID,
      'field:deposit',
      ...f32Names.filter((n) => n !== 'deposit').map((n) => `field:${n}`),
    ]);
    const byId = Object.fromEntries(real.map((o) => [o.id, o.spec()]));
    expect(byId['field:temperatureMean']).toMatchObject({ ramp: 'coolwarm', scale: 'linear' });
    expect(byId['field:discharge']).toMatchObject({ ramp: 'viridis', scale: 'log' });
    expect(byId['field:precipitationAnnual']).toMatchObject({ ramp: 'viridis', scale: 'linear' });
    expect(byId['field:flowTo']).toBeUndefined();
    expect(byId['field:plateId']).toMatchObject({ scale: 'categorical' });
    expect(byId['field:boundary']?.categoryNames).toEqual([
      'none',
      'convergent',
      'divergent',
      'transform',
    ]);
    // M3-02: the coast classes with fixed colours (none shows the terrain).
    const coast = byId['field:coast'];
    expect(coast).toMatchObject({ scale: 'categorical' });
    expect(coast?.categoryNames).toEqual([
      'none',
      'beach',
      'cliff',
      'rocky',
      'marsh / delta',
      'coral shallows',
    ]);
    expect(coast?.categoryColors?.[0]).toBeNull();
    expect(new Set(coast?.categoryColors?.slice(1)).size).toBe(5);
    // lakeLevel is NaN outside lakes: the range ignores NaN.
    expect(Number.isFinite(byId['field:lakeLevel']?.min)).toBe(true);
    // Driven by the registry: extra fields appear, integer and absent ones do not.
    const fields = data.fields as unknown as Record<string, unknown>;
    fields['temperature'] = new Float32Array(data.cellCount).fill(4);
    fields['flowTo'] = new Int32Array(data.cellCount);
    const registry = {
      elevation: f32('n'),
      temperature: f32('°C'),
      flowTo: { ...f32(), array: 'i32' as const },
      notYet: f32(),
    };
    const choices = overlayChoices(data, registry);
    expect(choices[2]?.spec()).toBe(choices[2]?.spec()); // memoized
    expect(choices.map((o) => o.label)).toEqual(['Terrain height', 'elevation', 'temperature']);
    expect(choices.map((o) => o.id)).toEqual(['terrain', 'field:elevation', 'field:temperature']);
  });
});

describe('createOverlayColorFn', () => {
  const terrain = createTerrain('deity');
  it('colors terrain elevation through the ramp', () => {
    const fn = createOverlayColorFn(TERRAIN_ELEVATION_OVERLAY, { terrain });
    expect(fn).not.toBeNull();
    const out = new Float32Array(3);
    const e = terrain.elevationAt(0, 1, 0);
    fn?.(0, 1, 0, out, 0);
    const lut = rampLinearLut('topo');
    const i = Math.round(overlayT(TERRAIN_ELEVATION_OVERLAY, e) * (RAMP_LUT_SIZE - 1));
    expect([...out]).toEqual([lut[3 * i], lut[3 * i + 1], lut[3 * i + 2]]);
  });

  it('samples a planet field (constant field -> one color; NaN -> the terrain color)', () => {
    const grid = createPlanetGrid(4);
    const spec: OverlaySpec = {
      ...TERRAIN_ELEVATION_OVERLAY,
      id: 'field:t',
      source: 'field',
      field: 't',
      ramp: 'viridis',
      min: 0,
      max: 10,
    };
    const fn = createOverlayColorFn(spec, {
      terrain,
      grid,
      fields: { t: new Float32Array(grid.cellCount).fill(10) },
    });
    const top = rampLinearLut('viridis').slice(3 * (RAMP_LUT_SIZE - 1));
    expect([...faceMeshTestColor(fn, 0.3, 0.8, -0.5)]).toEqual([...top]);
    const nan = createOverlayColorFn(spec, {
      terrain,
      grid,
      fields: { t: new Float32Array(grid.cellCount).fill(NaN) },
    });
    expect([...faceMeshTestColor(nan, 1, 0, 0)]).toEqual([
      ...faceMeshTestColor(terrain.colorAt, 1, 0, 0),
    ]);
  });

  it('returns null when the field or grid is missing (caller keeps biome colors)', () => {
    const spec: OverlaySpec = { ...TERRAIN_ELEVATION_OVERLAY, source: 'field', field: 't' };
    expect(createOverlayColorFn(spec, { terrain })).toBeNull();
    expect(
      createOverlayColorFn(spec, { terrain, grid: createPlanetGrid(4), fields: {} }),
    ).toBeNull();
    expect(
      createOverlayColorFn(spec, {
        terrain,
        grid: createPlanetGrid(4),
        fields: { t: new Float32Array(3) },
      }),
    ).toBeNull();
  });
});

describe('seasonal winds overlays (M3-15)', () => {
  it('colour the sea-level pressure around 1013 hPa and name the season wind arrows', () => {
    const data = generatePlanet('deity', { gridN: 8 });
    for (const [season, id, p, e, n] of [
      ['summer', WINDS_SUMMER_OVERLAY_ID, 'pressureSummer', 'windEastSummer', 'windNorthSummer'],
      ['winter', WINDS_WINTER_OVERLAY_ID, 'pressureWinter', 'windEastWinter', 'windNorthWinter'],
    ] as const) {
      const spec = windsOverlay(data, season);
      expect(spec).toMatchObject({
        id,
        source: 'field',
        field: p,
        ramp: 'coolwarm',
        units: 'hPa',
        vectors: {
          east: e,
          north: n,
          minSpeed: WIND_ARROW_MIN_SPEED,
          refSpeed: WIND_ARROW_REF_SPEED,
        },
      });
      expect(spec.max).toBeGreaterThan(1013);
      expect(spec.min + spec.max).toBeCloseTo(2026, 6);
      expect(
        overlayChoices(data)
          .find((o) => o.id === id)
          ?.spec(),
      ).toEqual(spec);
    }
  });
});

describe('ocean currents overlay (M3-03)', () => {
  const terrain = createTerrain('deity');
  it('colours the sea by the SST anomaly (symmetric diverging) and names the arrow fields', () => {
    const data = generatePlanet('deity', { gridN: 8 });
    const spec = currentsOverlay(data);
    expect(spec).toMatchObject({
      id: CURRENTS_OVERLAY_ID,
      source: 'field',
      field: 'sstAnomaly',
      ramp: 'coolwarm',
      scale: 'linear',
      oceanOnly: true,
      vectors: { east: 'currentEast', north: 'currentNorth' },
    });
    expect(spec.max).toBeGreaterThan(0);
    expect(spec.min).toBe(-spec.max);
    expect(
      overlayChoices(data)
        .find((o) => o.id === CURRENTS_OVERLAY_ID)
        ?.spec(),
    ).toEqual(spec);
  });

  it('oceanOnly keeps the terrain colour on land', () => {
    const grid = createPlanetGrid(4);
    const spec: OverlaySpec = {
      ...TERRAIN_ELEVATION_OVERLAY,
      id: 'currents',
      source: 'field',
      field: 't',
      ramp: 'coolwarm',
      min: -1,
      max: 1,
      oceanOnly: true,
    };
    const fn = createOverlayColorFn(spec, {
      terrain,
      grid,
      fields: { t: new Float32Array(grid.cellCount).fill(1) },
    });
    const top = [...rampLinearLut('coolwarm').slice(3 * (RAMP_LUT_SIZE - 1))];
    let land = 0;
    let sea = 0;
    for (let i = 0; i < 400 && (land < 5 || sea < 5); i++) {
      const y = ((i * 0.618034) % 1) * 2 - 1;
      const a = i * 2.39996;
      const r = Math.sqrt(1 - y * y);
      const [x, z] = [r * Math.cos(a), r * Math.sin(a)];
      const got = [...faceMeshTestColor(fn, x, y, z)];
      if (terrain.elevationAt(x, y, z) >= 0) {
        expect(got).toEqual([...faceMeshTestColor(terrain.colorAt, x, y, z)]);
        land++;
      } else {
        expect(got).toEqual(top);
        sea++;
      }
    }
    expect(land).toBeGreaterThanOrEqual(5);
    expect(sea).toBeGreaterThanOrEqual(5);
  });
});

describe('categorical overlays (M3-01)', () => {
  const terrain = createTerrain('deity');
  const info: PlanetFieldInfo = {
    stage: 'tectonics',
    array: 'u8',
    units: 'id',
    description: 'test',
    categorical: true,
    categories: ['none', 'a', 'b'],
  };

  it('builds a spec with fixed colours for known fields and the palette otherwise', () => {
    const boundary = overlayForPlanetField('boundary', info, new Uint8Array([0, 1, 3, 2]));
    expect(boundary).toMatchObject({ scale: 'categorical', field: 'boundary', min: 0, max: 3 });
    expect(boundary?.categoryColors?.[0]).toBeNull();
    expect(boundary?.categoryNames).toEqual(['none', 'a', 'b', '3']);
    const plain: PlanetFieldInfo = {
      stage: info.stage,
      array: info.array,
      units: info.units,
      description: info.description,
      categorical: true,
    };
    const plates = overlayForPlanetField('plateId', plain, new Uint8Array([0, 5, 2]));
    expect(plates?.categoryColors).toEqual(CATEGORY_PALETTE.slice(0, 6));
    expect(plates?.categoryNames).toEqual(['0', '1', '2', '3', '4', '5']);
  });

  it('colours each vertex by its cell id, and null categories show the terrain colour', () => {
    const grid = createPlanetGrid(4);
    const field = new Uint8Array(grid.cellCount);
    for (let c = 0; c < grid.cellCount; c++) field[c] = c % 2;
    const spec: OverlaySpec = {
      ...(overlayForPlanetField('boundary', info, field) as OverlaySpec),
      categoryColors: [null, 0xff0000],
    };
    const fn = createOverlayColorFn(spec, { terrain, grid, fields: { boundary: field } });
    expect(fn).not.toBeNull();
    const out = new Float32Array(3);
    const ref = new Float32Array(3);
    for (let c = 0; c < grid.cellCount; c++) {
      const p = [grid.centers[3 * c], grid.centers[3 * c + 1], grid.centers[3 * c + 2]] as [
        number,
        number,
        number,
      ];
      fn?.(...p, out, 0);
      if (c % 2 === 1) {
        expect(out[0]).toBeCloseTo(1, 6);
        expect(out[1]).toBe(0);
      } else {
        terrain.colorAt(...p, ref, 0);
        expect([...out]).toEqual([...ref]);
      }
    }
  });

  describe('smooth edges (M3-01a)', () => {
    const grid = createPlanetGrid(32);
    const plateId = computeTectonics(grid, 'deity').plateId;
    const spec = overlayForPlanetField('plateId', info, plateId) as OverlaySpec;
    const inputs = { terrain, grid, fields: { plateId } };

    it('shows every cell centre in its own category without the warp, and > 95% with it', () => {
      for (const warp of [false, true]) {
        const fn = createCategoricalColorFn(spec, inputs, { warp });
        // Reference: a uniform field of each category gives that category's colour.
        const refs = (spec.categoryColors ?? []).map((_, k) => {
          const uniform = new Uint8Array(grid.cellCount).fill(k);
          const f = createCategoricalColorFn(spec, { terrain, grid, fields: { plateId: uniform } });
          return faceMeshTestColor(f, 1, 0.2, 0.3);
        });
        let own = 0;
        for (let c = 0; c < grid.cellCount; c++) {
          const x = grid.centers[3 * c] as number;
          const y = grid.centers[3 * c + 1] as number;
          const z = grid.centers[3 * c + 2] as number;
          const col = faceMeshTestColor(fn, x, y, z);
          const ref = refs[plateId[c] as number] as Float32Array;
          // Closer to the own colour than halfway to any other (edges blend at most 50/50).
          const dOwn = Math.hypot(
            (col[0] as number) - (ref[0] as number),
            (col[1] as number) - (ref[1] as number),
            (col[2] as number) - (ref[2] as number),
          );
          if (dOwn < 1e-6) own++;
        }
        if (warp) expect(own / grid.cellCount).toBeGreaterThan(0.95);
        else expect(own).toBe(grid.cellCount);
      }
    });

    it('is continuous along arcs crossing face edges and plate boundaries', () => {
      const fn = createCategoricalColorFn(spec, inputs);
      const cell = Math.PI / 2 / grid.n;
      const step = 0.002 * cell;
      // Arcs through face edges (x = y planes etc.) and the cube corner region.
      const arcs: [number, number, number, number, number, number][] = [
        [1, 0.2, 0.1, 0.2, 1, 0.3],
        [0.1, 0.3, 1, 1, -0.2, 0.9],
        [1, 0.9, 1, -0.9, 1, 1],
      ];
      let maxJump = 0;
      let totalChange = 0;
      for (const [ax, ay, az, bx, by, bz] of arcs) {
        const la = Math.hypot(ax, ay, az);
        const lb = Math.hypot(bx, by, bz);
        const dot = (ax * bx + ay * by + az * bz) / (la * lb);
        const steps = Math.ceil(Math.acos(dot) / step);
        let prev: Float32Array | null = null;
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const col = faceMeshTestColor(
            fn,
            ax / la + t * (bx / lb - ax / la),
            ay / la + t * (by / lb - ay / la),
            az / la + t * (bz / lb - az / la),
          );
          if (prev) {
            totalChange += Math.abs((col[0] as number) - (prev[0] as number));
            maxJump = Math.max(
              maxJump,
              Math.abs((col[0] as number) - (prev[0] as number)),
              Math.abs((col[1] as number) - (prev[1] as number)),
              Math.abs((col[2] as number) - (prev[2] as number)),
            );
          }
          prev = col;
        }
      }
      expect(maxJump).toBeLessThan(0.08);
      // The arcs do cross plate boundaries (several colour changes).
      expect(totalChange).toBeGreaterThan(0.3);
    });
  });

  it('needs an integer field on the grid', () => {
    const grid = createPlanetGrid(4);
    const spec = overlayForPlanetField('boundary', info, new Uint8Array(4)) as OverlaySpec;
    expect(createOverlayColorFn(spec, { terrain, grid, fields: {} })).toBeNull();
    const f = new Float32Array(grid.cellCount);
    expect(createOverlayColorFn(spec, { terrain, grid, fields: { boundary: f } })).toBeNull();
  });
});

describe('overlays of land or water only (M5-01)', () => {
  const grid = createPlanetGrid(8);
  const here = [0, 0, 1] as const;
  const at = (elevation: number, level = NaN) =>
    ({
      ...createTerrain('deity'),
      elevationAt: () => elevation,
      // What makes it a planet terrain to the overlay.
      chunkSurface: () => null,
      waterLevelAt: () => level,
      colorAt: ((_x, _y, _z, out, o) => out.fill(0.5, o, o + 3)) as ColorFn,
    }) as unknown as Terrain;
  const plain = [0.5, 0.5, 0.5];

  it('colours deposits on land, up to the drawn shore', () => {
    const data = generatePlanet('deity', { gridN: 8 });
    const spec = overlayChoices(data)
      .find((o) => o.id === 'field:deposit')
      ?.spec() as OverlaySpec;
    expect(spec).toMatchObject({ scale: 'categorical', landOnly: true });
    expect(spec.label).not.toBe('deposit');
    expect(spec.categoryColors).toHaveLength(DEPOSITS.length);
    expect(new Set(spec.categoryColors).size).toBe(DEPOSITS.length);
    const fields = { deposit: new Uint8Array(grid.cellCount).fill(2) };
    const colour = (t: Terrain) => [
      ...faceMeshTestColor(createOverlayColorFn(spec, { terrain: t, grid, fields }), ...here),
    ];
    expect(colour(at(0.1))).not.toEqual(plain);
    expect(colour(at(-0.1))).toEqual(plain);
  });

  it('colours fish in the sea, lakes and rivers, and only where there are any', () => {
    const colour = (t: Terrain, kg = 100) => {
      const fields = { [FISH_OVERLAY_ID]: new Float32Array(grid.cellCount).fill(kg) };
      return [
        ...faceMeshTestColor(
          createOverlayColorFn(FISH_OVERLAY, { terrain: t, grid, fields }),
          ...here,
        ),
      ];
    };
    expect(colour(at(-0.1))).not.toEqual(plain);
    expect(colour(at(0.1, 0.12))).not.toEqual(plain);
    expect(colour(at(0.1))).toEqual(plain);
    expect(colour(at(-0.1), 0)).toEqual(plain);
  });
});

describe('vegetation overlays (M3-04)', () => {
  const terrain = createTerrain('deity');
  const data = generatePlanet('deity', { gridN: 32 });
  const grid = PlanetGrid.fromBuffers(data.grid);
  const choices = Object.fromEntries(overlayChoices(data).map((o) => [o.id, o]));
  const fields = data.fields as unknown as Record<string, PlanetFieldArray>;
  const inputs = { terrain, grid, fields };

  /** Largest per-channel colour step and the summed change along arcs crossing face edges. */
  const arcJumps = (fn: ColorFn | null): { maxJump: number; totalChange: number } => {
    const step = 0.002 * (Math.PI / 2 / grid.n);
    const arcs: [number, number, number, number, number, number][] = [
      [1, 0.2, 0.1, 0.2, 1, 0.3],
      [0.1, 0.3, 1, 1, -0.2, 0.9],
      [1, 0.9, 1, -0.9, 1, 1],
      [0.6, 0.75, 0.1, 0.75, 0.6, 0.3],
    ];
    let maxJump = 0;
    let totalChange = 0;
    for (const [ax, ay, az, bx, by, bz] of arcs) {
      const la = Math.hypot(ax, ay, az);
      const lb = Math.hypot(bx, by, bz);
      const steps = Math.ceil(Math.acos((ax * bx + ay * by + az * bz) / (la * lb)) / step);
      let prev: Float32Array | null = null;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const col = faceMeshTestColor(
          fn,
          ax / la + t * (bx / lb - ax / la),
          ay / la + t * (by / lb - ay / la),
          az / la + t * (bz / lb - az / la),
        );
        if (prev) {
          for (let ch = 0; ch < 3; ch++) {
            const d = Math.abs((col[ch] as number) - (prev[ch] as number));
            maxJump = Math.max(maxJump, d);
            totalChange += d;
          }
        }
        prev = col;
      }
    }
    return { maxJump, totalChange };
  };

  it('vegetationType is a categorical overlay with fixed plant colours (kernel vote path)', () => {
    const spec = choices['field:vegetationType']?.spec() as OverlaySpec;
    expect(spec).toMatchObject({ scale: 'categorical', field: 'vegetationType' });
    expect(spec.categoryNames?.slice(0, PLANT_TYPE_NAMES.length)).toEqual([...PLANT_TYPE_NAMES]);
    expect(spec.categoryColors?.[0]).toBeNull();
    expect(new Set(spec.categoryColors?.slice(1)).size).toBe(PLANT_TYPE_NAMES.length - 1);
    // createOverlayColorFn routes it through the same smoothed categorical path as landform.
    const viaOverlay = createOverlayColorFn(spec, inputs);
    const direct = createCategoricalColorFn(spec, inputs);
    for (let c = 0; c < grid.cellCount; c += 37) {
      const p = [grid.centers[3 * c], grid.centers[3 * c + 1], grid.centers[3 * c + 2]] as [
        number,
        number,
        number,
      ];
      expect([...faceMeshTestColor(viaOverlay, ...p)]).toEqual([
        ...faceMeshTestColor(direct, ...p),
      ]);
    }
  });

  it('vegetationType shows each cell centre in its own category (no warp) and is continuous', () => {
    const spec = choices['field:vegetationType']?.spec() as OverlaySpec;
    const field = data.fields.vegetationType;
    const fn = createCategoricalColorFn(spec, inputs, { warp: false });
    const refs = new Map<number, Float32Array>();
    let checked = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      const k = field[c] as number;
      if (k === 0) continue; // none shows the terrain colour
      let ref = refs.get(k);
      if (!ref) {
        const uniform = new Uint8Array(grid.cellCount).fill(k);
        ref = faceMeshTestColor(
          createCategoricalColorFn(spec, { terrain, grid, fields: { vegetationType: uniform } }),
          1,
          0.2,
          0.3,
        );
        refs.set(k, ref);
      }
      const col = faceMeshTestColor(
        fn,
        grid.centers[3 * c] as number,
        grid.centers[3 * c + 1] as number,
        grid.centers[3 * c + 2] as number,
      );
      expect([...col]).toEqual([...ref]);
      checked++;
    }
    expect(checked).toBeGreaterThan(500);
    // Continuity of the vote itself: give "none" a colour too (the noise terrain's own biome
    // colours, shown for "none", have steps of their own).
    const opaque: OverlaySpec = {
      ...spec,
      categoryColors: [0x808080, ...(spec.categoryColors ?? []).slice(1)],
    };
    const { maxJump, totalChange } = arcJumps(createCategoricalColorFn(opaque, inputs));
    expect(maxJump).toBeLessThan(0.08);
    expect(totalChange).toBeGreaterThan(0.3);
  });

  it('vegetationCover and treeCover interpolate smoothly like other continuous fields', () => {
    for (const name of ['vegetationCover', 'treeCover']) {
      const spec = choices[`field:${name}`]?.spec() as OverlaySpec;
      expect(spec).toMatchObject({ scale: 'linear', ramp: 'viridis', field: name, landOnly: true });
      // Land only: the sea shows the terrain's own colour (the drawn coastline).
      const fn = createOverlayColorFn(spec, inputs);
      let sea = 0;
      for (let c = 0; c < grid.cellCount && sea < 20; c += 11) {
        const p = [grid.centers[3 * c], grid.centers[3 * c + 1], grid.centers[3 * c + 2]] as [
          number,
          number,
          number,
        ];
        if (terrain.elevationAt(...p) >= 0) continue;
        const ref = new Float32Array(3);
        terrain.colorAt(...p, ref, 0);
        expect([...faceMeshTestColor(fn, ...p)]).toEqual([...ref]);
        sea++;
      }
      expect(sea).toBe(20);
      // The field itself interpolates without jumps (the sea mask aside).
      const { maxJump, totalChange } = arcJumps(
        createOverlayColorFn({ ...spec, landOnly: false }, inputs),
      );
      // A few 256-entry LUT steps at most per 0.002-cell step (no jumps at cell or face edges).
      expect(maxJump).toBeLessThan(0.05);
      expect(totalChange).toBeGreaterThan(0.1);
    }
  });
});
