/**
 * The player's side of saving (M4-05): "Start a new world" on the menu's page (M4-08), its
 * question, and a card that tells when progress is not saved. Thin DOM; written only when
 * something changed. Texts: `saveText.ts`.
 */

import { MENU_BUTTON_STYLE } from './menu';
import { NEW_WORLD_FAILED_TEXT, NEW_WORLD_TITLE, type SaveNotice } from './saveText';

export interface SaveControl {
  /**
   * `playing`: there is a world to leave; `free`: nothing else needs the place of the card;
   * `notice`: what to tell, or null.
   */
  update(
    playing: boolean,
    free: boolean,
    notice: SaveNotice | null,
    /** The card of a person that is open: the notice keeps clear of its buttons (M5-09). */
    card?: 'small' | 'full' | null,
  ): void;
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
  /** The player closed a notice. */
  readonly onDismiss: (notice: string) => void;
  /** The player keeps this world: the question is gone. */
  readonly onCancel: () => void;
  /** Where the button goes. */
  readonly menu: HTMLElement;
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
  const keep = (): void => {
    go('closed');
    options.onCancel();
  };
  const cancel = button('Cancel', 'new-world-cancel', () => keep());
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
    if (e.key !== 'Escape' || step === 'closed') return;
    // It lies over everything: nothing under it is meant.
    e.stopPropagation();
    if (step !== 'working') keep();
  };
  window.addEventListener('keydown', onKey, true);
  // Back from the new world by the browser's back button, the page may be shown as it was left.
  const onShow = (e: PageTransitionEvent): void => {
    if (e.persisted) go('closed');
  };
  window.addEventListener('pageshow', onShow);

  const open = button('Start a new world\u2026', 'new-world', () => {
    go('asking');
    cancel.focus();
  });
  Object.assign(open.style, MENU_BUTTON_STYLE, { display: 'none' });

  const note = document.createElement('div');
  note.dataset['testid'] = 'save-notice';
  note.setAttribute('role', 'status');
  Object.assign(note.style, {
    position: 'fixed',
    boxSizing: 'border-box',
    alignItems: 'center',
    gap: '6px',
    padding: '4px 4px 4px 12px',
    borderRadius: '12px',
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
  let act: SaveNotice['action'];
  const action = button('', 'notice-action', () => {
    closed = said.textContent;
    act?.run();
  });
  const dismiss = button('\u00d7', 'save-dismiss', () => {
    closed = said.textContent;
    options.onDismiss(closed);
  });
  dismiss.setAttribute('aria-label', 'Close');
  Object.assign(dismiss.style, { background: 'transparent', font: `400 22px/1 ${FONT}` });
  note.append(said, action, reload, dismiss);
  options.menu.append(open);
  parent.append(note, shade);

  // Below the faith readout; held upright also below the legend of an overlay (top right).
  const upright = window.matchMedia('(max-width: 600px)');
  let beside: 'small' | 'full' | null = null;
  const place = (): void => {
    const inset = (side: string, px: number): string =>
      `calc(env(safe-area-inset-${side}, 0px) + ${px}px)`;
    // Upright over the tabs of the sheet, sideways on the right of what is open.
    const isOverTabs = upright.matches && beside === 'full';
    const leftPx = upright.matches || !beside ? 10 : beside === 'full' ? 460 : 400;
    note.style.top = isOverTabs ? 'auto' : inset('top', upright.matches ? 144 : 60);
    note.style.bottom = isOverTabs ? inset('bottom', 60) : 'auto';
    // On the sheet it has to stand out from the text under it.
    note.style.background = isOverTabs ? 'rgb(44, 48, 72)' : 'rgba(11, 13, 23, 0.82)';
    note.style.left = inset('left', leftPx);
    note.style.width = `min(calc(100vw - ${leftPx + 10}px), 380px)`;
  };
  place();
  upright.addEventListener('change', place);

  let shown = '';
  return {
    update(playing, free, notice, card = null) {
      if (card !== beside) {
        beside = card;
        place();
      }
      const visible = playing && free;
      const told = notice && notice.text !== closed ? notice : null;
      if (notice?.text !== closed) closed = null;
      const key = `${playing} ${visible} ${told?.text ?? ''}`;
      if (key === shown) return;
      shown = key;
      open.style.display = playing ? 'block' : 'none';
      note.style.display = visible && told ? 'flex' : 'none';
      if (!told) return;
      said.textContent = told.text;
      act = told.action;
      action.textContent = act?.label ?? '';
      action.style.display = act ? 'block' : 'none';
      reload.style.display = told.reload ? 'block' : 'none';
    },
    dispose() {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pageshow', onShow);
      upright.removeEventListener('change', place);
      open.remove();
      note.remove();
      shade.remove();
    },
  };
}
