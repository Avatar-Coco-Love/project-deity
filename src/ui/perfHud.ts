/**
 * Perf HUD (M1-08): a toggleable panel at the top left with FPS, frame work, triangles, draw
 * calls, chunk and worker counts, heap and planet generation time, budget violations in red.
 * Toggle: the small "perf" button (top left, clear of the overlay selector at the top right and
 * the inspector sheet at the bottom), the backquote key, or `?perf=1` to start visible. Thin DOM
 * over `perfStats.ts` (pure, tested). Frames are recorded every frame (O(1), no allocation); the
 * DOM is rewritten at most {@link PERF_HUD_REFRESH_MS} apart and only while visible.
 * See docs/ARCHITECTURE.md, "Perf HUD".
 */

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
export const PERF_HUD_REFRESH_MS = 250;

export interface PerfHudOptions {
  /** Renderer and chunk counters, read when the HUD refreshes (and by `snapshot()`). */
  readonly counters: () => PerfCounters;
  /** Start visible. Default false. */
  readonly visible?: boolean;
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

  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'perf';
  button.setAttribute('aria-label', 'Toggle performance stats');
  button.setAttribute('aria-pressed', 'false');
  button.dataset['testid'] = 'perf-toggle';
  Object.assign(button.style, {
    position: 'fixed',
    left: 'calc(env(safe-area-inset-left, 0px) + 6px)',
    top: 'calc(env(safe-area-inset-top, 0px) + 6px)',
    // 44 px touch target; the visible pill is small and faint.
    minWidth: '44px',
    minHeight: '44px',
    padding: '0',
    border: 'none',
    background: 'transparent',
    color: 'rgba(232, 234, 246, 0.6)',
    // Legible against a bright sky too.
    textShadow: '0 0 3px rgba(5, 6, 12, 0.9)',
    font: '600 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace',
    letterSpacing: '0.04em',
    textAlign: 'left',
    zIndex: '30',
    touchAction: 'manipulation',
    cursor: 'pointer',
  } satisfies Partial<CSSStyleDeclaration>);

  const panel = document.createElement('div');
  panel.dataset['testid'] = 'perf-hud';
  panel.setAttribute('role', 'status');
  Object.assign(panel.style, {
    position: 'fixed',
    left: 'calc(env(safe-area-inset-left, 0px) + 10px)',
    // Below the "new world" button (M4-05).
    top: 'calc(env(safe-area-inset-top, 0px) + 102px)',
    // Leaves room for the 180 px overlay selector at the top right on a 360 px phone.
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
  parent.append(button, panel);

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
    button.setAttribute('aria-pressed', String(show));
    button.style.color = show ? 'rgba(232, 234, 246, 0.85)' : 'rgba(232, 234, 246, 0.6)';
    lastRefresh = -Infinity;
    if (show) refresh();
  };

  const onClick = (e: MouseEvent): void => {
    e.stopPropagation();
    toggle();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.code !== 'Backquote' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return;
    toggle();
  };
  button.addEventListener('click', onClick);
  window.addEventListener('keydown', onKey);

  if (options.visible) toggle(true);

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
      button.removeEventListener('click', onClick);
      window.removeEventListener('keydown', onKey);
      button.remove();
      panel.remove();
    },
  };
}
