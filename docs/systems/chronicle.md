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
const Author = { Nature: 0, God: 1, People: 2 } as const;

/** Plain JSON, frozen. */
interface ChronicleEvent {
  readonly id: EventId;
  readonly tick: Tick;                    // may lie before tick 0
  readonly kind: EventKind;
  readonly by: Author;
  readonly at: readonly [number, number, number] | null; // unit direction, 5 decimals; null = far away, long ago
  readonly who: readonly EntityId[];      // at most 3, in the order of EVENTS[kind].who
  readonly numbers: readonly number[];    // at most 2 whole numbers, as EVENTS[kind].numbers
  readonly cause: EventId | null;         // rain <- prayer <- dry spell
}

interface Chronicle { readonly nextId: EventId; readonly events: readonly ChronicleEvent[] } // ascending id

interface EventKindInfo {
  readonly name: string;
  readonly major: boolean;                // stays in a history for good
  readonly who: readonly {
    readonly role: string;
    readonly is: 'person' | 'settlement' | 'effigy'; // these have separate id ranges
    readonly touched?: 'helped' | 'harmed';
  }[];
  readonly numbers: readonly { readonly what: string; readonly max: number }[];
  readonly weight: number;                // 1-100: feelings, telling, forgetting and notices all use it
  readonly seenFromM: number;             // 0 = only those in `who`
  readonly wakes?: true;                  // sleepers notice it too
  readonly eases?: Need;                  // rain eases thirst
  readonly readings?: Partial<Record<Reading, number>>; // absent = nobody asks whether the god did it
  readonly mergeWithin?: { readonly ticks: Tick; readonly metres: number };
  readonly startsFeud?: true;
}
const EVENTS: Readonly<Record<EventKind, EventKindInfo>>;
```

**`Fact` becomes this record.** There is one history, not two. `FactKind` 0-9 stay the first ten `EventKind`s and `FACTS` grows into `EVENTS`. `Person.history` and `Dead.history` become lists of `EventId`, `Feud.began` an `EventId`. `rememberFact` keeps its rule (major ones stay, 12 minor ones) and works on ids. The save migration gathers the old facts, makes one event of equal ones (same tick, kind, `who` and numbers: today both spouses hold a copy of the wedding), numbers them by tick, and sets `by: People`, `at: null`, `cause: null`. The generator returns `{ people, events }` with ids from 1; on arrival the chronicle adopts the batch and shifts the ids, so `prepareArrival` can still make the group early.

**What is recorded**: only what somebody could still tell tomorrow. Eating, walking and going to work are state, not events. Births and ordinary deaths stay in the person records, as now; a death with a cause worth telling gets an event as well, and the record keeps the date.

**How a system reports**
- Sim systems get `record(report)` (all fields but `id`) from `createSim` and call it once, where the thing takes effect. Systems run in a fixed order within a tick, so ids are deterministic. `cause` is given by the system that knows it.
- `mergeWithin`: a stroke of 40 dabs is one event "raised the land" whose number grows, not 40. A merged report adds no second belief.
- `shared/events.ts` stays what it is: signals for render and UI, gone after the tick, among them many that nobody in the world would tell (`FogRevealed`, `CommandRejected`, `TimeSpeedChanged`). The chronicle never listens to them. In the other direction there is one new signal, `EventRecorded { event }`, for notices and effects.
- **Worker systems** cannot call `record`: their events arrive when the worker is done, which differs from run to run. Such a report enters at a fixed tick, its own plus `REPORT_DELAY_TICKS` (100: 10 s at 1x, 0.1 s at 100x), ordered by (tick, kind, place). If the worker has not got that far, the sim does not advance until it has (see "Where people think" in [simulation](simulation.md)). Weather is not saved, so a report still on its way when the game closes is lost with its storm.
- `StormStarted` names the middle of a storm where it was born, not whom it hits. So the weather worker is given the settlements' cells to watch (`watch { fromTick, cells }`, in force from that step on) and reports storm, rain and dry spell for each. Reading `WeatherView` for this would not do: its snapshots come by real time.

**First kinds**: the ten of M5-02; effigy raised, land raised or lowered, people settled (M5-32); storm, rain and dry spell at a settlement (M5-36); rain sent, lightning sent (M5-37); prayed, prayer unanswered (M5-38). Every miracle of the small opening has a natural twin that looks the same: that is where false credit and false blame come from.

## Beliefs
```ts
interface Belief {                        // at most one per person and event
  readonly event: EventId;
  readonly reading: Reading;              // registry READINGS, below
  readonly certainty: number;             // 1-100
  readonly from: EntityId | null;         // who told them; null = saw it themselves
  readonly tick: Tick;                    // since when
  readonly grown: 0 | 1 | 2 | 3;          // how much the story has grown on the way
  readonly why: ReadingReason;            // what weighed most: a trait, was thirsty, lost kin, was told, ...
}
// Person.beliefs: readonly Belief[]      at most MAX_BELIEFS = 16, from the age of 6
```

| Reading | What they say | Love | Fear | Awe |
|---|---|---|---|---|
| mercy | the god helped us | +30 | | +5 |
| wrath | the god struck us | -10 | +35 | +5 |
| wonder | the god showed its might | | +5 | +30 |
| neglect | the god could have helped and did not | -20 | -5 | -10 |
| chance | the god had nothing to do with it | | | |

**Who saw it.** Decided once, in the tick in which the event is recorded: whoever is in `who`, and everyone awake (asleep too if it `wakes`) within `seenFromM` of the place. Hills do not block the view: a line of sight costs terrain heights, and nobody would notice the difference. One distance per person and event, ~10 us for 150 people, a few events per minute at most. Witnesses are not listed anywhere: a belief with `from: null` says it. Because it happens in the same tick, people react at once when the player acts.

**How a reading is chosen.** One pure function, used by witnesses and by listeners:

`score(reading) = base + traits + values + touched + feelings + prayer + told + noise`

- *base*: `EVENTS[kind].readings`; `chance` starts high, so one lucky rain converts nobody.
- *traits, values*: registry entries name the readings they lean to (devout and grateful to mercy, timid and guilty to wrath, doubting to chance). An `Effect` of a new sort, `on: 'reading'`. Values come with M5-43; until then the sum has no such term.
- *touched*: were they helped or harmed, or someone they love or hate (kin, bonds), or did it ease a need they had, by how urgent the need was.
- *feelings*: who loves the god sees mercy, who fears it sees wrath. This lets villages drift apart, so its share is capped at 25 points.
- *prayer*: the event's cause is a prayer from their house or a friend.
- *told*: a listener's bonus for the teller's reading.
- *noise*: 0-15 from `hashToUnit(seed, event, person, reading)`. No stream, so nothing depends on order.

The highest score wins, certainty is 30 to 95 by its lead over the second, `why` is the largest term. The event's `by` is **not** a term: nobody can feel the truth, and a natural storm is read by the same rule as the god's lightning.

**Rumour.** Once per game hour (400 ticks, each person at their own tick) everyone awake and in company tells one belief to one person within 15 m, picked by hash. They tell what weighs most: weight x certainty x freshness, never `chance`, never under 20 certainty.
- *Trust* 0-1 from the bond, kinship, a feud between the houses, and the listener's traits. Too little: not believed, nothing stored.
- Otherwise the listener reads the event for themselves with the *told* bonus. So a story mostly keeps its reading and sometimes turns: "it spared us" becomes "it struck them".
- `certainty` = the teller's x trust x 0.85. `grown` goes up by one with a chance that the teller's traits raise. A grown story moves feelings by 20 % more per step and is worded larger ("the bolt burned the whole hill"): each kind has its sentences per step.
- Who already believes something about the event becomes surer when told the same (up to 95), and changes their mind only if the new version is surer than their own; own eyes count 1.5 times.
- Nobody takes a story back from someone who has it, through any number of others, from them. This keeps every chain free of circles.

Aim for tuning: half of a village of 36 has heard of a great deed within half a game day (8 minutes at 1x).

**Things never done.** The god gets credit or blame for what nature or people did, loses credit for its own deeds, and small deeds grow. A story always starts from a real event, though; people do not invent one from nothing, so the player can always be shown what truly happened.

**Feelings follow beliefs, not the truth.**
- `now(feeling) = settled + sum over beliefs of points(reading) x weight/100 x certainty/100 x (1 + 0.2 x grown) x fade x 1/n`, cut to 0-100. `fade` is a factor per day since the belief (love 0.96, awe 0.88, fear 0.80). `n` is the belief's rank among those of the same kind and reading, strongest first: the third rain in a row is worth a third.
- *Settled* is today's `Person.feelings`, so saved people keep what they feel. A belief that is let go leaves half of its share there. (That settled feelings fade in a neglected village comes with M5-15.)
- Worked out again when a belief changes and once per game day, not per tick. Devotion is `devotion(now)`.
- The sum *is* the explanation: "Love 41: the rain after the dry spell +18, from her childhood 23".

**What the player sees.** The card of a person says what they believe about the god that weighs most, how sure they are, and from whom: "Thinks the storm was your wrath, quite sure, because her roof went. Heard it from Oda." The name leads to Oda, who has her own version, and so on to someone who was there, or to one who has forgotten. Beside it stands the truth ("It was weather, not you"), unless the place lies under the fog. For the whole village the same data gives "what they say": each event with the share of every reading.

## Memories, inner life and dreams
- **Memories** are `Person.history`: ids of events that happened to them (major ones for good). Beliefs are about the god, memories about their life; an event can be in both.
- **A changed trait or value** is an event of its own (`TurnedDevout`: who, trait gained, trait lost) whose `cause` is the deed. `Person.traits` holds only the result, the history says when and why. At most two turning points per life, checked when someone is `helped` or `harmed` by an event of weight 70 or more, within `MAX_TRAITS` and without opposites.
- **Values**: `Person.values`, two ids of a registry of about eight (family, courage, plenty, freedom, piety, ...). An entry must name its effect.
- **The dream**: `Person.dream: { kind, about: EntityId | null, since: Tick } | null`, one per person, from a registry with a test for "came true". Coming true or being lost is an event.
- Values and dreams come with M5-43. Saved people then get theirs from a hash of seed and id.

## Legends, prayers and notices
All are readers; what they store is an id and little else.
- **Prayer**: an event `Prayed` (who, need), its `cause` whatever brought the need. `Settlement.openPrayers: { event, until }[]`, at most 5. A miracle that eases the need in that place takes the prayer as its cause and closes it. So does natural rain, and the god gets thanked for it. After a day without help comes `PrayerUnanswered`, which people may read as neglect.
- **Legend**: `Settlement.legends: { event, reading, grown, since }[]`, at most 8. Once per season: an event that 40 % of the adults have read the same way for a year becomes one, in the wording most of them hold. Its believers drop their own belief (with its share of feelings), who grows up there learns it. The lightest gives way when the list is full. Customs and festivals later refer to a legend (M5-44).
- **Notice**: the UI listens to `EventRecorded` and decides by weight, by favourites and by whether the place is under the fog. Nothing is saved (M5-14).

## Forgetting
- A person keeps the 16 beliefs with the most weight x certainty x fade, and drops any below a small floor.
- Once per game day the chronicle is swept: an event stays if a history, belief, feud, legend or open prayer refers to it, or if it is the direct cause of one that does. Any other goes, and a `cause` that pointed at it becomes null. Referred to for good: major memories, feuds, legends.
- Histories get a cap too: 32 major events for the living, 8 for the dead, the lightest go first. Forgetting the dead themselves is M5-13.
- After the sweep the sim holds at most 8,192 events; above that the oldest minor memories go. No honest world should get there. `readSave` refuses above 16,384, and it refuses an id that points at nothing.

## Size and cost
Made-up records of the shapes above, node 22, 4-core VM; events at the end of a long game are an estimate (50 game years, 150 people, ~30 events a day, of which ~2,000 are still referred to).

| | JSON, or cloned for storage | Packed as `Int32Array` |
|---|---|---|
| 300 events (young village) | 34 KB, 0.3 ms | 14 KB, 0.1 ms |
| 2,000 events (long game) | 227 KB, 2.4 ms | 94 KB, 0.1 ms |
| 2,400 beliefs (150 people, all full) | 202 KB, 1.3 ms | 47 KB, < 0.1 ms |

- **The save packs both**, as it does the terrain edits: 12 integers per event, 5 per belief. The save is written every 10 s, and 3.7 ms here would be some 15 ms on a phone. In the sim they stay plain objects.
- A long game with 150 people so saves ~140 KB more; together with people, fog and edits ~350 KB.
- **Main thread**: a rumour round for 150 people ~0.5 ms, spread over 400 ticks (all distances measured 0.15 ms, the rest estimated); the sweep ~0.4 ms once per game day (9.6 s at 100x, measured on 2,000 events and 9,000 references); witnessing ~10 us per event (estimated). Budget for all of it: 0.2 ms per frame on average at 100x on the VM, no step over 1 ms, within the budget of people in [simulation](simulation.md). Memory under 2 MB.

## Left out on purpose
- Beliefs about other people (gossip, reputation among villagers): only events that may be the god's get beliefs. The record would allow it.
- Stories without any event behind them, and lies told on purpose.
- Changed places or persons within a story: `reading` and `grown` carry the drift. A different victim would need its own fields and is hard to show on a phone.
- Beliefs of settlements without person records: aggregates (M5-27) will hold shares per reading.
- A list of witnesses, a log of who told whom when, and undoing a belief when its teller is proved wrong.
