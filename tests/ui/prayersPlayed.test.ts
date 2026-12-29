import { expect, it } from 'vitest';
import type { EntityId } from '../../src/shared/types';
import {
  type EventId,
  Plea,
  type SettlementView,
  type SimView,
  TICKS_PER_DAY,
  findEvent,
} from '../../src/sim';
import { toldPrayer } from '../../src/ui/personCard';
import { begun, planOf, worldOf } from '../support/openingWorld';

/** Whether what they prayed for came to pass between two states of their village, by its state alone. */
function hasHelp(need: Plea, before: SettlementView, now: SettlementView): boolean {
  if (need === Plea.Way) return before.cutOff !== null && now.cutOff === null;
  if (need === Plea.Lost) return before.lost !== null && now.lost === null;
  if (need === Plea.Wood) return before.cold !== null && now.cold === null;
  const [was, is] = [before.sky, now.sky];
  return (was.dry !== null && is.dry === null) || (was.rain === null && is.rain !== null);
}

const DAYS = 8;
const count = { came: 0, nothing: 0, together: 0, forgotten: 0 };
const needs = new Set<Plea>();

/**
 * Held against what the sim did when a prayer closed (M5-09), not against its events. The god sends
 * rain at another moment of the prayers in every world, sometimes too late, sometimes never.
 */
it.each([1, 2, 5, 7])('seed %i: what is said of a prayer is what became of it', (seed) => {
  const world = worldOf(seed, 24);
  const plan = planOf(world, seed);
  const sim = begun(world, seed, plan);
  const truth = new Map<EventId, 'came' | 'nothing'>();
  let last: SimView = sim.getView();
  const endOf = (id: EventId, view: SimView): string | null => {
    const own = findEvent(view.chronicle, id);
    if (!own) return null;
    const { text } = toldPrayer(own, view);
    if (text.startsWith('Prays ')) return 'open';
    return text.endsWith(', and it came.')
      ? 'came'
      : text.endsWith(', and nothing came.')
        ? 'nothing'
        : 'unknown';
  };
  for (let i = 0; i < DAYS * TICKS_PER_DAY; i++) {
    // By turns: once somebody has asked twice, after some hours, and too late.
    const asked = last.prayers.filter((p) => p.need === Plea.Water);
    const said = asked[0] && findEvent(last.chronicle, asked[0].event)?.tick;
    const isTwice = new Set(asked.map((p) => p.person)).size < asked.length;
    const hours = [Infinity, 7, 30][(count.came + seed) % 3] ?? 0;
    const isDue = said !== undefined && last.tick - said >= (hours / 24) * TICKS_PER_DAY;
    if (i % 20 === 0 && (isTwice || isDue)) {
      const rain = { type: 'CastMiracle', miracle: 'rain', target: plan.place.home } as const;
      if (sim.check(rain) === null) sim.enqueue(rain);
    }
    sim.tick();
    const view = sim.getView();
    const open = new Set(view.prayers.map((p) => p.event));
    const closed = last.prayers.filter((p) => !open.has(p.event));
    const people = new Set<EntityId>(closed.map((p) => p.person));
    if (closed.length > people.size) count.together++;
    for (const p of closed) {
      const before = last.settlements.find((s) => s.id === p.settlement);
      const now = view.settlements.find((s) => s.id === p.settlement);
      if (!before || !now) throw new Error('no village');
      const end = hasHelp(p.need, before, now) ? 'came' : 'nothing';
      // Before its day is over only help can close it.
      if (end === 'nothing') expect(view.tick).toBeGreaterThanOrEqual(p.until);
      truth.set(p.event, end);
      expect(endOf(p.event, view)).toBe(end);
      count[end]++;
      needs.add(p.need);
    }
    for (const id of open) if (i % 500 === 0) expect(endOf(id, view)).toBe('open');
    last = view;
    if (i % (TICKS_PER_DAY / 2) !== 0) continue;
    for (const [id, end] of truth) {
      const told = endOf(id, view);
      if (told === null || told === 'unknown') count.forgotten++;
      else expect(told).toBe(end);
    }
  }
});

it('and every way for one to end was met', () => {
  expect(count.came).toBeGreaterThan(3);
  expect(count.nothing).toBeGreaterThan(3);
  // Two of the same person closed by one rain.
  expect(count.together).toBeGreaterThan(0);
  // What nobody remembers any more is left open, not guessed.
  expect(count.forgotten).toBeGreaterThan(0);
  expect(needs.size).toBeGreaterThan(1);
});
