import { describe, expect, it } from 'vitest';
import { createFogGrid } from '../../src/sim/fog';
import { SPECIES, speciesId, type WildlifeView } from '../../src/sim/wildlife';
import { animalRows, herdRow, wildlifeRows } from '../../src/ui/wildlifeFormat';
import { createPlanetGrid } from '../../src/world/planetGrid';

const grid = createPlanetGrid(4);

/** One region (the one at +Z) with the given densities, and one group there. */
function viewOf(densities: Record<string, number>, species: string, size: number): WildlifeView {
  const populations = new Float32Array(SPECIES.length * grid.cellCount);
  const r = grid.cellOf(0, 0, 1);
  const km2 = (grid.areas[r] as number) * 6.371 ** 2;
  for (const [key, d] of Object.entries(densities)) {
    populations[speciesId(key) * grid.cellCount + r] = d * km2;
  }
  const herds = {
    count: 1,
    ids: Int32Array.of(1),
    species: Uint8Array.of(speciesId(species)),
    sizes: Float32Array.of(size),
    positions: Float32Array.of(0, 0, 1),
    headings: Float32Array.of(1, 0, 0),
    states: new Uint8Array(1),
  };
  const current = { step: 1, tick: 100, populations, herds };
  return { grid, previous: current, current };
}

describe('wildlifeRows', () => {
  it('lists the most common species and the nearest group', () => {
    const view = viewOf({ deer: 12, bison: 30.26, wolf: 0.4, gull: 0.2 }, 'bison', 23.4);
    const rows = wildlifeRows(view, 0, 0, 1, 100);
    expect(rows.map((r) => r.value)).toEqual([
      'bison 30, deer 12 +2 more',
      'Herd of 23 bison, 0 m away',
    ]);
    expect(rows[0]?.title).toContain('wolves 0.4, gulls 0.2');
  });

  it('says none where nothing lives and leaves out far groups', () => {
    const view = viewOf({}, 'wolf', 0.6);
    expect(wildlifeRows(view, 0, 0, -1, 100)).toEqual([
      expect.objectContaining({ label: 'Animals per km²', value: 'none' }),
    ]);
    expect(wildlifeRows(view, 0, 0.1, 0.995, 100)[1]?.value).toBe('Pack of 1 wolf, 640 m away');
  });

  it('does not mention a group under the fog of war', () => {
    const view = viewOf({}, 'wolf', 0.6);
    const fog = createFogGrid(32);
    // The tapped point is revealed, the group 640 m away is not.
    fog.reveal({ x: 0, y: 0.1, z: 0.995 }, 0.05);
    const rows = (): string[] =>
      wildlifeRows(view, 0, 0.1, 0.995, 100, null, fog.view).map((r) => r.label);
    expect(rows()).toEqual(['Animals per km²']);
    fog.reveal({ x: 0, y: 0, z: 1 }, 0.1);
    expect(rows()).toEqual(['Animals per km²', 'Nearest group']);
  });

  it('drops a tapped group once it is displayed under the fog of war', () => {
    const view = viewOf({ bison: 30 }, 'bison', 23.4);
    // It walked from (0, 0.1, 0.995) to (0, 0, 1) between tick 100 and tick 200; the display runs
    // one snapshot behind, so it gets there at tick 300. Only its start is revealed.
    const herds = { ...view.current.herds, positions: Float32Array.of(0, 0.1, 0.995) };
    const walked: WildlifeView = {
      ...view,
      previous: { ...view.current, herds },
      current: { ...view.current, tick: 200 },
    };
    const fog = createFogGrid(32);
    fog.reveal({ x: 0, y: 0.1, z: 0.995 }, 0.05);
    const labels = (tick: number): string[] =>
      wildlifeRows(walked, 0, 0.1, 0.995, tick, 1, fog.view).map((r) => r.label);
    expect(herdRow(walked, 1, 200, fog.view)).toMatchObject({ value: '23 bison' });
    expect(labels(200)).toEqual(['Animals per km²']);
    expect(herdRow(walked, 1, 300, fog.view)).toBeNull();
    expect(herdRow(walked, 1, 300)).not.toBeNull();
    // Another group nearby is named instead, as if the ground had been tapped.
    const two: WildlifeView = {
      ...walked,
      current: {
        ...walked.current,
        herds: {
          count: 2,
          ids: Int32Array.of(1, 2),
          species: Uint8Array.of(speciesId('bison'), speciesId('deer')),
          sizes: Float32Array.of(23.4, 5),
          positions: Float32Array.of(0, 0, 1, 0, 0.1, 0.995),
          headings: Float32Array.of(1, 0, 0, 1, 0, 0),
          states: new Uint8Array(2),
        },
      },
    };
    const at = (tick: number): (string | undefined)[] =>
      wildlifeRows(two, 0, 0.1, 0.995, tick, 1, fog.view).map((r) => r.value);
    expect(at(200)).toHaveLength(1);
    expect(at(300)[1]).toBe('Herd of 5 deer, 0 m away');
  });

  it('describes a tapped group by species and size, instead of the nearest one', () => {
    const view = viewOf({ bison: 30 }, 'bison', 23.4);
    expect(herdRow(view, 1, 100)).toMatchObject({ label: 'Herd', value: '23 bison' });
    expect(wildlifeRows(view, 0, 0, 1, 100, 1).map((r) => r.label)).toEqual(['Animals per km²']);
    // A group that is gone: as if the ground had been tapped.
    expect(herdRow(view, 77, 100)).toBeNull();
    expect(herdRow(view, null, 100)).toBeNull();
    expect(wildlifeRows(view, 0, 0, 1, 100, 77)).toEqual(wildlifeRows(view, 0, 0, 1, 100));
  });
});

describe('animalRows (M4-08)', () => {
  const view = viewOf(
    { deer: 12, bison: 30, wolf: 0.4, gull: 0.2, herring: 900, trout: 500 },
    'bison',
    23.4,
  );
  const animals = (kind: Parameters<typeof animalRows>[0]): string | undefined =>
    animalRows(kind, view, 0, 0, 1, 100)[0]?.value;

  it('names who can be met there, most common first', () => {
    expect(animals('land')).toBe('Bison, deer and wolves');
    expect(animals('sea')).toBe('Herring and gulls');
    expect(animals('lake')).toBe('Trout and gulls');
    expect(animals('river')).toBe('Trout, bison and deer');
    expect(animalRows('land', viewOf({}, 'wolf', 1), 0, 0, -1, 100)).toEqual([
      { label: 'Animals', value: 'None' },
    ]);
  });

  it('names the nearest group, but not a tapped one again nor one under the fog', () => {
    const labels = (tapped: number | null, fog = createFogGrid(32).view): string[] =>
      animalRows('land', view, 0, 0, 1, 100, tapped, fog).map((r) => r.label);
    expect(labels(null)).toEqual(['Animals']);
    const open = createFogGrid(32);
    open.reveal({ x: 0, y: 0, z: 1 }, 0.1);
    expect(labels(null, open.view)).toEqual(['Animals', 'Nearest group']);
    expect(labels(1, open.view)).toEqual(['Animals']);
  });
});
