/**
 * Perf HUD (M1-08): a toggleable panel at the left with FPS, frame work, triangles, draw
 * calls, chunk and worker counts, heap and planet generation time, budget violations in red.
 * In developer mode only (M5-56). Toggle: "Performance figures" on the menu's page (M4-08, M5-55),
 * the backquote key, or `?perf=1` to start visible. Thin DOM over `perfStats.ts` (pure, tested). Frames are recorded every frame (O(1), no allocation); the
 * DOM is rewritten at most {@link PERF_HUD_REFRESH_MS} apart and only while visible.
 * See docs/ARCHITECTURE.md, "Perf HUD".
 */

import type { DeveloperView } from './developerMode';
import { createMenuChoice } from './menuChoice';
import {
  FrameStats,
  PERF_ROW_LABELS,
  heapMbFrom,
  perfRows,
  type PerfCounters,
  type PerfLevel,
  type PerfSnapshot,
} from './perfStats';

/** Minimum time between DOM updates (ms): at most 4 per second. */
const PERF_HUD_REFRESH_MS = 250;

export interface PerfHudOptions {
  /** Renderer and chunk counters, read when the HUD refreshes (and by `snapshot()`). */
  readonly counters: () => PerfCounters;
  /** Off: neither the panel nor its toggle is there. */
  readonly developer: DeveloperView;
  /** Start visible (in developer mode). Default false. */
  readonly visible?: boolean;
  /** Where the toggle goes. */
  readonly menu: HTMLElement;
  readonly parent?: HTMLElement;
}

export interface PerfHud {
  /** Records a frame (call once per animation frame). Refreshes the DOM when due and visible. */
  frame(startMs: number, workMs: number): void;
  /** Planet generation timings (worker / total ms) once the planet is built; `fromCache` (M2-13). */
  setPlanetTiming(workerMs: number, totalMs: number, fromCache?: boolean): void;
  /** The current figures (allocates; for debugging and automated reads). */
  snapshot(): PerfSnapshot;
  toggle(visible?: boolean): void;
  readonly visible: boolean;
  dispose(): void;
}

const LEVEL_COLORS: Record<PerfLevel, string> = {
  ok: '#e8eaf6',
  warn: '#ffd166',
  over: '#ff5c5c',
};

export function createPerfHud(options: PerfHudOptions): PerfHud {
  const parent = options.parent ?? document.body;
  const stats = new FrameStats();
  let planet: PerfSnapshot['planet'] = null;
  let visible = false;
  let lastRefresh = -Infinity;
  let lastFrameMs = 0;

  const choice = createMenuChoice<'on' | 'off'>({
    id: 'perf',
    label: 'Performance figures',
    values: [
      { value: 'off', text: 'Hidden' },
      { value: 'on', text: 'Shown' },
    ],
    value: 'off',
    onPick: (value) => toggle(value === 'on'),
    menu: options.menu,
  });

  const panel = document.createElement('div');
  panel.dataset['testid'] = 'perf-hud';
  panel.setAttribute('role', 'status');
  Object.assign(panel.style, {
    position: 'fixed',
    left: 'calc(env(safe-area-inset-left, 0px) + 10px)',
    // Below the faith readout.
    top: 'calc(env(safe-area-inset-top, 0px) + 60px)',
    // Leaves room for the 180 px overlay legend at the top right on a 360 px phone.
    maxWidth: 'calc(100vw - 210px)',
    minWidth: '150px',
    display: 'none',
    padding: '6px 8px',
    borderRadius: '8px',
    background: 'rgba(11, 13, 23, 0.78)',
    font: '400 10.5px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace',
    fontVariantNumeric: 'tabular-nums',
    color: LEVEL_COLORS.ok,
    pointerEvents: 'none',
    zIndex: '30',
  } satisfies Partial<CSSStyleDeclaration>);

  const values: HTMLSpanElement[] = [];
  for (const label of PERF_ROW_LABELS) {
    const line = document.createElement('div');
    // Long values wrap (hanging indent) rather than being cut off on narrow phones.
    Object.assign(line.style, { paddingLeft: '1em', textIndent: '-1em' });
    const name = document.createElement('span');
    name.textContent = `${label} `;
    name.style.opacity = '0.6';
    const value = document.createElement('span');
    line.append(name, value);
    panel.append(line);
    values.push(value);
  }
  parent.append(panel);

  const snapshot = (): PerfSnapshot => ({
    ...options.counters(),
    frame: stats.summary(lastFrameMs),
    heapMb: heapMbFrom(typeof performance === 'undefined' ? null : performance),
    planet,
  });

  const refresh = (): void => {
    const rows = perfRows(snapshot());
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const el = values[i];
      if (!row || !el) continue;
      if (el.textContent !== row.value) el.textContent = row.value;
      const color = LEVEL_COLORS[row.level];
      if (el.style.color !== color) el.style.color = color;
      el.style.fontWeight = row.level === 'ok' ? '400' : '700';
    }
  };

  const toggle = (show = !visible): void => {
    visible = show;
    panel.style.display = show ? 'block' : 'none';
    choice.show(show ? 'on' : 'off');
    lastRefresh = -Infinity;
    if (show) refresh();
  };

  const onKey = (e: KeyboardEvent): void => {
    if (!options.developer.on) return;
    if (e.code !== 'Backquote' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return;
    toggle();
  };
  window.addEventListener('keydown', onKey);

  const unwatch = options.developer.watch((on) => {
    choice.offer(on);
    if (!on) toggle(false);
  });
  if (options.visible && options.developer.on) toggle(true);

  return {
    frame(startMs, workMs) {
      stats.record(startMs, workMs);
      lastFrameMs = startMs;
      if (visible && startMs - lastRefresh >= PERF_HUD_REFRESH_MS) {
        lastRefresh = startMs;
        refresh();
      }
    },
    setPlanetTiming(workerMs, totalMs, fromCache = false) {
      planet = { workerMs, totalMs, fromCache };
      if (visible) refresh();
    },
    snapshot,
    toggle,
    get visible() {
      return visible;
    },
    dispose() {
      unwatch();
      window.removeEventListener('keydown', onKey);
      choice.dispose();
      panel.remove();
    },
  };
}
