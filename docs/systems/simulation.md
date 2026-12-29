# Simulation, clock and seasons
Part of the [architecture index](../ARCHITECTURE.md). A section named in quotes ("Fog of war") that is not on this page is found through that index.

**Interfaces** (stable: a change updates this list in the same PR):
- `Sim`: `enqueue(command)`, `check(command) -> CommandRejectionReason | null` and `setWorld(world)` (M4-02), `recheckEffigies() -> lost effigies` (M4-05), `tick()`, `on(type, handler) -> unsubscribe`, `getView() -> SimView` (implemented in M2-08, `src/sim/sim.ts`; see "Simulation loop"); driver `createSimDriver(sim) -> { frame(dtSeconds), renderTick, alpha }` (`src/sim/loop.ts`)

## Simulation loop
- Fixed timestep (start: 10 ticks/second), decoupled from render frame rate.
- Render interpolates between ticks.
- Sim must be runnable headless in tests with a fixed seed and a fixed number of ticks.
- **Implemented (M2-08, `src/sim/sim.ts`, `src/sim/loop.ts`)**: `createSim({ seed?, startTick?, timeSpeed?, weather?, weatherMemory?, wildlife?, fog?, faithUnits?, effigies?, terrainEdits?, people?, settlements?, chronicle?, nextIds?, whereabouts? }) -> Sim`. `tick()` applies the queued commands in order, then advances the tick by one and emits that step's events, unless the time speed is 0 (a paused tick applies commands but does not advance). Events are collected during the step and dispatched after it, so handlers see the advanced `getView()`; anything a handler enqueues belongs to a later tick. `getView()` is a frozen `SimView { seed, tick, timeSpeed, paused, clock: worldClock(tick), wildlife: WildlifeView | null, fog: FogView | null, effigies, faith, terrainEdits, people, feelings, chronicle, nextIds, settlements, weatherMemory, whereabouts, layouts, settling }`, cached until something in it changes. No wall clock, no `Math.random()`.
- **Driver** (`loop.ts`, pure, tested headless): `createFixedStep({ ticksPerSecond?, maxFrameSeconds? }).advance(dtSeconds, speed) -> ticksToRun`: `acc += min(dt, MAX_FRAME_SECONDS) * 10 * speed`, run `floor(acc)` (with a 1e-9 epsilon for float drift), keep the fraction as `alpha` in [0, 1). The **catch-up clamp** `MAX_FRAME_SECONDS` = 0.25 s caps what one frame feeds in (a backgrounded tab returning after 30 s runs 2.5 ticks at 1x, 250 at 100x, never a spiral); negative / NaN `dt` counts as 0. `createSimDriver(sim).frame(dt)` runs the due ticks (returns how many advanced the clock); while paused it still calls `sim.tick()` once per frame so an unpause command applies, and `alpha` holds. **Waiting (M5-36):** a tick that does not move a running clock means that an answer or a report of the weather is late, and no message can arrive within the frame; so the driver drops the other ticks of the frame, holds `alpha` just below 1 (the picture stands still, it never goes back) and tries once per frame. `renderTick = view.tick + alpha` is what render draws (the sun moves smoothly between ticks).
- **Where it runs**: on the main thread. `PlanetScene` takes `beforeFrame(dtSeconds)`, called at the start of every animation frame; `main.ts` steps the driver there, calls `scene.setTime(driver.renderTick)` and updates the clock, so the sim's cost counts in the frame's main-thread time (0.03-0.1 ms per frame). The sim holds the time, faith, effigies, fog, terrain edits, people, settlements and the chronicle itself; the weather and the wildlife are systems stepped from `tick()` whose models run in workers; for people see "Where people think"; all behind the same `Sim` interface (commands in, events and views out, all plain JSON). At 100x the sim runs 1,000 ticks/s, so per-tick systems must stay cheap or step coarsely (the weather steps at ~1 Hz of sim time).

## Scale and world clock (`src/shared/scale.ts`, `src/sim/clock/`)
One source of truth for physical size and time. Both are pure (no three.js, no DOM, no state).

**Scale** (`shared/scale.ts`):
- `PLANET_RADIUS_M = 6371`. Render units: planet radius = 1, so 1 render unit = 6,371 m. `renderUnitsToMetres(u)`, `metresToRenderUnits(m)`.
- `DEFAULT_LAND_RELIEF = 0.04`: render units of radial displacement at normalized elevation 1. It lives in `shared` (not `world/terrain.ts`) because `shared` must not import `world`; `DEFAULT_TERRAIN_PARAMS.landRelief` uses it.
- `elevationToMetres(e, landRelief = DEFAULT_LAND_RELIEF) = e * landRelief * PLANET_RADIUS_M` (elevation 1 = 254.84 m by default) and its inverse `metresToElevation(m, landRelief?)`. Negative elevation gives the depth below sea level with the same factor; the sea floor is drawn at `elevation * oceanRelief` with `DEFAULT_OCEAN_RELIEF` = `DEFAULT_LAND_RELIEF` (elevation -1 = 254.84 m deep), so the inspector's metres match the drawn depth.

**World clock** (`sim/clock/`, exported from `sim/clock/index.ts`). Every value is a pure function of the tick; time speed only changes how fast ticks advance.
- Constants: `DAY_LENGTH_S = 960` (solar day at 1x), `YEAR_LENGTH_DAYS = 8`, `SEASON_LENGTH_DAYS = 2`, `AXIAL_TILT_RAD` (23.44 degrees), `TICKS_PER_DAY = DAY_LENGTH_S * SIM_TICKS_PER_SECOND` (9,600), `TICKS_PER_YEAR` (76,800).
- Epoch: tick 0 is midnight at longitude 0 on the northern vernal equinox (year 0, day 0).
- `timeOfDay(tick) = (tick mod TICKS_PER_DAY) / TICKS_PER_DAY` in [0, 1), 0 = midnight at lon 0, 0.5 = noon. `localTimeOfDay(tick, lon) = (timeOfDay + lon / 2pi) mod 1`: with lon increasing eastward (toward +X from +Z), places further east see noon earlier; the sun moves westward.
- `yearFraction(tick) = (tick mod TICKS_PER_YEAR) / TICKS_PER_YEAR`: 0 vernal equinox, 0.25 northern summer solstice, 0.5 autumnal equinox, 0.75 northern winter solstice.
- `worldClock(tick) -> WorldClock { tick, timeOfDay, dayIndex, dayOfYear, year, yearFraction, season, seasonProgress }` (day, day of year and year are 0-based integers).
- `Season` (`Spring=0, Summer=1, Autumn=2, Winter=3`, `SEASON_NAMES`), northern-hemisphere naming, **centred** on the solstices/equinoxes: Spring [0.875, 0.125) (wraps over the new year), Summer [0.125, 0.375), Autumn [0.375, 0.625), Winter [0.625, 0.875). `season(tick)`; `seasonAt(tick, lat)` gives the opposite season for lat < 0.
- Sun (planet fixed, sun orbits, sun at infinity): `solarDeclination(tick) = asin(sin(tilt) * sin(2pi * yearFraction))` (= `shared/solar` `declinationAt(yearFraction(tick))`); `subsolarPoint(tick) -> { lat: declination, lon: 2pi * (0.5 - timeOfDay) }` (lon in (-pi, pi]); `sunDirection(tick) = latLonToVec3(subsolarPoint)` (unit vector, world space).
- `solarElevation(tick, x, y, z)`: sine of the sun's altitude at surface direction (x, y, z) = `dot(sunDirection, normalize(p))` (1 overhead, 0 horizon, < 0 night). `solarElevationFor(sun, x, y, z)` takes a precomputed sun direction for hot loops. These drive lighting, day/night and insolation (M2-06).
- Simplifications: the solar day is exactly `DAY_LENGTH_S` (no separate sidereal day, no equation of time, circular orbit).

## Day/night and seasons (M2-08, `src/sim/`, `src/render/seasons.ts`, `src/world/seasonalTemperature.ts`, `src/ui/time*.ts`)
The planet turns through days and years: the sim owns the world time, render draws the sun and the season from it, and a season change costs nothing on the CPU (no chunk rebuilds).

**Time** (see "Simulation loop" and "Scale and world clock"): the sim starts at `DEFAULT_START_TICK` = northern summer solstice, time of day 0.32 at lon 0 (07:40 at the home view, the sun ~65 degrees east, the terminator across the view's left half). Speeds `TIME_SPEEDS` = 0 (pause), 1 (a 960 s day, 2 h 8 min year), 2, 4 (a 240 s day, 32 min year), and for development 10, 100 (a 9.6 s day, 77 s year), set with the `SetTimeSpeed` command. Every frame the scene is lit at `driver.renderTick` (tick + alpha). **Debug URL parameters** (`sim/timeParams.ts`): `?tick=N` start tick (integer >= 0), `?speed=0|1|2|4|10|100` start speed; e.g. `?tick=62400&speed=0` is northern winter solstice noon at lon 0, paused (summer: `?tick=24000`).

**Seasonal blend.** The M2-06 climate gives 4 temperature fields at the season centres (year fractions 0, 0.25, 0.5, 0.75; physical: the southern hemisphere's "Summer" field is its winter). "Now" is the linear blend of the two nearest centres, `seasonBlendWeights(f)` (weights `1 - t`, `t` with `t = frac(4f)`; continuous through the year, exact at the centres), so snow and ice move smoothly instead of jumping 4 times. The **trend** `seasonTrendWeights(f) = w(f + 1/8) - w(f - 1/8)` gives the change over the quarter year around now (C, < 0 while cooling); the **amplitude** is max - min of the 4.

**Per-vertex temperatures** (`world/seasonalTemperature.ts`, built in the chunk workers):
- The planet worker encodes the 4 fields at sea level, `T_s + lapseRate * climateAltitudeKm(elevation)` per cell, as `Int8Array(4 * cellCount)` in 0.5 C steps (`encodeSeaLevelTemperatures`, season-planar, 384 KiB at n = 128) and transfers it with the detail (`PlanetDetailData.seasonTemperature`). `setPlanet` sends it once to each chunk worker (`seasonTemperature` shared key; a quarter of the bytes of the 4 Float32 fields: the per-worker copy at planet arrival stays small). Workers decode it once (`decodeSeaLevelTemperatures`, memoized, 4 x 384 KiB Float32).
- `createTemperatureFn(grid, encoded, terrain)`: per vertex `sampleField` of each season minus `lapseRate * climateAltitudeKm(terrain.elevationAt(dir))` (6.5 C per km of climate altitude, 0 at and below sea level), so a peak is colder than its cell (normalized elevation +0.1 above the cell = -1.7 C) and gets snow first: the snow line follows the fine terrain, not the cell grid. Seam-free (a pure function of the direction). Chunks without climate data (the noise terrain before the planet arrives) and chunks built under an overlay carry `NO_CLIMATE_TEMPERATURE` (40 C: nothing seasonal); `chunkMeshToGeometry` fills that value when a mesh has no `temperatures`, because a missing attribute would read as 0 C (snow everywhere).
- Geometry attribute `seasonT` (Int16 x 4, read as floats). +9.8 KB per chunk.

**Shader** (`planetMaterials.ts`, curves in `render/seasons.ts` with a GLSL mirror, unit-tested): uniforms `uSeasonW` and `uSeasonTrendW` (the blend and trend weights pre-divided by `TEMPERATURE_SCALE`), set by `PlanetUniforms.setYearFraction(f)` from `setTime`. The vertex shader computes `vClimate = (T now, trend, amplitude)`; per pixel `seasonalAlbedo(vColor, vClimate, n . up, land)` before lighting:
- **Vegetation weight** from the vertex colour's relative greenness `(g - max(r, b)) / g` (smoothstep 0.05..0.45): forests, grassland, taiga ~0.5-1; desert, sand, rock, snow, water 0. No extra attribute.
- **Autumn**: `smoothstep(1, 4, -trend)` (cooling) x leaf window (`T` from 16 down to 10 C full, fading out by 4..-1 C) x vegetation x 0.65 toward `#ac6a2c`. **Winter dullness**: `1 - smoothstep(0, 7, T)` x `smoothstep(4, 10, amplitude)` x vegetation x 0.6 toward a brownish grey of the colour's luma. The tropics (amplitude ~1-3 C, trend ~0) do not change.
- **Snow** above sea level (`|p| > R`; frozen lakes too): `1 - smoothstep(-1.5, 1.5, T)`, times a slope factor (full where `n . up` > 0.9, 35% at 0.6 and steeper), toward `#f1f4f6`. Permanent where even the summer temperature is below 0 (ice caps, high peaks).
- **Sea ice** on the water surface: where the view ray is in the sea (`oceanPath` > 0), `1 - smoothstep(-11, -5, T)` of the floor vertex's sea-level temperature, lit with the water-surface normal, mixed over the water shading. The thresholds are tuned for this climate (its polar summer air over the ocean is -11 C at 70-80 N): northern ice covers 2.8% of the ocean in northern summer and 6.4% in winter, southern 6.0% / 3.2% (seed deity, n = 128). Snow on land (any season, % of land, flat): north 3.3% (summer) to 18.3% (winter), south 20.5% / 3.3%.
- **Known limit**: the sky pass's deep-water limb (beyond drawn terrain) has no ice (one source, the seasonal temperature, for all sea ice: see the decisions log).
- **Overlays**: seasonal visuals off (data colours stay comparable, as for water and lighting); overlay chunks also skip the temperature sampling.
- Night side: the cool night ambient and terminator apply unchanged; snow stays readable at night (high albedo under the dim ambient).

**Clock** (`ui/timeControl.ts`, text from `ui/timeFormat.ts`, pure, tested; M5-54): bottom left, one button: `HH:MM` over the season, and the speed that is on (in gold while the world stands still). A tap opens `Day D · Year Y` and the speeds, which enqueue `SetTimeSpeed` and close it: pause / 1x / 2x / 4x (`PLAYER_TIME_SPEEDS` in `shared/commands.ts`, the one place for the trial values), and in developer mode 10x / 100x too (`DEVELOPER_TIME_SPEEDS`). The sim takes both sets always, as does `?speed=`. Decision (M5-48): when developer mode goes off while 10x or 100x runs, the world goes on at the fastest player speed, so nobody is left at a speed without a button; a pause or a player speed stays. A fast speed from the address without developer mode stays until another is picked, as it was asked for. Decision: the clock reads at the **view centre** (the point under the camera, `PlanetScene.viewCenter`): local solar time `localTimeOfDay(tick, lon)` (a sundial: rotating the planet changes it), the local date (rolls over at local midnight), the local season (`seasonAt(tick, lat)`, opposite in the south). Text is rewritten at most every 200 ms (`TIME_TEXT_REFRESH_MS`).

**Not built**: a little noise on the snow line and patchy autumn colours.

## The opening (M5-40, `src/sim/opening/`)
How a world begins that nobody has seen. Pure functions of planet, seed and first tick; `openGame` in `main.ts` calls them once behind the loading box.

**Interfaces**
- `OPENINGS: OpeningInfo[] { id, plan }`, the registry; the first is what a new world gets. `planOpening({ world, seed, tick }, id?) -> OpeningPlan | null`; null: the planet has no place for it, and the player raises the first effigy as in M4-02 ("Opening" in [god-powers](god-powers.md)).
- `OpeningPlan { opening, effigy { position, tick }, place, founded, group, believer, lost, plea, faith }`: plain data. `Sim.begin(plan)` puts it into an empty world that has its planet, and throws in any other.
- `START_NEEDS: StartNeed[] { plea, share, find(search) -> StartPlace | null }`, the needs a village can start with; every power that can ease something may add one, and so may the hand. `StartPlace { home, sky, dryUntil, cutOff, lost, waterDays, dab }`; `dab` is the one dab of land that would open the way.
- `SimView.believer` (id, or null in worlds from before), `SettlementView.won` / `controlled` / `cutOff` / `lost`, and the event `VillageWon { settlementId, tick }`, sent once. What the player is shown of it: "The first minutes" in [rendering](rendering.md).
- Numbers in `OPENING` (`params.ts`).

**The lone believer.** A village of 30 to 42 people, there since tick 0, and one of straw outside it.
- *Why one believes*: two days ago somebody was saved from death (`SavedLife`). The one who was saved took it for the god's mercy (certainty 90, love 45, awe 35) and built the effigy; everyone else from 6 years on is sure it was chance (84-95) and feels 0-4. The believer is 18 to 45 and has a spouse or blood kin in the village, if anyone has.
- *Where*: the best of 200 start sites (`findStartSites`), only where the sun is well up and stays so for two hours (`OPENING.sun`), **open country before woods**, where trees would hide it all. Of the spots around the village the first is taken with little tree cover at the effigy and behind it, where the camera of the first look stands (`OPENING.effigy.view`); without that the default world opened on treetops. The effigy stands 80 to 150 m from the middle, on gentle ground with a path to it, if possible with nothing between it and the village.
- *What they need* is looked for in an order drawn from the seed (`share`: water 1, way 2; the way first because it is true so rarely), and the first that is true somewhere is taken:
  - **Dry spell** (`Plea.Water`): the rain has failed for 1.5 days, water for 0.6 days is left, and it is not a desert (250 mm a year). A shower over the village eases it.
  - **Cut off** (`Plea.Way`): steep ground on the way to the water ("The way to the water" in [people](people.md)), and *one* dab of 5 faith opens it. Looked for on 16 m steps of height first, then checked on the ground people walk on. Only places are looked at that one dab can open: not too steep, a flat home 5 to 45 m above them, no deep woods. The search has an effort it may spend (`cutOff.effort`), counted and not timed, so the outcome is the same on every phone. True for 5 of the seeds 1 to 100; more effort finds more and costs loading time.
  - **Someone lost** (`Plea.Lost`, M5-58): a spouse, parent, child or sibling of the believer, from 6 years on, went out and does not find home. They are 120 to 165 m from the village, on open and rather flat ground without trees, in sight of the effigy of straw but at least 70 m from it, with a way home that is no more than half as long again as the direct one. Nothing can happen to them there. The hand alone solves it, for no faith; if nobody does, the prayer goes unanswered after its day and they find home by themselves ("The hand" in [god-powers](god-powers.md)). As where the way is cut off, the village has a dry summer before it, so rain is the next thing they need.
  - **No wood** (`Plea.Wood`, M5-59): the last firewood was burnt half a day ago, the hearth is cold and they find no dry wood. Only where 12 trees at least stand within 150 m of the village, so a god finds one at once. A tree set down at the store solves it, for no faith; if nobody brings one, they find some after a day. The next need is on its way here, too.
  - **Which one** (planet of 128, seeds 1 to 100): shares 1 for water, 8 for the way, 1 for someone lost, 1 for no wood; water comes first in 36 worlds, no wood in 34, someone lost in 27, the way in 3, as few places are cut off. M5-59 changed 52 of them: no wood in 1, 2, 4, 11, 19, 26, 27, 29, 32, 35, 37, 38, 44, 47, 49, 51, 52, 53, 61, 63, 65, 66, 67, 72, 75, 76, 80, 81, 85, 91, 94, 96, 98 and 99, somebody lost in 8, 9, 16, 20, 22, 24, 28, 34, 36, 39, 40, 42, 56, 60, 62, 74, 93 and 95. (M5-58 had changed 28 of the seeds 1 to 72.)
- **The summer stays dry** around the village for 6.5 days (`dryUntil`, "A dry summer" in [weather](weather.md)), after either need. Real weather ended a plain dry spell on the first or second day on many seeds, and then love had nothing left to give.
- *Faith* 50: two showers or ten dabs.
- **The first look**: `comeDownView` (as low as a whisper sees, over the effigy toward the village). `?view=` keeps its camera.

**No dead end.** Who goes to the effigy: everyone at 20 devotion or more, and if nobody is, the adult who doubts least. They pray there, so there is always somebody to help. Without an effigy one can be raised at any rank (M5-39).

**Saved worlds** keep what they have: the arrival of M5-03 stays for a world with an effigy and no village.

**Cost** (2026-12-29, VM, headless Chromium, 18 loads each of this and of the version before M5-40): the plan 220 to 490 ms on the main thread behind the loading box (median 400; 120 once the code is warm), about 110 ms for the start sites, which the old start looked for too, and 200 to 300 where the search for a cut-off way comes first. The longest task of a load is 455 ms instead of 412 (medians), until the player sees the world 4.3 s instead of 4.7 s, as the low first view has less to draw. Start view: 65,000 to 116,000 triangles, 33 to 40 draw calls.

## Where people think
**Decided in D-01 (2026-12-26), not built.** The owner prefers people's thinking off the main thread, settled early. Compared for 150 people with records:

| | All on the main thread, coarse steps | The whole people model in a worker, like the weather | **Chosen: state on the main thread, slow thinking as jobs** |
|---|---|---|---|
| Hand, miracles, `check` | answered in the next frame | the worker's people are one message behind: a grab acts on where someone was, `check` becomes asynchronous, and so do the UI flows built on it | as on the main thread |
| Saves | one `SimView`, one tick, also on `pagehide` | two halves of different ticks; `pagehide` cannot wait for a worker, so the last moments are lost or do not fit together | one tick; open jobs are part of it |
| Determinism | given | people feed faith and faith decides commands, so both threads must agree on every tick; at 100x one waits for the other | an answer takes effect at a fixed tick |
| 100x | everything counts in the frame | free of it | only quick rules count in the frame |
| Phone cost | the most main-thread time | a clone of the people per snapshot (~1 ms for 150), a second copy in memory | small messages |

Weather and wildlife fit a worker because nothing answers back to them. People do, all the time.

- **On the main thread**: the state, and rules that take microseconds: needs, schedule, following a walk, witnessing, beliefs, rumour, reactions to danger.
- **As jobs**: what takes long and can be known ahead: paths, job choice, later site planning. `Thinker { ask(request), answer(id) -> Answer | undefined }`: a request is plain data with everything the answer needs, and the answer is a pure function of it.
- **The first `Thinker` runs in process.** A worker client replaces it when M5-42 measures that thinking is too dear for the frame; no other code changes. **What this costs against the owner's wish:** until then the thinking does use the main thread, and the quick rules always will. In return the opening comes sooner, and the hand and the saves stay simple. A path for an immediate reaction is worked out at once by the same function, a few per tick at most.

**True since M5-04** ("Movement"), so that the move stays cheap:
1. A position is a function of the tick. A person has a `Walk { path, startTick, speed }`; nothing is moved per tick, and render asks for the position at `renderTick`.
2. Each person is stepped every 50 ticks at their own tick, `(tick + id) % 50 === 0`: three of 150 per tick, never all at once.
3. A thought is asked for at least `THINK.leadTicks` (100) before it is needed, for example the next job while this one ends, and takes effect exactly at its `due` tick, also if the answer was there earlier.
4. **The sim waits for late answers.** If a worker's answer due now is missing, `tick()` applies commands but does not advance, as when paused. This holds for the reports of the weather too (M5-36, "The settlements' sky" in [weather](weather.md)), whose worker tells its progress per slice for that. A worker that has failed is not waited for.
5. Open requests are saved with their input and asked again on load, or a resumed game would go another way.
6. Thinking sees only its request. Walkability is such data: one byte per 16 m cell, made from the `World` on the main thread in tiles when first needed, so a thinking worker needs no terrain of its own (~160 ms of start-up and its memory).
7. The perf HUD gets a row "People", with quick rules and thinking apart.

**100x is a development tool (owner, 2026-12-26):** players get 4x at most (M5-48). The 100x column below is a guide that keeps testing usable, not a limit; time may run slower than asked there. Results still have to be the same at every speed.

**Budgets per tier** (4-core VM; in brackets with the CPU slowed 4x, our stand-in for a phone until one is measured). They are part of the 10 ms of main-thread work per frame.

| Tier | Main thread per frame, mean at 1x | at 100x | Longest single frame | Worker | Save |
|---|---|---|---|---|---|
| Village with records, up to 150 people: quick rules, beliefs, thinking in process | 0.1 (0.4) ms | 1 (4) ms | 3 (8) ms | none | 350 KB, the whole file |
| of which the chronicle (events, beliefs, rumour, sweep) | 0.02 ms | 0.2 (0.8) ms | 1 (4) ms, rare steps more (below) | none | 140 KB |
| Thinking, once in a worker | messages, < 0.05 ms | 0.2 (0.8) ms | 1 ms | 100 ms per second | none |
| Aggregate settlements, all together (M5-27) | 0 | 0.1 (0.4) ms | 1 ms | with the thinking | 1 KB each |

**Accepted exception of the chronicle (M5-33):** the tick of a new event with witnesses and the start of a day may pass its 1 (4) ms: 1.3 ms (p95 1.7) and up to 1.6 ms with 150 people who all hold 16 beliefs, 2-3 ms for the first events after a start. They are rare and stay within the village's 3 (8) ms; the 5-7 ms with the CPU slowed 4x are an estimate, to be measured on a phone in M5-41. The means per frame are unchanged.

Low flight with the CPU slowed 4x is already at 11.9 of 10 ms ("Milestone 4 review"), so the figures at 1x matter most; at 100x nobody watches single steps. Drawing people has its own share in "Triangle budget split" (M5-04).
