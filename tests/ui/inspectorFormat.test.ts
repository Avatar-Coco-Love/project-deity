import { describe, expect, it } from 'vitest';
import {
  unexploredRows,
  LEGEND_STOPS,
  NO_DATA_TEXT,
  compassToward,
  formatCurrent,
  displayUnits,
  formatElevation,
  formatFieldValue,
  formatLatLon,
  formatNumber,
  inspectionRows,
  legendModel,
  overlayValueAt,
} from '../../src/ui/inspectorFormat';
import type { FieldReading, PointInspection } from '../../src/world/inspect';
import { TERRAIN_ELEVATION_OVERLAY, overlayT, type OverlaySpec } from '../../src/world/overlay';
import { PLANET_FIELD_INFO, type PlanetFieldInfo } from '../../src/world/planet';

const info = (array: PlanetFieldInfo['array'], units = 'mm'): PlanetFieldInfo => ({
  stage: 'climate',
  array,
  units,
  description: 'annual rain',
});
const reading = (value: number | null, array: PlanetFieldInfo['array'] = 'f32'): FieldReading => ({
  name: 'rain',
  info: info(array),
  value,
  interpolated: array === 'f32',
});

describe('number formatting', () => {
  it('is compact and locale-free', () => {
    expect(formatNumber(0)).toBe('0');
    expect(formatNumber(42)).toBe('42');
    expect(formatNumber(1234.56)).toBe('1235');
    expect(formatNumber(12.345)).toBe('12.3');
    expect(formatNumber(1.2345)).toBe('1.23');
    expect(formatNumber(-0.04351)).toBe('-0.0435');
    expect(formatNumber(2.5e7)).toBe('2.50e+7');
    expect(formatNumber(3e-5)).toBe('3.00e-5');
    expect(formatNumber(NaN)).toBe(NO_DATA_TEXT);
  });
  it('formats lat/lon with hemispheres', () => {
    expect(formatLatLon(12.345, -56.789)).toBe('12.35° N, 56.79° W');
    expect(formatLatLon(-0.5, 180)).toBe('0.50° S, 180.00° E');
  });
  it('formats elevation in metres', () => {
    expect(formatElevation(123.4)).toBe('123 m');
    expect(formatElevation(-45.6)).toBe('-46 m (below sea level)');
  });
  it('formats integer fields as integers and missing data as no data', () => {
    expect(formatFieldValue(reading(17, 'i32'))).toBe('17');
    expect(formatFieldValue(reading(3, 'u8'))).toBe('3');
    expect(formatFieldValue(reading(0.1234))).toBe('0.123');
    expect(formatFieldValue(reading(null))).toBe(NO_DATA_TEXT);
    expect(formatFieldValue(reading(null, 'i32'))).toBe(NO_DATA_TEXT);
    expect(NO_DATA_TEXT).toBe('\u2014');
  });
  it('names planet biome ids and shows Celsius with a degree sign', () => {
    expect(formatFieldValue({ ...reading(12, 'u8'), name: 'biome' })).toBe('Mountain (12)');
    expect(displayUnits('C')).toBe('°C');
    expect(displayUnits('degC')).toBe('°C');
    expect(displayUnits('mm/year')).toBe('mm/year');
  });
});

describe('inspectionRows', () => {
  const base: PointInspection = {
    x: 0,
    y: 1,
    z: 0,
    latDeg: 90,
    lonDeg: 0,
    elevation: 0.5,
    elevationM: 127.4,
    biome: 'Snow',
    biomeSource: 'terrain',
    cell: null,
    fields: null,
  };
  it('shows terrain-only info before the planet data arrives', () => {
    const rows = inspectionRows(base);
    expect(rows.map((r) => r.label)).toEqual(['Location', 'Elevation', 'Biome', 'Planet data']);
    expect(rows[1]?.value).toBe('127 m');
    expect(rows[3]?.value).toBe('generating...');
  });
  it('adds the cell and one row per field reading with units', () => {
    const rows = inspectionRows({
      ...base,
      cell: 77,
      fields: [reading(812.5), { ...reading(5, 'i32'), name: 'flowTo' }, reading(null)],
    });
    expect(rows.map((r) => r.label)).toEqual([
      'Location',
      'Elevation',
      'Biome',
      'Cell',
      'rain',
      'flowTo',
      'rain',
    ]);
    expect(rows[4]).toMatchObject({ value: '813', units: 'mm' });
    expect(rows[5]?.value).toBe('5');
    expect(rows[6]?.value).toBe(NO_DATA_TEXT);
    expect(rows[4]?.title).toContain('interpolated');
    expect(rows[5]?.title).toContain('cell value');
  });
});

describe('unexploredRows (M4-01)', () => {
  it('says where the point is and that it is unexplored, nothing else', () => {
    expect(unexploredRows(12.345, -56.78).map((r) => [r.label, r.value])).toEqual([
      ['Location', '12.35° N, 56.78° W'],
      ['Unexplored', 'Hidden by the fog'],
    ]);
  });
});

describe('inspectionRows water (M2-09)', () => {
  it('shows lake or river water with its surface and depth', () => {
    const rows = inspectionRows({
      x: 0,
      y: 1,
      z: 0,
      latDeg: 10,
      lonDeg: 0,
      elevation: 0.4,
      elevationM: 98.2,
      biome: 'Forest',
      biomeSource: 'planet',
      cell: 3,
      fields: [],
      water: { kind: 'lake', levelM: 104.9, depthM: 6.73 },
    });
    expect(rows[3]).toMatchObject({ label: 'Water', value: 'Lake, surface 105 m, 6.7 m deep' });
  });
});

describe('ocean current row (M3-03)', () => {
  const f = (name: string, value: number): FieldReading => ({
    name,
    info: PLANET_FIELD_INFO.currentEast,
    value,
    interpolated: true,
  });
  it('formats speed, direction of flow and the SST anomaly', () => {
    expect(compassToward(0, 1)).toBe('N');
    expect(compassToward(1, 0)).toBe('E');
    expect(compassToward(-1, -0.4)).toBe('WSW');
    expect(formatCurrent(-0.39, -0.16, 3.14)).toBe('0.42 m/s toward WSW, SST +3.1 °C');
    expect(formatCurrent(0.001, 0, -2.06)).toBe('still water, SST -2.1 °C');
    expect(formatCurrent(0, 0.2, null)).toBe('0.20 m/s toward N');
  });
  it('adds a Current row at sea points only', () => {
    const sea: PointInspection = {
      x: 0,
      y: 0,
      z: 1,
      latDeg: 0,
      lonDeg: 0,
      elevation: -0.3,
      elevationM: -76,
      biome: 'Ocean',
      biomeSource: 'planet',
      cell: 5,
      fields: [f('currentEast', 0.3), f('currentNorth', 0), f('sstAnomaly', -1.5)],
    };
    const row = inspectionRows(sea).find((r) => r.label === 'Current');
    expect(row?.value).toBe('0.30 m/s toward E, SST -1.5 °C');
    expect(
      inspectionRows({ ...sea, elevation: 0.2 }).find((r) => r.label === 'Current'),
    ).toBeUndefined();
  });
});

describe('legendModel', () => {
  it('shows terrain height in metres with the sea-level centre', () => {
    const m = legendModel(TERRAIN_ELEVATION_OVERLAY);
    expect(m.title).toBe('Terrain height');
    expect(m.minText).toBe('-255 m');
    expect(m.maxText).toBe('255 m');
    expect(m.midText).toBe('0 m');
    expect(m.gradient.startsWith('linear-gradient(to right, ')).toBe(true);
    expect(m.gradient.split('%').length - 1).toBe(LEGEND_STOPS);
  });
  it('shows °C for temperature fields with the 0 centre', () => {
    const m = legendModel({
      ...TERRAIN_ELEVATION_OVERLAY,
      label: 'temperatureMean',
      ramp: 'coolwarm',
      min: -34.9,
      max: 34.9,
      units: 'C',
      displayScale: 1,
    });
    expect([m.minText, m.midText, m.maxText]).toEqual(['-34.9 °C', '0 °C', '34.9 °C']);
  });
  it('labels log ranges and their geometric midpoint', () => {
    const spec: OverlaySpec = {
      ...TERRAIN_ELEVATION_OVERLAY,
      label: 'discharge',
      ramp: 'viridis',
      scale: 'log',
      min: 1,
      max: 10000,
      units: 'm^3/s',
      displayScale: 1,
    };
    const m = legendModel(spec);
    expect(m.title).toBe('discharge (log scale)');
    expect([m.minText, m.midText, m.maxText]).toEqual(['1 m^3/s', '100 m^3/s', '10000 m^3/s']);
    expect(overlayT(spec, overlayValueAt(spec, 0.25))).toBeCloseTo(0.25, 12);
  });
  it('moves long units into a note and omits the mid label for linear sequential ramps', () => {
    const m = legendModel({
      ...TERRAIN_ELEVATION_OVERLAY,
      label: 'elevation',
      ramp: 'viridis',
      min: -0.5,
      max: 1,
      units: 'normalized elevation, sea level 0',
      displayScale: 1,
    });
    expect(m.minText).toBe('-0.500');
    expect(m.maxText).toBe('1');
    expect(m.midText).toBeUndefined();
    expect(m.unitsNote).toBe('normalized elevation, sea level 0');
  });
});

describe('categorical fields (M3-01)', () => {
  const cat: PlanetFieldInfo = {
    ...info('u8', 'id'),
    categorical: true,
    categories: ['none', 'convergent'],
  };

  it('names the coast classes from the registry (M3-02)', () => {
    const info = PLANET_FIELD_INFO.coast;
    expect(info.categorical).toBe(true);
    const r: FieldReading = { name: 'coast', info, value: 5, interpolated: false };
    expect(formatFieldValue(r)).toBe('coral shallows (5)');
    expect(formatFieldValue({ ...r, value: 2 })).toBe('cliff (2)');
  });

  it('shows category names with the id', () => {
    const r: FieldReading = { name: 'boundary', info: cat, value: 1, interpolated: false };
    expect(formatFieldValue(r)).toBe('convergent (1)');
    expect(formatFieldValue({ ...r, value: 7 })).toBe('7');
  });

  it('legends a categorical overlay as hard colour segments with the names', () => {
    const spec: OverlaySpec = {
      id: 'field:boundary',
      label: 'boundary',
      source: 'field',
      field: 'boundary',
      ramp: 'viridis',
      scale: 'categorical',
      min: 0,
      max: 2,
      units: 'id',
      categoryColors: [null, 0xff0000, 0x0000ff],
      categoryNames: ['none', 'convergent', 'divergent'],
    };
    const m = legendModel(spec);
    expect(m.title).toBe('boundary');
    expect(m.minText).toBe('convergent');
    expect(m.maxText).toBe('divergent');
    expect(m.unitsNote).toBe('convergent · divergent');
    expect(m.gradient).toBe(
      'linear-gradient(to right, #ff0000 0.0%, #ff0000 50.0%, #0000ff 50.0%, #0000ff 100.0%)',
    );
  });
});
