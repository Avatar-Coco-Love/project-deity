import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wildlifeOverlayChoices } from '../../src/sim/wildlife/overlay';
import { createDeveloperControl } from '../../src/ui/developerControl';
import { DEVELOPER_KEY, createDeveloperMode, overlaysFor } from '../../src/ui/developerMode';
import { legendModel } from '../../src/ui/inspectorFormat';
import { createMenu } from '../../src/ui/menu';
import { createOverlayControl } from '../../src/ui/overlayControl';
import { createPerfHud } from '../../src/ui/perfHud';
import type { PerfCounters } from '../../src/ui/perfStats';
import {
  type OverlayChoice,
  TERRAIN_ELEVATION_OVERLAY,
  overlayChoices,
} from '../../src/world/overlay';
import { type FakePage, createFakePage } from '../support/fakeDom';
import { sharedPlanet } from '../support/sharedPlanet';

function device(kept: string | null = null) {
  const map = new Map(kept === null ? [] : [[DEVELOPER_KEY, kept]]);
  return () => ({
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  });
}

describe('developer mode (M5-56)', () => {
  it('is off until it is chosen, and kept on the device both ways', () => {
    const storage = device();
    const again = () => createDeveloperMode({ search: '', storage });
    expect(again().on).toBe(false);
    again().choose(true);
    expect(again().on).toBe(true);
    again().choose(false);
    expect(again().on).toBe(false);
    for (const kept of ['', 'true', 'null', '{}']) {
      expect(createDeveloperMode({ search: '', storage: device(kept) }).on).toBe(false);
    }
  });

  it('`?perf` switches it on for a visit only, and it can still be switched off', () => {
    const storage = device('off');
    const visit = createDeveloperMode({ search: '?perf=1', storage });
    expect(visit.on).toBe(true);
    expect(createDeveloperMode({ search: '', storage }).on).toBe(false);
    visit.choose(false);
    expect(visit.on).toBe(false);
    expect(createDeveloperMode({ search: '?perf=0', storage: device('on') }).on).toBe(true);
  });

  it('chosen while `?perf` has it on already, it is kept', () => {
    const storage = device();
    createDeveloperMode({ search: '?perf', storage }).choose(true);
    expect(createDeveloperMode({ search: '', storage }).on).toBe(true);
  });

  it('holds for the visit without storage', () => {
    const missing = () => {
      throw new Error('denied');
    };
    const full = () => ({ getItem: missing, setItem: missing });
    for (const storage of [missing, full]) {
      const mode = createDeveloperMode({ search: '', storage });
      const seen = vi.fn();
      mode.watch(seen);
      mode.choose(true);
      expect([mode.on, seen.mock.calls]).toEqual([true, [[false], [true]]]);
      expect(createDeveloperMode({ search: '?perf', storage }).on).toBe(true);
    }
  });

  it('tells who watches: at once, after each change, and no more once ended', () => {
    const mode = createDeveloperMode({ search: '', storage: device() });
    const seen = vi.fn();
    const end = mode.watch(seen);
    mode.choose(true);
    mode.choose(true);
    end();
    mode.choose(false);
    expect(seen.mock.calls).toEqual([[false], [true]]);
  });
});

describe('overlays', () => {
  const all = [...overlayChoices(sharedPlanet('deity', 32)), ...wildlifeOverlayChoices()];

  it('are those that help in playing, all of them in developer mode', () => {
    expect(overlaysFor(false, all).map((o) => o.label)).toEqual([
      'Terrain height',
      'Fishing grounds',
      'Stone, clay, salt and ores',
      'Wildlife: grazers',
      'Wildlife: predators',
      'Wildlife: birds',
      'Wildlife: fish',
    ]);
    expect(overlaysFor(true, all)).toEqual(all);
  });

  it('a density reads from few to many, with its figures in developer mode', () => {
    const fish = all.find((o) => o.label === 'Fishing grounds')?.spec();
    if (!fish) throw new Error('no fish');
    expect(legendModel(fish, false)).toMatchObject({
      title: 'Fishing grounds',
      minText: 'Few',
      maxText: 'Many',
    });
    expect(legendModel(fish, false).midText).toBeUndefined();
    expect(legendModel(fish).maxText).toContain('kg/km');
    // Metres are plain words already.
    expect(legendModel(TERRAIN_ELEVATION_OVERLAY, false)).toEqual(
      legendModel(TERRAIN_ELEVATION_OVERLAY),
    );
  });
});

describe('on the page', () => {
  let page: FakePage;
  beforeEach(() => {
    vi.useFakeTimers();
    page = createFakePage();
  });
  afterEach(() => {
    // What is still open must not be so for the next test, in this file or another.
    for (let n = 0; n < 3; n++) page.send('keydown', page.body, { key: 'Escape' });
    vi.useRealTimers();
  });

  const counters: PerfCounters = {
    triangles: 1,
    drawCalls: 1,
    chunks: { selected: 1, drawn: 1, cached: 1, pending: 0 },
    pool: { workers: 1, inFlight: 0, queued: 0, built: 1, meanBuildMs: 1, usingFallback: false },
  };
  const raw: OverlayChoice = {
    id: 'field:uplift',
    label: 'uplift',
    spec: () => ({ ...TERRAIN_ELEVATION_OVERLAY, id: 'field:uplift', label: 'uplift' }),
  };
  const height: OverlayChoice = {
    id: TERRAIN_ELEVATION_OVERLAY.id,
    label: TERRAIN_ELEVATION_OVERLAY.label,
    spec: () => TERRAIN_ELEVATION_OVERLAY,
  };
  const start = (search = '') => {
    const menu = createMenu();
    const developer = createDeveloperMode({ search, storage: device() });
    createDeveloperControl({ developer, menu: menu.groups.developer });
    const hud = createPerfHud({
      counters: () => counters,
      visible: search !== '',
      developer,
      menu: menu.groups.developer,
    });
    const onChange = vi.fn();
    const overlays = createOverlayControl({
      onPick: () => menu.closeAfterPick(),
      onChange,
      developer,
      menu: menu.groups.map,
    });
    overlays.setOptions([height, raw]);
    const select = page.find('overlay-select') as unknown as {
      value: string;
      children: { textContent: string }[];
    };
    const offered = () => select.children.map((o) => o.textContent);
    const pick = (id: string) => {
      select.value = id;
      page.send('change', page.find('overlay-select'));
    };
    page.tap('menu');
    return { menu, hud, overlays, onChange, offered, pick };
  };

  it('off, neither the figures nor the overlays of the planet data are there', () => {
    const { hud, offered } = start();
    expect(page.isShown('developer')).toBe(true);
    expect(page.find('developer-off').getAttribute('aria-pressed')).toBe('true');
    expect(page.isShown('perf')).toBe(false);
    expect(offered()).toEqual(['Nothing (as it is)', 'Terrain height']);
    page.send('keydown', page.body, { code: 'Backquote' });
    expect([hud.visible, page.isShown('perf-hud')]).toEqual([false, false]);
  });

  it('on, all is there at once; off again, what was open goes and the menu stays', () => {
    const { menu, hud, overlays, onChange, offered, pick } = start();
    page.tap('developer-on');
    expect(offered()).toEqual(['Nothing (as it is)', 'Terrain height', 'uplift']);
    expect([page.isShown('perf'), hud.visible]).toEqual([true, false]);
    page.tap('perf-on');
    expect(page.isShown('perf-hud')).toBe(true);
    pick('field:uplift');
    expect([menu.isOpen, overlays.selected?.id]).toEqual([false, 'field:uplift']);
    page.tap('menu');
    page.tap('developer-off');
    expect(menu.isOpen).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect([hud.visible, page.isShown('perf-hud'), page.isShown('perf')]).toEqual([
      false,
      false,
      false,
    ]);
    expect(page.isShown('overlay-legend')).toBe(false);
  });

  it('an overlay of the game outlasts the switch', () => {
    const { overlays, onChange, pick } = start('?perf');
    pick(height.id);
    page.tap('developer-off');
    expect(overlays.selected?.id).toBe(height.id);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('`?perf` starts with the switch on and the figures up', () => {
    const { hud } = start('?perf');
    expect(page.find('developer-on').getAttribute('aria-pressed')).toBe('true');
    expect([hud.visible, page.isShown('perf-hud')]).toEqual([true, true]);
  });
});
