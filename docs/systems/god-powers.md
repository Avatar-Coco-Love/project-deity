# Fog, effigies, faith and shaping the land
Part of the [architecture index](../ARCHITECTURE.md). A section named in quotes ("Fog of war") that is not on this page is found through that index.

**Interfaces** (stable: a change updates this list in the same PR):
- `FogGrid` / `FogView` (M4-01, `src/sim/fog/`): `reveal(center, radiusRad) -> newly revealed cells`, `isRevealed`, `revealedFraction`, `view`; passed to `createSim({ fog })`, read as `SimView.fog` (see "Fog of war")
- `FaithStore` / `FaithView` (M4-03, `src/sim/faith/`, `src/sim/sim.ts`): `units`, `canAfford(cost)`, `spend(cost)`, `refund(amount)`, `accrue(perHour)`; read as `SimView.faith` (see "Faith")
- Rain and lightning (M5-37, `src/sim/miracles/sky.ts`): `createSkyMiracles` (`refusal`, `cast`, `rainAt`, `advance`, `showers`, `scorches`); `Shower { center, radius, from, until }`, `Scorch { at, tick, house }` as `SimView.showers`, `SimView.scorches`; event `LightningStruck { at, house, tick }`; drawn by `SkyMiracleLayer` (`src/render/skyMiracles.ts`), fed through `PlanetScene.setSkyMiracles`, `strikeLightning` (see "Rain and lightning")
- Power and rank (M5-39, `src/sim/rank/`, `src/shared/rank.ts`): `RANKS`, `Rank`, `RANK`, `powerOf(people, felt, tick)`, `rankWith(power, rank)`, `isTimeToRise(worships, tick)`, `WorldRules { isZoomWhole, startsWithEffigy }`, `readRules`; `createSim({ rank, rules })`, `SimView.power`, `rank`, `rules`, `canRaiseEffigies`; event `RankRose { rank, tick }`; refusal `rank` (see "Power and rank")
- Terrain edits (M4-04, `src/world/terrainEdits.ts`): `applyTerrainEdit(edits, edit) -> edits`, `TerrainEditField`; read as `SimView.terrainEdits` (see "Terrain edits")

## Fog of war
The planet starts hidden; effigies (M4-02) reveal discs of it. **`?fog=0`** leaves the fog out (everything visible, the picture without fog): add it to the `?view=` URLs in these docs that look at more than the ground around the start point.

**State** (M4-01, `src/sim/fog/`, pure): `createFogGrid(n = 64, savedCells?) -> FogGrid { view, reveal(center, radiusRad), isRevealed(x, y, z), revealedFraction() }` on a `PlanetGrid` of its own (24,576 cells of ~160 m).
- `FogView { n, cells: Uint8Array (0 hidden / 255 revealed), version }` is an immutable snapshot: a reveal that changes something makes a new one (a 24 KB copy) with the next version. `isRevealedIn(view | null, x, y, z)` reads it; null = no fog, all revealed.
- `reveal` marks the cells whose **centre** is within the great-circle radius and returns how many were hidden. Below about 3 cells (0.07 rad) a disc hardly shows once blurred.
- The sim gets it as `createSim({ fog })` and exposes `SimView.fog` (null without one). A save keeps `view.cells` and passes them back as `savedCells`.
- Effigies lift it; a glimpse is open from the start (see "Effigies").

**Drawing** (`src/render/fog.ts`): `createFogMap(uniforms) -> { setView(view), update(nowMs), valueAt(x, y, z), uploads }`; `PlanetScene.setFog(view)` is called every frame and does nothing while the view is the same.
- **Lifting** (M4-02): a reveal takes `FOG_LIFT_MS` (1.4 s of real time, also while paused). The texture holds the fog after (red) and before (green) the last change and `uFogMix` blends them, so it is still one fetch and one upload; a reveal during another starts from what is on screen. The first fog is there at once.
- **Texture:** an RG8 cube texture (6 x 64 x 64), one upload per change, no chunk rebuilds. WebGL2 filters cube maps across edges and corners in hardware, so one fetch is seamless; `fogCubeDir` in `FOG_GLSL` undoes the spherified mapping, so texel centres are cell centres. The cells are blurred twice (3 x 3) first, so discs look round.
- **Value** v: 0 hidden, 1 revealed, ~0.5 on the rim. The cloud covers the ground from v = 0.75 to 0.3, shifted by up to 0.15 by wisps (about one cell).
- **Relief** is flattened to sea level under the fog (vertex shader, v = 0.4 to 0.08), so no silhouette or parallax shows. The shader keeps the true position for shading what is still visible. Camera height, picking and the marker use the same flattened surface (`drawnSurfaceFn`).
- **Culling** must allow for that move: the sky pass cannot fill a missing chunk at ground level. With a fog (`PlanetLod.setFogged(true)`) a chunk's bounding sphere covers its vertices both in their true place and flattened, skirts included (`fogBoundingSphere`), so it holds for any fog and a reveal recomputes nothing; without one it is that of the true relief. The LOD selector needs no change (its shell caps `[R + minHeight, R + maxHeight]` contain sea level), nor do the plants (gone before their ground sinks).

| Layer | Hidden by |
|---|---|
| Ground, rivers, lakes, sea, data overlays | terrain shader: solid cloud, returns before any other shading |
| Sea where no chunk is drawn | sky pass draws the same cloud on the sea sphere |
| Plants, animals, group dots, insects / fish / leaves / birds | vertex shader: `fogLife(v)` scales or fades them out by v = 0.45, before the ground under them sinks |
| Clouds; rain and snow | cloud shader (no noise where hidden); intensity at the view centre |
| Current and wind arrows | discarded in the line shader (`onBeforeCompile`) |
| Place card | hidden cell: "Hidden by the fog" only, in developer mode also its place; hidden groups are neither picked nor named as the nearest, and a tapped group loses its row when it walks into the fog |
| Card of a person, stories of a village (M5-35) | neither what happened under the fog nor what somebody does there ("What the player sees" in [chronicle](chronicle.md)); nobody there can be tapped |

Still visible: time of day and season, the overlay legend's range, and the perf HUD and debug hooks.

**Cost** (headless Chromium): triangles, draw calls and main-thread work per frame unchanged; a reveal costs ~0.1 ms, its blur and texture update ~1.1 ms (max 2.2) and one 48 KB upload, 0 chunks built; ~5 ms once at start. On the GPU it is one texture lookup per terrain vertex plus the cloud noise (not measured on a phone). The GPU lookup was read back on 65,536 directions around cube edges and corners: continuous, and within 0.07 of `valueAt`.

## Effigies
An effigy lifts the fog around it (M4-02).

**State** (`src/sim/effigies/`, pure): `createEffigySystem(options)`, made by `createSim`. `SimView.effigies` is a list of plain `Effigy { id, position, level, tick }` in the order they were raised, a new array when it changes; `createSim({ effigies })` restores it. Ids come from a saved counter: a new effigy never gets the id of a lost one (M5-32).
- `PlaceEffigy` is applied at the start of a tick. Accepted: an event `EffigyRaised` in the chronicle, `EffigyBuilt`, then `FogRevealed { center, radius }` (none without a fog), radius `effigyRevealRadius(level)` = 0.16 rad (~1 km) x sqrt(level). Refused: `CommandRejected { command, reason, tick }` and nothing changes.
- Reasons, in the order checked: `invalid`, `notReady` (no planet yet), `rank` (M5-39, only in worlds that start with an effigy, see "Power and rank"), `fog` (all but the first effigy; before the ground, so a refusal tells nothing of what is hidden), `ocean` / `lake` / `river` (`World.standingWaterAt`: water at that very point, banks are fine, see "World queries"), `steep` (`World.slopeAt` > `EFFIGY_MAX_SLOPE` 0.4; ~5% of the land), `occupied` (within `EFFIGY_MIN_SPACING_M` 80 m of another, or 60 m of the middle of a settlement, M5-03), `faith` (M4-03: too little for the cost, see "Faith"). Player texts: `ui/rejectionText.ts`.
- `Sim.check(command) -> reason | null` answers without applying; `Sim.setWorld(world)` hands the planet over. Both paths share one rule (`check` in `effigies.ts`), the cost included.
- **Paused:** the driver runs one `tick()` per frame at speed 0, which applies commands without moving the clock, so a placement is answered in the next frame. The result does not depend on how long the pause lasts.
- **Before the planet exists** commands are refused, not kept: they never act on ground the player has not seen. Rendering plays no part in the answer.

**Of straw (M5-40)**: `STRAW_LEVEL` 0, what a believer makes. `effigies.found(position, tick)` puts one up without a price; it lifts the fog 0.09 rad (570 m; one of stone 0.15) and counts for reach, trickle and price like any other. The player's are of level 1. Drawn as the model `effigy_straw` at the size of the huts, 264 triangles and one draw call more; it has no flame, so its beacon goes once the thing itself is 40 px high.

**Opening** (`src/sim/opening/`): `findStartSite(world) -> SurfacePoint | null`, a function of the planet alone: 3,000 spread points scored on the planet fields (living conditions, land around, flatness, a river, morning at the default start tick), the best checked on the detailed terrain (slope <= 0.12). The score also counts how much land a chain of effigies can reach from there (`effigyReach`; full marks from half of the planet's land on), so a game does not open on an island it cannot leave (on 2 of 40 seeds tried the reachable share is still under half: seed 5 37%, seed 13 44%; the search samples 3,000 points, so it can miss narrow links). `openGame` in `main.ts` puts the camera over it at 1.3R and reveals `START_GLIMPSE_RAD` (0.09). `?view=` keeps its camera and gets the glimpse there. **Since M5-40 this is only for planets without a place for the lone believer** (none of 100 seeds); every other new world begins as in "The opening" in [simulation](simulation.md), whose places come from the same search (`findStartSites`).

**Placing** (`ui/effigyFlow.ts` pure, `ui/effigyPrompt.ts` DOM): hold 500 ms (a circle fills at the finger) and choose Effigy in the ring of powers (M5-55, "The controls on the screen" in [rendering](rendering.md)), or tap a place with Effigy in the hand (M5-54) -> `Sim.check` -> a card with the cost and Cancel / Raise effigy, or the refusal for 4 s; the place is marked in the world meanwhile. On painted water the place is the real water beside it (M3-30, "Tap flow"), so from afar too it is refused there. A tap elsewhere closes the question and does nothing else; with Effigy in the hand it asks about the new place, a refused place leaves the power on, and Cancel or the raised effigy empties the hand. The hint shows until the first effigy stands. The hold is `GestureTracker`'s: a move over 10 px, a second finger, a cancel or a lift ends it, and it counts from when the page *received* the press (on slow frames the lift may still be queued).

**Drawing** (`src/render/effigies.ts`, 2 draw calls): statues (136 triangles, 44 m, foot 12 m into the ground for slopes) nearer than 1,200 m, at most the 16 nearest and only while they fit the triangles left; a beacon at every flame, at least 13 px in radius, over the clouds, turning into the flame's glow close up (at most 256, 2 triangles each, in the 2k reserve). The mark at a held place is one more beacon, and so is the tent that marks a settlement (M5-03), which gives way to its huts (`EffigyFrame.campShare`, "Buildings"). Horizon and frustum are tested on the main thread. Plants are kept off 22 m around (`VegetationLayer.setClearings([{ at, radiusM, thinM? }])`).

**Cost**: +2 triangles and 1 draw call far away, +138 / 2 at the ground view; `findStartSite` up to 40 ms once, behind the loading box.

## Faith
What the god spends to act (M4-03). It comes from people who worship; an effigy alone gives a trickle (M5-38).

**State** (`src/sim/faith/`, pure): `createFaithStore(units?) -> { units, canAfford(cost), spend(cost), refund(amount), accrue(perHour), gain(units) }`, made by `createSim`. Everything the god pays for goes through `canAfford` / `spend` (miracles too, M4-04). Costs are whole faith; a negative or fractional cost throws.
- **Tuning** (`FAITH_PARAMS`): start 100; each effigy yields 1 per game hour (400 ticks; 6 before M5-38), so that a world without people goes on: its second effigy takes 33 minutes at 1x; the n-th effigy costs 50 x n.
- **Worship** (`src/sim/worship/`, `WORSHIP`): every person steps 8 times a game hour (`movement.turnsAt`). At each step at which it is their hour of worship and they spend it so (`isWorshipping`: there, on the way there, or kept in by a storm), their devotion of that moment (0-100, rounded) is added to the *points* of their settlement for that worship. An hour of one believer without a doubt is 800 points, of a founding group 14,000-18,000. A worship that begins 12 h or more after the last step of the one before counts from 0 again. Children up to 6 do not pray; whoever has to stay in by a storm prays there, whoever is driven in by the cold does not.
- **What points are worth** (`worshipUnits`), in 1/400 faith: the first 800 are 10 units each, those up to 8,000 are 2, all above 1. It is a function of the sum alone, so neither order nor batching nor a save in the middle changes the total. One rule meets two demands:
  - *One believer's day pays for one rain or two bolts*: 800 x 10 = 8,000 units = 20 faith. A lone believer matters (M5-40).
  - *A founding group gives no more than 6 an hour with its effigy*: the largest group there can be, 42 people all old enough and all in full devotion, has 33,600 points = 8,000 + 14,400 + 25,600 = 48,000 units = 120 faith a day = 5 an hour, and 1 of the effigy. As they come (about 30 who pray, devotion about 60): 3.1-3.5 and 1.
- **Newcomers give thanks** as soon as they have arrived, for about an hour, else nothing would come in for the first 13 minutes at 1x. Within 3 h of `founded` points count 0.15, so that this and the first morning together stay under 6 an hour.
- **Measured** (8 real planets with their weather, one effigy, nobody helps; faith per game hour by day):

  | Seed | Days 1 to 7 | Mean of 16 days | Second effigy at 1x |
  |---|---|---|---|
  | deity | 5.5 4.4 4.4 4.4 4.5 4.5 3.6 | 4.5 | 13 min |
  | river | 5.5 4.3 4.3 4.3 4.3 4.3 4.3 | 4.6 | 15 min |
  | moon | 4.8 3.9 3.8 4.0 4.2 4.2 4.0 | 4.1 | 15 min |
  | 7 | 5.3 4.2 4.2 4.2 2.7 4.5 4.5 | 4.3 | 14 min |
  | terra | 5.1 4.0 4.0 4.0 4.0 2.4 4.1 | 4.0 | 13 min |
  | 42, oak, atlas | first day 5.1 | 4.3, 4.1, 4.1 | 13 to 15 min |

  Prayers in 16 days: on 9 of 12 planets 2 to 8, on the others none; `PRAYER.waterDays` 1 -> 1.5 would bring more ("Legends, prayers and notices" in [chronicle](chronicle.md)).

  Days under 3 are cold storms. Whoever answers prayers earns a little more: moon 4.2 instead of 4.1, its devotion 70 instead of 60.
- **What later sources share in**: 6 an hour is the ceiling for a founding village with one effigy, whatever it does. At devotion 60 about 1.5 an hour of it are free, in full devotion of a usual group 0.9. Legends, festivals and sacrifice (M5-44 and later) are paid from that rest, best as points of the same worship, so that they fall off with it, or they replace a part of it; none is added on top. A second village has a tally of its own, so growth pays.
- **Exact amount**: an integer count of `FAITH_UNITS`ths (1/400 faith, one per tick of an hour), so N faith per hour is N units per tick: no drift, no dependence on how ticks are batched. `units` is all there is to save (M4-05), restored with `createSim({ faithUnits })`. A change of the tick rate or the day length changes the unit, so it needs a save migration.
- **Order in a tick**: commands (and their cost), then, if not paused, one tick of the effigies, later in the tick, after people have moved, what worship gave (`gain`). An effigy raised at tick t yields from the step t -> t+1 on; two raised in one tick are paid one after the other. A paused tick charges but accrues nothing.
- **Refusal** `faith` is checked last: a place that is no good is reported as such, and nothing under the fog is told. A refused placement costs nothing.

`SimView.faith` is a plain `FaithView { units, amount, perHour, effigyCost, worship }`: `amount` in faith with its fraction, `perHour` of the effigies alone, `effigyCost` of the next effigy, `worship: WorshipView { praying, units, isNew, next: { ticks, units, daily }[] }`: who worships now, what the last worship of all settlements gave in units, and for each settlement when its next worship is over, what is still expected of it and what a day gives. Until a first worship is over there is no guess (`isNew`); after the thanks of newcomers it is that of a usual hour.

**Readout** (`ui/faithFormat.ts` pure, `ui/faithReadout.ts` DOM, M5-54): top left, shown once the player sees the planet: the amount, rounded down, so what is shown can be spent, and a ring around a flame that fills until what it is gathered for can be paid (`faithGoal(canRaiseEffigies, effigyCost)`: the next effigy, or while none can be raised (M5-40) a shower; `goalPercent`: full, and the flame lit, from exactly the tick `canAfford` says yes). A tap opens the rest: what worship gives ("Worship: 24 pray now, +18 so far", else "+82 at the last prayer" and "Next prayer in about 9 min"), what the effigies give per hour of the clock, what the next effigy costs, and when it can be paid (M4-08, `faithOffer`): "Can be raised now" (gold), a wait in real time at the speed that is on, with "about" where it counts on people who will worship as they did last time (`faithWait`), "Too early to say when" while `isNew`, or "Waits while paused". While people worship the amount is gold. Written only when it changes, at most every 200 ms; spending shows at once.

## Power and rank
Faith is spent, power is not: it is how deeply people believe (M5-39, `src/sim/rank/`).

- **Power** = the devotion of all adults (0-100 each, `SimView.feelings`) / 100. Worked out from what is there, never stored; the view does it only when asked (1 us, over the feelings, which are kept until people, chronicle or day change). A founding group brings 15 to 20, a village that does not believe has 1 to 2.
- **Rank** is the highest that power ever led to, `whisper` or `village` (from 6 power). It is saved and never falls, whatever becomes of the power; what lost power costs is still to come ("Rank and zoom" in DESIGN.md).
- **The god rises when a worship is over**: every 50 ticks the sim looks whether anybody has worshipped yet and nobody has for 100 ticks, and only then at the power. So it is the answer to a prayer and not a number that jumps. After the last rank nothing is looked at. `RankRose` comes once per rank and world, and the world is saved at that moment.
- **Today's start** (the effigy is raised by the player, a founding group comes): the founders bring more than enough power at once, 13 s after the effigy at 1x. By power alone every world would be a village world before the player has looked. With the worship it takes 1.7 to 2.0 minutes at 1x (newcomers give thanks as soon as they come), half a minute at 4x; measured on 8 planets, and also for effigies raised 3 to 12 minutes late.
- **Not on the first day (M5-40)**: a village that did not believe raises nobody before the second worship, so the rank comes 16 to 33 minutes into the game when the god acts (first runs without this: 7 minutes), and after 112 minutes or never when not.
- **Why 6**: a mean devotion of 25 with 24 adults. One good deed in a village without faith gives 4 to 5 ("Can a village be won?" in [chronicle](chronicle.md)), a won village has about 15. To be judged with the lone believer (M5-40, M5-41).
- **What a rank opens**: how far the camera can rise ("The height limit" in [rendering](rendering.md)), and in worlds that start with an effigy (`rules.startsWithEffigy`, none before M5-40) the raising of further ones. **No dead end**: without an effigy the first one can always be raised, and where no settlement has a home (nobody lives, or they lost theirs) it is not asked for. Until then the powers leave Effigy out (`powersIn`).
- **What the player reads**: when the people come, that they are only a whisper to them; when they rise, a notice with "Rise", which flies over the village (`settledNotice`, `villageRankNotice`).

## Terrain edits
The god raises and lowers land (M4-04), a miracle that costs faith.

**Data** (`src/world/terrainEdits.ts`): the sim owns a list of plain `TerrainEdit { center (unit), radius (radians), metres }`. `SimView.terrainEdits` is a new frozen array when it changes (compare by identity); a save keeps it and `createSim({ terrainEdits })` restores it (checked by `terrainEditList`). The generated planet is never changed.
- **`applyTerrainEdit(edits, edit) -> edits`**, pure: adds the metres to an earlier edit with exactly the same centre, radius and direction, unless one of the other direction that overlaps it came in between; else appends. Then back and forth on that spot is folded: +A, -B, +C on one centre and radius, with |B| no larger than its neighbours, become one edit of their sum. Neither ever changes the ground. `mergedDab` first moves a dab within `SHAPE_LAND.mergeM` (27 m) onto the centre of a near edit of its radius: one it can be added to, else the nearest of either direction; a dab that this would bring too near an effigy stays where it was asked. So a finger that rests, trembles or goes up and down on one spot keeps a few edits. **Known limit**: going back and forth over a *stroke* (several overlapping dabs) still adds edits with every change of direction, toward the cap of 2,048.
- `createTerrainEditField() -> { edits, revision, set(edits), gatherAt(dir), foldGathered(lo, hi, extraM) }`: the list indexed in ~160 m bins. The brush is `(1 - (d/r)^2)^2`: value and slope 0 at the rim. **The order counts**: at every point the edits are applied one after the other, each stopping at the limits of the ground there (`lo` <= 0 <= `hi`, at most +-`TERRAIN_EDIT_MAX_M`, 48 m). Nothing piles up unseen behind a limit, so a dab the other way always moves what is shown, and no dab moves any point by more than its 8 m (up to ~16 m on coastal cliffs, whose shape is applied afterwards).

**Ground** (`src/world/editedGround.ts`, gives those limits; called in `planetTerrain`'s `evaluate` only where an edit reaches; otherwise the height is bit-identical to the generated one). Edits move the ground *before* cliffs, lake shores and river channels, and the limits near water keep it as generated:
- Raising: at most a slope of `valleySlope` 0.75 up from the edge of a channel or from the beach of a lake, so beds do not move and the river runs in a valley. The sea has no such limit: a raised coast grows.
- Lowering: never under `seaMarginM` (1 m) and nothing at or below that height. Beside a river the ground stays 1 m + 2 river depths above its water, beside a lake at its bank height, both fading out ~90-125 m away: no water is left hanging. Digging therefore makes no lakes.
- Not re-derived: rivers, lakes, climate, biomes, vegetation cover, habitat (M4-07).

**Interfaces**: `PlanetTerrain.edits` (the field; set it and every query follows) `elevationIfEditedAt(dir, metres)`, and `rememberGround(dir)` with `dryElevationWith(dir, memo)` for points asked again after every edit (M5-04); `World.setTerrainEdits(edits)` (called by the sim alone) and `World.elevationAfterEditM(dir, edit)`. Elevation, slope, standing water and fertility see edits at once, for commands later in the same tick too.

**Rules** (`src/sim/miracles/`, tuning `SHAPE_LAND`): one `CastMiracle { miracle: 'raiseLand' | 'lowerLand', target }` is one dab: 8 m at the centre, 80 m radius, 5 faith. Accepted: `TerrainEdited { center, radius, metres, tick }`, and an event `LandRaised` or `LandLowered` in the chronicle with the whole metres the target moved; a stroke is one event ("The event record"). Refusals in order: `invalid`, `notReady`, `noEffigy` (the first effigy must stand: faith spent before it would never come back), `fog` (the *target* must be revealed; the rim may reach under the fog, and nothing about the ground there is told), `ocean` / `lake` / `river` (at the target), `occupied` (the brush would reach within 12 m of an effigy or into the 35 m of a settlement: that ground never moves), `limit` (the target would move by less than 1 m), `full` (2,048 edits; those that exist can still be changed), `faith` last.

**Drawing**: `PlanetScene.setTerrainEdits(edits)` every frame (nothing while the array is the same). It finds the changed edits, sets the main-thread field, posts the packed list (40 bytes per edit) to the workers and marks the chunks for which `chunkTouchesEdits` is true (every lod, cached ones and roots included; margin: 2 vertex spacings + 25 m for normals, shading and plants). They stay drawn until replaced; plants keep their age. Main thread and workers use the same code on the same numbers.

**The brush on the ground** (`render/brushRing.ts`): the ring at its true size (1 draw call while shown), and since at ground level it is wider than the view, a tint on the ground itself (M4-08): the terrain shader colours what a dab would move, most where it moves most, with a circle every quarter of the radius curving around the middle, and darkens the ground just outside the edge so that the edge shows on any ground. Uniforms `uBrush` (direction, radius; 0 = off) and `uBrushColor`; no triangles, and one branch on a uniform while no finger is down. Plants are not tinted.

**Shaping** (`ui/shapeFlow.ts` pure; the buttons are the hand's, "The controls on the screen" in [rendering](rendering.md)): Raise and Lower are offered once an effigy stands. With one of them on, one finger works on the land and never moves the camera (`GestureTracker.holdDrags`, `TAP.drawMs`): a tap casts one dab, a finger that stays down draws a stroke; two fingers move the camera, and a second finger ends the stroke. One dab is out at a time: the next waits for the sim's answer, for 250 ms, and up to 1 s more until the last one is drawn. A still finger keeps its place though the ground rises under it. Refusals are checked with `Sim.check` and shown once while the finger rests.

**Cost** (4-core VM): `elevationAt` in the edited area with 0 / 100 / 2,048 edits 1.3-2.0 / 1.9-2.2 / 2.5-3.5 us, elsewhere unchanged; a finest chunk 4.2 / 5.7 / 5.8 ms, but 7-12 ms with 300 and 17-38 ms with 2,000 edits piled on one spot (only a stroke's back and forth can still do that). Setting the list: 0.7 ms at 2,048, plus 0.1 ms to pack. A dab touches 7.7 finest chunks (max 10) and 17 with their ancestors; dab to fully drawn 175-223 ms with software GL. Not measured on a phone.

## Rain and lightning
Two small miracles that look like nature (M5-37). `CastMiracle` with `rain` or `lightning`; `SkyMiracleKind`, `isSkyMiracle`. Tuning: `RAIN`, `LIGHTNING` in `src/sim/miracles/params.ts`.

| | Rain | Lightning |
|---|---|---|
| Cost | 20 faith: what one believer without a doubt gives in a day, a fifth of the day of a founding group | 10 |
| What | a shower of 300 m radius that ends with the 4th hourly report, 3-4 game hours | one bolt, ground black for a year (7 m) |
| Most at a time | 32 | 32 black places, the oldest gives way |

- **Price**: a new god has 50 left after the first effigy. That pays for two showers, about what ends a dry spell.
- **Refused**, in this order (`Sim.check` alike): `invalid`, `notReady`, `noEffigy`, `fog`, rain only `limit` (the place lies in a shower) and `full`, then `faith`. Water is allowed; it does not go black.
- **A shower is the sim's own**: the weather model does not know it. Each hourly report adds 220 % of the normal rain to a settlement within it (`ShowerHour` in `skyAfter`, "The sky" in [people](people.md)), so thirst, the store and going indoors follow as with natural rain. Four reports give each shower the same effect, and it ends in the tick in which the settlement hears of it.
- **What it tells**: rain of the god at a settlement is always recorded, also on an ordinary day, there with a small weight; natural rain only when it was missed. Neither the event nor a field of the view tells who sent it; `LightningStruck` has no author.
- **Lightning** seeks a hut within 3 m of its foot: that hut is blackened, `house` is in the event. Nobody is hurt before M5-12, and an effigy takes no harm. Bolts within 6 hours and 600 m are one event with their number.
- **Storms strike too**: each hour of storm at a settlement has a chance of 8 %, 35 % of the bolts hit a hut, the others 45-200 m from its middle. Hour, place and hut are hashed from seed, settlement and hour, so any speed and any reload give the same. Measured on 9 planets over 4 years each: 0.7 bolts and 0.25 huts hit a year, only 10 of the 36 years with any (a year is about 2 hours at 1x). Storms are rare (0.6 a year at a settlement), so a higher chance per hour changes little.
- **How it is read** (40 groups that feel little yet): a bolt nearby wrath 39 %, wonder 16, chance 45; on one's own hut wrath 70. The kind is the same for both authors.
- **By touch** (`src/ui/skyFlow.ts`, pure): with the power in the hand every tap sends one; from the ring one is sent to the held place and the hand stays empty. Nothing is asked first. A refusal shows for 4 s with the place marked.
- **Drawn** by one instanced draw call of soft quads with premultiplied colour, at most 1,000 triangles: rain veils, cloud, bolt, glow, black ground. The nearest showers come first. The rain on the screen is the existing pass, for a camera within the shower and below ~440 m. From straight above, the cloud is thin and the veils are gone, so that the village can be found. A new shower appears in 2.5 s; one from a save is there at once.
- **The flash** lights everything through `uFlash` in `ambientColor`, within 3 km of the bolt, at most twice a second whatever strikes (photosensitivity), and at a quarter where the device asks for less motion. Bolts under the fog are not drawn.
- **Black huts**: `iSoot` per instance in `buildings.ts`. Plants give way 5 m around a black place and come back with it.

**Cost**: 1 draw call; a shower 54 triangles, a bolt at most 76, the fullest picture 870. Main thread (node): 0.002 ms with nothing, 0.013 with a shower, 0.04 with a bolt every half second, 0.17 with everything full. No worker. What the overlapping veils cost a phone's graphics chip is not measured (M5-46).
