/**
 * "Creating world..." overlay: stage label and progress bar shown while the planet worker runs
 * ("Loading world..." when it comes from the planet cache, M2-13).
 * Plain DOM, no framework; pointer-transparent so the planet stays rotatable underneath.
 */

import { TIME_CONTROL_CLEARANCE_PX } from './timeControl';

/** Player-facing text per generation stage name; unknown stages show their name. */
export const STAGE_LABELS: Readonly<Record<string, string>> = {
  grid: 'Laying out the world',
  tectonics: 'Raising continents',
  hydrology: 'Carving rivers',
  climate: 'Turning the seasons',
  biomes: 'Seeding the wilds',
  discharge: 'Filling the rivers',
  shelf: 'Shaping the shelves',
  coasts: 'Washing the shores',
  vegetation: 'Sowing the forests',
  deposits: 'Burying the ores',
  winds: 'Raising the winds',
  currents: 'Stirring the oceans',
  // A planet cache hit (M2-13): the title switches to "Loading world...".
  load: 'Remembering the world',
  // After generation, while the first planet-aware chunks are built (M3-01a).
  terrain: 'Shaping the land',
};

/** Overlay titles: generating vs loading from the planet cache (M2-13, stage `load`). */
const CREATING_TITLE = 'Creating world...';
const LOADING_TITLE = 'Loading world...';

export function stageLabel(stage: string): string {
  return STAGE_LABELS[stage] ?? stage;
}

export interface CreatingWorldOverlay {
  /** Shows `stage` and sets the bar to `overall` in [0, 1]. */
  setProgress(stage: string, overall: number): void;
  /** Shows an error message instead of the bar's stage. */
  setError(message: string): void;
  /** Fades out and removes the overlay. */
  hide(): void;
}

export function createCreatingWorldOverlay(
  parent: HTMLElement = document.body,
): CreatingWorldOverlay {
  const root = document.createElement('div');
  root.setAttribute('role', 'status');
  root.setAttribute('aria-live', 'polite');
  Object.assign(root.style, {
    position: 'fixed',
    left: '50%',
    // Above the time widget, which is there from the start.
    bottom: `calc(env(safe-area-inset-bottom, 0px) + ${10 + TIME_CONTROL_CLEARANCE_PX}px)`,
    transform: 'translateX(-50%)',
    width: 'min(80vw, 320px)',
    padding: '12px 16px',
    borderRadius: '12px',
    background: 'rgba(11, 13, 23, 0.78)',
    color: '#e8eaf6',
    font: '500 14px/1.3 system-ui, -apple-system, sans-serif',
    textAlign: 'center',
    pointerEvents: 'none',
    transition: 'opacity 400ms ease',
    zIndex: '10',
  } satisfies Partial<CSSStyleDeclaration>);

  const title = document.createElement('div');
  title.textContent = CREATING_TITLE;
  title.style.fontWeight = '600';
  const stageEl = document.createElement('div');
  Object.assign(stageEl.style, { opacity: '0.75', fontSize: '12px', margin: '4px 0 8px' });
  const track = document.createElement('div');
  Object.assign(track.style, {
    height: '6px',
    borderRadius: '3px',
    background: 'rgba(255, 255, 255, 0.15)',
    overflow: 'hidden',
  });
  const bar = document.createElement('div');
  Object.assign(bar.style, {
    height: '100%',
    width: '0%',
    background: '#8fb8ff',
    transition: 'width 120ms linear',
  });
  track.append(bar);
  root.append(title, stageEl, track);
  parent.append(root);

  let hidden = false;
  return {
    setProgress(stage, overall) {
      if (stage === 'load') title.textContent = LOADING_TITLE; // CACHE_LOAD_STAGE
      stageEl.textContent = stageLabel(stage);
      bar.style.width = `${Math.round(Math.min(1, Math.max(0, overall)) * 100)}%`;
    },
    setError(message) {
      title.textContent = 'World creation failed';
      stageEl.textContent = message;
    },
    hide() {
      if (hidden) return;
      hidden = true;
      root.style.opacity = '0';
      setTimeout(() => root.remove(), 450);
    },
  };
}
