import { describe, expect, it } from 'vitest';
import { GROUND, supportProblems } from '../../../src/shared/models/model';
import { PERSON_LOOKS, SETTLEMENT_MODELS } from '../../../src/shared/models/settlement';
import { TRIAL_MODELS } from '../../../src/shared/models/trials';

const part = (name: string, ...heldBy: string[]) => ({ name, heldBy });

describe('supportProblems', () => {
  it('accepts parts that all rest on the ground in the end', () => {
    expect(
      supportProblems([part('roof', 'wall', 'post'), part('wall', 'post'), part('post', GROUND)]),
    ).toEqual([]);
  });

  it('refuses a part without support, or with one that does not exist', () => {
    expect(supportProblems([part('roof')]).join()).toContain('nothing holds "roof"');
    expect(supportProblems([part('roof', 'wall')]).join()).toContain('unknown "wall"');
  });

  it('refuses a cycle, also beside a support that stands', () => {
    const cycle = [part('post', GROUND), part('a', 'b', 'post'), part('b', 'a'), part('c', 'b')];
    const problems = supportProblems(cycle).join('\n');
    for (const name of ['a', 'b', 'c']) expect(problems).toContain(`supports of "${name}"`);
    expect(problems).not.toContain('"post"');
    expect(supportProblems([part('a', 'a')])).toHaveLength(1);
  });

  it('refuses two parts with one name', () => {
    expect(supportProblems([part('a', GROUND), part('a', GROUND)])).not.toEqual([]);
  });
});

describe('the parts of the models', () => {
  it('are all held up by the ground', () => {
    for (const [name, model] of Object.entries({ ...SETTLEMENT_MODELS, ...TRIAL_MODELS })) {
      expect(supportProblems(model.parts), name).toEqual([]);
    }
  });

  it.each(['home', 'storage'] as const)('make the %s of 8 to 20 pieces of one material', (name) => {
    const { parts, materials } = SETTLEMENT_MODELS[name];
    expect(parts.length).toBeGreaterThanOrEqual(8);
    expect(parts.length).toBeLessThanOrEqual(20);
    const known = materials.map((material) => material.name.split('_')[0]);
    for (const piece of parts) expect(known, piece.name).toContain(piece.material);
    // Not one block on the ground: something comes down when a post goes.
    expect(parts.filter(({ heldBy }) => !heldBy.includes(GROUND)).length).toBeGreaterThan(8);
  });

  it('give people the same numbers and pivots near and far', () => {
    for (const look of PERSON_LOOKS) {
      const near = SETTLEMENT_MODELS[look].parts;
      const names = ['body', 'head', 'arm_left', 'arm_right', 'leg_left', 'leg_right', 'carried'];
      expect(near.map(({ name }) => name)).toEqual(names.slice(0, near.length));
      expect(near.length).toBeGreaterThanOrEqual(6);
      const pivots = (parts: typeof near) => parts.map(({ pivot, heldBy }) => ({ pivot, heldBy }));
      expect(pivots(SETTLEMENT_MODELS[`${look}_far`].parts)).toEqual(pivots(near));
    }
  });
});
