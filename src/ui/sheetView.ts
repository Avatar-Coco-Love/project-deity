/**
 * Draws a tab of the full sheet of a person (M5-09) and the row of tabs below it. Thin DOM; what it
 * says comes from `personSheet.ts`. While a tab keeps its shape only the texts that changed are
 * written, so nothing is lost of a tap or of how far it is scrolled.
 */

import { createMark } from './cardMark';
import { BUTTON_STYLE, GOLD, HUD_FONT } from './hud';
import { LINK_BUTTON_STYLE } from './inspectorPanel';
import type { SheetTab, Step } from './personCard';
import { type PersonSheet, type SheetRow, TAB_NAMES } from './personSheet';

export interface SheetView {
  /** The groups of the open tab, which scroll. */
  readonly page: HTMLElement;
  readonly tabs: HTMLElement;
  /** `turned`: another tab or person, shown from the top. */
  show(sheet: PersonSheet, turned: boolean): void;
}

export interface SheetViewOptions {
  readonly onFollow: (step: Step) => void;
  readonly onTab: (tab: SheetTab) => void;
}

const PAGE_ID = 'person-sheet-page';
const tabId = (tab: SheetTab): string => `person-tab-${tab}`;

const write = (element: HTMLElement, text: string): void => {
  if (element.textContent !== text) element.textContent = text;
};

/** What of a row is there, whatever it says: another shape is built anew. */
const shapeOf = (row: SheetRow): unknown[] => [
  row.label !== undefined,
  row.mark !== undefined,
  row.note !== undefined,
  row.level !== undefined,
  row.raw !== undefined,
  row.go ?? null,
  row.links ?? null,
];
const shapeOfSheet = ({ id, tab, groups }: PersonSheet): string =>
  JSON.stringify([id, tab, groups.map((g) => [g.title ?? null, g.rows.map(shapeOf)])]);

const div = (style: Partial<CSSStyleDeclaration>): HTMLElement => {
  const element = document.createElement('div');
  Object.assign(element.style, style);
  return element;
};

/** Builds one line; the result writes what a line of the same shape says now. */
function createRow(
  row: SheetRow,
  onFollow: (step: Step) => void,
): { readonly element: HTMLElement; write(row: SheetRow): void } {
  const { go } = row;
  const element = go ? document.createElement('button') : document.createElement('div');
  element.dataset['testid'] = go ? 'sheet-link' : 'sheet-row';
  Object.assign(element.style, go ? LINK_BUTTON_STYLE : {}, {
    display: 'flex',
    alignItems: go ? 'center' : 'flex-start',
    gap: '10px',
    boxSizing: 'border-box',
    width: '100%',
    ...(go
      ? { font: `400 15px/1.35 ${HUD_FONT}`, background: 'rgba(232, 234, 246, 0.1)' }
      : { padding: '3px 0' }),
  } satisfies Partial<CSSStyleDeclaration>);
  if (go) {
    (element as HTMLButtonElement).type = 'button';
    element.addEventListener('click', () => onFollow(go));
  }
  const label = div({ flex: '0 0 92px', opacity: '0.7' });
  if (row.label !== undefined) element.append(label);
  const mark = createMark();
  if (row.mark !== undefined) {
    const head = div({ flex: '0 0 20px' });
    head.append(mark.element);
    element.append(head);
  }
  const main = div({ flex: '1', minWidth: '0' });
  const text = div({ whiteSpace: 'pre-line', overflowWrap: 'anywhere' });
  main.append(text);
  const bar = div({ height: '100%', borderRadius: '3px' });
  if (row.level !== undefined) {
    const track = div({
      height: '5px',
      margin: '5px 0 3px',
      borderRadius: '3px',
      background: 'rgba(232, 234, 246, 0.14)',
    });
    track.setAttribute('aria-hidden', 'true');
    track.append(bar);
    main.append(track);
  }
  const note = div({ fontSize: '13px', opacity: '0.72', marginTop: '1px' });
  if (row.note !== undefined) main.append(note);
  const raw = div({ fontSize: '12px', opacity: '0.55', fontVariantNumeric: 'tabular-nums' });
  if (row.raw !== undefined) main.append(raw);
  if (row.links) {
    const buttons = div({ display: 'flex', flexWrap: 'wrap', gap: '8px', margin: '6px 0 4px' });
    for (const link of row.links) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset['testid'] = 'sheet-link';
      Object.assign(button.style, LINK_BUTTON_STYLE, { minWidth: '44px' });
      button.textContent = `${link.name} \u203a`;
      button.addEventListener('click', () => onFollow(link.go));
      buttons.append(button);
    }
    main.append(buttons);
  }
  element.append(main);
  if (go) {
    const arrow = div({ flex: 'none', color: GOLD, fontSize: '20px', lineHeight: '1' });
    arrow.textContent = '\u203a';
    arrow.setAttribute('aria-hidden', 'true');
    element.append(arrow);
  }
  let level = '';
  return {
    element,
    write(next) {
      write(label, next.label ?? '');
      mark.show(next.mark);
      write(text, next.text);
      write(note, next.note ?? '');
      write(raw, next.raw ?? '');
      const percent = Math.round(100 * Math.min(1, Math.max(0, next.level ?? 0)));
      const key = `${percent}:${next.isLow === true}`;
      if (key === level) return;
      level = key;
      bar.style.width = `${percent}%`;
      // Not by the colour alone: the words say it too.
      bar.style.background = next.isLow ? '#e8785a' : GOLD;
    },
  };
}

export function createSheetView({ onFollow, onTab }: SheetViewOptions): SheetView {
  const page = div({
    flex: '1',
    minHeight: '0',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    touchAction: 'pan-y',
    padding: '4px 14px 20px',
    font: `400 15px/1.4 ${HUD_FONT}`,
  });
  page.id = PAGE_ID;
  page.dataset['testid'] = 'sheet-page';
  page.setAttribute('role', 'tabpanel');
  page.tabIndex = 0;

  const tabs = div({
    flex: 'none',
    display: 'flex',
    borderTop: '1px solid rgba(232, 234, 246, 0.14)',
  });
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'What to read');
  let shown: PersonSheet | null = null;
  const buttons = new Map<SheetTab, HTMLButtonElement>();
  for (const [tab, name] of Object.entries(TAB_NAMES) as [SheetTab, string][]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = tabId(tab);
    button.textContent = name;
    button.dataset['testid'] = `sheet-tab-${tab}`;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', PAGE_ID);
    Object.assign(button.style, BUTTON_STYLE, {
      flex: '1',
      minWidth: '44px',
      minHeight: '52px',
      font: `600 14px/1 ${HUD_FONT}`,
    } satisfies Partial<CSSStyleDeclaration>);
    button.addEventListener('click', () => onTab(tab));
    buttons.set(tab, button);
    tabs.append(button);
  }
  // As tabs are used by keyboard: the arrows go from one to the next.
  tabs.addEventListener('keydown', (e) => {
    if (!shown) return;
    const all = shown.tabs;
    const at = all.indexOf(shown.tab);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[e.key];
    const next = to === undefined ? undefined : all[(to + all.length) % all.length];
    if (next === undefined) return;
    e.preventDefault();
    onTab(next);
    buttons.get(next)?.focus();
  });
  const showTabs = ({ tab: open, tabs: there }: PersonSheet): void => {
    for (const [tab, button] of buttons) {
      const isOpen = tab === open;
      button.style.display = there.includes(tab) ? 'block' : 'none';
      button.setAttribute('aria-selected', String(isOpen));
      button.tabIndex = isOpen ? 0 : -1;
      button.style.color = isOpen ? GOLD : 'inherit';
      button.style.boxShadow = isOpen ? `inset 0 3px 0 ${GOLD}` : 'none';
    }
    page.setAttribute('aria-labelledby', tabId(open));
  };

  let shape = '';
  let rows: ReturnType<typeof createRow>[] = [];
  const build = (sheet: PersonSheet): void => {
    const hadFocus = page.contains(document.activeElement);
    rows = [];
    page.replaceChildren(
      ...sheet.groups.map((group, i) => {
        const isOn = group.title === undefined && i > 0;
        const section = div({
          padding: '10px 0 2px',
          borderTop: isOn ? '1px solid rgba(232, 234, 246, 0.14)' : 'none',
          marginTop: isOn ? '8px' : '0',
        });
        if (group.title !== undefined) {
          const heading = document.createElement('h3');
          heading.textContent = group.title;
          Object.assign(heading.style, {
            margin: '0 0 6px',
            font: `600 13px/1.2 ${HUD_FONT}`,
            color: GOLD,
          } satisfies Partial<CSSStyleDeclaration>);
          section.append(heading);
        }
        const list = div({ display: 'flex', flexDirection: 'column', gap: '6px' });
        for (const row of group.rows) {
          const made = createRow(row, onFollow);
          rows.push(made);
          list.append(made.element);
        }
        section.append(list);
        return section;
      }),
    );
    // What had it is gone.
    if (hadFocus) page.focus({ preventScroll: true });
  };
  return {
    page,
    tabs,
    show(sheet, turned) {
      const next = shapeOfSheet(sheet);
      if (next !== shape) build(sheet);
      shape = next;
      for (const [i, row] of sheet.groups.flatMap((g) => g.rows).entries()) rows[i]?.write(row);
      if (turned) {
        page.scrollTop = 0;
        showTabs(sheet);
      }
      shown = sheet;
    },
  };
}
