/**
 * The player's side of saving (M4-05): a small "new world" button under the perf button, its
 * question, and a card that tells when progress is not saved. Thin DOM; written only when
 * something changed. Texts: `saveText.ts`.
 */

import { NEW_WORLD_FAILED_TEXT, NEW_WORLD_TITLE, type SaveNotice } from './saveText';

export interface SaveControl {
  /** `visible`: nothing else needs the place; `notice`: what to tell, or null. */
  update(visible: boolean, notice: SaveNotice | null): void;
  dispose(): void;
}

export interface SaveControlOptions {
  /** What a new world costs, asked when the question opens. */
  readonly question: () => string;
  /** The player confirmed. False: it could not be stored; else the page is about to load again. */
  readonly onNewWorld: () => Promise<boolean>;
  /** After such a failure: a new world without saving. */
  readonly onPlayUnsaved: () => void;
  readonly onReload: () => void;
}

const FONT = 'system-ui, -apple-system, sans-serif';

export function createSaveControl(
  options: SaveControlOptions,
  parent: HTMLElement = document.body,
): SaveControl {
  const button = (label: string, id: string, onClick: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.dataset['testid'] = id;
    Object.assign(b.style, {
      minWidth: '44px',
      minHeight: '44px',
      padding: '0 12px',
      border: 'none',
      borderRadius: '10px',
      background: 'rgba(232, 234, 246, 0.16)',
      color: 'inherit',
      font: `600 15px/1.2 ${FONT}`,
      cursor: 'pointer',
      touchAction: 'manipulation',
    } satisfies Partial<CSSStyleDeclaration>);
    b.addEventListener('click', onClick);
    return b;
  };

  // The question, over everything.
  const shade = document.createElement('div');
  shade.dataset['testid'] = 'new-world-dialog';
  shade.setAttribute('role', 'alertdialog');
  shade.setAttribute('aria-modal', 'true');
  shade.setAttribute('aria-label', NEW_WORLD_TITLE);
  Object.assign(shade.style, {
    position: 'fixed',
    inset: '0',
    display: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'rgba(5, 6, 12, 0.6)',
    zIndex: '40',
    touchAction: 'manipulation',
  } satisfies Partial<CSSStyleDeclaration>);
  const card = document.createElement('div');
  Object.assign(card.style, {
    width: 'min(calc(100vw - 32px), 340px)',
    boxSizing: 'border-box',
    padding: '16px',
    borderRadius: '14px',
    background: '#141828',
    color: '#e8eaf6',
    font: `400 15px/1.4 ${FONT}`,
    textAlign: 'center',
  } satisfies Partial<CSSStyleDeclaration>);
  const title = document.createElement('div');
  title.textContent = NEW_WORLD_TITLE;
  Object.assign(title.style, { fontWeight: '600', fontSize: '17px', marginBottom: '6px' });
  const text = document.createElement('div');
  text.dataset['testid'] = 'new-world-text';
  const row = document.createElement('div');
  Object.assign(row.style, { display: 'flex', gap: '8px', marginTop: '14px' });
  let step: 'closed' | 'asking' | 'working' | 'failed' = 'closed';
  const go = (next: typeof step): void => {
    step = next;
    shade.style.display = next === 'closed' ? 'none' : 'flex';
    if (next === 'asking') text.textContent = options.question();
    if (next === 'failed') text.textContent = NEW_WORLD_FAILED_TEXT;
    confirm.textContent = next === 'failed' ? 'Play without saving' : 'New world';
    for (const b of [cancel, confirm]) {
      b.disabled = next === 'working';
      b.style.opacity = next === 'working' ? '0.5' : '1';
    }
  };
  const cancel = button('Cancel', 'new-world-cancel', () => go('closed'));
  const confirm = button('New world', 'new-world-confirm', () => {
    if (step === 'failed') options.onPlayUnsaved();
    if (step !== 'asking') return;
    go('working');
    void options.onNewWorld().then((ok) => {
      if (!ok) go('failed');
    });
  });
  for (const b of [cancel, confirm]) Object.assign(b.style, { flex: '1', minHeight: '52px' });
  Object.assign(confirm.style, { background: '#f0b54a', color: '#1b1405' });
  row.append(cancel, confirm);
  card.append(title, text, row);
  shade.append(card);
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && (step === 'asking' || step === 'failed')) go('closed');
  };
  window.addEventListener('keydown', onKey);
  // Back from the new world by the browser's back button, the page may be shown as it was left.
  const onShow = (e: PageTransitionEvent): void => {
    if (e.persisted) go('closed');
  };
  window.addEventListener('pageshow', onShow);

  // Faint like the perf button above it.
  const open = button('new\nworld', 'new-world', () => {
    go('asking');
    cancel.focus();
  });
  open.setAttribute('aria-label', 'New world');
  Object.assign(open.style, {
    position: 'fixed',
    left: 'calc(env(safe-area-inset-left, 0px) + 6px)',
    top: 'calc(env(safe-area-inset-top, 0px) + 54px)',
    padding: '0',
    background: 'transparent',
    color: 'rgba(232, 234, 246, 0.6)',
    // Legible against a bright sky too.
    textShadow: '0 0 3px rgba(5, 6, 12, 0.9)',
    font: '600 11px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace',
    letterSpacing: '0.04em',
    textAlign: 'left',
    whiteSpace: 'pre',
    zIndex: '20',
    display: 'none',
  } satisfies Partial<CSSStyleDeclaration>);

  const note = document.createElement('div');
  note.dataset['testid'] = 'save-notice';
  note.setAttribute('role', 'status');
  Object.assign(note.style, {
    position: 'fixed',
    left: 'calc(env(safe-area-inset-left, 0px) + 10px)',
    width: 'min(calc(100vw - 20px), 380px)',
    boxSizing: 'border-box',
    alignItems: 'center',
    gap: '6px',
    padding: '4px 4px 4px 12px',
    borderRadius: '12px',
    background: 'rgba(11, 13, 23, 0.82)',
    color: '#e8eaf6',
    font: `400 13px/1.3 ${FONT}`,
    // Over the perf panel.
    zIndex: '31',
    display: 'none',
    touchAction: 'manipulation',
  } satisfies Partial<CSSStyleDeclaration>);
  const said = document.createElement('div');
  said.style.flex = '1';
  /** The notice the player closed: not shown again until there is another. */
  let closed: string | null = null;
  const reload = button('Reload', 'save-reload', options.onReload);
  const dismiss = button('\u00d7', 'save-dismiss', () => {
    closed = said.textContent;
  });
  dismiss.setAttribute('aria-label', 'Close');
  Object.assign(dismiss.style, { background: 'transparent', font: `400 22px/1 ${FONT}` });
  note.append(said, reload, dismiss);
  parent.append(open, note, shade);

  // Below the button; held upright also below the legend of an overlay (top right).
  const upright = window.matchMedia('(max-width: 600px)');
  const place = (): void => {
    note.style.top = `calc(env(safe-area-inset-top, 0px) + ${upright.matches ? 144 : 102}px)`;
  };
  place();
  upright.addEventListener('change', place);

  let shown = '';
  return {
    update(visible, notice) {
      const told = notice && notice.text !== closed ? notice : null;
      if (!notice) closed = null;
      const key = visible ? `on ${told?.text ?? ''}` : '';
      if (key === shown) return;
      shown = key;
      open.style.display = visible ? 'block' : 'none';
      note.style.display = visible && told ? 'flex' : 'none';
      if (!told) return;
      said.textContent = told.text;
      reload.style.display = told.reload ? 'block' : 'none';
    },
    dispose() {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pageshow', onShow);
      upright.removeEventListener('change', place);
      open.remove();
      note.remove();
      shade.remove();
    },
  };
}
