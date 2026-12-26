# Chronicle: deeds, beliefs and what is remembered
Part of the [architecture index](../ARCHITECTURE.md). **Designed (D-01, 2026-12-26), not built.** The tasks that build it (M5-32 on) replace this line and correct what turns out differently. All numbers are starting values.

One record of what happened. Memories, rumours, legends, prayers, notices and the person sheet all point at it; none keeps its own copy of an event. What people *think* happened is stored apart from it, per person.

```
systems --record()--> chronicle --witnesses--> beliefs --rumour--> beliefs of others
                          |                       |
          history, feuds, prayers, notices     feelings -> devotion -> faith, power
                                                  |
                                               legends
```

## The event record
`src/sim/chronicle/`, pure. It imports nothing from `people`; `people` and the other systems import it.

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
  readonly numbers: readonly { readonly what: string; readonly max: number }[];
  readonly weight: number;                // 1-100: feelings, telling, forgetting and notices all use it; may scale with numbers[0]
  readonly seenFromM: number;             // 0 = only those in `who`
  readonly loud?: true;                   // may wake sleepers
  readonly eases?: Need;                  // rain eases thirst
  readonly readings?: Partial<Record<Reading, number>>; // absent = nobody asks whether the god did it
  readonly mergeWithin?: { readonly ticks: Tick; readonly metres: number };
  readonly startsFeud?: true;
}
const EVENTS: Readonly<Record<EventKind, EventKindInfo>>;
```

**`Fact` becomes this record.** There is one history, not two. `FactKind` 0-9 stay the first ten `EventKind`s and `FACTS` grows into `EVENTS`. `Person.history` and `Dead.history` become lists of `EventId`, `Feud.began` an `EventId`. `rememberFact` keeps its rule (major ones stay, 12 minor ones) and works on ids. The save migration gathers the old facts, makes one event of equal ones (same tick, kind, `who` and numbers: today both spouses hold a copy of the wedding), numbers them by tick, and sets `by: People`, `at: null`, `cause: null`. The generator returns `{ people, events }` with ids from 1; on arrival the chronicle adopts the batch and shifts the ids, so `prepareArrival` can still make the group early.

**Ids are never used again**, for anything an event can name. Today the next effigy or settlement gets the highest id + 1 (`nextId` in `effigies.ts`), so after the newest one is lost its id comes back, and an old event would speak of the new one. M5-32 saves a counter for effigies, settlements, houses and persons; the migration starts each above the highest id in the save.

**What is recorded**: only what somebody could still tell tomorrow. Eating, walking and going to work are state, not events. Births and ordinary deaths stay in the person records, as now; a death with a cause worth telling gets an event as well, and the record keeps the date.

**How a system reports**
- Sim systems get `record(report)` (all fields but `id`) from `createSim` and call it once, where the thing takes effect. Systems run in a fixed order within a tick, so ids are deterministic. `cause` is given by the system that knows it.
- `mergeWithin`: a stroke of 40 dabs is one event "raised the land" whose number grows, not 40. A merged report adds no second belief. Reports merge whoever caused them: if only those with the same `by` did, the number of beliefs would tell the author. If they differ, `by` becomes `Mixed`, and the line of the truth says so: "Part of this rain was yours, part was weather."
- `shared/events.ts` stays what it is: signals for render and UI, gone after the tick, among them many that nobody in the world would tell (`FogRevealed`, `CommandRejected`, `TimeSpeedChanged`). The chronicle never listens to them. In the other direction there is one new signal, `EventRecorded { event }`, for notices and effects.
- **Worker systems** cannot call `record`: their results arrive when the worker is done, which differs from run to run. Such a report enters at a fixed tick, its own plus `REPORT_DELAY_TICKS` (100: 10 s at 1x, 0.1 s at 100x), ordered by (tick, settlement). If the worker has not got that far, the sim does not advance until it has (see "Where people think" in [simulation](simulation.md)).
- **The worker must then say how far it is.** Today it posts nothing between events until a snapshot is due (`SNAPSHOT_INTERVAL_MS`, 200 ms = 200 ticks at 100x), so the sim would stop several times a second. New message `progress { step, reports }` at the end of every slice (at most 12 ms) and whenever it has caught up; snapshots stay at 200 ms. At 100x and 30 FPS a frame asks for 33 ticks, 3-4 weather steps, 2-3 ms in the worker (~10 ms on a phone, estimated); the answer is there one or two frames later, 33-67 ticks old, within the 100. Only a frame longer than ~50 ms makes time run slower for a moment.
- **Weather at a settlement.** `StormStarted` names where a storm was born, not whom it hits, and `WeatherView` comes by real time. So the weather worker is given the settlements' cells to watch (`watch { fromTick, cells }`, in force from that step on) and reports once per game hour what fell and blew there: rain as a ratio to what is normal for the place and season, and the strongest storm.
- **The sim, not the weather, remembers.** The weather starts cold at every load (its `droughtEma` at 1, no drought), so a drought kept there would end by reopening the app. Each settlement has a saved `sky { wetness, dry, storm, rain }`: `wetness` is the mean of the hourly rain over about two days (`w += (rain - w) / 48`), `dry` begins below 0.25 and ends above 0.6, storm and rain have thresholds with hysteresis of their own. The events come from changes of these flags, so a reload neither ends a dry spell nor reports the same storm again. The weather after a reload is another one, as today, but the need for rain stays. An hour that was still on its way is left out, not counted as dry.

**First kinds**: the ten of M5-02; effigy raised, land raised or lowered, people settled (M5-32); storm, rain and dry spell at a settlement (M5-36); lightning (M5-37); prayed, prayer unanswered (M5-38).

**A kind is what people see, never who did it.** Rain is one kind, whether it came with the weather or by miracle, and so is lightning: storms over a settlement strike now and then too, at a time and place hashed from seed, settlement and hour. Weight, range, base readings, `mergeWithin`, prayers and the rank of repeats depend on the kind alone, and `by` is read by one place only: the line of the truth on the player's card. A test holds this: the same event with another `by` gives the same beliefs, rumours and feelings.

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
  readonly why: ReadingReason;            // what weighed most: a trait, was thirsty, lost kin, was told, ...
}
// Person.beliefs: readonly Belief[]      at most MAX_BELIEFS = 16, from the age of 6
```

| Reading | What they say | Love | Fear | Awe |
|---|---|---|---|---|
| mercy | the god helped us | +50 | | +10 |
| wrath | the god struck us | -10 | +70 | +10 |
| wonder | the god showed its might | | +5 | +45 |
| neglect | the god could have helped and did not | -30 | -5 | -15 |
| chance | it was not the god's doing | | | |

**Who saw it.** Decided once, in the tick in which the event is recorded: whoever is in `who`, and of those within `seenFromM` of the place the ones who notice: all who are awake and outdoors, 40 % of those indoors, 15 % of sleepers if it is `loud`, else none (by hash of event and person). So a bolt by day has about half of the village as witnesses, by night a few, and rumour has work to do (whoever slept through the rain still had their thirst eased by it, which counts when they are told). Hills do not block the view: a line of sight costs terrain heights, and nobody would notice the difference. One distance per person and event, ~10 us for 150 people (estimated), a few events per minute at most. Witnesses are not listed anywhere: a belief with `from: null` says it. Because it happens in the same tick, people react at once when the player acts.

**How a reading is chosen.** One pure function, used by witnesses and by listeners:

`score(reading) = base + traits + values + touched + feelings + prayer + told + noise`

- *base*: `EVENTS[kind].readings`; `chance` starts high, so one lucky rain converts nobody.
- *traits, values*: registry entries name the readings they lean to (devout and grateful to mercy, timid and guilty to wrath, doubting to chance). An `Effect` of a new sort, `on: 'reading'`. Values come with M5-43; until then the sum has no such term.
- *touched*: were they helped or harmed, or someone they love or hate (kin, bonds), or did it ease a need they had, by how urgent the need was.
- *feelings*: who loves the god sees mercy, who fears it sees wrath. This lets villages drift apart, so its share is capped at 25 points.
- *prayer*: the event's cause is a prayer from their house or a friend.
- *told*: a listener's bonus for the teller's reading.
- *noise*: 0-15 from `hashToUnit(seed, event, person, reading)`. No stream, so nothing depends on order.

The highest score wins, certainty is 30 to 95 by its lead over the second, `why` is the largest term. The event's `by` is **not** a term: nobody can feel the truth.

**Rumour.** Once per game hour (400 ticks, each person at their own tick) everyone awake and in company tells one belief to one person within 15 m, picked by hash. They tell what weighs most: weight x certainty x freshness, never `chance`, never under 20 certainty.
- *Trust* 0-1 from the bond, kinship, a feud between the houses, and the listener's traits. Too little: not believed, nothing stored.
- Otherwise the listener reads the event for themselves with the *told* bonus. So a story mostly keeps its reading and sometimes turns: "it spared us" becomes "it struck them".
- `certainty` = the teller's x trust x 0.85. `grown` goes up by one with a chance that the teller's traits raise. A grown story moves feelings by 20 % more per step and is worded larger ("the bolt burned the whole hill"): each kind has its sentences per step.
- Who already believes something about the event becomes surer when told the same (up to 95), and changes their mind only if the new version is surer than their own; own eyes count 1.5 times. That does not protect *chance*: who thought nothing of the rain can be talked into a miracle.
- **Chains never go round.** A chain is followed only while `hops` falls from one person to the next. If the teller's belief has as many hops or more by now (they forgot and heard it again, or changed their mind), it ends there: "Ana tells it differently now". Nothing has to be checked when telling, and who has forgotten can hear the story back.

Aim for tuning: half of a village of 36 has heard of a great deed within half a game day (8 minutes at 1x).

**Things never done.** The god gets credit or blame for what nature or people did, loses credit for its own deeds, and small deeds grow. A story always starts from a real event, though; people do not invent one from nothing, so the player can always be shown what truly happened.

**Feelings follow beliefs, not the truth.**
- `now(feeling) = settled + sum over beliefs of points(reading) x weight/100 x certainty/100 x (1 + 0.2 x grown) x fade ^ days x 0.7 ^ (n - 1)`, cut to 0-100. `fade` per day: love 0.96, awe 0.88, fear 0.80. `n` is the belief's rank among those of the same kind and reading, strongest first: the third rain in a row counts half.
- `days` is the difference of the two day numbers (`dayIndex` now and of the belief), a whole number. So feelings are a function of the saved beliefs and today's date: closing and opening the game changes nothing, whenever they are worked out.
- *Settled* is today's `Person.feelings`, so saved people keep what they feel. A belief that is let go, for any reason, leaves half of its share there. (That settled feelings fade in a neglected village comes with M5-15.)
- Worked out again when a belief changes and at the start of a day, not per tick. Devotion is `devotion(now)`.
- The sum *is* the explanation: "Love 41: the rain after the dry spell +18, from her childhood 23".

**Can a village be won?** Weights: rain that eases a need, and lightning, 60; land raised or lowered 15-50 by how much moved. Worked out for 4,000 made-up adults with settled feelings of 4, certainties of 45-90, and 45 % who read the first deed the god's way, 10 points more with each further one, up to 92 %:

| Play | Devotion at the end of each day | Reaches 60 |
|---|---|---|
| Love: one rain a day | 19, 30, 40, 50, 57, 63 | with the 6th rain, day 6: 96 minutes at 1x |
| Fear: two bolts a day | 30, 51, 64 | with the 6th bolt, day 3: 48 minutes |
| Awe: a bolt and a shaping of the land a day, read as wonder | 25, 44, 60, 70 | days 3-4: 48-64 minutes |
| Awe: only bolts, two a day | 26, 41, 52, 57, then falling | never: wonders must vary |
| One rain, then nothing | 19, 18, 18, 17 | never |

Afterwards, without new deeds: love still 40 after ten more days, fear 38 after three. That is the character the three have in DESIGN.md. Income has to allow it: one believer's day of worship pays for one rain or two bolts (M5-38). A shower adds about 0.2 to `wetness`, so a dry spell takes several. A played village mixes all three; M5-40 tests the numbers with the real rules.

**What the player sees.** The card of a person says what they believe about the god that weighs most, how sure they are, and from whom: "Thinks the storm was your wrath, quite sure, because her roof went. Heard it from Oda." The name leads to Oda, who has her own version, and so on to someone who was there, or to one who has forgotten. If the teller has died, their name opens the card of the dead: name, years, cause of death, and that nobody can ask them any more; the chain ends there, as beliefs die with their holder. Beside it stands the truth ("It was weather, not you"), unless the place lies under the fog. For the whole village the same data gives "what they say": each event with the share of every reading.

## Memories, inner life and dreams
- **Memories** are `Person.history`: ids of events that happened to them (major ones for good). Beliefs are about the god, memories about their life; an event can be in both.
- **A changed trait or value** is an event of its own (`TurnedDevout`: who, trait gained, trait lost) whose `cause` is the deed. `Person.traits` holds only the result, the history says when and why. At most two turning points per life, checked when someone is `helped` or `harmed` by an event of weight 70 or more, within `MAX_TRAITS` and without opposites.
- **Values**: `Person.values`, two ids of a registry of about eight (family, courage, plenty, freedom, piety, ...). An entry must name its effect.
- **The dream**: `Person.dream: { kind, about: EntityId | null, since: Tick } | null`, one per person, from a registry with a test for "came true". Coming true or being lost is an event.
- Values and dreams come with M5-43. Saved people then get theirs from a hash of seed and id.

## Legends, prayers and notices
All are readers; what they store is an id and little else.
- **Prayer**: an event `Prayed` (who, need), its `cause` whatever brought the need. `Settlement.openPrayers: { event, until }[]`, at most 5. Whatever eases the need in that place, miracle or weather alike, gets the prayer as its cause and closes it. After a day without help comes `PrayerUnanswered`, which people may read as neglect.
- **Legend**: `Settlement.legends: { event, reading, grown, since }[]`, at most 8. Once per season: an event that 40 % of the adults have read the same way for a year becomes one, in the wording most of them hold. Its believers drop their own belief (with its share of feelings), who grows up there learns it. The lightest gives way when the list is full. Customs and festivals later refer to a legend (M5-44).
- **Notice**: the UI listens to `EventRecorded` and decides by weight, by favourites and by whether the place is under the fog. Nothing is saved (M5-14).

## Forgetting
- A person keeps the 16 beliefs with the most weight x certainty x fade, and drops any below a small floor.
- **Once per game day a sweep keeps what the living still refer to.** It marks from these roots only: the living (their histories and beliefs), feuds while both houses have living members, legends and open prayers. Marked events stay, and so does the direct cause of each (one step, no further). Every other event goes, and a `cause` that pointed at it becomes null.
- **The dead protect nothing.** After the events, a dead person stays only if they are a parent, grandparent, spouse or child of someone living, or are named by a living person's bond, by the `from` of a belief or in the `who` of an event that stays. Their history keeps only events that stay for another reason: what the living remember of them. If a parent or spouse of a kept dead person is gone, that link is cleared (`parents` both or none, as `readPeople` demands). One pass, no circles: nobody stays because an event names them that stays only because of them. Forgetting the dead is M5-13; until then they all stay, their histories already follow this rule.
- A living person's history holds at most 32 major events; the lightest go first.
- **At most 8,192 events after a sweep.** Above that the lightest, then the oldest, go before the dead are looked at, major or not, together with every reference to them. Never taken: feuds, legends, open prayers and the turning points of the living, in five settlements of 150 at most ~1,700, all bounded by how many live. So the limit holds however long the game runs. One village is expected to need ~2,000 after 50 game years; five would reach the limit in such a game and lose their lightest memories.
- **A belief let go leaves half of its share in the settled feelings**, whether it faded, gave way to a heavier one, or its event was taken by the limit.
- **Links.** `readSave` refuses above 16,384 events (a day's events come on top of the 8,192) and refuses an *event* id that points at nothing; kin links are checked as today. `who` may name an effigy or settlement that is lost ("an effigy that no longer stands"). A person missing from `who`, or from the `from` of a belief, cannot come from the sweep, but is shown as "someone" rather than costing the player the world.

## Size and cost
Made-up records of the shapes above, node 22, 4-core VM; events at the end of a long game are an estimate (50 game years, 150 people, ~30 events a day, of which ~2,000 are still referred to).

| | JSON, or cloned for storage | Packed as `Int32Array` |
|---|---|---|
| 300 events (young village) | 34 KB, 0.3 ms | 14 KB, 0.1 ms |
| 2,000 events (long game) | 227 KB, 2.4 ms | 94 KB, 0.1 ms |
| 2,400 beliefs (150 people, all full) | 202 KB, 1.3 ms | 47 KB, < 0.1 ms |

- **The save packs both**, as it does the terrain edits: 12 integers per event (id, tick, kind and `by` in one, cause, 3 for the place, 3 for `who`, 2 numbers), 5 per belief (person, event, tick, from, and the small fields in one: 23 bits). The save is written every 10 s, and 3.7 ms here would be some 15 ms on a phone. In the sim they stay plain objects.
- A long game with 150 people so saves ~140 KB more; together with people, fog and edits ~350 KB. At the limit of 8,192 events it is 384 KB for the events alone.
- **Main thread**: a rumour round for 150 people ~0.5 ms, spread over 400 ticks (all distances measured 0.15 ms, the rest estimated); the sweep ~0.4 ms once per game day (9.6 s at 100x, measured on 2,000 events and 9,000 references); witnessing ~10 us per event (estimated). Budget for all of it: 0.2 ms per frame on average at 100x on the VM, no step over 1 ms, within the budget of people in [simulation](simulation.md). Memory under 2 MB.

## Left out on purpose
- Beliefs about other people (gossip, reputation among villagers): only events that may be the god's get beliefs. The record would allow it.
- For now, and an open question for the owner (DESIGN.md): stories without any event behind them, and changed victims or places within a story. `reading` and `grown` carry the drift. A different victim would need its own fields.
- Lies told on purpose.
- Beliefs of settlements without person records: aggregates (M5-27) will hold shares per reading.
- A list of witnesses, a log of who told whom when, and undoing a belief when its teller is proved wrong.
