/**
 * Just enough of a page to press the buttons of `src/ui` without a browser: elements with styles,
 * attributes and children, events that go down and up the tree, focus. No layout, no parsing.
 */

import { vi } from 'vitest';

interface FakeEvent {
  readonly type: string;
  readonly target: FakeElement;
  readonly [key: string]: unknown;
}
type Listener = (e: FakeEvent) => void;

class FakeTarget {
  readonly listeners: { type: string; fn: Listener; capture: boolean }[] = [];
  addEventListener(type: string, fn: Listener, options?: unknown): void {
    this.listeners.push({ type, fn, capture: options === true });
  }
  removeEventListener(type: string, fn: Listener): void {
    const i = this.listeners.findIndex((l) => l.type === type && l.fn === fn);
    if (i >= 0) this.listeners.splice(i, 1);
  }
}

export class FakeElement extends FakeTarget {
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  textContent = '';
  innerHTML = '';
  readonly #found = new Map<string, FakeElement[]>();

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  append(...children: FakeElement[]): void {
    for (const child of children) {
      child.parent = this;
      this.children.push(child);
    }
  }
  replaceChildren(...children: FakeElement[]): void {
    this.children = [];
    this.append(...children);
  }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
  }
  contains(other: FakeElement | null): boolean {
    for (let at = other; at; at = at.parent) if (at === this) return true;
    return false;
  }
  /** What `innerHTML` made: always the same two. */
  querySelectorAll(selector: string): FakeElement[] {
    const found = this.#found.get(selector) ?? [new FakeElement(), new FakeElement()];
    this.#found.set(selector, found);
    return found;
  }
  /** Events the code under test makes itself. */
  readonly dispatched: { readonly type: string; readonly [key: string]: unknown }[] = [];
  dispatchEvent(e: { readonly type: string }): void {
    this.dispatched.push(e);
  }
  animate(): void {}
  focus(): void {
    page.activeElement = this;
  }
}

const page = { activeElement: null as FakeElement | null };

export interface FakePage {
  readonly body: FakeElement;
  /** The element with this test id, wherever it is. */
  find(testid: string): FakeElement;
  /** Whether it and all it is in are displayed. */
  isShown(testid: string): boolean;
  /** A finger or mouse goes down and up on it, then its click. */
  tap(target: FakeElement | string): void;
  /** False if it was stopped on its way to the target. */
  send(type: string, target: FakeElement, more?: object): boolean;
  readonly focused: FakeElement | null;
}

/** Puts an empty page in place of the browser's until the test ends. */
export function createFakePage(): FakePage {
  const body = new FakeElement();
  const win = new FakeTarget();
  page.activeElement = null;
  vi.stubGlobal('document', {
    body,
    createElement: () => new FakeElement(),
    get activeElement() {
      return page.activeElement;
    },
  });
  vi.stubGlobal(
    'PointerEvent',
    class {
      constructor(
        readonly type: string,
        init: object,
      ) {
        Object.assign(this, init);
      }
    },
  );
  vi.stubGlobal(
    'window',
    Object.assign(win, {
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      matchMedia: () => ({ matches: false }),
    }),
  );
  const all = (from: FakeElement): FakeElement[] => [from, ...from.children.flatMap(all)];
  const find = (testid: string): FakeElement => {
    const found = all(body).find((e) => e.dataset['testid'] === testid);
    if (!found) throw new Error(`No ${testid} on the page`);
    return found;
  };
  const send = (type: string, target: FakeElement, more: object = {}): boolean => {
    let isStopped = false;
    const event = { type, target, ...more, stopPropagation: () => (isStopped = true) };
    const up: FakeTarget[] = [];
    for (let at: FakeElement | null = target; at; at = at.parent) up.push(at);
    const run = (on: FakeTarget, capture: boolean): void => {
      if (isStopped) return;
      for (const l of [...on.listeners]) {
        if (l.type === type && l.capture === capture) l.fn(event);
      }
    };
    run(win, true);
    const hasArrived = !isStopped;
    for (const on of [...up, win]) run(on, false);
    return hasArrived;
  };
  return {
    body,
    find,
    isShown(testid) {
      for (let at: FakeElement | null = find(testid); at; at = at.parent) {
        if (at.style['display'] === 'none') return false;
      }
      return true;
    },
    tap(target) {
      const element = typeof target === 'string' ? find(target) : target;
      send('pointerdown', element, { pointerId: 1 });
      send('pointerup', element, { pointerId: 1 });
      send('click', element);
    },
    send,
    get focused() {
      return page.activeElement;
    },
  };
}
