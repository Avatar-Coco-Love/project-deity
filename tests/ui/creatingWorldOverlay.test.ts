import { describe, expect, it } from 'vitest';
import { STAGE_LABELS, stageLabel } from '../../src/ui/creatingWorldOverlay';
import { PLANET_STAGES } from '../../src/world/planet';

describe('creating world overlay labels', () => {
  it('has a player-facing label for every generation stage', () => {
    for (const s of PLANET_STAGES) expect(STAGE_LABELS[s.name]).toBeTypeOf('string');
  });
  it('falls back to the stage name', () => {
    expect(stageLabel('mystery')).toBe('mystery');
  });
});
