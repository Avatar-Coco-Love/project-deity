import { describe, expect, it } from 'vitest';
import { createFogGrid } from '../../src/sim/fog';
import { SPECIES, speciesId, type WildlifeView } from '../../src/sim/wildlife';
import { herdRow, wildlifeRows } from '../../src/ui/wildlifeFormat';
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

  it('describes a tapped group by species and size, instead of the nearest one', () => {
    const view = viewOf({ bison: 30 }, 'bison', 23.4);
    expect(herdRow(view, 1)).toMatchObject({ label: 'Herd', value: '23 bison' });
    expect(wildlifeRows(view, 0, 0, 1, 100, 1).map((r) => r.label)).toEqual(['Animals per km²']);
    // A group that is gone: as if the ground had been tapped.
    expect(herdRow(view, 77)).toBeNull();
    expect(herdRow(view, null)).toBeNull();
    expect(wildlifeRows(view, 0, 0, 1, 100, 77)).toEqual(wildlifeRows(view, 0, 0, 1, 100));
  });
});
