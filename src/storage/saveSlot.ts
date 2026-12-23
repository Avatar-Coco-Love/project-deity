/**
 * The saved world of this tab (M4-05): loads it, keeps it up to date and never harms one it could
 * not read. No DOM: the caller passes the time and says when the page is hidden. See
 * docs/ARCHITECTURE.md, "Save system".
 */

import { type SaveData, type SaveSource, captureSave, readSave, sameSave } from '../sim/save';
import type { SaveStore } from './saveStore';

/** Real time between two saves of a running world (ms). */
export const AUTOSAVE_MS = 10_000;
/** The game starts without the saved world when it has not been read after this long (ms). */
export const LOAD_TIMEOUT_MS = 5000;

export type SaveSlotState =
  /** Not read yet: nothing is written. */
  | 'loading'
  /** Progress is saved. */
  | 'saving'
  /** Nothing could be written yet, or the last write failed or hangs; it is tried again. */
  | 'failing'
  /** Another tab took the slot over: this one has stopped saving. */
  | 'taken'
  /** There is or may be a save that this session cannot use, so it leaves the slot alone. */
  | 'unreadable'
  | 'newer'
  | 'unavailable';

export interface SaveSlot {
  readonly state: SaveSlotState;
  /** Reads the slot, once. Null: no world to go on with, for the reason in `state`. Never rejects. */
  load(): Promise<SaveData | null>;
  /** Saves when it is time and something changed. Call it every frame of the running game. */
  update(nowMs: number, source: SaveSource): void;
  /** Saves now if something changed: the page may be gone in a moment. */
  flush(source: SaveSource): void;
  /**
   * Puts `save` in the slot in place of what is there, on the player's word only. From the call on
   * this session saves nothing more, unless it fails (false: the slot is as it was).
   */
  replace(save: SaveData): Promise<boolean>;
  /** For the debug hook. */
  readonly stats: { readonly writes: number; readonly captureMs: number; readonly loadMs: number };
}

/** Whether this address uses the slot. Sessions for trying things out leave it alone. */
export function usesSaveSlot(search: string): boolean {
  const q = new URLSearchParams(search);
  return !q.has('seed') && !q.has('tick') && q.get('fog') !== '0' && q.get('save') !== '0';
}

function newToken(): string {
  return [...crypto.getRandomValues(new Uint32Array(3))].map((n) => n.toString(36)).join('-');
}

export function createSaveSlot(store: SaveStore): SaveSlot {
  const token = newToken();
  let state: SaveSlotState = 'loading';
  /** The player starts a new world: the old one must not come back. */
  let closed = false;
  /** What the last write holds, null if it failed. */
  let written: SaveSource | null = null;
  let lastMs: number | null = null;
  /** The owner found where the slot could only be read: this tab may still take it from that one. */
  let from: string | undefined;
  let serial = 0;
  let answered = 0;
  const stats = { writes: 0, captureMs: 0, loadMs: 0 };

  const write = (source: SaveSource): void => {
    if (written && sameSave(written, source)) return;
    written = source;
    const n = ++serial;
    const t0 = performance.now();
    const done = store.write(token, captureSave(source)).then((owner) => {
      if (owner === token) return true;
      return owner === undefined || owner === from ? store.take(token, from) : false;
    });
    stats.captureMs = performance.now() - t0;
    done.then(
      (mine) => {
        answered = Math.max(answered, n);
        stats.writes++;
        from = undefined;
        if (!mine) state = 'taken';
        else if (n === serial && state === 'failing') state = 'saving';
      },
      (err: unknown) => {
        answered = Math.max(answered, n);
        console.warn('[save] not saved', err);
        // A later write holds more, and answers for itself.
        if (n !== serial) return;
        written = null;
        if (state === 'saving') state = 'failing';
      },
    );
  };
  const active = (): boolean => !closed && (state === 'saving' || state === 'failing');

  return {
    get state() {
      return state;
    },
    async load() {
      const t0 = performance.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const { save: raw, owner } = await Promise.race([
          store.claim(token),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('loading takes too long')), LOAD_TIMEOUT_MS);
          }),
        ]);
        stats.loadMs = performance.now() - t0;
        if (owner !== token) from = owner;
        const usable = owner === token ? 'saving' : 'failing';
        if (raw === undefined) {
          state = usable;
          return null;
        }
        const reading = readSave(raw);
        if (reading.kind === 'ok') {
          state = usable;
          return reading.save;
        }
        state = reading.kind;
        console.warn(
          `[save] the saved world is ${reading.kind}`,
          reading.kind === 'unreadable' ? reading.why : '',
        );
      } catch (err) {
        state = 'unavailable';
        console.warn('[save] storage is not available', err);
      } finally {
        clearTimeout(timer);
      }
      return null;
    },
    update(nowMs, source) {
      if (!active()) return;
      lastMs ??= nowMs;
      if (nowMs - lastMs < AUTOSAVE_MS) return;
      lastMs = nowMs;
      // Storage that hangs gets no pile of writes to work off.
      if (answered < serial) state = 'failing';
      else write(source);
    },
    flush(source) {
      if (active()) write(source);
    },
    async replace(save) {
      closed = true;
      try {
        // Another token: whatever this session still has under way ends up beside the slot.
        await store.replace(newToken(), save);
        return true;
      } catch (err) {
        console.warn('[save] the new world is not stored', err);
        closed = false;
        written = null;
        return false;
      }
    },
    stats,
  };
}
