# Architecture
The core every task needs. Details are one page per system in `docs/systems/`: read only the pages your task touches (index below).

## Layers
```
UI (src/ui)  <--  Render (src/render)  <--  World + Sim (src/world, src/sim)
                                  ^                 ^
                                  |                 |
                             Workers (src/workers) -+
```
- **Sim/World** is pure TypeScript: no three.js, no DOM. It owns all game state and rules.
- **Render** reads sim/world state and draws it. It never mutates game state directly; it sends commands.
- **UI** displays state and issues commands (e.g. "cast miracle X at point P").
- **Workers** run heavy, parallelizable jobs (planet generation, terrain chunk generation, later pathfinding or climate). A worker entry binds `self` and delegates to a testable handler; its main-thread client also lives in `src/workers/`.
- **Storage** (`src/storage/`, M4-05) keeps the saved world in IndexedDB. It uses the sim's save format; no other layer but `main.ts` uses it (the UI reads its state type). See "Save system".

## Command / state flow
- Player input becomes a **Command** object (`shared/commands.ts`), e.g. `CastMiracle`, `PlaceEffigy`.
- The sim processes commands at the start of each tick, advances state, and emits **Events** (e.g. `EffigyBuilt`, `FogRevealed`).
- Render and UI subscribe to events and read immutable snapshots/views of state.
- **Saves:** a change to saved state (a new field or a changed meaning) raises `SAVE_VERSION`, adds a migration step from the old version and a test fixture of that old version, in the same PR. Steps: [save](systems/save.md).

## Simulation loop in short
- Fixed timestep of 10 ticks per second, decoupled from the frame rate; render interpolates between ticks. The time speed (0, 1, 10, 100) multiplies the ticks, so per-tick work must stay cheap at 1,000 ticks per second.
- `createSim(options) -> Sim`; `tick()` applies the queued commands, advances one tick, then dispatches the events. `getView()` is a frozen snapshot. No wall clock, no `Math.random()`; headless in tests.
- The sim runs on the main thread. Heavy systems (weather, wildlife) are stepped from `tick()` while their models run in workers; heavy new ones do the same. People keep their state on the main thread; only slow thinking becomes jobs that can move to a worker ("Where people think", D-01).
- Full text: "Simulation loop" in [simulation](systems/simulation.md).

## Planet representation
- **Cube-sphere**: 6 faces, each a quadtree of chunks.
- Each chunk is a fixed-resolution grid (33x33 vertices) displaced by a height function.
- **LOD** by screen-space error with hysteresis, a leaf cap for the triangle budget, horizon and view-cone culling, and skirts to hide cracks between levels (see "Quadtree LOD" under "Rendering and camera").
- **Heights** are a pure function of the direction (seed, planet data and player edits). Nothing is stored per chunk; an edit rebuilds the chunks it touches (see "Terrain edits").
- **Biomes** come from the simulated climate (see "Climate").
- The world seed fully determines the generated planet. Player edits are a delta layer on top (`SimView.terrainEdits`).

## Module interfaces
Keep these stable; change them only with a doc update in the same PR.
- `generatePlanet(seed, options) -> PlanetData`, `createPlanetView(data) -> PlanetView` (see "Planet generation"); in the app through `requestPlanet` (`workers/planetClient.ts`)
- `ChunkBuilder`: `setWanted(ids)`, `poll() -> ChunkMeshData[]`, `dispose()` (the M1-06/M1-07 seam; implementations: `createSyncChunkBuilder`, `createWorkerChunkBuilder`, picked by `createTerrainChunkBuilder`; see "Chunk generation pipeline")
- Chunk worker protocol: `ChunkWorkerRequest` (`init`, `configure`, `edits`, `build`) / `ChunkWorkerResponse` (`built`, `error`) over a `ChunkWorkerTransport` (see "Chunk generation pipeline")
- LOD: `LodSelector.select(view) -> LodSelection`, `ChunkLod.update(view) -> ChunkLodStats` (see "Quadtree LOD")
- `World` (`src/world/worldQuery.ts`): `createWorld(view, { terrain?, slopeStepRad? }) -> World { depositAt, fishAt, fishStocks, cellAt, elevationM, waterAt, isOcean, dischargeAt, freshWaterDistanceM, temperatureC(dir, season?), precipitationMm(dir, season?), biomeAt, slopeAt, fertilityAt, standingWaterAt (M3-30), coastAt, coastExposureAt (M3-02), currentAt(dir, out?), seaTemperatureAnomalyAt (M3-03), vegetationAt(dir, season?, out?) (M3-04), sample(dir) -> WorldSample, sampleLatLon(lat, lon) }`, read-only (see "World queries") but for `setTerrainEdits(edits)`, with `elevationAfterEditM(dir, edit)` (M4-04). Chunk data stays behind `ChunkBuilder`; `Terrain.getHeightAt(lat, lon)` is the render height.
- `FogGrid` / `FogView` (M4-01, `src/sim/fog/`): `reveal(center, radiusRad) -> newly revealed cells`, `isRevealed`, `revealedFraction`, `view`; passed to `createSim({ fog })`, read as `SimView.fog` (see "Fog of war")
- `FaithStore` / `FaithView` (M4-03, `src/sim/faith/`, `src/sim/sim.ts`): `units`, `canAfford(cost)`, `spend(cost)`, `refund(amount)`, `accrue(perHour)`; read as `SimView.faith` (see "Faith")
- Terrain edits (M4-04, `src/world/terrainEdits.ts`): `applyTerrainEdit(edits, edit) -> edits`, `TerrainEditField`; read as `SimView.terrainEdits` (see "Terrain edits")
- `Sim`: `enqueue(command)`, `check(command) -> CommandRejectionReason | null` and `setWorld(world)` (M4-02), `recheckEffigies() -> lost effigies` (M4-05), `tick()`, `on(type, handler) -> unsubscribe`, `getView() -> SimView` (implemented in M2-08, `src/sim/sim.ts`; see "Simulation loop"); driver `createSimDriver(sim) -> { frame(dtSeconds), renderTick, alpha }` (`src/sim/loop.ts`)
- People (M5-02, `src/sim/people/`): `generateGroup({ seed, tick, size?, feelings? }) -> People`, `readPeople(raw, now) -> People` (throws on any fault), `rememberFact(history, fact)`, `closeKin(a, b, find)`, `ageAt`, `isAdult`, `devotion(feelings)` (see "People")
- Saves (M4-05, `src/sim/save/`, `src/storage/`): `captureSave(source) -> SaveData`, `readSave(raw) -> SaveReading`, `savedSimOptions(save) -> SimOptions`; `SaveSlot { load, update, flush, replace, state }` over a `SaveStore { claim(signal?), write, replace }` (see "Save system")
- `WeatherSystem`: `advanceTo(tick) -> WeatherEvent[]`, `getView() -> WeatherView | null`, `stats`, `dispose()`; passed to `createSim({ weather })` (M2-10; implementations `createInProcessWeather`, `createWeatherClient`; see "Weather")
- `WildlifeSystem` (M3-07): `advanceTo(tick)`, `getView() -> WildlifeView | null`, `stats`, `dispose()`; passed to `createSim({ wildlife })`, its view is `SimView.wildlife`; implementations `createInProcessWildlife`, `createWildlifeClient` (see "Wildlife")
- Weather worker protocol: `WeatherWorkerRequest` (`init`, `advance`) / `WeatherWorkerResponse` (`ready`, `update`, `error`) (see "Weather")
- `PlanetScene` (`render/planetScene.ts`, `createPlanetScene(canvas, options)`): the only way into the renderer; `main.ts` passes it views every frame (`setTime`, `setPlanet`, `setFog`, `setEffigies`, `setTerrainEdits`, `setWeather`, `setOpeningSky`, `setWildlife`, `setOverlay`) and the player's `setQuality('low' | 'high')`, it hands back taps and frame callbacks (see "Rendering and camera")
- `Input`: emits camera and tap/hold intents; no game logic. Implemented by `attachOrbitInput(element, orbit, { onIntent }) -> { update(dt, now), detach() }`; intents are the `GestureIntent` union in `render/gestures.ts` (see "Rendering and camera")

## Planned systems (not yet built)
The life of followers (M5; their records and their settlement exist, see "People" and "Settlements"), the **chronicle** (designed: one record of events, read by beliefs, rumours, legends, prayers and notices; `record(report)`, `SimView.chronicle`; see "The event record"), healing, rain and the other god powers (M5-17, M5-18), volcanoes and disasters, hostile AI (M6). Each will be a module under `src/sim/<system>/` with its own section on a page in `docs/systems/`, listed in the index below, before implementation, stepped from `Sim.tick()`; heavy ones run in a worker like the weather and the wildlife. Built powers: placing effigies ("Effigies") and shaping the land ("Terrain edits").

## Performance budgets (mid-range phone, as a starting point; adjust with measurements)
- 30 FPS minimum, 60 FPS target during rotation/zoom
- Visible triangles: <= 150k
- Draw calls: <= 150
- Main-thread frame work: <= 10 ms
- People, of that: 0.1 ms per frame at 1x, 1 ms at 100x on the VM (per tier in "Where people think")
- Chunk generation never blocks a frame (workers only)
- JS heap: <= 300 MB
- Initial load: <= 5 MB transferred (excluding cached assets)
- Planet generation: no hard limit (owner, 2026-12-21). It runs behind the "Creating world..." loading overlay with progress, so a longer first wait is fine when it buys a higher-quality world. Still measure every stage change (before/after in the PR, latest numbers on the performance page), keep the work in workers, keep the progress overlay honest, and do not waste time: return visits come from the planet cache (M2-13).

The perf HUD (M1-08, see "Perf HUD") shows these live and highlights violations; the constants are `PERF_BUDGETS` in `ui/perfStats.ts` (the terrain's own triangle/draw-call caps are in `render/planetLod.ts`).

CI limits, the triangle budget split between terrain, plants, animals and the rest, and the latest measurements are in [performance](systems/performance.md).

## Testing strategy
- Unit tests for sim and world logic (headless, seeded).
- Hard rules 1 and 2 are enforced by ESLint (`eslint.config.js`) in `src/sim`, `src/world` and `src/shared`: no imports from render, UI, workers or storage, no `three`, no `Math.random`, no wall clock, no DOM globals. An injected default clock needs an inline disable with its reason.
- Snapshot tests for generation determinism (same seed -> same heights).
- The production build is opened in a headless browser before a pull request is merged (by hand; there is no automated boot test).
- Perf checks for generation time: full planet generation and mean chunk build time (`tests/world/chunkGenTime.test.ts`), plus triangle/draw-call budget tests over sampled camera states (see "Performance budgets").

Details of the budget, water and seam tests are in [testing](systems/testing.md).

## System index
Source comments and other docs name sections by title, like `ARCHITECTURE.md, "Faith"`: find the title in the last column (or search `docs/systems/`) and open that page. A new page or section needs its entry here (`tests/docs.test.ts` checks this).

| Page | Covers | Source | Sections (exact titles) |
|---|---|---|---|
| [simulation](systems/simulation.md) | fixed timestep, driver, day and year length, time speeds, sun and seasons, where people think | `src/sim/sim.ts`, `loop.ts`, `clock/`, `src/shared/scale.ts` | Simulation loop; Scale and world clock (`src/shared/scale.ts`, `src/sim/clock/`); Day/night and seasons (M2-08, `src/sim/`, `src/render/seasons.ts`, `src/world/seasonalTemperature.ts`, `src/ui/time*.ts`); Where people think |
| [shared](systems/shared.md) | RNG, math, cube-sphere, coordinates, ids, commands and events | `src/shared` | Shared module (`src/shared`) / within: Coordinate conventions; RNG rules; Commands and events |
| [planet-generation](systems/planet-generation.md) | stage pipeline, planet worker, planet cache, timings | `src/world/planet/`, `src/workers/planet*.ts` | Living planet (overview); Planet generation (`src/world/planet/`, `src/workers/planet*.ts`) / within: Planet cache (M2-13) |
| [planet-grid](systems/planet-grid.md) | the coarse grid: cells, neighbours, sampling | `src/world/planetGrid.ts` | Planet grid (`src/world/planetGrid.ts`) |
| [geology](systems/geology.md) | plates, landforms, drainage, coast types, ores, fish stocks | `src/world/planet/{tectonics,hydrology,coasts,deposits}/` | Tectonics (M3-01, `src/world/planet/tectonics/`); Hydrology (`src/world/planet/hydrology/`); Coasts (M3-02, `src/world/planet/coasts/`, `src/world/coastDetail.ts`, `src/render/shore.ts`); Deposits and fish (M5-01, `src/world/planet/deposits/`, `src/world/fish.ts`) |
| [climate](systems/climate.md) | temperature, rain, biomes, winds, ocean currents | `src/world/planet/{climate,winds,currents}/` | Winds (M3-15, `src/world/planet/winds/`, `src/world/planet/latLonGrid.ts`); Climate (`src/world/planet/climate/`); Ocean currents (M3-03, `src/world/planet/currents/`, `src/render/currentArrows.ts`) |
| [terrain](systems/terrain.md) | heights and colours from planet data, river network, fine detail | `src/world/terrain.ts`, `planetTerrain.ts`, `riverNetwork.ts` | Terrain and biomes (`src/world`); Terrain from planet data (M2-07, `src/world/planetTerrain.ts`, `src/world/riverNetwork.ts`) |
| [chunks](systems/chunks.md) | chunk workers, builder, mesh data, skirts, normals | `src/world/faceMesh.ts`, `chunkBuilder.ts`, `src/workers/chunk*.ts` | Chunk generation pipeline; Chunk mesh data (`src/world/faceMesh.ts`) |
| [god-powers](systems/god-powers.md) | reach, costs, placing rules, land edits | `src/sim/{fog,effigies,faith,miracles}/`, `src/world/terrainEdits.ts` | Fog of war; Effigies; Faith; Terrain edits |
| [rendering](systems/rendering.md) | scene, LOD, camera, gestures, input | `src/render`, `src/world/quadtree.ts` | Rendering and camera (`src/render`) / within: Quadtree LOD |
| [water-and-light](systems/water-and-light.md) | sea surface, sky, night, light effects, quality low/high | `src/render/water.ts`, `atmosphere.ts`, `quality.ts` | Water and atmosphere (M1-09, `src/render/atmosphere.ts`, `water.ts`, `planetMaterials.ts`); Light effects and the quality setting (M3-31, `src/render/quality.ts`, `ripples.ts`, `cloudField.ts`, `shine.ts`, `src/ui/quality*.ts`) |
| [rivers-and-lakes](systems/rivers-and-lakes.md) | drawn rivers, lakes, shore, snow and ice | `src/world/riverNetwork.ts`, `src/render/planetMaterials.ts` | Rivers and lakes rendering (M2-09, `src/world/planetTerrain.ts`, `riverNetwork.ts`, `faceMesh.ts`, `src/render/planetMaterials.ts`, `seasons.ts`) |
| [weather](systems/weather.md) | weather model, worker, events, clouds, rain and snow | `src/sim/weather/`, `src/render/clouds.ts`, `precipitation.ts` | Weather (M2-10, `src/sim/weather/`, `src/workers/weather*.ts`, `src/render/clouds.ts`, `src/render/precipitation.ts`) / within: Opening sky |
| [world-queries](systems/world-queries.md) | what gameplay may ask of the planet; inspector, place card, overlays | `src/world/worldQuery.ts`, `inspect.ts`, `overlay.ts`, `src/ui/` | World queries (M2-11, `src/world/worldQuery.ts`); World inspector and overlays (M2-04) |
| [vegetation](systems/vegetation.md) | cover, plants per chunk, instanced drawing, canopy | `src/world/vegetation/`, `src/render/vegetation.ts` | Vegetation (M3-04, `src/world/vegetation/`); Vegetation rendering (M3-05, `src/render/instancing.ts`, `vegetation.ts`, `canopy.ts`, `src/world/vegetation/snap.ts`) |
| [wildlife](systems/wildlife.md) | animal populations, herds, their drawing; insects, birds, leaves | `src/sim/wildlife/`, `src/render/{wildlife,ambient}/` | Wildlife (M3-07, `src/sim/wildlife/`, `src/workers/wildlife*.ts`); Wildlife rendering (M3-08, `src/render/wildlife/`, `src/world/chunkSurface.ts`); Ambient life (M3-16, `src/render/ambient/`) |
| [people](systems/people.md) | person records, generator, first settlement, stocks | `src/sim/people/`, `src/sim/settlements/` | People (M5-02, `src/sim/people/`); Settlements (M5-03, `src/sim/settlements/`) |
| [chronicle](systems/chronicle.md) (designed, not built) | events, witnesses, beliefs, rumour, legends, prayers, forgetting | `src/sim/chronicle/` | The event record; Beliefs; Memories, inner life and dreams; Legends, prayers and notices; Forgetting; Size and cost; Left out on purpose |
| [save](systems/save.md) | save format, migrations, slot, IndexedDB, resuming | `src/sim/save/`, `src/storage/` | Save system |
| [performance](systems/performance.md) | CI limits, triangle shares, latest measurements, perf HUD, M4 costs | `src/ui/perfStats.ts`, `perfHud.ts` | Performance budgets: limits in CI, shares, measurements; Perf HUD (M1-08, `src/ui/perfStats.ts`, `src/ui/perfHud.ts`); Milestone 4 review (M4-06, 2026-12-23) / within: Triangle budget split; Latest measurements; Initial load |
| [testing](systems/testing.md) | budget, water and seam test helpers in detail | `tests/` | Testing strategy: details / within: Cube-face seam scan |

## Decisions log
The log is [archive/decisions.md](archive/decisions.md): search it, do not read it through. A new decision goes on the page of the system it concerns, stating the rule as it is now, and as one line at the end of the log (`YYYY-MM-DD - decision - reason`). Direction and scope decisions go to DESIGN.md.
