/** Forgetting (M5-32): an event stays while something living refers to it. */

import type { ChronicleEvent, EventId } from '../../shared/chronicle';
import { eventWeight } from './events';
import { CHRONICLE } from './params';

/**
 * What a system still refers to. After a sweep it has to let go of whatever is not in the chronicle
 * any more (as `forgetEvents` does for the people). Ids of events that are gone are passed over.
 */
export interface EventRoots {
  /** May go when there is too much: the lightest first, then the oldest. */
  readonly remembered: Iterable<EventId>;
  /** Never goes. Its number has to be bounded by how many live. */
  readonly held: Iterable<EventId>;
}

/**
 * The events that stay: what `roots` name and the direct cause of each, one step and no further, at
 * most `keep` of them. A cause that is gone becomes null. The same array if nothing changes.
 */
export function sweepEvents(
  events: readonly ChronicleEvent[],
  roots: readonly EventRoots[],
  keep: number = CHRONICLE.keep,
): readonly ChronicleEvent[] {
  const held = new Set<EventId>();
  const named = new Set<EventId>();
  for (const r of roots) {
    for (const id of r.held) held.add(id);
    for (const id of r.remembered) named.add(id);
  }
  const stay = new Set<EventId>();
  for (const e of events) {
    if (!named.has(e.id) && !held.has(e.id)) continue;
    stay.add(e.id);
    if (e.cause !== null) stay.add(e.cause);
  }
  let kept = events.filter((e) => stay.has(e.id));
  if (kept.length > keep) {
    const light = kept
      .filter((e) => !held.has(e.id))
      .map((e) => ({ id: e.id, tick: e.tick, weight: eventWeight(e) }))
      .sort((a, b) => a.weight - b.weight || a.tick - b.tick || a.id - b.id);
    for (const { id } of light.slice(0, kept.length - keep)) stay.delete(id);
    kept = kept.filter((e) => stay.has(e.id));
  }
  let changed = kept.length < events.length;
  const linked = kept.map((e) => {
    if (e.cause === null || stay.has(e.cause)) return e;
    changed = true;
    return Object.freeze({ ...e, cause: null });
  });
  return changed ? linked : events;
}
