import { describe, expect, it } from 'vitest';
import { QUALITY_KEY, createQualitySetting } from '../../src/ui/qualitySetting';

function device(kept: string | null = null) {
  const map = new Map(kept === null ? [] : [[QUALITY_KEY, kept]]);
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

describe('quality setting', () => {
  const open = (search: string, touch: boolean, d = device()) =>
    createQualitySetting({ search, touch, storage: () => d });

  it('starts low on phones and high elsewhere', () => {
    expect(open('', true).value).toBe('low');
    expect(open('', false).value).toBe('high');
    expect(open('', false, device('nonsense')).value).toBe('high');
  });

  it('keeps the choice on the device', () => {
    const d = device();
    open('', true, d).choose('high');
    expect(open('', true, d).value).toBe('high');
    open('', true, d).choose('low');
    expect(open('', false, d).value).toBe('low');
  });

  it('the address goes first and is not kept', () => {
    const d = device('low');
    expect(open('?seed=1&quality=high', true, d).value).toBe('high');
    expect(d.map.get(QUALITY_KEY)).toBe('low');
    expect(open('?quality=ultra', true, d).value).toBe('low');
  });

  it('works without storage', () => {
    const s = createQualitySetting({
      search: '',
      touch: true,
      storage: () => {
        throw new Error('denied');
      },
    });
    expect(s.value).toBe('low');
    s.choose('high');
    expect(s.value).toBe('high');
  });
});
