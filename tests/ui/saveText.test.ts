import { describe, expect, it } from 'vitest';
import { parseWorldSeed } from '../../src/shared/seed';
import { usesSaveSlot } from '../../src/storage/saveSlot';
import { randomWorldSeed, unsavedWorldSearch } from '../../src/ui/newWorld';
import { newWorldText, remadeNotice, saveNotice } from '../../src/ui/saveText';

describe('texts about the saved world', () => {
  it('say nothing while progress is saved, and otherwise that it is not', () => {
    expect(saveNotice('loading')).toBeNull();
    expect(saveNotice('saving')).toBeNull();
    for (const s of ['failing', 'taken', 'unreadable', 'newer', 'unavailable'] as const) {
      expect(saveNotice(s)?.text, s).toMatch(/not (being )?saved|no longer saved/);
    }
  });

  it('count the effigies an update cost', () => {
    expect(remadeNotice(0).text).toContain('still stand');
    expect(remadeNotice(1).text).toContain('1 effigy;');
    expect(remadeNotice(2).text).toContain('2 effigies;');
    expect(remadeNotice(0).text).not.toContain('settlement');
    expect(remadeNotice(0, 'moved').text).toContain('settlement had to move');
    expect(remadeNotice(1, 'homeless').text).toMatch(/1 effigy;.*lost their settlement/);
  });

  it('say what a new world replaces', () => {
    expect(newWorldText('saving')).toContain('replaces your current world');
    expect(newWorldText('newer')).toContain('saved world');
    expect(newWorldText(null)).not.toContain('replaces');
  });
});

describe('a new world', () => {
  it('has a random seed that survives an address', () => {
    const seeds = Array.from({ length: 50 }, randomWorldSeed);
    expect(new Set(seeds).size).toBeGreaterThan(45);
    for (const s of seeds) expect(parseWorldSeed(`?seed=${s}`)).toBe(s);
  });

  it('played without saving leaves the slot alone and keeps the other parameters', () => {
    const search = unsavedWorldSearch('?perf=1&tick=5&seed=a', 42);
    expect(search).toBe('?perf=1&seed=42');
    expect(usesSaveSlot(search)).toBe(false);
  });
});
