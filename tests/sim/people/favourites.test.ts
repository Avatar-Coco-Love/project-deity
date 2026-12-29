import { describe, expect, it } from 'vitest';
import type { EntityId } from '../../../src/shared/types';
import {
  MAX_FAVOURITES,
  NO_FAVOURITES,
  createSim,
  generateGroup,
  readFavourites,
  withFavourite,
} from '../../../src/sim';

const { people, events } = generateGroup({ seed: 3, tick: 0 });
const ids = [...people.persons, ...people.dead].map((p) => p.id);
const [one, two] = ids as [EntityId, EntityId];
const nobody = 999_999 as EntityId;

describe('favourites (M5-09)', () => {
  it('are kept in the order they were marked, the dead among them', () => {
    const dead = people.dead[0]?.id as EntityId;
    let list: readonly EntityId[] = NO_FAVOURITES;
    for (const person of [two, dead, one]) {
      list = withFavourite(list, { person, on: true }, people) as readonly EntityId[];
    }
    expect(list).toEqual([two, dead, one]);
    expect(withFavourite(list, { person: dead, on: false }, people)).toEqual([two, one]);
    // Nothing changes: the same list.
    expect(withFavourite(list, { person: one, on: true }, people)).toBe(list);
    expect(withFavourite(list, { person: nobody, on: false }, people)).toBe(list);
  });

  it('are people who are known, and not more than there is room for', () => {
    expect(withFavourite([], { person: nobody, on: true }, people)).toBe('invalid');
    const full = ids.slice(0, MAX_FAVOURITES);
    const next = ids[MAX_FAVOURITES] as EntityId;
    expect(withFavourite(full, { person: next, on: true }, people)).toBe('full');
    expect(withFavourite(full, { person: one, on: false }, people)).toHaveLength(
      MAX_FAVOURITES - 1,
    );
    expect(readFavourites(ids, people)).toEqual(full);
  });

  it('are marked by command, also while the world stands still, and refused with a reason', () => {
    const sim = createSim({ people, chronicle: { nextId: 9999 as never, events }, timeSpeed: 0 });
    const refused: string[] = [];
    sim.on('CommandRejected', (e) => refused.push(`${e.command.type}:${e.reason}`));
    const mark = (person: EntityId, on: boolean) => {
      sim.enqueue({ type: 'SetFavourite', person, on });
      sim.tick();
      return sim.getView();
    };
    expect(sim.getView().favourites).toEqual([]);
    const { tick } = sim.getView();
    const marked = mark(one, true);
    expect(marked.favourites).toEqual([one]);
    expect(marked.tick).toBe(tick);
    // Again: nothing is another.
    expect(mark(one, true).favourites).toBe(marked.favourites);
    expect(sim.check({ type: 'SetFavourite', person: nobody, on: true })).toBe('invalid');
    expect(mark(nobody, true).favourites).toEqual([one]);
    for (const id of ids.slice(0, MAX_FAVOURITES + 1)) mark(id, true);
    expect(sim.getView().favourites).toHaveLength(MAX_FAVOURITES);
    expect(refused).toEqual(['SetFavourite:invalid', 'SetFavourite:full']);
    expect(mark(one, false).favourites).not.toContain(one);
  });
});
