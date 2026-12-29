import { HerdState, SPECIES, speciesId, type WildlifeView } from '../../../src/sim/wildlife';
import type { HerdSnapshot } from '../../../src/sim/wildlife/view';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import { createPlanetGrid } from '../../../src/world/planetGrid';

const grid = createPlanetGrid(2);

export interface TestHerd {
  readonly id: number;
  readonly species: string;
  readonly size: number;
  /** Metres east and north of +Z. */
  readonly east?: number;
  readonly north?: number;
  readonly state?: HerdState;
}

export function unitAt(east: number, north: number): [number, number, number] {
  const x = east / PLANET_RADIUS_M;
  const y = north / PLANET_RADIUS_M;
  const l = Math.hypot(x, y, 1);
  return [x / l, y / l, 1 / l];
}

function herds(list: readonly TestHerd[]): HerdSnapshot {
  return {
    count: list.length,
    ids: Int32Array.from(list, (h) => h.id),
    species: Uint8Array.from(list, (h) => speciesId(h.species)),
    sizes: Float32Array.from(list, (h) => h.size),
    positions: Float32Array.from(list.flatMap((h) => unitAt(h.east ?? 0, h.north ?? 0))),
    headings: Float32Array.from(list.flatMap(() => [1, 0, 0])),
    states: Uint8Array.from(list, (h) => h.state ?? HerdState.Moving),
  };
}

/** A view of `now` at `tick`, `before` 100 ticks earlier (default: the same). */
export function viewOf(
  now: readonly TestHerd[],
  before: readonly TestHerd[] = now,
  tick = 100,
  interval = 100,
): WildlifeView {
  const populations = new Float32Array(SPECIES.length * grid.cellCount);
  const at = (list: readonly TestHerd[], t: number) => ({
    step: t / 100,
    tick: t,
    populations,
    herds: herds(list),
  });
  return { grid, previous: at(before, tick - interval), current: at(now, tick) };
}
