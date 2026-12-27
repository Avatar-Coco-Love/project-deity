import { describe, expect, it } from 'vitest';
import { DEFAULT_CAMERA_SETTINGS } from '../../src/render/cameraFeel';
import { CAMERA_CHOICES } from '../../src/ui/cameraControl';
import { CAMERA_KEY, createCameraSetting } from '../../src/ui/cameraSetting';
import { needleDeg } from '../../src/ui/compass';

function device(kept: string | null = null) {
  const map = new Map(kept === null ? [] : [[CAMERA_KEY, kept]]);
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

describe('camera settings', () => {
  it('start with the ground under the finger, and are kept on the device', () => {
    const d = device();
    const first = createCameraSetting(() => d);
    expect(first.value).toEqual({ oneFinger: 'moves', tiltUp: 'horizon', glide: true });
    first.choose({ oneFinger: 'turns' });
    first.choose({ glide: false });
    expect(createCameraSetting(() => d).value).toEqual({
      oneFinger: 'turns',
      tiltUp: 'horizon',
      glide: false,
    });
  });

  it('take what they can read, and the default for the rest', () => {
    const read = (kept: string) => createCameraSetting(() => device(kept)).value;
    for (const kept of ['', 'nonsense', 'null', '3', '[]', '{"oneFinger":"flies","glide":"no"}']) {
      expect(read(kept)).toEqual(DEFAULT_CAMERA_SETTINGS);
    }
    expect(read('{"tiltUp":"ground","glide":7}')).toEqual({
      ...DEFAULT_CAMERA_SETTINGS,
      tiltUp: 'ground',
    });
  });

  it('hold for the visit without storage', () => {
    const setting = createCameraSetting(() => {
      throw new Error('denied');
    });
    expect(setting.value).toEqual(DEFAULT_CAMERA_SETTINGS);
    setting.choose({ tiltUp: 'ground' });
    expect(setting.value.tiltUp).toBe('ground');
  });

  it('each button changes its own setting, there and back, and says so', () => {
    for (const { id, label, next } of CAMERA_CHOICES) {
      const start = DEFAULT_CAMERA_SETTINGS;
      const changed = { ...start, ...next(start) };
      expect(Object.keys(next(start))).toEqual([id]);
      expect(label(changed)).not.toBe(label(start));
      expect({ ...changed, ...next(changed) }).toEqual(start);
    }
  });
});

describe('compass', () => {
  it('its needle points north: looking east, north is on the left', () => {
    expect(needleDeg(0)).toBeCloseTo(0);
    expect(needleDeg(Math.PI / 2)).toBe(-90);
  });
});
