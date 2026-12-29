# People and settlements
Part of the [architecture index](../ARCHITECTURE.md). A section named in quotes ("Fog of war") that is not on this page is found through that index.

**Interfaces** (stable: a change updates this list in the same PR):
- People (M5-02, `src/sim/people/`): `generateGroup({ seed, tick, size?, feelings? }) -> Group { people, events }`, `readPeople(raw, now, chronicle, beliefs?) -> People` (throws on any fault), `remember(history, item, eventOf)`, `closeKin(a, b, find)`, `ageAt`, `isAdult`, `devotion(feelings)` (see "People")
- Layout (M5-05, `src/sim/settlements/layout.ts`): `layoutVillage({ world, settlement, home, houses }) -> VillageLayout { settlement, home, fire, fireRadiusM, store, huts }`, `Hut { at, radiusM, houses, door, inside }`; `SimView.layouts`, a new array only when something moves
- Sky (M5-36, `src/sim/settlements/sky.ts`): `Sky { since, wetness, dry, storm, rain }` as `SettlementView.sky`, `skyAfter(sky, hour, tick)`, `waterShare(sky)`, `thirstOf(sky)`; `SettlementSystem.weathered(report, tick)`
- Stores: `SettlementSystem.take(settlement, resource, units)`, `mealUnits(resource, adult)`
- Drawing: `createBuildingLayer(options) -> BuildingLayer { object, stats, reservedTriangles, setVillages, setBurning, update, shown, dispose }`, `BUILDING_TRIANGLES`, `campSignShare(distanceM, focal)` (`src/render/buildings.ts`); `PlanetScene.setVillages(layouts, burns)` every frame

## People (M5-02, `src/sim/people/`)
Records of persons and the generator of a founding group. The sim holds them as `SimView.people`, and the save keeps them (M5-03).

**The record** (`person.ts`), plain JSON data: `People { version, persons, dead, houses, feuds }`.
- `Kin { id, name, sex, house, birth, parents (both or none), spouse, history }` is what a family tree needs of anyone. `Dead` adds `death` and `cause`; `Person` (living) adds `body` (soundness 0-100 for 7 parts, 0 = lost), `traits`, `skills` (0-100 by `Skill`), `likes`, `dislikes`, `bonds { to, regard }` (-100 grudge to 100 friend, each side its own) `feelings { love, fear, awe }`, the settled ones, and `beliefs` (M5-33, at most 16; what they feel now follows from both, `SimView.feelings`, see "Beliefs" in [chronicle](chronicle.md)). The living and the dead share one range of ids, houses have theirs.
- `Feud { houses, began }`: stored once, `began` an event, so both houses tell of the same deed.
- **Nothing derived is stored**: age from `birth` (often before tick 0) and the clock, kin from `parents`, what they feel now from settled feelings and beliefs, devotion from that, births, deaths and children not repeated as events.
- **History** (`history.ts`, M5-32): ids of events in the shared [chronicle](chronicle.md), oldest first. `EVENTS[kind]` says who takes which part, what the numbers mean and whether it is major. `remember` keeps major ones, the 32 heaviest (`MAX_MAJOR_EVENTS`), and drops the oldest minor one past 12 (`MAX_MINOR_EVENTS`). What nobody living remembers is forgotten at the start of a day, also in the histories of the dead ("Forgetting"). There is no second store of what happened: new kinds go into `EVENTS`.

**Favourites** (M5-09, `favourites.ts`): `SimView.favourites`, ids in the order they were marked, at most 24 (`MAX_FAVOURITES`), living or dead. The command `SetFavourite { person, on }` changes them, also while paused; refused as `invalid` (nobody on record) or `full`. The first believer is one from the start. Nothing in the sim depends on them yet; M5-14 raises notices about them. They are part of the world, so they are saved with it.

**Registries**: `TRAITS`, `LIKES` (what it does to those who like it, and to those who do not), `SKILL_NAMES`, `NAMING_CUSTOMS`, and `EVENTS` of the chronicle. Ids are saved: append, never renumber. An `Effect` is data on `mood` (at a `Moment`), `workSpeed`, `jobChoice`, `relationships`, `reading` (what they see in a deed, M5-33), `trust` or `growth` (how they hear and tell stories, M5-34); an entry without one does not compile.

**The generator**: `lineage.ts` lives through the group's last 95 years, year by year from a few couples on (marriages, births, deaths, feuds), so dates, ages and kinship agree by construction. It does so again until the group is plausible (`PLAUSIBLE_GROUP`: share of children, an elder, no house above half, a feud; at most 40 times, then the best). Of the dead it keeps parents and grandparents, spouses, children and whoever an event of theirs names. `generate.ts` adds names (`isFitName` keeps out rude ones and slurs), character, skills, friends and enemies; ids go by age. What several people lived through is one event in `events`, which have ids from 1 in order of time. Own RNG forks for each part, so other `feelings` leave the people the same. Numbers in `params.ts`.

**The check** (`readPeople`) returns a frozen copy with known fields only, or throws: types, ranges, caps, registry ids, links to existing persons, houses and events, parents old enough (which rules out circles) and alive, mutual marriages. It does not refuse what a long game can bring (people of any age, friends across a feud, widows married again). Skills missing at the end count as 0. **To change it:** every addition (a skill, trait, like, event kind or optional field) raises `SAVE_VERSION`, with a migration step that changes nothing; otherwise an older build still in a browser's cache would call the save unreadable or drop the field instead of saying it is newer. A change of shape or meaning, or a lower cap, also raises `PEOPLE_VERSION`, with a step that does the work.

**Measured** (node 22, 4-core VM): a person ~0.48 KB, a dead one ~0.18 KB, as JSON or structured clone alike, before histories became ids (M5-32), which are smaller; the events are extra ("Size and cost"). The default group (36 people, 37 dead) 22 KB; 150 people with 147-155 dead ~97 KB. Generation 7 ms on average, 40 ms at worst (150 people: 28 / 53 ms), once per group (when: see "Settlements"). `readPeople` 2 ms for 150.

## Settlements (M5-03, layout M5-05, `src/sim/settlements/`)
A group of people, the place they live at and what they have in store. Pure, on the main thread, stepped from `Sim.tick()`.

**State**: `Settlement { id, stage, home, founded, members, stocks, sky, dryUntil, won, cutOff, lost, cold }`, plain data (`lost`, M5-58, and `cold`, M5-59: "The hand" in [god-powers](god-powers.md); while the hearth is `cold` no wood is gathered, `giveWood` ends it). `stage` is a `Stage` (band, tribe, village, city, civilization; the first group is a band), `home` a unit direction or null (looking for a place), `members` ids of `People.persons` (everyone is a member of exactly one), `stocks` whole `STOCK_UNITS_PER_KG`ths (1/1,920 kg) by `Resource`. Stages and resources are saved ids: append only.
- `SimView.settlements` adds what follows from it: `controlled` (whether `won` is a tick) and `stores: Store { kg, roomKg, needPerDay, gatheredPerDay, days }[]`. `SimView.people` is everyone; `SimView.settling` is `coming`, `noSite` or null.
- Everything but meals happens on ticks that are multiples of `stepTicks` (50); the views stay the same objects until something changes, and nothing depends on the time speed or on when a world was saved.

**The first group** comes at the first step 100 ticks (10-15 s at 1x) after the first effigy was raised, if there is no settlement: a saved world of M4 gets its group within 5 s. Nobody comes while paused. If the first effigy is gone by then, the next in the list counts; a settlement stays when effigies go.
- Its people are `generateGroup({ seed, tick: 0 })` moved to the tick of arrival (`moveGroup`), which is exactly the group generated for that tick, under ids that nobody had before. Their past goes into the chronicle, and that they settled into everyone's history. So `Sim.prepareArrival()` can make them behind the loading box (`openGame`), whenever they come; without it the sim makes them on arrival, with the same outcome.
- **Site** (`site.ts`, `SITE_PARAMS`): `findSite(search, near)` compares places on rings 120-600 m from the effigy, then 660-960 m. A place must be revealed, 60 m from every effigy and 400 m from other homes, slope <= 0.25, no edge more than 10 m above or below the middle, and dry (`standingWaterAt` every 2.5 m) over 35 m plus a margin of 10 m. The best has fertile ground and fresh water near, and is near the effigy; a farther one must be better by a quarter.
- The first effigy is asked first, then the others in turn, at most two per step. `noSite`: there is no place at any. They look again when the effigies, the fog or the terrain edits change. The player is told once per wait (once more after a reload, as that is not saved).
- **Its ground**: no effigy within 60 m of the middle, no shaping within 35 m (`occupied`).

**Stocks** (`resources.ts`, registry `RESOURCES`): food, water and wood, each with the need of an adult and a child, what an adult brings home, room and what the group arrives with, in kg or days. Each step `flowOf(resource, stock, hands, share?) -> { need, gathered, used, room }`, all whole numbers; the new stock is `stock + gathered - used`, never below 0. Wood is used evenly; food and water (`meals`) when people eat and drink ("Needs and the day"), which comes to the same need per day. People gather what still fits, so stores fill toward their room (10, 2 and 6 days) and dip with every meal, also with two thirds children. **Until M5-06** this is the same everywhere, takes nothing from the land, and running out only leaves people hungry. A change of the unit, the step or the day needs a save migration.

**The sky** (`sky.ts`, `SKY` in `params.ts`, M5-36): the settlement, not the weather, remembers what the sky has done, from the hourly reports ("The settlements' sky" in [weather](weather.md)). `wetness` is the mean of the hourly rain over about 36 h, 1 = as ever; `dry`, `storm` and `rain` hold since when there has been one, or null, each with one threshold to begin and another to end. `since` is when they took this place: a new home has a new sky.

| | Begins | Ends |
|---|---|---|
| Dry spell | wetness below 0.4 | above 0.7: a day of good rain, not one shower |
| Storm | strength 20 of 100 | below 5 |
| Rain | 150 % of normal and 1.5 mm/day | below 100 % or half of that |

- **Rain is measured by what is normal for the place and season**, so a desert is not always dry nor a rainforest always wet; the 1.5 mm are so that rain can be seen.
- **Water** brought home: as ever; in a dry spell x wetness, at least 0.2; in rain x 4, so the store fills within a few hours.
- **Events** at the home, by nature: `Storm` when one begins (what grows or comes back within 12 h of its start stays one event, with its worst hour; a storm that belongs to an older event is not told anew), `DrySpell`, and `Rain` only when it was missed, with how much and the dry spell as its cause.
- **The end of a dry spell without a told rain** is an event of its own, `DrySpellOver` (M5-37), once per spell, light, with the spell as its cause: about 40 % end by many small rains, and whoever blamed the god should hear it.
- **A shower of the god** (M5-37) joins as more rain in the hour (4th argument of `skyAfter`), under the same kinds; `Rain` of the god is always recorded ("Rain and lightning" in [god-powers](god-powers.md)).

**How often** (8 planets, 4 years, 3,381 places up to 66 degrees; per place and year of 8 days):

| Normal rain | Dry spells | Share of the year, mean (p95) | Storms | Rain, all / after a dry spell |
|---|---|---|---|---|
| arid, < 0.7 mm/day | 0.63 | 20 % (43 %) | 0.10 | 1.0 / 0.18 |
| dry, to 1.5 | 0.62 | 19 % (41 %) | 0.42 | 2.6 / 0.54 |
| temperate, to 3 | 0.65 | 19 % (41 %) | 0.60 | 3.1 / 0.71 |
| wet, to 5 | 0.61 | 18 % (46 %) | 0.89 | 3.3 / 0.71 |
| rainforest | 0.66 | 18 % (39 %) | 0.95 | 3.4 / 0.74 |

A dry spell lasts 43 h (median; 90 % under 5 days, the longest 19 days), a storm 12 h (90 % under 25), rain 13 h (90 % under 36). In 16 played villages, a year each: 13 storms, 13 dry spells and 11 rains that ended one, so about two stories per village and year. Everyone lived, ate, slept and prayed; thirst was full in 0-2 % of the time, in the two villages with the longest dry spells in 8 and 11 %.

**Won (M5-40)**: `won` is the tick since which they are the god's; null: they do not believe. Who came to an effigy has been the god's from the first day, also in saves from before. A village of the opening is won when the mean devotion of its adults (`devotionOf`) first reaches 60 (`OPENING.wonFrom`), asked every 50 ticks: event `VillageWon`, once and for good (losing it again: M5-15, M5-21). Until then only its believers worship, at the effigy (`Act.Visit` in [daily](daily.md)), and everyone reads what happens with doubt ("A village that does not believe" in [chronicle](chronicle.md)).

**The way to the water (M5-40)**, `waterWay(ground, world, onlyWhether?) -> WaterWay { directM, aroundM, to, at } | null` in `src/sim/movement/waterWay.ts` (`WATER_WAY`): the shortest way to fresh water within 352 m, and the shortest for somebody with full jars, who goes over nothing steeper than 0.35. A village **is cut off** (`isCutOff`) if that is longer than 1.4 x the direct way + 40 m. It then brings home `directM / aroundM` of its water, at least 35 % (`cutOff { since, brought, at, to }`; `at`: the steepest place on the direct way, for a mark in M5-45). Only a village that begins so is ever cut off: digging a trench around another does nothing yet. After each dab of land the way is looked at again: `WayOpened` once it is short enough.

**The layout** (`layout.ts`, `LAYOUT_PARAMS`), a stopgap until people build (M5-07): a fire near the middle where it is level, and round it the store and a hut per house of living members (at most 13; further houses share). They stand evenly on a ring of 16 m, from eight buildings on also on one of 26 m, a little out of line, doors to the fire, by chance of settlement and place. Where one does not fit it shifts to the nearest place that does: dry, all of it within the settlement's 35 m (where the god cannot shape), 3 m from the others, and height differences under it up to 1 m, else 1.8, else 3.5. A house that finds no place shares.
- **Not saved**, and nothing depends on when it is worked out: a function of the home, its houses and the ground. That is done again when the houses change or land changes near it (the world made anew, for now); if nothing moves, the objects stay the same.
- It knows nothing of effigies or the walk map, so a new effigy moves no hut. A hut whose door lies on ground that cannot be walked stands empty.
- Without a hut they sleep by the fire. The fire burns while there is wood (`stocks`) and neither rain nor storm (`isFireLit`); without it, it warms nobody.

**Another planet version** (`recheckSettlements`): a settlement with water within its 35 m moves to the best place around the old one; if there is none, `home` is null, the people live on, and they settle (`PeopleSettled`) by the rules above. Slope takes no home. The notice of the remade world says so.

**The check** (`readSettlements`) refuses the save, as for everything else in it, if anyone living is in no settlement or in two, or if a home, stage, date or stock is impossible.

**Shown**: a notice on arrival or when there is no place; a tent sign of fixed size (one more beacon in the effigies' second draw call); its huts, store and fire ("Buildings"); the site free of plants, and trees grow back to their full number between 35 and 75 m, so the huts are seen from village height (`Clearing.thinM`; no chunk is rebuilt; which ones are spared follows from each plant's own size, tint and turn, so ground of another height changes nothing); rows "Sky: A dry spell for 2 days" (only when there is something), "Settlement: 36 people" and "Stores: Food for 10 days, ..." and "They say" (what its people believe) on the card of its ground, with a button to the list of its people ("What the player sees" in [chronicle](chronicle.md), M5-35). A tap on the sign (15 px) means the settlement, and so does one within a finger (22 px) unless a group of animals is nearer to it (`meansSettlement` in `render/pointing.ts`). Notices are shown one after the other.

**Cost** (4-core VM): behind the loading box, only while a group is still to come, 80-200 ms in the browser (generator 15-40, fresh water distances 30-55); arrival, once, one frame with 5-8 ms of sim work (`findSite` median 3.5, p95 11, max 21 ms over 1,600 effigies on 4 planets, all of which found a place); not measured on a phone. A tick 0.3 us with 36 people, 0.7 us with 150 (0.15-0.25 without). +2 triangles, no draw call, ~0.1 MB of records.

## Buildings (M5-05, `src/render/buildings.ts`)
The layouts of the sim, drawn with the models of M5-31 at 1.4 times their size: in a true-size hut a house of a dozen would not fit, and from 130 m it would be 14 px high.

**3 draw calls**: hut, store and fire in one pool, a table of vertices in a texture with a row per model as for the people; the glow of the fires; and their smoke (M5-39: a ribbon of 12 triangles that turns to the camera, 60 m high, so that a whisper finds the village over the trees; none without fire, as in rain, nor from straight above). At most 5,000 triangles (15 buildings of 320, the glows and the smoke), the nearest first, ahead of people, animals and plants ("Triangle budget split"); nothing beyond ~700 m on a phone.

**On a slope** a building is level: its floor is as high as the ground before its door, or the mean if that is higher, and everything at its foot is drawn out to half a metre below the lowest ground under it. The drawn ground is looked at again for one building per frame, so they follow the level of detail and the land.

**At night** the fire lights the ground around it and the walls that look at it, and has a small halo. By day only the flame is seen. Both are quads of one pool (M5-79, `GLOW_PLACE_GLSL`): the light on the ground lies along its slope, 14 m each way, so close by some of its corners are behind the camera. The shader must leave the view depth in `w` and not divide by it: else the light slides off the fire below 60 m. Depth: each is drawn at a share of its distance, the halo 8 m nearer (at least 0.5; with 4 m the ground cut it in low views downhill at 16-24 m), the light on the ground 4 m nearer (at least 0.85; at 0.5 the near plane cuts it at 8 m). Strength: from 110 to 20 m it falls from 1 to 0.22 on the ground and from 0.8 to 0.45 in the halo, so that together they are no brighter close up than the halo alone was, and flame and stones stay readable. Hidden under the fog of war and while an overlay is on.

**The tent sign** gives way where huts are 14-22 px high (200-127 m on a phone) and is gone below. From farther away it stays: in a forest the trees hide the huts there. A sign below 40% is not tapped; the ground of the settlement is.
