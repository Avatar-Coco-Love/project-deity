import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TAP } from '../../src/render/cameraFeel';
import { createCameraControl } from '../../src/ui/cameraControl';
import { CAMERA_KEY, createCameraSetting } from '../../src/ui/cameraSetting';
import type { DeveloperView } from '../../src/ui/developerMode';
import { guardWorld } from '../../src/ui/hud';
import { createMenu } from '../../src/ui/menu';
import { createOverlayControl } from '../../src/ui/overlayControl';
import { createPerfHud } from '../../src/ui/perfHud';
import type { PerfCounters } from '../../src/ui/perfStats';
import { createQualityControl } from '../../src/ui/qualityControl';
import { createQualitySetting } from '../../src/ui/qualitySetting';
import { createSaveControl } from '../../src/ui/saveControl';
import { TERRAIN_ELEVATION_OVERLAY } from '../../src/world/overlay';
import { FakeElement, type FakePage, createFakePage } from '../support/fakeDom';

let page: FakePage;
beforeEach(() => {
  vi.useFakeTimers();
  page = createFakePage();
});
afterEach(() => {
  // What is still open must not be so for the next test.
  for (let i = 0; i < 3; i++) page.send('keydown', page.body, { key: 'Escape' });
  vi.useRealTimers();
});

const developer: DeveloperView = {
  on: true,
  watch(listener) {
    listener(true);
    return () => {};
  },
};

const pressed = (id: string) => page.find(id).getAttribute('aria-pressed') === 'true';

describe("the menu's page (M5-55)", () => {
  it('opens over everything, tells so, and takes the keyboard with it', () => {
    const world = new FakeElement();
    page.body.append(world);
    const onOpen = vi.fn();
    const menu = createMenu({ onOpen });
    expect([menu.isOpen, page.isShown('menu-page')]).toEqual([false, false]);
    page.tap('menu');
    expect([menu.isOpen, page.isShown('menu-page')]).toEqual([true, true]);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(page.focused).toBe(page.find('menu-close'));
    // Nothing behind it can be reached.
    expect([world.inert, page.find('menu').inert, page.find('menu-page').inert]).toEqual([
      true,
      true,
      false,
    ]);
  });

  it.each(['menu-close', 'menu-back', 'Escape'])('%s is a way back', (way) => {
    const world = new FakeElement();
    page.body.append(world);
    const menu = createMenu();
    page.tap('menu');
    if (way === 'Escape') page.send('keydown', page.body, { key: 'Escape' });
    else page.tap(way);
    expect([menu.isOpen, page.isShown('menu-page'), world.inert]).toEqual([false, false, false]);
    expect(page.focused).toBe(page.find('menu'));
  });

  it.each(['menu-close', 'menu-back'])(
    'the second tap of a double tap on %s does not reach the world',
    (id) => {
      const world = new FakeElement();
      page.body.append(world);
      guardWorld(world as unknown as HTMLElement);
      createMenu();
      page.tap('menu');
      const at = { pointerId: 1, clientX: 380, clientY: 32 };
      const button = page.find(id);
      // Down, up and down again within one frame.
      page.send('pointerdown', button, { ...at, timeStamp: 1000 });
      page.send('pointerup', button, { ...at, timeStamp: 1040 });
      page.send('click', button);
      expect(page.isShown('menu-page')).toBe(false);
      expect(page.send('pointerdown', world, { ...at, timeStamp: 1100 })).toBe(false);
      page.send('pointerup', world, { ...at, timeStamp: 1140 });
      expect(page.send('pointerdown', world, { ...at, timeStamp: 1041 + TAP.doubleMs })).toBe(true);
    },
  );

  it('an overlay is seen at once: the page closes, the legend tells, its cross turns it off', () => {
    const menu = createMenu();
    const chosen: (string | null)[] = [];
    const control = createOverlayControl({
      onPick: () => menu.closeAfterPick(),
      onChange: (o) => chosen.push(o?.id ?? null),
      developer,
      menu: menu.groups.map,
    });
    const { id, label } = TERRAIN_ELEVATION_OVERLAY;
    control.setOptions([{ id, label, spec: () => TERRAIN_ELEVATION_OVERLAY }]);
    page.tap('menu');
    const select = page.find('overlay-select') as unknown as { value: string };
    select.value = id;
    page.send('change', page.find('overlay-select'));
    expect([menu.isOpen, page.isShown('overlay-legend')]).toEqual([false, true]);
    expect(control.selected?.id).toBe(id);
    page.tap('overlay-off');
    expect([page.isShown('overlay-legend'), control.selected, select.value]).toEqual([
      false,
      null,
      'off',
    ]);
    expect(chosen).toEqual([id, null]);
  });

  it('shows how each setting is, and keeps a change on the device', () => {
    const kept = new Map([[CAMERA_KEY, '{"oneFinger":"turns","tiltUp":"horizon","glide":false}']]);
    const storage = () => ({
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    });
    const menu = createMenu();
    const camera = createCameraSetting(storage);
    const onCamera = vi.fn();
    createCameraControl({ setting: camera, onChange: onCamera, menu: menu.groups.camera });
    const quality = createQualitySetting({ search: '', storage, touch: true });
    const onQuality = vi.fn();
    createQualityControl({ setting: quality, onChange: onQuality, menu: menu.groups.display });
    page.tap('menu');
    expect(['moves', 'turns'].map((v) => pressed(`camera-oneFinger-${v}`))).toEqual([false, true]);
    expect(pressed('camera-glide-false')).toBe(true);
    page.tap('camera-oneFinger-moves');
    page.tap('camera-glide-true');
    expect(['moves', 'turns'].map((v) => pressed(`camera-oneFinger-${v}`))).toEqual([true, false]);
    expect(onCamera).toHaveBeenLastCalledWith({
      oneFinger: 'moves',
      tiltUp: 'horizon',
      glide: true,
    });
    expect(createCameraSetting(storage).value.oneFinger).toBe('moves');
    const other = quality.value === 'high' ? 'low' : 'high';
    page.tap(`quality-${other}`);
    expect(onQuality).toHaveBeenCalledWith(other);
    expect(createQualitySetting({ search: '', storage, touch: true }).value).toBe(other);
    // It stays open: there may be more to change.
    expect(menu.isOpen).toBe(true);
    for (const id of ['camera-glide-true', `quality-${other}`, 'menu-back', 'menu-close']) {
      const { minHeight = '', height = '' } = page.find(id).style;
      expect(Number.parseInt(minHeight || height)).toBeGreaterThanOrEqual(44);
    }
  });

  it('the performance figures are shown and hidden, by the key too', () => {
    vi.stubGlobal('HTMLInputElement', Array);
    vi.stubGlobal('HTMLTextAreaElement', Array);
    const counters: PerfCounters = {
      triangles: 1,
      drawCalls: 1,
      chunks: { selected: 1, drawn: 1, cached: 1, pending: 0 },
      pool: { workers: 1, inFlight: 0, queued: 0, built: 1, meanBuildMs: 1, usingFallback: false },
    };
    const menu = createMenu();
    const hud = createPerfHud({ counters: () => counters, developer, menu: menu.groups.developer });
    page.tap('menu');
    expect([pressed('perf-off'), hud.visible]).toEqual([true, false]);
    page.tap('perf-on');
    expect([pressed('perf-on'), hud.visible, page.isShown('perf-hud')]).toEqual([true, true, true]);
    page.send('keydown', page.body, { code: 'Backquote' });
    expect([pressed('perf-off'), hud.visible, page.isShown('perf-hud')]).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('a new world is asked for first, and Cancel or Escape leads back', async () => {
    const menu = createMenu();
    const onNewWorld = vi.fn(() => Promise.resolve(true));
    const control = createSaveControl({
      question: () => {
        menu.close();
        return 'Really?';
      },
      onNewWorld,
      onPlayUnsaved: () => undefined,
      onReload: () => undefined,
      onDismiss: () => undefined,
      onCancel: () => menu.focus(),
      menu: menu.groups.world,
    });
    expect(page.isShown('new-world-dialog')).toBe(false);
    // A refusal on the screen may keep the card away, but not the button.
    control.update(true, false, null);
    page.tap('menu');
    page.tap('new-world');
    expect([menu.isOpen, page.isShown('new-world-dialog')]).toEqual([false, true]);
    page.send('keydown', page.body, { key: 'Escape' });
    expect(page.isShown('new-world-dialog')).toBe(false);
    expect(page.focused).toBe(page.find('menu'));
    page.tap('menu');
    page.tap('new-world');
    page.tap('new-world-confirm');
    await Promise.resolve();
    expect(onNewWorld).toHaveBeenCalledTimes(1);
  });

  it('a notice keeps clear of the card of a person, and can come again once closed (M5-09)', () => {
    const closed: string[] = [];
    const control = createSaveControl({
      ...{ question: () => '', onNewWorld: () => Promise.resolve(true) },
      ...{ onPlayUnsaved: () => undefined, onReload: () => undefined, onCancel: () => undefined },
      onDismiss: (text) => closed.push(text),
      menu: createMenu().groups.world,
    });
    const notice = { text: 'Full.', reload: false };
    control.update(true, true, notice);
    const { style } = page.find('save-notice');
    const top = style['top'];
    control.update(true, true, notice, 'full');
    expect(style['left']).not.toContain(' 10px');
    control.update(true, true, notice, null);
    expect([style['left'], style['top']]).toEqual([expect.stringContaining(' 10px'), top]);
    page.tap('save-dismiss');
    expect(closed).toEqual(['Full.']);
    control.update(true, true, null);
    expect(page.isShown('save-notice')).toBe(false);
    control.update(true, true, notice);
    expect(page.isShown('save-notice')).toBe(true);
  });
});
