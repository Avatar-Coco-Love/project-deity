# People and settlements
Part of the [architecture index](../ARCHITECTURE.md). A section named in quotes ("Fog of war") that is not on this page is found through that index.

**Interfaces** (stable: a change updates this list in the same PR):
- People (M5-02, `src/sim/people/`): `generateGroup({ seed, tick, size?, feelings? }) -> People`, `readPeople(raw, now) -> People` (throws on any fault), `rememberFact(history, fact)`, `closeKin(a, b, find)`, `ageAt`, `isAdult`, `devotion(feelings)` (see "People")

## People (M5-02, `src/sim/people/`)
Records of persons and the generator of a founding group. The sim holds them as `SimView.people`, and the save keeps them (M5-03).

**The record** (`person.ts`), plain JSON data: `People { version, persons, dead, houses, feuds }`.
- `Kin { id, name, sex, house, birth, parents (both or none), spouse, history }` is what a family tree needs of anyone. `Dead` adds `death` and `cause`; `Person` (living) adds `body` (soundness 0-100 for 7 parts, 0 = lost), `traits`, `skills` (0-100 by `Skill`), `likes`, `dislikes`, `bonds { to, regard }` (-100 grudge to 100 friend, each side its own) and `feelings { love, fear, awe }`. The living and the dead share one range of ids, houses have theirs.
- `Feud { houses, began }`: stored once, so both houses tell of the same deed.
- **Nothing derived is stored**: age from `birth` (often before tick 0) and the clock, kin from `parents`, devotion from the feelings, births, deaths and children not repeated as facts.
- **History**: `Fact { tick, kind, who, numbers }`, oldest first. `FACTS[kind]` says who takes which part, what the numbers mean and whether it is major. Major facts stay; `rememberFact` drops the oldest minor one past `MAX_MINOR_FACTS` (12). M5-32 turns facts into events of the shared [chronicle](chronicle.md) and histories into lists of their ids: do not add a second store, and new fact kinds only there.

**Registries**: `TRAITS`, `LIKES` (what it does to those who like it, and to those who do not), `SKILL_NAMES`, `FACTS`, `NAMING_CUSTOMS`. Ids are saved: append, never renumber. An `Effect` is data on `mood` (at a `Moment`), `workSpeed`, `jobChoice` or `relationships`; an entry without one does not compile.

**The generator**: `lineage.ts` lives through the group's last 95 years, year by year from a few couples on (marriages, births, deaths, feuds), so dates, ages and kinship agree by construction. It does so again until the group is plausible (`PLAUSIBLE_GROUP`: share of children, an elder, no house above half, a feud; at most 40 times, then the best). Of the dead it keeps parents and grandparents, spouses, children and whoever a fact names. `generate.ts` adds names (`isFitName` keeps out rude ones and slurs), character, skills, friends and enemies; ids go by age. Own RNG forks for each part, so other `feelings` leave the people the same. Numbers in `params.ts`.

**The check** (`readPeople`) returns a frozen copy with known fields only, or throws: types, ranges, caps, registry ids, links to existing persons and houses, parents old enough (which rules out circles) and alive, mutual marriages. It does not refuse what a long game can bring (people of any age, friends across a feud, widows married again). Skills missing at the end count as 0. **To change it:** every addition (a skill, trait, like, fact kind or optional field) raises `SAVE_VERSION`, with a migration step that changes nothing; otherwise an older build still in a browser's cache would call the save unreadable or drop the field instead of saying it is newer. A change of shape or meaning, or a lower cap, also raises `PEOPLE_VERSION`, with a step that does the work.

**Measured** (node 22, 4-core VM): a person ~0.48 KB, a dead one ~0.18 KB, as JSON or structured clone alike. The default group (36 people, 37 dead) 22 KB; 150 people with 147-155 dead ~97 KB; 150 with every cap full and 20 major facts each ~390 KB. Generation 7 ms on average, 40 ms at worst (150 people: 28 / 53 ms), once per group (when: see "Settlements"). `readPeople` 2 ms for 150.

## Settlements (M5-03, `src/sim/settlements/`)
A group of people, the place they live at and what they have in store. Pure, on the main thread, stepped from `Sim.tick()`.

**State**: `Settlement { id, stage, home, founded, members, stocks }`, plain data. `stage` is a `Stage` (band, tribe, village, city, civilization; the first group is a band), `home` a unit direction or null (looking for a place), `members` ids of `People.persons` (everyone is a member of exactly one), `stocks` whole `STOCK_UNITS_PER_KG`ths (1/1,920 kg) by `Resource`. Stages and resources are saved ids: append only.
- `SimView.settlements` adds what follows from it: `controlled` (always true until M5-40) and `stores: Store { kg, roomKg, needPerDay, gatheredPerDay, usedPerDay, days }[]`. `SimView.people` is everyone; `SimView.settling` is `coming`, `noSite` or null.
- Everything happens on ticks that are multiples of `stepTicks` (50), so the views stay the same objects in between, and nothing depends on the time speed or on when a world was saved.

**The first group** comes at the first step 100 ticks (10-15 s at 1x) after the first effigy was raised, if there is no settlement: a saved world of M4 gets its group within 5 s. Nobody comes while paused. If the first effigy is gone by then, the next in the list counts; a settlement stays when effigies go.
- Its people are `generateGroup({ seed, tick: 0 })` moved to the tick of arrival (`movePeopleInTime`), which is exactly the group generated for that tick. So `Sim.prepareArrival()` can make them behind the loading box (`openGame`), whenever they come; without it the sim makes them on arrival, with the same outcome.
- **Site** (`site.ts`, `SITE_PARAMS`): `findSite(search, near)` compares places on rings 120-600 m from the effigy, then 660-960 m. A place must be revealed, 60 m from every effigy and 400 m from other homes, slope <= 0.25, no edge more than 10 m above or below the middle, and dry (`standingWaterAt` every 2.5 m) over 35 m plus a margin of 10 m. The best has fertile ground and fresh water near, and is near the effigy; a farther one must be better by a quarter.
- The first effigy is asked first, then the others in turn, at most two per step. `noSite`: there is no place at any. They look again when the effigies, the fog or the terrain edits change. The player is told once per wait (once more after a reload, as that is not saved).
- **Its ground**: no effigy within 60 m of the middle, no shaping within 35 m (`occupied`).

**Stocks** (`resources.ts`, registry `RESOURCES`): food, water and wood, each with the need of an adult and a child, what an adult brings home, room and what the group arrives with, in kg or days. Each step `flowOf(resource, stock, hands) -> { need, gathered, used, room }`, all whole numbers; the new stock is `stock + gathered - used`, never below 0. People gather what they use and what still fits, so stores fill to their room (10, 2 and 6 days) and stay there, also with two thirds children. **Until M5-06** this is the same everywhere, takes nothing from the land, and running out would have no effect. A change of the unit, the step or the day needs a save migration.

**Another planet version** (`recheckSettlements`): a settlement with water within its 35 m moves to the best place around the old one; if there is none, `home` is null, the people live on, and they settle (`PeopleSettled`) by the rules above. Slope takes no home. The notice of the remade world says so.

**The check** (`readSettlements`) refuses the save, as for everything else in it, if anyone living is in no settlement or in two, or if a home, stage, date or stock is impossible.

**Shown**: a notice on arrival or when there is no place; a tent sign of fixed size, except close up (one more beacon in the effigies' second draw call); the site free of plants; rows "Settlement: 36 people" and "Stores: Food for 10 days, ..." on the card of its ground. A tap on the sign (15 px) means the settlement, and so does one within a finger (22 px) unless a group of animals is nearer to it (`meansSettlement` in `render/pointing.ts`). Notices are shown one after the other.

**Cost** (4-core VM): behind the loading box, only while a group is still to come, 80-200 ms in the browser (generator 15-40, fresh water distances 30-55); arrival, once, one frame with 5-8 ms of sim work (`findSite` median 3.5, p95 11, max 21 ms over 1,600 effigies on 4 planets, all of which found a place); not measured on a phone. A tick 0.3 us with 36 people, 0.7 us with 150 (0.15-0.25 without). +2 triangles, no draw call, ~0.1 MB of records.
