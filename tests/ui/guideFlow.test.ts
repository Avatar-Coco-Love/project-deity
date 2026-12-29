import { describe, expect, it } from 'vitest';
import { Author, type ChronicleEvent, EventKind } from '../../src/shared/chronicle';
import { type Guidance, GUIDE_STEPS, NEW_GUIDANCE } from '../../src/shared/guidance';
import { FAITH_UNITS, type Person, Plea, type Sim, type SimView, woodPlaceOf } from '../../src/sim';
import {
  GuideFlow,
  READ_MS,
  type GuideScreen,
  WORD_WAIT_MS,
  strongestIn,
  wonVillage,
} from '../../src/ui/guideFlow';
import { HandRest, isPointing } from '../../src/ui/guideHand';
import { HandFlow } from '../../src/ui/handFlow';
import { prayerNotice } from '../../src/ui/personCard';
import { powerOffers } from '../../src/ui/powers';
import { begun, planOf, worldOf } from '../support/openingWorld';

const world = worldOf(3, 64);
const plan = planOf(world, 3);
const newGame = (): Sim => begun(world, 3, plan);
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

describe('somebody who is lost (M5-58)', () => {
  const world = worldOf(1, 64);
  const plan = planOf(world, 8);
  const sim = begun(world, 8, plan);
  const start = sim.getView();
  const lost = start.settlements[0]?.lost;
  const person = start.people.persons.find((p) => p.id === lost?.person);
  if (!lost || !person) throw new Error('nobody is lost');
  const { believer } = start;

  it('is named and pointed at; in the hand the mark is at home; at last the answer is told', () => {
    const { guide, frame, frames } = player();
    frame(start, { card: { person: believer as typeof oda, story: null } });
    expect(frames(300, start)).toContain(`prays for ${person.name}, who`);
    expect(guide.line).toMatchObject({ target: { person: person.id }, powers: [] });
    expect(frames(READ_MS + 300, start)).toMatch(new RegExp(`Find ${person.name}. Hold h`));
    expect(guide.line).toMatchObject({ target: { person: person.id }, powers: [] });
    sim.enqueue({ type: 'LiftPerson', person: person.id });
    sim.tick();
    expect(frames(300, sim.getView())).toContain(`Carry ${person.name} to the huts`);
    expect(guide.line).toMatchObject({ target: { at: plan.place.home } });
    // Let go too early: they are still to be brought home.
    sim.enqueue({ type: 'SetDownPerson', position: null });
    sim.tick();
    expect(frames(300, sim.getView())).toContain('Find');
    sim.enqueue({ type: 'LiftPerson', person: person.id });
    sim.enqueue({ type: 'SetDownPerson', position: plan.place.home });
    sim.tick();
    expect(frames(300, sim.getView())).toContain(`You carried ${person.name} home`);
    expect(guide.line).toMatchObject({ target: null });
    expect(guide.saved.done).toContain('help');
  });

  it('who found home alone is told so, also when nobody prays for it any more', () => {
    const sim = begun(world, 8, plan);
    const { frame, frames } = player();
    const notices: (string | undefined)[] = [];
    sim.on('EventRecorded', ({ event }) => {
      notices.push(prayerNotice(event, sim.getView())?.text);
    });
    frame(sim.getView(), { card: { person: believer as typeof oda, story: null } });
    while (sim.getView().settlements[0]?.lost) sim.tick();
    expect(frames(300, sim.getView())).toContain('found home alone, it was not your doing');
    expect(notices).toContain(`${person.name} was lost and has found the way home.`);
  });
});

describe('a cold hearth (M5-59)', () => {
  it('tells how a tree gets to the store, and what came of it', () => {
    const plan = planOf(world, 1);
    const sim = begun(world, 1, plan);
    const { believer } = sim.getView();
    const { guide, frame, frames } = player();
    frame(sim.getView(), { card: { person: believer as typeof oda, story: null } });
    expect(frames(300, sim.getView())).toMatch(/firewood|wood/);
    expect(frames(READ_MS + 300, sim.getView())).toContain('Hold a tree until it rises');
    expect(guide.line).toMatchObject({ powers: [] });
    const [tree] = world
      .treesNear(plan.place.home, 200)
      .filter((t) => sim.check({ type: 'LiftTree', tree: t.cell }) === null);
    const [layout] = sim.getView().layouts;
    if (!tree || !layout) throw new Error('no tree');
    sim.enqueue({ type: 'LiftTree', tree: tree.cell });
    sim.tick();
    expect(frames(300, sim.getView())).toContain('Carry the tree to the store');
    sim.enqueue({ type: 'SetDownTree', position: woodPlaceOf(layout) });
    sim.tick();
    expect(frames(300, sim.getView())).toMatch(/tree|wood/);
    expect(guide.saved.done).toContain('help');
  });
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
    // Nobody has told it yet: meanwhile time can be made to run. Then somebody has.
    expect(frames(READ_MS + 300, rained)).toContain('Tap the clock');
    expect(frames(300, told)).toContain('Word of you spreads');
    const { person } = guide.line?.target as { person: typeof oda };
    const story = guide.storyOf(person, told);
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
    expect(frames(300, rained)).toContain('Tap the clock');
    guide.finish('time');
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
    const { guide, frames } = player({ done: ['look', 'prayer'], isWonSeen: false });
    expect(frames(300, { ...start, prayers: [] })).toContain(`${name} still needs help`);
    const faith = { ...start.faith, units: 5 * FAITH_UNITS };
    expect(frames(300, { ...start, faith })).toContain('Help costs 20 faith');
    expect(guide.line?.powers).toEqual([]);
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
    const { guide, frames } = player({
      done: ['look', 'prayer', 'help', 'time'],
      isWonSeen: false,
    });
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

  describe('where nearly all saw it themselves and nobody is told', () => {
    const rain = rained.chronicle.events.find((e) => e.kind === EventKind.Rain) as ChronicleEvent;
    const saw = {
      ...{ event: rain.id, reading: 0, certainty: 80, from: null, hops: 0, tick: rain.tick },
      ...{ grown: 0, why: 0 },
    } as Person['beliefs'][number];
    const own = (persons: readonly Person[], of: (p: Person) => Person['beliefs']): SimView => ({
      ...rained,
      people: { ...rained.people, persons: persons.map((p) => ({ ...p, beliefs: of(p) })) },
    });
    const { persons } = rained.people;
    const all = own(persons, () => [saw]);
    const helped: Guidance = { done: ['look', 'prayer', 'help'], isWonSeen: false };

    it('goes on to the time, and then to somebody who saw it', () => {
      const { guide, frame, frames } = player(helped);
      expect(frames(60_000, all)).toContain('Tap the clock');
      guide.finish('time');
      expect(frames(300, all)).toContain('Soon they will talk');
      expect(frames(WORD_WAIT_MS + 300, all)).toContain('saw what you did');
      const { person } = guide.line?.target as { person: typeof oda };
      expect(person).not.toBe(oda);
      expect(guide.storyOf(person, all)).toBe(rain.id);
      // A finger that meets the one beside them finds the same story.
      const beside = persons.find((p) => p.id !== person && p.id !== oda)?.id ?? oda;
      expect(guide.storyOf(beside, all)).toBe(rain.id);
      expect(guide.storyOf(beside, start)).toBeNull();
      frame(all, { card: { person, story: rain.id } });
      expect(frames(300, all)).toBeNull();
      expect(guide.saved.done).toEqual(GUIDE_STEPS);
    });

    it('counts the card of any of them, but not that of the believer or before the help', () => {
      const other = persons.find((p) => p.id !== oda)?.id ?? oda;
      const after = player(helped);
      after.frames(300, all, { card: { person: oda, story: rain.id } });
      expect(after.guide.saved.done).not.toContain('word');
      after.frames(300, all, { card: { person: other, story: rain.id } });
      expect(after.guide.saved.done).toContain('word');
      const before = player();
      before.frame(start);
      before.frame(
        { ...all, chronicle: start.chronicle },
        { card: { person: other, story: rain.id } },
      );
      expect(before.guide.saved.done).not.toContain('word');
    });

    it('ends with the believer, or with nobody, never stuck', () => {
      const ready: Guidance = { ...helped, done: ['look', 'prayer', 'help', 'time'] };
      const { guide, frames } = player(ready);
      const alone = own(persons, (p) => (p.id === oda ? [saw] : []));
      frames(WORD_WAIT_MS + 600, alone);
      expect(guide.line?.target).toEqual({ person: oda });
      frames(300, alone, { card: { person: oda, story: rain.id } });
      expect(guide.saved.done).toContain('word');
      const none = player(ready);
      expect(
        none.frames(
          WORD_WAIT_MS + 900,
          own(persons, () => []),
        ),
      ).toBeNull();
      expect(none.guide.saved.done).toContain('word');
      // Stories, but nobody to be seen: they come out again.
      const night = player(ready);
      expect(night.frames(WORD_WAIT_MS * 2, all, { canSee: () => false })).toContain('Soon they');
    });

    it('waits for the others to come out rather than send to the believer', () => {
      const { frames } = player({ ...helped, done: ['look', 'prayer', 'help', 'time'] });
      const canSee = (id: number): boolean => id === oda;
      expect(frames(WORD_WAIT_MS * 2, all, { canSee })).toContain('Soon they will talk');
      expect(frames(300, all)).toContain('saw what you did');
    });

    it('does not say that it was the god who did what nature did', () => {
      const events = rained.chronicle.events.map((e) =>
        e.id === rain.id ? { ...e, by: Author.Nature } : e,
      );
      const { frames } = player({ ...helped, done: ['look', 'prayer', 'help', 'time'] });
      const mercy = { ...all, chronicle: { ...rained.chronicle, events } };
      expect(frames(WORD_WAIT_MS + 600, mercy)).toMatch(/has a story of what (he|she) saw/);
    });
  });

  describe('and a power that is still on', () => {
    const helping: Guidance = { done: ['prayer'], isWonSeen: false };
    /** Rain was sent and stays on; `on`: what the hand holds after each frame. */
    function rainOn() {
      const { guide, frame } = player(helping);
      const faith = { units: 100 * FAITH_UNITS, perHour: 6, effigyCost: 100 };
      const hand = new HandFlow({ offers: () => powerOffers(faith, 1, 1), onPower: () => {} });
      const rest = new HandRest();
      hand.take('rain');
      const frames = (ms: number, isBusy = false): void => {
        for (let t = 0; t < ms; t += 100) {
          frame(rained);
          if (rest.update(guide.line, hand.power, isBusy)) hand.putAway();
        }
      };
      return { guide, hand, frames };
    }

    it('is put away once the outcome was read, and the next line has its place', () => {
      const { guide, hand, frames } = rainOn();
      frames(READ_MS - 500);
      expect(guide.line?.step).toBeNull();
      expect(hand.power).toBe('rain');
      frames(1000);
      expect(guide.line?.step).toBe('look');
      expect(hand.power).toBeNull();
      expect(hand.view(true).kind).toBe('none');
      expect(isPointing(guide.line, hand.power)).toBe(true);
      // Only once: who takes it again keeps it.
      hand.take('rain');
      frames(3000);
      expect(hand.power).toBe('rain');
    });

    it('waits for the finger that uses it', () => {
      const { guide, hand, frames } = rainOn();
      frames(READ_MS + 2000, true);
      expect(guide.line?.step).toBe('look');
      expect(hand.power).toBe('rain');
      frames(100);
      expect(hand.power).toBeNull();
    });

    it('is left alone if it is another one', () => {
      const { hand, frames } = rainOn();
      hand.take('lightning');
      frames(READ_MS + 2000);
      expect(hand.power).toBe('lightning');
    });

    it('hides the mark, except of a line that asks for it', () => {
      const { guide, frame } = player(helping);
      frame(start);
      expect(guide.line?.step).toBe('look');
      expect(isPointing(guide.line, null)).toBe(true);
      expect(isPointing(guide.line, 'rain')).toBe(false);
      guide.finish('look');
      frame(start);
      expect(isPointing(guide.line, 'rain')).toBe(true);
      expect(isPointing(guide.line, 'lightning')).toBe(false);
      expect(isPointing(null, null)).toBe(false);
    });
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
