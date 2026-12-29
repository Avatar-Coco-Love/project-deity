# Save system
Part of the [architecture index](../ARCHITECTURE.md). A section named in quotes ("Fog of war") that is not on this page is found through that index.

**Interfaces** (stable: a change updates this list in the same PR):
- Saves (M4-05, `src/sim/save/`, `src/storage/`): `captureSave(source) -> SaveData`, `readSave(raw) -> SaveReading`, `savedSimOptions(save) -> SimOptions`; `SaveSlot { load, update, flush, replace, state }` over a `SaveStore { claim(signal?), write, replace }` (see "Save system")

## Save system
Leave and come back to the same world (M4-05). One slot, saved by itself.

**What is saved** (`src/sim/save/`, pure): `SaveData { version, seed, planetGenVersion, tick, timeSpeed, faithUnits, effigies, fog { n, cells }, terrainEdits (packed), people, settlements, whereabouts, chronicle { nextId, events } (packed), beliefs (packed), nextIds, weather, worships, prayers, rank, rules, believer, guidance, camera? }`, plain data and typed arrays. The planet is not in it: it is generated from the seed (or comes from the planet cache) and the rest is laid over it.
- `captureSave({ view, camera, guidance? }) -> SaveData` takes it from one immutable `SimView`, so it is always one whole tick. Commands still waiting for a tick are not in it. It shares the view's arrays; storing clones them. `sameSave(a, b)` tells for free whether anything changed.
- `readSave(raw) -> { kind: 'ok', save } | 'newer' | 'unreadable'` believes nothing: types, ranges, lengths, caps, unit vectors, unique ids. One fault refuses the whole save; only a bad `camera`, `weather` or `guidance` is dropped alone. It never throws.
- **Version 5 (M5-32)**: histories and feuds hold ids of events, which are in `chronicle` (12 integers each, see "Size and cost"); `nextIds` are the counters of effigies, settlements, houses and persons. A link to an event that is not there refuses the save, and so does a counter that would give an id again; an event may name an effigy, settlement or person that is gone.
- **Version 6 (M5-33)**: `beliefs` lie beside `people` (5 integers each, `packBeliefs`), whose records have none; older saves get none, and what people feel stays. Feelings of the moment are not saved, they follow from the rest. A belief must be of someone living, about an event that is there, from between that event and now, at most 16 per person and one per event; its teller may be gone, but not still to come. Rumour (M5-34) fills `from`, `hops` and `grown`, which were there before, so the version stayed.
- **Version 7 (M5-36)**: each settlement has a `sky` (checked like the rest), and `weather` is what the weather goes on from, `WeatherMemory { tick, cells }` or null ("The settlements' sky" in [weather](weather.md)): +24.6 KB. It must be of a whole hour, of this grid and at most 500 ticks old, else it is dropped and the weather begins anew at the saved tick, as in older saves, whose settlements get a sky without a past.
- **Version 8 (M5-37)**: `showers` and `scorches`, at most 32 of each; a shower must not have ended, and the house of a black hut must be an id once given. Older saves have none.
- **Version 9 (M5-38)**: `worships { settlement, from, to, points, before }`, one per settlement, and `prayers { event, until }`, whose event must be a `Prayed` that can still be open. Older saves have none and go on: until their next worship they have the trickle of their effigies.
- **Version 10 (M5-39)**: `rank`, the highest reached, and `rules { isZoomWhole, startsWithEffigy }`, what the world was made with; an unknown one refuses the save. Older worlds get the village rank and keep the whole zoom for good; so does one that was opened but has no effigy yet (opening lifts the fog at the start point). Only where all the fog still lies does it begin like a new one.
- **Version 11 (M5-40)**: `believer` (a person's id or null) and in each settlement `won`, `dryUntil` and `cutOff`. Older settlements were won when they were founded and lack nothing. An effigy may be of level 0 (straw). `camera.lean`, the player's own tilt, is optional and may be missing in any version. A real save of version 10 is in `tests/sim/save/v10.json`.
- **Version 12 (M5-45)**: `guidance { done, isWonSeen }` (`src/shared/guidance.ts`), which hints of the first minutes are done and whether the player has seen that their village was won. It is the player's, not the sim's: `main.ts` hands it over beside the view. A world that was opened before has all hints behind it, and hears of its village only if that is still to be won; one that nobody has opened begins like a new one. A broken one counts as all done: it is not worth a world. A real save of version 11 is in `tests/sim/save/v11.json`.
- **Version 13 (M5-58)**: in each settlement `lost { person, at, since, until }` or null; older worlds miss nobody. Whom the god's hand holds is not saved, as they stand in `whereabouts` where they were. A real save of version 12 is in `tests/sim/save/v12.json`.
- **Version 14 (M5-59)**: `trees { taken: cells, lying: [{ cell, at, type, size, tint, rotation }] }` (at most 2,048 and 64: about 16 and 8 KB of text), and in each settlement `cold { since, until }` or null; older worlds have all their trees and no cold hearth. A tree in the hand is saved where it was. A list of trees that are no trees, twice there or too many is unreadable. A real save of version 13 is in `tests/sim/save/v13.json`.
- **Version 15 (M5-09)**: `favourites: ids`; older worlds have their first believer marked, if there is one. What is no list, or names nobody or somebody twice, loses the marks concerned and never the world. A real save of version 14 is in `tests/sim/save/v14.json`.
- `savedSimOptions(save)` are the `createSim` options to go on from. `newWorldSave(seed)` is a world nobody has seen: `isUnopened(save)`, so it gets the opening.
- **Not saved:** wildlife. It starts again from the seed and the saved tick, always the same for that tick, but not as it was before closing (a herd may be elsewhere). Nor an open question, a selected power or overlay, or the fraction of a tick.

**To add a field** (every M5 system with state):
1. Add it to `SaveData`, `captureSave`, `sameSave` and `savedSimOptions` (with a `SimOptions` entry that restores it).
2. Check it in `readSave`, with a cap that no honest world can reach: a refused save is a lost world.
3. Raise `SAVE_VERSION` by one and add `MIGRATIONS[<old version>]` (`migrations.ts`): it returns the old save with the field set as for a world that never had it. The same goes for a change of meaning (tick rate, `FAITH_UNITS`, `FOG_GRID_N`). Steps run one after the other and the result is checked like any save.
4. Keep `tests/sim/save/v1.ts` to `v9.ts` and their JSON as they are, add a fixture of the version you leave behind, and extend the round trip in `save.test.ts`.

**Storing** (`src/storage/`, no DOM): `saveStore.ts` is the thin IndexedDB part (database `deity-save`), `saveSlot.ts` the rules.
- `SaveSlot.load()` waits at most 5 s and never rejects. `update(now, source)` every frame writes every 10 s of real time if something changed; `flush(source)` writes at once on `visibilitychange` to hidden and on `pagehide`. The write is handed to the browser within that call, so it survives the page.
- Nothing is written before the slot was read, nor before the player sees the world (`playing` in `main.ts`).
- **Order:** transactions of one store run in the order they were made. While a regular write is unanswered no other is added.
- **Effigies** are saved the moment they are raised, and so are the arrival of people and a new rank.
- **Two tabs:** loading a save draws a **turn**, a number higher than any before (`max(highest + 1, clock)`), and the tab writes one record under that key: `{ rev, save }`. The highest turn counts, whatever the order of the writes, so nothing has to be asked before a write. The older tab learns at its next write that there is a higher turn, says so and stops. If the later tab leaves before it saved any world, the older one's is found.
- **Deleted database** (cleared site data during play): the tab goes on writing under its turn, and the same rule holds; the clock makes sure that a tab opened afterwards outranks it. A paused, untouched world is written again only when something changes.
- **Full storage at the start:** taking the save over is a write, so it fails; the save is then only read and played, in the state `failing`. The first write that succeeds draws the turn, in one transaction that checks that the record read is still the one that counts and that its `rev` (raised by every write) is the same. If not, another tab has gone on with the world and keeps it (`taken`).
- **Slow storage:** a write that hangs for 5 s is given up. A new world whose transaction is already being committed is waited for instead, so the player is never told it failed when it may still land.

| State | Slot | Player reads |
|---|---|---|
| `saving` | written | nothing |
| `failing` (full, also at the start; cut off; hangs) | last good save stays, tried again | progress is not being saved |
| `taken` (opened in a later tab) | left to that tab | no longer saved, and Reload drops it |
| `unreadable`, `newer` (later `SAVE_VERSION` or `PLANET_GEN_VERSION`) | kept as it is, never written | it is kept, this world is not saved |
| `unavailable` (none, refused, no answer in 5 s) | may hold a save: never written | saved worlds cannot be reached |

In the last three the default world starts instead.

**Going on** (`main.ts`): the slot is read before the scene and the sim are made. The edits reach the chunk workers before the first chunk is asked for, so the ground never shows without them. No glimpse is opened and the camera is where it was. The clock is held behind the loading box, for every world (a time button pressed there acts when the box goes): no time passes unseen. The world goes on paused if it was paused, else at 1x (`resumeSpeed`): whoever comes back looks around first, and a minute of that is a quarter of a day at 4x and six days at 100x.

**Another `PLANET_GEN_VERSION`:** the planet is generated anew. Fog and edits stay (an edit is relative to the ground and has its limits everywhere). `Sim.recheckEffigies()` takes away the effigies that now stand in water and gives their price back; a slope alone takes none, as the statue's foot goes 12 m deep. `Sim.recheckSettlements()`, called after it, moves a settlement whose ground has water in it (see "Settlements"). The player is told for 12 s. None of that happens when only data was added to the planet: a save from `PLANET_GROUND_VERSION` or later finds the ground it left (`isGroundRemade`). The refund always pays for a first effigy, and `savedSimOptions` sees to that for any save without one.

**New world** (`ui/saveControl.ts`; texts in `saveText.ts`): "Start a new world" on the menu's page; it asks first. On yes `SaveSlot.replace(newWorldSave(seed))` stops all saving of this session, swaps the slot in one transaction under a new turn, and the page loads again; a late write of the old world has a lower one. If it fails, nothing was changed and the player may play a new world unsaved (`?seed=`).

**Addresses:** `?seed=`, `?tick=`, `?fog=0` and `?save=0` neither read nor write the slot. `?view=` and `?speed=` override the saved ones, and what is played then is saved.

**Measured** (2026-12-23, headless Chromium / node 22, 4-core VM; 0 -> 2,048 edits): capture 0.001 -> 0.13 ms, with handing it to IndexedDB 0.7-1.0 ms at 2,048, on one frame in 10 s; size 28 -> 110 KB, of which 24 KB fog; people and settlement add 21 KB for 36 persons and 88 KB for 150 with 168 dead (M5-03: 45 and 113 KB in all without edits; copying them for storage 0.2 / 1.0 ms, checking the save 1.2 / 2.4 ms); reading the slot 5 ms (26 ms when the database is new), checking it 0.7 -> 1.1 ms, making the sim 0.1 -> 0.5 ms. Main bundle 260.7 -> 265.7 KB gzip. Not measured on a phone.
