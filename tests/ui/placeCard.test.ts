import { describe, expect, it } from 'vitest';
import type { WeatherSample } from '../../src/sim/weather/view';
import {
  type PlaceFacts,
  depositText,
  depthText,
  fishText,
  heightText,
  placeCard,
  placeWhere,
  unexploredCard,
} from '../../src/ui/placeCard';
import type { PointInspection } from '../../src/world/inspect';
import { DepositType } from '../../src/world/planet';

const point = (over: Partial<PointInspection> = {}): PointInspection => ({
  x: 0,
  y: 0,
  z: 1,
  latDeg: 12.4,
  lonDeg: -56.8,
  elevation: 0.5,
  elevationM: 127.4,
  biome: 'Forest',
  biomeSource: 'planet',
  cell: 5,
  fields: [],
  ...over,
});
const weather: WeatherSample = {
  temperature: 14.26,
  cloud: 0.9,
  precipitation: 4,
  humidity: 0.6,
  windEast: 3,
  windNorth: 3,
  pressure: 1009,
  storm: 0,
  snow: false,
};
const facts = (over: Partial<PlaceFacts> = {}): PlaceFacts => ({
  point: point(),
  weather,
  deposit: null,
  fish: null,
  settlement: [],
  flooding: false,
  herd: null,
  animals: [{ label: 'Animals', value: 'Deer' }],
  developer: true,
  ...over,
});
const read = (f: PlaceFacts): [string, ...string[]] => {
  const { title, rows } = placeCard(f);
  return [title, ...rows.map((r) => `${r.label}: ${r.value}`)];
};

describe('placeCard', () => {
  it('describes a place on land', () => {
    expect(read(facts())).toEqual([
      'Forest',
      'Place: 12° N, 57° W',
      'Height: 127 m above the sea',
      'Water: None, dry land',
      'Weather: Rain, 14 °C',
      'Wind: Light, from the southwest',
      'Animals: Deer',
    ]);
  });

  it('describes the sea by its depth', () => {
    const sea = point({ elevation: -0.2, elevationM: -44.8, biome: 'Ocean' });
    expect(read(facts({ point: sea })).slice(0, 3)).toEqual([
      'Ocean',
      'Place: 12° N, 57° W',
      'Water: Salt water, 45 m deep',
    ]);
  });

  it('describes lakes and rivers, and a flood', () => {
    const lake = point({ water: { kind: 'lake', levelM: 85.2, depthM: 12.4 } });
    expect(read(facts({ point: lake, flooding: true })).slice(0, 5)).toEqual([
      'Lake',
      'Place: 12° N, 57° W',
      'Height: 85 m above the sea',
      'Land around: Forest',
      'Water: Fresh water, 12 m deep',
    ]);
    const river = point({ water: { kind: 'river', levelM: 85.2, depthM: 0.4 } });
    expect(read(facts({ point: river, flooding: true }))).toContain(
      'Water: Fresh water, less than 1 m deep, in flood',
    );
  });

  it('tells who lives there first (M5-03)', () => {
    const settlement = [{ label: 'Settlement', value: '36 people' }];
    expect(read(facts({ settlement })).slice(0, 2)).toEqual(['Forest', 'Settlement: 36 people']);
  });

  it('tells what the ground holds, on dry land and in rivers (M5-01)', () => {
    const deposit = { type: DepositType.Tin, richness: 0.5, tonnes: 40 };
    expect(read(facts({ deposit }))[4]).toBe('In the ground: Some tin ore');
    const river = point({ water: { kind: 'river', levelM: 85.2, depthM: 0.4 } });
    expect(read(facts({ deposit, point: river }))).toContain('In the ground: Some tin ore');
    const sea = point({ elevation: -0.01, elevationM: -2 });
    expect(read(facts({ deposit, point: sea })).join()).not.toContain('tin');
    expect(depositText({ ...deposit, richness: 0.1 })).toBe('A little tin ore');
    expect(depositText({ ...deposit, type: DepositType.Stone, richness: 1 })).toBe(
      'Plenty of stone',
    );
  });

  it('tells how good the fishing is, on water (M5-01)', () => {
    const fish = { water: 'lake', kgPerKm2: 500, stockKg: 100, areaKm2: 0.2 } as const;
    const lake = point({ water: { kind: 'lake', levelM: 85.2, depthM: 12.4 } });
    expect(read(facts({ fish, point: lake }))).toContain('Fish: Rich fishing');
    expect(read(facts({ fish })).join()).not.toContain('Fish');
    expect([0, 10, 30].map((stockKg) => fishText({ ...fish, stockKg }))).toEqual([
      'Hardly any fish',
      'Poor fishing',
      'Good fishing',
    ]);
  });

  it('believes the shore the player sees, not the coarse planet cell', () => {
    expect(read(facts({ point: point({ biome: 'Ocean', elevationM: 3 }) }))[0]).toBe('Coast');
    expect(read(facts({ point: point({ elevation: -0.01, elevationM: -2 }) }))[0]).toBe(
      'Coastal waters',
    );
  });

  it('puts a tapped group on top and leaves out what is not known yet', () => {
    const herd = { label: 'Herd', value: '23 bison' };
    const rows = read(facts({ herd, weather: null, animals: [] }));
    expect(rows[1]).toBe('Herd: 23 bison');
    expect(rows.some((r) => /Weather|Wind|Animals/.test(r))).toBe(false);
  });

  it('never shows raw planet fields', () => {
    const raw = {
      name: 'plateId',
      info: { stage: 'x', units: '', array: 'i32', description: '' },
      value: 7,
      interpolated: false,
    } as const;
    const card = placeCard(facts({ point: point({ fields: [raw as never] }) }));
    expect(JSON.stringify(card)).not.toContain('plateId');
  });
});

describe('developer mode (M5-56)', () => {
  it('adds the coordinates and nothing else', () => {
    const without = read(facts({ developer: false }));
    expect(without.join()).not.toContain('° N');
    expect(read(facts()).filter((r) => !without.includes(r))).toEqual(['Place: 12° N, 57° W']);
  });
});

describe('unexploredCard (M4-01)', () => {
  it('says that it is hidden, in developer mode also where it is, nothing else', () => {
    expect(unexploredCard(null)).toEqual({
      title: 'Unexplored',
      rows: [{ label: 'Land', value: 'Hidden by the fog' }],
    });
    expect(unexploredCard({ latDeg: 12.345, lonDeg: -56.78 })).toEqual({
      title: 'Unexplored',
      rows: [
        { label: 'Place', value: '12° N, 57° W' },
        { label: 'Land', value: 'Hidden by the fog' },
      ],
    });
  });
});

describe('texts', () => {
  it('places, heights and depths', () => {
    expect(placeWhere(-0.2, 179.9)).toBe('0°, 180°');
    expect(placeWhere(-33.6, 4.2)).toBe('34° S, 4° E');
    expect(heightText(0.3)).toBe('At sea level');
    expect(heightText(-4)).toBe('4 m below the sea');
    expect(depthText(0.99)).toBe('less than 1 m deep');
    expect(depthText(1)).toBe('1 m deep');
  });
});
