import { describe, expect, it } from 'vitest';
import { Author, type ChronicleEvent, EventKind } from '../../src/shared/chronicle';
import { type Guidance, GUIDE_STEPS, NEW_GUIDANCE } from '../../src/shared/guidance';
import { FAITH_UNITS, Plea, type Sim, type SimView } from '../../src/sim';
import {
  GuideFlow,
  READ_MS,
  type GuideScreen,
  strongestIn,
  wonVillage,
} from '../../src/ui/guideFlow';
import { begun, planOf, worldOf } from '../support/openingWorld';

const world = worldOf('deity', 64);
const plan = planOf(world, 'deity');
const newGame = (): Sim => begun(world, 'deity', plan);
const start = newGame().getView();
const oda = start.believer as NonNullable<SimView['believer']>;
const village = start.settlements[0] as SimView['settlements'][number];
const name = start.people.persons.find((p) => p.id === oda)?.name ?? '';

/** The same world after a shower was sent, and later, when somebody has told of it. */
const { rained, told } = (() => {
  const sim = newGame();
  sim.enqueue({ type: 'CastMiracle', miracle: 'rain', target: plan.place.home });
  const hasRained = (): boolean =>
    sim.getView().chronicle.events.some((e) => e.kind === EventKind.Rain);
  while (!hasRained()) sim.tick();
  const rained = sim.getView();
  const hasTold = (): boolean =>
    sim.getView().people.persons.some((p) => p.id !== oda && p.beliefs.some((b) => b.from));
  for (let i = 0; i < 6000 && !hasTold(); i++) sim.tick();
  return { rained, told: sim.getView() };
})();

/** A player: every call is a frame, a tenth of a second after the last. */
function player(saved: Guidance = NEW_GUIDANCE) {
  const guide = new GuideFlow(saved);
  let nowMs = 1000;
  const frame = (view: SimView, now: Partial<GuideScreen> = {}): string | null => {
    nowMs += 100;
    const { card = null, isOn = true } = now;
    // The line is read unless a card covers it.
    const isLineShown = guide.line !== null && card === null;
    guide.update(view, { nowMs, isOn, isLineShown, card, canSee: () => true, ...now });
    return guide.line?.text ?? null;
  };
  const frames = (ms: number, view: SimView, now: Partial<GuideScreen> = {}): string | null => {
    for (let t = 0; t < ms; t += 100) frame(view, now);
    return guide.line?.text ?? null;
  };
  return { guide, frame, frames };
}
const odasCard = { card: { person: oda, story: null } };

const event = (kind: EventKind, by: Author, more: Partial<ChronicleEvent> = {}) =>
  ({
    ...{ id: 9000, tick: start.tick + 50, kind, by, at: null, who: [village.id] },
    ...{ numbers: [], cause: null, ...more },
  }) as ChronicleEvent;
const withEvent = (view: SimView, e: ChronicleEvent, more: Partial<SimView> = {}): SimView => ({
  ...view,
  chronicle: { ...view.chronicle, events: [...view.chronicle.events, e] },
  ...more,
});

describe('the first minutes (M5-45)', () => {
  it('go from one line to the next, each gone once it is done', () => {
    const { guide, frame, frames } = player();
    expect(frame(start)).toContain(`${name} is calling you`);
    expect(guide.line).toMatchObject({ target: { person: oda }, powers: [] });
    expect(frames(60_000, start)).toContain('Tap him');
    // The card opens and is closed at once: the line says what stands on it.
    frame(start, odasCard);
    expect(frames(300, start)).toContain(`${name} prays for rain`);
    expect(guide.line).toMatchObject({ target: { at: village.home }, powers: ['rain'] });
    expect(frames(READ_MS + 300, start)).toMatch(/You can help .* Rain \(20 faith\)/);
    expect(guide.line).toMatchObject({ target: { at: village.home }, powers: ['rain'] });
    expect(frames(60_000, start)).toContain('You can help');
    expect(frames(300, rained)).toContain('You sent the rain');
    expect(guide.line).toMatchObject({ target: null, powers: [] });
    // Nobody has told it yet, then somebody has.
    expect(frames(READ_MS + 300, rained)).toContain('Soon they will talk about you');
    expect(frames(300, told)).toContain('Word of you spreads');
    const { person } = guide.line?.target as { person: typeof oda };
    const story = guide.storyOf(person);
    const belief = told.people.persons
      .find((p) => p.id === person)
      ?.beliefs.find((b) => b.event === story);
    expect(belief?.from).not.toBeNull();
    expect(person).not.toBe(oda);
    frame(told, { card: { person, story } });
    expect(frames(300, told)).toContain('Tap the clock');
    guide.finish('time');
    expect(frames(300, told)).toBeNull();
    expect(guide.saved).toEqual({ done: GUIDE_STEPS, isWonSeen: false });
  });

  it('count what they pray for as read on the card too, but not in passing', () => {
    const { guide, frames } = player();
    frames(READ_MS / 2, start, odasCard);
    expect(guide.saved.done).toEqual(['look']);
    frames(READ_MS / 2 + 300, start, odasCard);
    expect(guide.saved.done).toEqual(['look', 'prayer']);
    expect(frames(300, start)).toContain('You can help');
  });

  it('skip what the player did early, whatever the order', () => {
    const { guide, frames } = player();
    guide.finish('time');
    // The rain came before anybody was tapped.
    expect(frames(300, rained)).toContain('You sent the rain');
    expect(guide.saved.done).toEqual(['prayer', 'help', 'time']);
    expect(frames(READ_MS + 300, rained)).toContain(`${name} is calling you`);
    const listener = told.people.persons.find((p) => p.beliefs.some((b) => b.from !== null));
    const story = listener?.beliefs.find((b) => b.from !== null)?.event ?? null;
    frames(300, told, { card: { person: listener?.id ?? oda, story } });
    expect(guide.saved.done).toEqual(['prayer', 'help', 'word', 'time']);
    frames(300, told, odasCard);
    expect(frames(300, told)).toBeNull();
  });

  it('go on in the middle after loading, and never come back', () => {
    const before = player();
    before.frames(READ_MS + 600, start, odasCard);
    const saved = structuredClone(before.guide.saved);
    expect(player(saved).frames(300, start)).toContain('You can help');
    // Answered in the last moment before the page was closed.
    expect(player(saved).frames(300, rained)).toContain('You sent the rain');
    const all = { done: GUIDE_STEPS, isWonSeen: false };
    expect(player(all).frames(300, start)).toBeNull();
  });

  it('say nothing while switched off, take note, and go on when switched on again', () => {
    const { guide, frames } = player();
    const isOff = { isOn: false };
    expect(frames(READ_MS + 600, start, isOff)).toBeNull();
    expect(guide.line).toBeNull();
    frames(300, start, { ...isOff, ...odasCard });
    expect(guide.saved.done).toEqual(['look']);
    expect(frames(300, start)).toContain('prays for rain');
    frames(300, rained, isOff);
    expect(guide.saved.done).toEqual(['look', 'prayer', 'help']);
    expect(frames(300, rained)).toContain('Soon they will talk');
  });

  it('say so when nature helped', () => {
    const mercy = withEvent(start, event(EventKind.DrySpellOver, Author.Nature));
    expect(player().frames(300, mercy)).toContain('not your doing');
    // The need went without a word: nobody is praised for it.
    const sky = { ...village.sky, dry: null };
    const gone = { ...start, settlements: [{ ...village, sky }] };
    expect(player().frames(300, gone)).toContain('no longer in need');
  });

  it('wait for the way to be open, not for one dab', () => {
    const cutOff = { since: 0, brought: 40, at: { x: 1, y: 0, z: 0 }, to: { x: 1, y: 0, z: 0 } };
    const prayer = event(EventKind.Prayed, Author.People, {
      ...{ id: 8000 as ChronicleEvent['id'], who: [oda, village.id], numbers: [Plea.Way] },
    });
    const events = [...start.chronicle.events.filter((e) => e.kind !== EventKind.Prayed), prayer];
    const [open] = start.prayers;
    const cut: SimView = {
      ...start,
      chronicle: { ...start.chronicle, events },
      settlements: [{ ...village, cutOff, sky: { ...village.sky, dry: null } }],
      prayers: open ? [{ ...open, event: prayer.id, need: Plea.Way }] : [],
    };
    const { guide, frames } = player({ done: ['look', 'prayer'], isWonSeen: false });
    expect(frames(300, cut)).toContain('steep ground');
    expect(guide.line).toMatchObject({ target: { at: cutOff.at } });
    expect([...(guide.line?.powers ?? [])].sort()).toEqual(['lowerLand', 'raiseLand']);
    const at = { x: 0, y: 1, z: 0 };
    const dabbed = withEvent(cut, event(EventKind.LandLowered, Author.God), {
      settlements: [{ ...village, cutOff: { ...cutOff, at } }],
    });
    expect(frames(300, dabbed)).toContain('steep ground');
    expect(guide.line).toMatchObject({ target: { at } });
    const opened = withEvent(cut, event(EventKind.WayOpened, Author.God));
    expect(frames(300, opened)).toContain('You opened the way');
  });

  it('go on helping after a prayer went unanswered, and tell when faith is short', () => {
    const { frames } = player({ done: ['look', 'prayer'], isWonSeen: false });
    expect(frames(300, { ...start, prayers: [] })).toContain(`${name} still needs help`);
    const faith = { ...start.faith, units: 5 * FAITH_UNITS };
    expect(frames(300, { ...start, faith })).toContain('Help costs 20 faith');
    // Rain that falls and is not over: nothing to do but watch.
    const sky = { ...village.sky, storm: start.tick };
    expect(frames(300, { ...start, settlements: [{ ...village, sky }] })).toBeNull();
  });

  it('are silent without a believer, and once they are dead', () => {
    expect(player().frames(300, { ...start, believer: null })).toBeNull();
    const persons = start.people.persons.filter((p) => p.id !== oda);
    const { guide, frames } = player();
    expect(frames(300, { ...start, people: { ...start.people, persons } })).toBeNull();
    expect(guide.saved).toBe(NEW_GUIDANCE);
  });

  it('point at nobody who is under the fog, and stay with whom they named', () => {
    const { guide, frames } = player({ done: ['look', 'prayer', 'help'], isWonSeen: false });
    expect(frames(300, told, { canSee: () => false })).toContain('Soon they will talk');
    const first = frames(300, told);
    // Others hear of it: the line does not jump from one to the other.
    const { person } = guide.line?.target as { person: typeof oda };
    const mine = told.people.persons.find((p) => p.id === person);
    const all = told.people.persons.map((p) =>
      p.id === oda ? p : { ...p, beliefs: mine?.beliefs ?? [] },
    );
    expect(frames(1000, { ...told, people: { ...told.people, persons: all } })).toBe(first);
  });

  it('spare the player a notice that says the same, only while they say it', () => {
    const { guide } = player();
    const prayed = start.chronicle.events.find((e) => e.kind === EventKind.Prayed);
    const rain = rained.chronicle.events.find((e) => e.kind === EventKind.Rain);
    if (!prayed || !rain) throw new Error('no prayer');
    expect(guide.covers(prayed, start, true)).toBe(true);
    expect(guide.covers(rain, rained, true)).toBe(true);
    expect(guide.covers(prayed, start, false)).toBe(false);
    expect(guide.covers({ ...prayed, who: [1 as typeof oda, village.id] }, start, true)).toBe(
      false,
    );
    guide.finish('help');
    expect(guide.covers(prayed, start, true)).toBe(false);
  });
});

describe('the village is won (M5-45)', () => {
  const won = { ...start, settlements: [{ ...village, won: start.tick }] };

  it('waits to be told until it was seen, also after loading, and only once', () => {
    expect(wonVillage(start, NEW_GUIDANCE)).toBeNull();
    const { guide } = player();
    expect(wonVillage(won, guide.saved)?.id).toBe(village.id);
    expect(wonVillage(won, structuredClone(guide.saved))?.id).toBe(village.id);
    guide.wonSeen();
    expect(wonVillage(won, structuredClone(guide.saved))).toBeNull();
    // It has nothing to do with how far the hints are.
    expect(guide.saved.done).toEqual([]);
  });

  it('is not said of people who came to the god by themselves', () => {
    const newcomers = { ...start, settlements: [{ ...village, won: village.founded }] };
    expect(wonVillage(newcomers, NEW_GUIDANCE)).toBeNull();
    expect(wonVillage({ ...won, believer: null }, NEW_GUIDANCE)).toBeNull();
  });

  it('names what they feel most', () => {
    const feelings = start.feelings.map((f) => ({ ...f, love: 5, fear: 40, awe: 10 }));
    expect(strongestIn(village, { feelings })).toBe('fear');
  });
});
