# Chronicle: deeds, beliefs and what is remembered
Part of the [architecture index](../ARCHITECTURE.md). Designed in D-01 (2026-12-26).

**Built:** the record, its registry, reports of the sim, merging, the daily sweep, the packed save (M5-32: "The event record", "Forgetting", "Size and cost"); witnesses, beliefs, how they are read, feelings and devotion (M5-33), rumour (M5-34), the small card that shows them (M5-35) and the weather over a settlement (M5-36): "Beliefs"; prayers (M5-38). What is not yet there is marked with its task. **Only designed:** "Memories, inner life and dreams" but for the histories (M5-43), legends and notices (M5-44, M5-14). The task that builds a part corrects its text here. All numbers are starting values.

**Interfaces** (stable: a change updates this list in the same PR):
- The record (M5-32, `src/shared/chronicle.ts`): `EventId`, `Author`, `EventKind`, `ChronicleEvent`; signal `EventRecorded { event }`
- The store (`src/sim/chronicle/`): `createChronicle(saved?, onRecorded?) -> ChronicleStore { chronicle, record(report) -> event, recall(report) (what lies in the past: nobody hears of it), adopt(past), isSweepDue(tick), sweep(roots) }`, `Chronicle { nextId, events }`, read as `SimView.chronicle`; `findEvent(chronicle, id)`, `eventFinder(chronicle) -> (id) => event` (remembers what it found; for many questions), `EVENTS`, `eventInfo(kind)`, `eventWeight(event)`, `EventRoots { remembered, held }`, `packChronicle` / `readChronicle(raw, now)` (throws on any fault), limits in `CHRONICLE`
- Beliefs of a person (M5-33, `src/sim/people/beliefs.ts`): `Belief`, `READINGS`, `ReadingReason` with `READING_REASON_NAMES`, `withBelief(mind, belief, find, day)` (the way in: replaces the one about the same event, makes room at the cap), `letGo(mind, goes, find, day)`, `fadeBeliefs` / `letBeliefsGo` (all people), `feelingsOf(mind, find, day)`, `beliefShares` (what each adds), `beliefWeight`; `Mind { feelings, beliefs }` is a `Person` or part of one; numbers in `BELIEFS`. In a save: `packBeliefs`, `readBeliefs`, `withBeliefs`, `withoutBeliefs`
- How beliefs arise (M5-33, `src/sim/beliefs/`): `readEvent(event, reader, seed, told?) -> { reading, certainty, why } | null`, `touchedBy(event, people, livesIn?)`, `easedOf(event, person, livesIn)`, `touchOf(person, touched)`, `isReadable(event)`; `witness(event, people, { seed, tick, whereabouts, find, livesIn?, doubts? }) -> People`, `chanceToNotice`; numbers in `READING`, `NOTICE` and `DOUBT` (M5-40: `readBefore`, `inDoubt`; `devotionOf(people, felt, tick, members)`, the mean of the adults). They take a `SeenEvent`, an event without `by`
- Rumour (M5-34, `src/sim/beliefs/rumour.ts`): `tellStories(people, tellers, scene) -> { people, told }`, `isTellingTick(id, tick)`, `storiesOf(person, find, day)` (what they could tell, heaviest first), `trustIn(teller, listener, feuds)`; `chainOf(people, id, event) -> { links: { id, belief }[], end: 'witness' | 'differs' | 'forgotten' | 'gone', from } | null` (who told whom, step by step back); numbers in `RUMOUR`. Signal `StoryTold { teller, listener, event, reading, heard: 'new' | 'turned' | 'surer' | 'unmoved' | 'doubted', tick }` for each telling, also those that change nothing; nothing of it is saved. Drawn as signs over people (M5-47, "Signs of talk" in [movement](movement.md))
- Feelings now: `SimView.feelings: Felt { id, love, fear, awe, devotion }[]`, in the order of `people.persons`, worked out when asked for. `Person.feelings` are only the settled ones. Debug (`?perf`): `__deityDebug.beliefs()`
- People's side (`src/sim/people/history.ts`): `remember(history, item, eventOf)`, `rememberedEvents(people) -> EventRoots`, `forgetEvents(people, isKept) -> People`, `Group { people, events }`, `moveGroup(group, { ticks?, persons?, houses?, events? })`
- In words (M5-35, `src/ui/`, pure): `storyText.ts` (`STORIES` by `EventKind`, `THINKS` and `SEES` by `Reading`, `AUTHORS`; `toldText(event, grown, people)`, `factText`, `thinksText(kind | null, reading)`, `sureText(belief, person, hidden)`, `isEventHidden(event, fog)`, `factParts` with the persons a sentence names), `personCard.ts` (`openCard(step, view) -> PersonCard | PeopleCard | null`, `Step`, `CardLine.mark`, `villageBeliefRows(settlement, view)`), `personFlow.ts` (`PersonFlow { openPerson(id, story?), openPeople, follow, back, close, update }`); DOM only in `personPanel.ts`. The full sheet (M5-09): `personSheet.ts` (`openSheet(step, view, { developer }) -> PersonSheet | null`, `SHEET_TABS`, `relativesOf`), `PersonFlow { isFull, expand, showTab, collapse, openFavourites }`, `favouritesCard`, `swipe.ts` (`swipeOf`, `dragOf`); DOM in `personPanel.ts` (frame, swipes) and `sheetView.ts` (tabs, page). The card of a living person has the button Follow / Following (M5-53, "Camera controls" in [rendering](rendering.md)). Debug (`?perf`): `__deityDebug.personCard()`
- Names (`src/sim/ids.ts`): `IdCounters { effigy, settlement, house, person }` = `SimView.nextIds`, `createIdSource(counters) -> { counters, take(sort, count?) }`, `idsAbove(things)`, `readIds(raw, things)`

One record of what happened. Memories, rumours, legends, prayers, notices and the person sheet all point at it; none keeps its own copy of an event. What people *think* happened is stored apart from it, per person.

```
systems --record()--> chronicle --witnesses--> beliefs --rumour--> beliefs of others
                          |                       |
          history, feuds, prayers, notices     feelings -> devotion -> faith, power
                                                  |
                                               legends
```

## The event record
`src/sim/chronicle/`, pure. It imports nothing from `people`; `people` and the other systems import it. The plain types are in `src/shared/chronicle.ts`, because the signal in `shared/events.ts` carries an event.

```ts
/** From 1 up, never used twice. Not in order of time: a group arrives with an old past. */
type EventId = number & { readonly __brand: 'EventId' };

/** Who really did it. The truth, which no person in the world can read. */
const Author = { Nature: 0, God: 1, People: 2, Mixed: 3 } as const; // Mixed: only by merging

/** Plain JSON, frozen. */
interface ChronicleEvent {
  readonly id: EventId;
  readonly tick: Tick;                    // may lie before tick 0
  readonly kind: EventKind;
  readonly by: Author;
  readonly at: readonly [number, number, number] | null; // unit direction, 5 decimals; null = far away, long ago
  readonly who: readonly (EntityId | null)[]; // at most 3, in the order of EVENTS[kind].who
  readonly numbers: readonly number[];    // at most 2 whole numbers, as EVENTS[kind].numbers
  readonly cause: EventId | null;         // rain <- prayer <- dry spell
}

interface Chronicle { readonly nextId: EventId; readonly events: readonly ChronicleEvent[] } // ascending id

interface EventKindInfo {
  readonly name: string;
  readonly major: boolean;                // stays in a history for good
  readonly who: readonly {
    readonly role: string;
    readonly is: 'person' | 'house' | 'settlement' | 'effigy'; // these have separate id ranges
    readonly optional?: true;             // null when there is none, e.g. the house a bolt struck
    readonly touched?: 'helped' | 'harmed'; // of a house: everyone who belongs to it
  }[];
  // `joins`: merged reports are not added up, the highest counts (M5-36)
  readonly numbers: readonly { readonly what: string; readonly max: number; readonly joins?: 'highest' }[];
  readonly weight: number                 // 1-100: feelings, telling, forgetting and notices all use it
    | { least: number; most: number; fullAt: number }; // or it grows with numbers[0]: `eventWeight`
  readonly mergeWithin?: { readonly ticks: Tick; readonly metres: number };
  readonly enough?: number;               // who has so many stories of this kind makes nothing of another they only see (M5-58)
  readonly startsFeud?: true;
  readonly seenFromM: number;             // 0 = only those in `who`
  readonly loud?: true;                   // may wake sleepers
  readonly readings?: Partial<Record<Reading, number>>; // absent = nobody asks whether the god did it
  readonly eases?: Need;                  // of all in the settlement `who[0]`, by numbers[0] in percent (M5-36)
}
const EVENTS: Readonly<Record<EventKind, EventKindInfo>>;
```

**One history, not two.** What M5-02 kept as facts are events: `FactKind` 0-9 are the first ten `EventKind`s, `FACTS` has grown into `EVENTS`. `Person.history` and `Dead.history` are lists of `EventId`, oldest first; `Feud.began` is an `EventId`. The save migration made one event of equal facts (same tick, kind, `who` and numbers: both spouses held a copy of the wedding), numbered by tick, with `by: People`, `at: null`, `cause: null`. The generator returns `{ people, events }` with ids from 1. On arrival `moveGroup` shifts all ids above those in use and the chronicle adopts the past, so `prepareArrival` can still make the group early.

**Ids are never used again**, for anything an event can name: effigies, settlements, houses and persons each have a saved counter (`src/sim/ids.ts`, `SimView.nextIds`), and events have `Chronicle.nextId`. The migration started each above the highest id in the save. A save in which a counter is not above every id in use, or in which an event names something that is still to come, is refused.

**What is recorded**: only what somebody could still tell tomorrow. Eating, walking and going to work are state, not events. Births and ordinary deaths stay in the person records, as now; a death with a cause worth telling gets an event as well, and the record keeps the date. An event lasts as long as somebody living refers to it, by history, feud or belief: an effigy or shaped land that nobody saw is forgotten at the next day's start. Settling goes into the history of everyone who came.

**How a system reports**
- Sim systems get `record(report)` (all fields but `id`; `at` as a `SurfacePoint`, `cause` optional) from `createSim` and call it once, where the thing takes effect. A report that no save could be read with throws; a number above its limit is cut. Systems run in a fixed order within a tick, so ids are deterministic. `cause` is given by the system that knows it.
- `mergeWithin`: a stroke of 40 dabs is one event "raised the land" whose number (the metres moved at the targets) grows, not 40. A report joins the newest event of the same kind and `who` that *began* at most so many ticks before, so near to its *first* place (land: 2,000 ticks, 600 m). Measured from the beginning, nothing but the event itself has to be saved and a chain of reports cannot go on for ever. Numbers add up (of a storm or a drought the highest counts), the first known cause stays, and there is no second signal. A merged report adds no second belief, and nobody new sees it; what it adds to the weight raises the feelings of those who did. **Over midnight:** a stroke that somebody saw begin stays one event. If nobody did, the sweep forgets its first half, and what follows is a new event with witnesses of its own. Reports merge whoever caused them: if only those with the same `by` did, the number of beliefs would tell the author. If they differ, `by` becomes `Mixed`, and the line of the truth says so: "Part of this rain was yours, part was weather."
- `shared/events.ts` stays what it is: signals for render and UI, gone after the tick, among them many that nobody in the world would tell (`FogRevealed`, `CommandRejected`, `TimeSpeedChanged`). The chronicle never listens to them. In the other direction there is one signal, `EventRecorded { event }`, for notices and effects: once per new event, not for merged reports nor for the past a group arrives with.
- **Worker systems** cannot call `record`: their results arrive when the worker is done, which differs from run to run. The hourly reports of the weather (M5-36) enter at a fixed tick, 100 after their hour, and the sim waits for a late one ("The settlements' sky" in [weather](weather.md)). In that tick each settlement in turn works out its `sky` and records what has begun ("Settlements"), before the witnesses are looked for and before the sweep of a new day. The weather goes on across a save, so a reload neither ends a dry spell nor tells of a storm twice.

**First kinds**: the ten of M5-02; effigy raised, land raised or lowered, people settled (M5-32), storm, rain and dry spell at a settlement (M5-36): built; lightning, and the end of a dry spell without a told rain (M5-37), prayed, prayer unanswered (M5-38): built.

**A kind is what people see, never who did it.** Rain is one kind, whether it came with the weather or by miracle, and so is lightning: storms over a settlement strike now and then too, at a time and place hashed from seed, settlement and hour. Weight, range, base readings, `mergeWithin`, prayers and the rank of repeats depend on the kind alone, and `by` is read by one place only: the line of the truth on the player's card. Tests hold this: the same event with another `by` gives the same beliefs and feelings, and reading `by` throws. The type `SeenEvent` has no `by`, so code of beliefs that asks for it does not compile.

**Deeds of people** that could be the god's doing have readings too: `SavedLife` (mercy) and `BurnedStore` (wrath), both there since M5-02, and later a healing, an accident, a death by violence. "Oda pulled him out, but who sent her?"

## Beliefs
```ts
interface Belief {                        // at most one per person and event
  readonly event: EventId;
  readonly reading: Reading;              // registry READINGS, below
  readonly certainty: number;             // 1-100
  readonly from: EntityId | null;         // who told them; null = saw it themselves
  readonly hops: number;                  // 0 = saw it, else the teller's when told + 1; at most 63
  readonly tick: Tick;                    // since when
  readonly grown: 0 | 1 | 2 | 3;          // how much the story has grown on the way
  readonly why: ReadingReason;            // what weighed most: their character, harm to kin, was told, ...
}
// Person.beliefs: readonly Belief[]      at most 16 (`BELIEFS.most`), from the age of 6
```

| Reading | What they say | Love | Fear | Awe |
|---|---|---|---|---|
| mercy | the god helped us | +50 | | +10 |
| wrath | the god struck us | -10 | +70 | +10 |
| wonder | the god showed its might | | +5 | +45 |
| neglect | the god could have helped and did not | -30 | -5 | -15 |
| chance | it was not the god's doing | | | |
| ease (M5-59) | the god does our work | +5 | -10 | -20 |

**Who saw it** (`witness.ts`). Decided once, in the tick in which the event is recorded: whoever is in `who`, wherever they are, and those who notice it, by hash of event and person. The chance is that of their state, falling evenly to 0 at `seenFromM`: 1 outdoors, 0.4 awake in a hut, 0.15 asleep if it is `loud`, else 0. The distance is needed because by day nearly everybody is outdoors: if all of them noticed, nobody would be left to tell. Land is seen from 1,000 m, about as far as an effigy reveals. In the app, of 41 people by day 14 saw land rise 600 m from the village, and 7-8 at 740 m; 300 m off it is more than half by day and fewer than half as many by night. Hills do not block the view: a line of sight costs terrain heights, and nobody would notice the difference. Whoever is in the god's hand sees nothing (M5-58). Witnesses are not listed anywhere: a belief with `from: null` says it.

Systems report in the middle of their step, so the sim looks for witnesses (`lookAround`) after the commands, also when paused, and after everyone has moved, always in the same tick. People react at once when the player acts. A dry spell has no moment to see: it touches the settlement, so all who live there know of it at once. Whoever slept through the rain had their thirst eased all the same, which counts when they are told.

**How a reading is chosen.** One pure function, used by witnesses and by listeners:

`score(reading) = base + traits + touched + eased + prayed + feelings + told + noise`, later also values (M5-43)

- *base*: `EVENTS[kind].readings`; `chance` starts high, so one deed converts nobody. A reading that is not listed there is impossible for the kind.
- *traits*: registry entries name the readings they lean to (devout to mercy and wonder, timid to wrath, doubting to chance, ...): an `Effect` with `on: 'reading'`.
- *touched*: were they helped or harmed (32), or their spouse, parents, children or siblings (22), or someone they love or hate (up to 22 by the bond). Harm is read as wrath, or a little less as neglect, help as mercy; what happens to an enemy the other way round.
- *eased* (M5-36): a need of theirs that it eased speaks for mercy, up to 30 points by how great it was (`numbers[0]`), for everyone in the settlement; as a reason: "it came when she needed it".
- *prayed* (M5-38): to whoever prayed for it, what answers speaks for mercy with 24 points; as a reason: "because she had prayed for it". For the others it is a rain like any other. Whether god or nature sent it does not count.
- *before*: gift after gift that nobody prayed for speaks for ease (M5-59, `easeBefore`, for everyone); of who does not believe see below (`readBefore`).
- *feelings*: who loves the god sees mercy, who fears it wrath, who is in awe wonder. This lets villages drift apart, so its share is at most 25 points each. They are the feelings of the moment, without this event.
- *told*: a listener's bonus for the teller's reading (12). Witnesses have none.
- *noise*: 0-15 from `hashToUnit(seed, event, person, reading)`. No stream, so nothing depends on order.

The highest score wins, certainty is 30 to 95 by its lead over the second. `why` is the largest term of 5 points or more; the base is never the reason, as it is the same for all and would nearly always win ("nothing special"). The event's `by` is **not** a term: nobody can feel the truth.

How often each comes out (40 generated groups each, five deeds; love, fear and awe settled at 0-8 in the second):

| | Founding group | Village without faith |
|---|---|---|
| raised an effigy | wonder 68 %, mercy 24 %, chance 8 % | wonder 68 %, mercy 18 %, chance 13 % |
| raised the land | wonder 67 %, chance 18 %, mercy 10 %, wrath 5 % | chance 45 %, wonder 40 %, wrath 10 %, mercy 4 % |
| lowered the land | wonder 43 %, wrath 28 %, chance 28 % | chance 49 %, wrath 34 %, wonder 17 % |
| saved a life | mercy 76 %, chance 24 % | chance 57 %, mercy 43 % |
| burned the winter store | chance 45 %, wrath 41 %, neglect 11 %, mercy 4 % | chance 49 %, wrath 36 %, neglect 14 % |

The weather, as believed at the end of a year in 16 founding groups that saw no deed but the first effigy (M5-36, told stories included): storm wonder 65 %, wrath 18 %, chance 17 %; dry spell neglect 66 %, chance 21 %, wrath 13 %; the rain after it chance 53 %, mercy 47 %. Together that moved their devotion by -4 to +11 (-6 on other seeds), from 59 to 60 in the mean: whoever does nothing wins nobody.

**Rumour** (`rumour.ts`). Once per game hour (400 ticks, each person at their own tick, after everyone has moved and witnesses have made up their minds) everyone awake and in company tells one belief to one person within 15 m, picked by hash of seed, teller and tick.
- **Who talks.** Teller and listener are awake, the listener is 6 or older. Walls are in the way: outdoors with outdoors, or both in the same hut. Praying and working people talk too, if somebody is near.
- **What they tell**: what weighs most (weight x certainty x growth x freshness) *of what the listener has not heard of*, else what weighs most. Without news first, the greatest deed would be repeated for days and a smaller one after it would hardly be told. Never `chance`, never under 20 certainty, never what weighs less than 4 of 100. **Freshness counts from the day of the event**, not from when the teller heard it: otherwise retelling would renew a story for ever.
- **Trust** 0-1: 0.75, +0.2 for spouses, parents, children and siblings, +-0.3 by the listener's regard for the teller, -0.5 between houses at feud, and the listener's traits (devout and kind +0.1, sociable +0.05, solitary -0.1, doubting -0.25). Below 0.35 nothing is believed or stored: across a feud only kin and good friends are.
- Otherwise the listener reads the event for themselves with the *told* bonus, so most stories keep their reading and some turn. Measured on the first day after a great shaping 700 m away at noon (40 founding / 40 villages without faith, of all tellings that were believed as something new):

  | | Raised land | Lowered land |
  |---|---|---|
  | turned to another miracle, and told on as that | 6.5 / 8.4 % | 9.5 / 6.4 % |
  | turned to *chance*, and told no further | 8.1 / 15.8 % | 9.4 / 17.3 % |
  | villages with a turn to another miracle | 29 / 31 of 40 | 39 / 27 of 40 |

  With the bonus at 24 only 4 to 11 of the 40 had one. The price of 12: the listener's own character and feelings mostly win over an unusual version. A story of raised land as wrath turns with 61-73 % of its listeners, as wonder with 10-15 %, and somebody in great awe never takes it for wrath.
- `certainty` = the teller's x trust x 0.85. `grown` goes up by one with a chance of 0.15, 0.1 more with a sociable, timid or restless teller and 0.1 less with a patient one. A grown story moves feelings by 20 % more per step and is worded larger ("A mountain rose until it touched the sky."): each kind has a sentence per step ("What the player sees").
- What would weigh less than 4 with the listener, or no more than the lightest of 16 beliefs they have, is not kept. (An event they *see* always is.) So it is rare that somebody forgets a story and hears it again (about 1 in 15 of those heard, with a deed a day), and none goes round for ever.
- **Who already believes something about the event** becomes surer when told the same (a fifth of what is missing to 95, x trust), but not from the one they have it from, nor from one who has it from them. They change their mind only if the new version is surer than their own; own eyes count 1.5 times. That does not protect *chance*: who thought nothing of the rain can be talked into a miracle. Nobody is talked into *chance* by hearing of a miracle. Being surer changes nothing but the certainty; a changed mind is a new belief, with its teller, hops and tick.
- **A village talks itself into certainty.** Not counting the echo only stops two people from confirming their own story to each other; the rest of the village still does, and by the third day nearly everyone is sure, however doubtful the source: from one witness at 45 % the believers come to 47 % on average after a day and 86 % after three (30 villages; a tenth of them below 73, a tenth above 90). Accepted; M5-41 judges how it feels.
- **Chains never go round.** A chain is followed only while `hops` falls from one person to the next. If the teller's belief has as many hops or more by now (they forgot and heard it again, or changed their mind), it ends there: "Ana tells it differently now". Nothing has to be checked when telling, and who has forgotten can hear the story back. At 63 hops the number stops, so such a chain ends at once; in villages of 40 at most 5 were seen.
- **No state of its own**, so nothing of it is saved: who tells whom follows from seed, tick and where people are. If several tell in one tick (ids 400 apart), they do so in the order of their ids.

How far it gets (40 villages of 30-42 people on flat land, seeds 1-40; median of all inhabitants, a tenth to a fifth of whom are too small to believe anything; great = 160 m moved, small = 16 m):

| Deed | Saw it | After 3 h | 12 h | 24 h | Half know within 12 h |
|---|---|---|---|---|---|
| great, 400 m away, by day (7:00, noon, 17:00) | 50 % | 74-76 % | 77-86 % | 87 % | 120 of 120 |
| great, 700 m, by day | 24-25 % | 54-61 % | 66-85 % | 86 % | 114 of 120 |
| great, 400 / 700 m, 21:00 | 23 / 10 % | the same | 66 / 45 % | 86 / 85 % | 31 / 13 of 40 |
| great, 400 / 700 m, 2:00 | 8 / 3 % | the same | 71 / 46 % | 83 / 71 % | 28 / 17 of 40 |
| small, 700 m, by day | 24-25 % | 46-52 % | 56-81 % | 85 % | 107 of 120 |
| small, 400 / 700 m, 21:00 | 23 / 10 % | the same | 46 / 29 % | 84 / 77 % | 18 / 2 of 40 |
| small, 400 / 700 m, 2:00 | 8 / 3 % | the same | 52 / 21 % | 79 / 35 % | 20 / 6 of 40 |

So a deed by day is the talk of the village within hours; one at night waits for the morning, and if nobody woke (13 of 40 at 700 m, 3 of 40 at 400 m) there is no story. A stroke a day for 20 days ends in silence about 10 days after the last one, with the settled feelings where they are without rumour (+-1).

**Things never done.** The god gets credit or blame for what nature or people did, loses credit for its own deeds, and small deeds grow. A story always starts from a real event, though; people do not invent one from nothing, so the player can always be shown what truly happened.

**Feelings follow beliefs, not the truth.**
- `now(feeling) = settled + sum over beliefs of points(reading) x weight/100 x certainty/100 x (1 + 0.2 x grown) x fade ^ days x 0.7 ^ (n - 1)`, cut to 0-100. `fade` per day: love 0.96, awe 0.88, fear 0.80. `n` is the belief's rank among those of the same kind and reading, strongest first: the third rain in a row counts half.
- `days` is the difference of the two day numbers (`dayOf` now and of the belief), a whole number. So feelings are a function of the saved beliefs and today's date: closing and opening the game changes nothing, whenever they are worked out.
- The order of repeats uses the weight faded like the feeling a reading mostly gives (`lastsAs`: mercy and neglect as love, wrath as fear, wonder as awe, chance as fear), so it never changes with the days and nothing jumps.
- *Settled* is `Person.feelings`, so people saved before M5-33 keep what they feel. A belief that is let go leaves half of its share there. One that is replaced, because they changed their mind about the event, leaves nothing. (That settled feelings fade in a neglected village comes with M5-15.)
- Worked out when somebody asks (`SimView.feelings`), once per change of people, chronicle or day. Devotion is `devotion(now)`.
- The sum *is* the explanation: "Love 41: the rain after the dry spell +18, from her childhood 23".

**A village that does not believe (M5-40)**, `Scene.doubts`, numbers in `DOUBT`. With the rules above alone two bolts a day won it in 8 to 24 minutes, bolts beside the village too, and love never. So until it is won its people
- are only so sure of what they take for the god's doing: 0.55 of the usual certainty for mercy, 0.58 for wrath, all of it for a wonder; and trust a story of it half as much. Love and awe drive this doubt out, from 60 devotion on nothing is left of it; **who is only afraid goes on doubting**;
- give 22 points to mercy when what somebody of the village prayed for comes: everyone had heard of the prayer (`ReadingReason.Heard`);
- learn (`readBefore`): 18 points per earlier mercy, at most three, but **only for something that was prayed for**; 18 per *other* kind of wonder seen before, and 0.7 of that *against* one of the same kind (raised and lowered land are one kind). The same again is soon only how things are here;
- have among them one who prays every morning while the need lasts, instead of every third day;
- take blow upon blow for a thunderstorm: 45 points against wrath for another event of the same kind less than half a day ago, whatever they made of it, falling evenly to none at half a day (`DOUBT.soon`). Two bolts a day lose nothing by it;
- are few enough who doubt by nature: at most a fifth of the adults of this village has the trait (`OPENING.mostDoubting`). As it comes, a village can have a third, and those with more than a quarter were nearly never won.

**Can a village be won?** Played by a script with the real rules, planet, ground and weather, for 120 minutes at 1x (`WIN_SEEDS=49-72 npx vitest run tests/sim/opening/winning` prints it as failures; two small planets are played in every test run). **The numbers were tuned on seeds 1 to 48. Seeds 49 to 72 were played once, when the rules were final, and nothing was tuned after them**; go by that column. (An earlier look at worlds that are cut off used 51 and 55, too.) **Both columns were measured before the first village had to lie in daylight** (`OPENING.sun`), which moved it on the held-out seeds 49, 53, 57, 69 and 72 and on the tuned 2, 5, 23, 27, 32 and 44; the rules are the same, and those worlds were not played again. Whoever changes these rules needs fresh seeds for the next such column.

| Play | Held out, 49-72: won of 24 | Minutes (median) | Tuned, 1-48: won of 48 | Minutes (median) |
|---|---|---|---|---|
| Love: a shower whenever somebody prays for it, first the way to the water where it is cut off | 24 | 46-90 (63) | 48 | 35-111 (60) |
| Fear: two bolts a day, each into another hut | 21 | 40-104 (72) | 41 | 40-104 (57) |
| Awe: in turn a bolt that hits nobody and up to 16 dabs of land, nine hours apart | 18 | 58-117 (95) | 38 | 70-118 (94) |
| Fury: a bolt into a hut every four minutes | 15 | 40-116 (58) | 36 | 36-118 (80) |
| Only showers, two a day, whoever prays or not | 0 | highest devotion 50 | 0 | highest 58 |
| Only bolts beside the village, two a day | 0 | highest 55 | 0 | highest 57 |
| Only land, as much as faith allows | 0 | highest 35 | 0 | highest 59 |
| Nothing | 0 | highest 28, by the weather alone | 0 | highest 38 |

**Again with M5-58**, in which 28 of the seeds 1 to 72 begin with another need (list in "The opening" in [simulation](simulation.md)), so these are partly other villages than above. No existing rule was changed.

| Play | Held out, 97-120: won of 24 | Minutes (median) | Seeds 1-72: won of 72 | Minutes (median) |
|---|---|---|---|---|
| Love, which also carries home whoever is lost | 24 | 45-96 (62) | 72 | 44-111 (61) |
| Fear | 23 | 40-114 (56) | 63 | 40-106 (71) |
| Awe | 19 | 71-118 (99) | 48 | 58-118 (98) |
| Fury | 18 | 37-116 (54) | 50 | 36-117 (56) |
| Only showers / only bolts beside / only land | 0 / 0 / 0 | highest devotion 50 / 60 / 50 | 0 / 0 / 0 | highest 58 / 56 / 59 |
| Lifting only, the same person every minute | 0 (**seeds 121-144**) | highest 34 | 0 of 24 (1-24) | highest 38 |
| Lifting only, anybody every minute | 0 (**seeds 121-144**) | highest 32 | 0 of 24 (1-24) | highest 39 |
| Nothing | 0 | highest 34 | 0 | highest 38 |

- Awe wins fewer of the seeds 1 to 72 than before (48; it was 56).
- **Seeds 73 to 96 are used up.** They were to be the held-out ones and showed that bolts beside the village won two and land one: a village took it for a mercy when the lost one came home *alone* (`FoundHome`). Since then nobody asks that of it (no `readings`), and 97 to 120 were played instead.
- The held-out result of the two rows of lifting is that of the seeds 121 to 144, played once in the review of M5-58. On 97 to 120 they had been played twice (0 of 24 at last, highest 29 and 34): at first the player lifted the lost one too and by that carried them home, which answers a prayer, and won one village, seed 99 after 118 minutes. The player now leaves them alone. After the review only the distance at which the hand brings the lost one home changed (45 to 55 m), which no player here ever comes near.

**Again with M5-59**, in which half of the worlds begin with another need ("The opening" in [simulation](simulation.md)). Seeds 145 to 168, played once with the final numbers; 145 to 154 had been used to set the weight of a gift of wood (as first written, a tree every minute won 2 of those 10), 155 to 168 had not. All of 145 to 168 are used up.

| Play | Seeds 145-168: won of 24 | Minutes (median) |
|---|---|---|
| Love, which also carries home whoever is lost and brings a tree to a cold hearth | 24 | 44-80 (61) |
| Fear | 23 | 40-107 (72) |
| Awe | 19 | 74-118 (105) |
| Only trees to the store, one every minute | 0 | highest devotion 54 |
| Only trees to the store, one a day | 0 | highest 40 |
| Only trees pulled up and laid elsewhere, one every minute | 0 | highest 24 |
| Only lifting anybody, every minute | 0 | highest 25 |
| Only bolts beside the village | 0 | highest 55 |

After the review the store became full at its room, and trees given at once are counted. Played once more on fresh seeds, **169 to 192**, now used up: love 24 of 24 (45-79 minutes, median 62), a tree every minute 0 (highest 49), a tree a day 0 (highest 47). The other rows do not touch wood.

- Fear and awe do not win every village within two hours; most of the others end at 50 to 60. Each of the 72 is won by love.
- Fury wins less often than two bolts a day, for all the faith there is. It wins sooner than that on some seeds.
- `VillageWon` therefore comes on the third to eighth day.

Afterwards, without new deeds: love still 40 after ten more days, fear 38 after three. That is the character the three have in DESIGN.md. Income allows it: one believer's day of worship pays for one rain or two bolts ("Faith" in [god-powers](god-powers.md)). A shower adds about 0.2 to `wetness`, so a dry spell takes several. A played village mixes all three.

**What the player sees** (M5-35). A tap on a person ("Tap flow" in [world-queries](world-queries.md)) opens a small card at the bottom:

| Line | Says |
|---|---|
| Title | name, house, age |
| Now | what they do or are on the way to do, and why: the need that broke the schedule, hunger or thirst for whoever eats or drinks, else the hour (children and the old need not work, but lend a hand with carrying) |
| Devotion | of 100, and the strongest of the three feelings |
| Believes | the belief that weighs most today (`beliefWeight`; *chance* counts too), or the one of the sign over them (M5-47): the story as they tell it; then beside the mark of the reading (`READING_MARKS`, the same as on the signs) what they think you had to do with it, how sure they are (below 40, 65, 85 or above) and why. If their character is the reason, the trait of theirs that leans most to the reading is named |
| Source | own eyes, or "Heard it from Oda", a button that leads to Oda |
| In truth | what happened without the growth, who did it, where from their village, and when |

- **Sentences are made when shown** (`storyText.ts`), never stored. Tables by kind, reading, reason and author are complete by type, and a test goes through every combination, also for kinds that nobody has beliefs about: a new kind needs four sentences, each larger than the one before. Only the size may grow in them, never who, whom or where. Plain, short English that speaks to the player as "you"; "she" or "he" as the record says, "someone" for who is in no record.
- **Following a story.** The teller's card shows their version *of that story*, not what weighs most with them, and so on to the end; the way is that of `chainOf` (`Step.via` = the `hops` of the listener), so it never goes round. The last card says that the trail ends there: they saw it; have forgotten it; have heard it anew or see it differently since (their version now is still shown, without a link: tapped themselves they start a trail of their own); are dead (the card of the dead: name, age, how long ago, cause, and that nobody can ask them any more). A teller in no record is "someone nobody remembers", without a card.
- **More below**: a small arrow at the bottom edge while the card has more to scroll to.
- **Back** leads the same way back, card by card, each with the story it was left at.
- **The village**: the card of a settlement's ground says for the three heaviest stories what share of all from the age of 6 on reads it how, and how many have not heard of it (whole percents that come to 100). Its button "Meet the people" lists everyone by family with what they do; that is the way to who is inside a hut.
- **Fog.** If the place of an event is hidden, the card says "Something happened out of your sight." for the story, the general words for the reading, "for reasons of her own" where the reason would tell whom it helped or harmed, and that the truth cannot be seen: neither kind, size, people, place, time nor author. A test holds that the text is the same whatever the event was. An event without a place (far away, long ago) hides nothing. Whoever stands under the fog is "Out of your sight".

**The full sheet** (M5-09) opens by a swipe up on the card or its button More, and closes by a swipe down, Less, Escape or the cross; the world goes on meanwhile. The tabs are at the bottom, under the thumb:

| Tab | Says |
|---|---|
| Now | what they do and why; food, water, sleep, warmth and company in words with a bar; work: nobody has a trade before M5-06, and it says so |
| Body | health in a sentence, then the seven parts |
| Mind | traits with what they do in the game today, likes and dislikes, skills from 20 up, friends and bad blood by regard, feuds of the house with the deed that began them |
| Family | marriages (earlier ones too), children, parents, siblings and half-siblings, grandparents, grandchildren; each a link, living or dead |
| Faith | love, fear and awe, each with the story that adds most and the one that takes most ("Mostly from earlier days" if the settled feeling is larger); prayers and what came of them (`outcomeOf`); every belief as on the card, the followed one first |
| Life | what they remember, with births and deaths in the family from the records, the latest first, their own birth last |

- **The dead** have Family and Life. Their body and their mind are in no record.
- **Years** ("5 years ago") are whole ones that passed, like ages, so both agree; days are those of the calendar (`agoText`).
- **Links** go from sheet to sheet at the same tab, back to the tab it was left at, at most 50 cards. Whom an event names is linked if anybody is on record.
- **The fog** hides needs and body of who stands under it. Hidden events of a life are one line, "Some of it happened out of your sight.", without their number or time. A test compares the texts for different events.
- **Bare numbers** (needs, regard, certainty, weight, settled feelings) only in developer mode.
- **Cost**: written when opened and at most 4 times a second (`CARD_REFRESH_MS`), only what changed is touched; nothing while closed.
- **Favourites**: the star on the card; the menu's "Your favourites" lists them ("Favourites" in [people](people.md)).
- **Where they are**: a pale mark over the head of whom the card is about, or an arrow at the edge that leads there (`CARD_LOOK`, `cardRoom` in `pointer.ts`; the gold one is the guide's). It and the button Show bring the camera to them (`wayToPerson` in `believerFlow.ts`): 25 m away, within what the rank allows; to their village with a word if nobody sees them. They are shown clear of the card, also while the camera follows them (`clearSpot`; the place to look at from `lookBeside` in `render/lookBeside.ts`), as large as in the middle; if they are in a hut it says so; not for the dead.
- **Cost** (150 people, 16 beliefs each, 2,000 events, node): 0.02 ms to write a person's card, 0.08 the list, 0.27 the shares of a village. Cards are written at most four times a second and only if the world has moved, and only the text that changed; the shares only when beliefs, events, fog or the day have. In the app (headless Chromium, 34 people, 12 frames per second, so every third frame wrote): 0.04-0.07 ms per frame in the mean, up to 0.4 in a single frame that writes; layout and style as with the card closed; no draw call. Closed: one comparison.

## Memories, inner life and dreams
- **Memories** are `Person.history`: ids of events that happened to them (major ones for good). Beliefs are about the god, memories about their life; an event can be in both.
- **A changed trait or value** is an event of its own (`TurnedDevout`: who, trait gained, trait lost) whose `cause` is the deed. `Person.traits` holds only the result, the history says when and why. At most two turning points per life, checked when someone is `helped` or `harmed` by an event of weight 70 or more, within `MAX_TRAITS` and without opposites.
- **Values**: `Person.values`, two ids of a registry of about eight (family, courage, plenty, freedom, piety, ...). An entry must name its effect.
- **The dream**: `Person.dream: { kind, about: EntityId | null, since: Tick } | null`, one per person, from a registry with a test for "came true". Coming true or being lost is an event.
- Values and dreams come with M5-43. Saved people then get theirs from a hash of seed and id.

## Legends, prayers and notices
All are readers; what they store is an id and little else.
- **Prayer** (M5-38, `src/sim/worship/`, numbers in `PRAYER`): an event `Prayed` (who, settlement; the need), its cause what brought the need, now the dry spell. It is in the history of whoever prays. What is open is `SimView.prayers: OpenPrayer { event, until, person, settlement, need }[]`; a save keeps ids and the rest is read from the event.
  - **For what**: `PRAYED_FOR` lists each need with the power that eases it, when a village is short of it and when it is urgent. Today these are water (rain) and, since M5-40, the way to it (lower or raise the land), as `Plea`: a need of the body, or from 16 on one of the place. Nobody prays because of hunger, cold, tiredness or loneliness, since no power helps. A new power adds its entry there, `answers` to its kinds in `EVENTS`, and a word to `ASKS_FOR` in `ui/storyText.ts`; tests hold them together. `isThere(settlement)` says whether the need still is (M5-45).
  - **When**: in a dry spell while it does not rain. At worship, if the store has water for less than a day; at any waking moment, if they are urgently thirsty and the store has none. Only with a devotion of 20 or more, and only where the god can act: the home lies in reach of an effigy.
  - **How many**: 2 open at a time in a settlement; the same person not again for 3 days; nobody for a day after a prayer went unanswered, nor while more rain would still be part of the last one. One person has at most one open prayer for a need, two while the village does not believe.
  - **Answered** by any event whose kind `answers` the need, there, whoever sent it: `Rain`, or `DrySpellOver`, which is told after a rain too if somebody still prays. It closes all of them. Its cause is the *oldest* prayer, whose own cause is the dry spell, so the chain rain <- prayer <- dry spell stays whole; that it also answered the others is derived (`isAnswerTo`: their `Prayed` lies between that cause and the event), without a list of its own.
  - **Unanswered** after one day: `PrayerUnanswered`, seen by whoever prayed alone, read as neglect, seldom wrath, or chance, and told on like any story. Its `cause` is the prayer.
  - **What came of one** (`outcomeOf`, M5-09) is read from these: open; unanswered, if there is a `PrayerUnanswered` with it as the cause; answered, if any event that answers its need came to its settlement within its day, also when the cause is an earlier prayer. Somebody who believes alone asks again after 18 hours, so two prayers of one person may be open at a time and one rain closes both. If those events are forgotten, the card says only that they prayed. `tests/ui/prayersPlayed.test.ts` holds it against played worlds.
  - **Seen**: a sign over who prays, with a mark for what they ask for (`PrayedFor.sign`) ("Signs of talk" in [movement](movement.md)); a line on their card and a row on that of the village, each with the power that would help and its price; a notice for the first prayer of several and one when they are answered. Under *In truth* an answer adds "Ana had prayed for it."; a prayer has no author to name.
  - **How often**: 16 days (two years) on 8 planets with one effigy, where nobody helps: none on 4, where it always rained in time; on each of the others two people within an hour, once. Three pairs were answered by rain of nature, one went unanswered. That is one pair in 32 days, 0.4 prayers a week; a coarser map of the same worlds gave dry places up to 3.5 a week. In a second run over 12 other planets 9 had 2 to 8 prayers in 16 days. The lever for more is `PRAYER.waterDays`, 1 -> 1.5.
  - **Not yet**: nobody dies so far. Whoever adds death must close the open prayer of the dead, or it goes unanswered in the name of somebody who is gone. Where the god sends rain, one shower answers both.
  - **In a village that does not believe (M5-40)** whoever believes prays every day at the effigy as long as the need lasts, however full the store is; if nobody does, the one who doubts least (`isLast`). A way that is opened answers at once.
- **Legend**: `Settlement.legends: { event, reading, grown, since }[]`, at most 8. Once per season: an event that 40 % of the adults have read the same way for a year becomes one, in the wording most of them hold. Its believers drop their own belief (with its share of feelings), who grows up there learns it. The lightest gives way when the list is full. Customs and festivals later refer to a legend (M5-44).
- **Notice**: the UI listens to `EventRecorded` and decides by weight, by favourites and by whether the place is under the fog. Nothing is saved (M5-14).

## Forgetting
- A person keeps at most 16 beliefs. A new one pushes out the one that weighs least (weight x certainty x growth x fade), never itself: a stroke that has just begun is light and grows. At the start of a day, before the sweep, those below 2 of 100 are let go: a weak belief about a small shaping after about a week, or four if it was read as mercy; a strong one about a rescue after two to three months.
- **Once per game day a sweep keeps what the living still refer to.** It marks from these roots only: the living (their histories and beliefs), feuds while both houses have living members, legends and open prayers. Marked events stay, and so does the direct cause of each (one step, no further). Every other event goes, and a `cause` that pointed at it becomes null.
- **When and how.** At the first tick of a day (`isSweepDue`), after everything else in it; also earlier once there are 12,288 events, so that no save grows past what `readSave` accepts. Each system gives its roots as `EventRoots`: `remembered` may go at the limit, `held` never. Today that is `rememberedEvents(people)`, histories and beliefs together; open prayers are `held`; legends will come from the settlements. Afterwards each lets go of what is gone (`letBeliefsGo` with the chronicle as it was, for the share that stays, then `forgetEvents`). A feud ends with the last living member of either house.
- **The dead protect nothing.** After the events, a dead person stays only if they are a parent, grandparent, spouse or child of someone living, or are named by a living person's bond, by the `from` of a belief or in the `who` of an event that stays. Their history keeps only events that stay for another reason: what the living remember of them. If a parent or spouse of a kept dead person is gone, that link is cleared (`parents` both or none, as `readPeople` demands). One pass, no circles: nobody stays because an event names them that stays only because of them. Forgetting the dead is M5-13; until then they all stay, but their histories already follow this rule.
- A history holds at most 32 major events, the lightest go first, and 12 others, the oldest go first (`remember`).
- **At most 8,192 events after a sweep.** Above that the lightest, then the oldest, go before the dead are looked at, major or not, together with every reference to them. Never taken: feuds, legends, open prayers and the turning points of the living, in five settlements of 150 at most ~1,700, all bounded by how many live. So the limit holds however long the game runs. One village is expected to need ~2,000 after 50 game years; five would reach the limit in such a game and lose their lightest memories.
- **A belief let go leaves half of its share in the settled feelings**, whether it faded, gave way to a heavier one, or its event was taken by the limit.
- **Links.** `readSave` refuses above 16,384 events (a day's events come on top of the 8,192) and refuses an *event* id that points at nothing (in a history, a feud or a cause); kin links are checked as before. `who` may name an effigy or settlement that is lost ("an effigy that no longer stands"). A person missing from `who`, or from the `from` of a belief, cannot come from the sweep, but is shown as "someone" rather than costing the player the world. Only an id that its counter has not reached yet is refused: a newborn would get it.

## Size and cost
Measured on made-up events and beliefs, node 22, 4-core VM (M5-32, M5-33); an estimate from D-01 is how many events a long game has (50 game years, 150 people, ~30 events a day, of which ~2,000 are still referred to).

| | Plain, cloned for storage | Packed as `Int32Array`: size, packing, cloning | Checking on load |
|---|---|---|---|
| 300 events (young village) | 28 KB, 0.2 ms | 14 KB, 0.01 + 0.01 ms | 0.3 ms |
| 2,000 events (long game) | 201 KB, 1.8 ms | 94 KB, 0.06 + 0.04 ms | 1.9 ms |
| 8,192 events (the limit) | 832 KB, 7.5 ms | 384 KB, 0.23 + 0.04 ms | 9 ms |
| 2,400 beliefs (150 people, all full) | 220 KB, 1.3 ms | 47 KB, 0.09 + 0.02 ms | 0.7 ms |

- **The save packs events** (`packed.ts`) and beliefs (`people/packedBeliefs.ts`, `SaveData.beliefs`, beside the people), as it does the terrain edits: 12 integers per event (id; tick; kind, `by` and the upper bits of the tick in one; cause; 3 for the place; 3 for `who`; 2 numbers), 5 per belief (person; event; tick; from; the small fields, 23 bits, and the upper bits of the tick in one). In the sim they stay plain objects.
- A founding group of 41 with 39 dead brings 73 events (3.4 KB), 60 after the first sweep. A long game with 150 people saves ~140 KB more than its people, fog and edits, ~350 KB in all.
- **The sweep**, once per game day (9.6 s at 100x), marking and trimming everyone's history: 0.09 ms with 300 events, 0.65 ms (p95 0.9) with 2,000 events and 6,600 references (150 people with full histories), 1.2 ms at 8,192. Five settlements with 750 people together, whose histories are all full, on the day the limit bites (24,000 events): 11 ms, once per day.
- **A report**: 0.007 ms with 300 events, 0.03 with 2,000, 0.12 at the limit (the list is copied); merged 0.003-0.006 ms. Nothing happens in a tick without one but one comparison.
- **Witnesses of an event**, 150 people by day, 120 of whom see it: 0.1-0.4 ms while they believe little, 0.8-1.3 ms (p95 1.4-1.7) if every one of them holds 16 beliefs and has to let one go for it; at night 0.05 and 0.2 ms. The first events after a start take 2-3 ms, before the code is compiled. That is ten times the 10 us guessed in D-01 and more, as whoever sees it needs their feelings first. It comes only with a new event, not with each dab of a stroke or in any other tick.
- **The start of a day** with 2,400 beliefs: looking for faint ones 0.5-0.8 ms, sweeping and letting go 0.2-0.8 ms by the number of events. **Feelings** of 150 people with 16 beliefs each: 0.4-0.7 ms, only when asked for.
- **Accepted exception:** a new event that is witnessed and the start of a day are rare single steps and may take more than 1 ms. They stay within the longest frame of the village, 3 (8) ms: estimated 5-7 ms on a CPU four times slower, not yet measured there nor on a phone (M5-41).
- **Telling**, 150 people who all stand within reach of each other: 0.3-0.6 ms per game hour with one story, 0.9-1.1 with 8 beliefs each and 1.4-2.0 with 16, of which most are new to the listener (p95 up to 2.4), spread over the 150 ticks at which somebody tells. That is above the ~0.5 ms guessed in D-01 when much has happened, and accepted, as the average budget holds: whoever hears news needs their feelings first. One telling takes 0.005-0.016 ms (p95). In the whole sim, four days with nine deeds in the first three: 1.8 ms per game hour with everything around it (with the profiler on), so ~0.15 ms per frame at 100x and nothing to see at 1x. Changed beliefs make new records of the people up to 130 times an hour, so the movement takes those over without looking at the settlements again.
- Budget for all of it: 0.2 ms per frame on average at 100x on the VM, no step over 1 ms but for that exception, within the budget of people in [simulation](simulation.md). Memory under 2 MB.

## Left out on purpose
- Beliefs about other people (gossip, reputation among villagers): only events that may be the god's get beliefs. The record would allow it.
- Stories without any event behind them, and changed victims or places within a story. Settled by the owner (2026-12-26): a rumour changes only the meaning (`reading`) and the size (`grown`) of a story, never whom or where it happened, and nobody invents one. So a belief needs no fields of its own for who and where.
- Lies told on purpose.
- Beliefs of settlements without person records: aggregates (M5-27) will hold shares per reading.
- A list of witnesses, a log of who told whom when, and undoing a belief when its teller is proved wrong.
