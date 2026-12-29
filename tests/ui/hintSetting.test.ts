import { describe, expect, it } from 'vitest';
import { HINTS_KEY, createHintSetting } from '../../src/ui/hintSetting';
import { LIMIT_NOTE, LimitNote } from '../../src/ui/limitNote';

describe('the switch for hints (M5-45)', () => {
  it('is on until the player turns it off, for all visits on this device', () => {
    const kept = new Map<string, string>();
    const storage = () => ({
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    });
    const setting = createHintSetting(storage);
    expect(setting.isOn).toBe(true);
    setting.choose(false);
    expect(setting.isOn).toBe(false);
    expect(createHintSetting(storage).isOn).toBe(false);
    setting.choose(true);
    expect(createHintSetting(storage).isOn).toBe(true);
    kept.set(HINTS_KEY, 'nonsense');
    expect(createHintSetting(storage).isOn).toBe(true);
  });

  it('works without a storage', () => {
    const setting = createHintSetting(() => {
      throw new Error('private');
    });
    setting.choose(false);
    expect(setting.isOn).toBe(false);
  });
});

describe('why the camera rises no higher (M5-45)', () => {
  it('is said to who pushes, for a while, and not again soon', () => {
    const note = new LimitNote();
    const kind = (nowMs: number) => note.view('whisper', nowMs).kind;
    note.update(0, 0);
    note.update(LIMIT_NOTE.push / 2, 100);
    expect(kind(100)).toBe('none');
    note.update(LIMIT_NOTE.push * 1.1, 200);
    expect(kind(200)).toBe('hint');
    expect(kind(200 + LIMIT_NOTE.showMs)).toBe('none');
    note.update(LIMIT_NOTE.push * 5, 20_000);
    expect(kind(20_000)).toBe('none');
    note.update(LIMIT_NOTE.push * 9, 200 + LIMIT_NOTE.againMs);
    expect(kind(200 + LIMIT_NOTE.againMs)).toBe('hint');
  });

  it('is not said for many small touches of the limit', () => {
    const note = new LimitNote();
    for (let i = 1; i < 20; i++) note.update(i * 0.1, i * 5000);
    expect(note.view('whisper', 95_000).kind).toBe('none');
  });
});
