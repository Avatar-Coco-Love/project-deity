import { describe, expect, it } from 'vitest';
import type { SimView } from '../../src/sim';
import { wayToBeliever, wayToPerson } from '../../src/ui/believerFlow';

const [EFFIGY, HOME, FIELD] = [
  { x: 1, y: 0, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 0, y: 0, z: 1 },
];
const oda = { id: 7, name: 'Oda', sex: 0 };
type Of = Parameters<typeof wayToBeliever>[0];
const world = (more: object = {}): Of =>
  ({
    believer: oda.id,
    people: { persons: [oda], dead: [] },
    settlements: [{ home: HOME, members: [oda.id] }],
    effigies: [{ position: EFFIGY }],
    whereabouts: [],
    tick: 100,
    ...more,
  }) as unknown as SimView;

describe('back to the believer (M5-45)', () => {
  it('leads to where they are, near enough to see them', () => {
    const way = wayToBeliever(world(), () => FIELD);
    expect(way).toMatchObject({ at: FIELD, notice: null });
    expect(way?.rangeM).toBeGreaterThan(10);
    expect(way?.rangeM).toBeLessThan(50);
  });

  it('says so when they are in the hut', () => {
    const walk = { startTick: 0, path: [HOME], speed: 1 };
    const inHut = world({ whereabouts: [{ id: oda.id, indoors: true, walk }] });
    const way = wayToBeliever(inHut, () => HOME);
    expect(way?.at).toBe(HOME);
    expect(way?.notice?.text).toContain('Oda is in this hut');
    const outside = world({ whereabouts: [{ id: oda.id, indoors: false, walk }] });
    expect(wayToBeliever(outside, () => HOME)?.notice).toBeNull();
  });

  it('leads to their village while nobody sees them, and says so', () => {
    const way = wayToBeliever(world(), () => null);
    expect(way?.at).toBe(HOME);
    expect(way?.notice?.text).toContain('out of your sight');
    // Without a home there is still the effigy.
    const homeless = world({ settlements: [{ home: null, members: [oda.id] }] });
    expect(wayToBeliever(homeless, () => null)?.at).toBe(EFFIGY);
  });

  it('leads to the effigy they made once they are dead', () => {
    const settlements = [{ home: HOME, members: [] }];
    const people = { persons: [], dead: [oda] };
    const way = wayToBeliever(world({ people, settlements }), () => FIELD);
    expect(way?.at).toBe(EFFIGY);
    expect(way?.notice?.text).toContain('Oda');
    const lost = wayToBeliever(world({ people, settlements, effigies: [] }), () => null);
    expect(lost?.at).toBe(HOME);
  });

  it('is not there in a world without one', () => {
    expect(wayToBeliever(world({ believer: null }), () => FIELD)).toBeNull();
  });
});

describe('the way to a person (M5-09)', () => {
  const id = (n: number) => n as never;

  it('leads to them, or while nobody sees them to their village, with a word on it', () => {
    expect(wayToPerson(id(7), world(), () => FIELD)).toMatchObject({ at: FIELD, notice: null });
    const away = wayToPerson(id(7), world(), () => null);
    expect(away?.at).toBe(HOME);
    expect(away?.notice?.text).toContain('out of your sight');
  });

  it('is there for the living alone', () => {
    const people = { persons: [], dead: [oda] };
    expect(wayToPerson(id(7), world({ people }), () => FIELD)).toBeNull();
    const homeless = world({ settlements: [] });
    expect(wayToPerson(id(7), homeless, () => null)).toBeNull();
  });
});
