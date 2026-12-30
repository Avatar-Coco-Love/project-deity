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
- Fixed timestep of 10 ticks per second, decoupled from the frame rate; render interpolates between ticks. The time speed multiplies the ticks: 0, 1, 2 and 4 for players, 10 and 100 as development tools (M5-48). Results must be the same at every speed; frame budgets count at the player speeds.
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
Modules talk only through the interfaces at the top of their system page ("**Interfaces**"): [simulation](systems/simulation.md) (`Sim`, its driver), [rendering](systems/rendering.md) (`PlanetScene`, `Input`, LOD), [world-queries](systems/world-queries.md) (`World`), [planet-generation](systems/planet-generation.md), [chunks](systems/chunks.md), [god-powers](systems/god-powers.md) (fog, faith, edits), [people](systems/people.md), [chronicle](systems/chronicle.md) (what happened, ids), [daily](systems/daily.md) (needs, hours, what people do), [movement](systems/movement.md) (walks, thinking, drawn people), [save](systems/save.md), [weather](systems/weather.md), [wildlife](systems/wildlife.md), [models](systems/models.md) (settlement models and their parts). Keep them stable; change or add one only with an update of that list in the same PR.

## Planned systems (not yet built)
The life of followers (M5; their records, their settlement, their walks and their day exist, see "People", "Settlements", "Movement" and "Needs and the day"), **legends and notices** (designed: readers of the chronicle; the record, witnesses, beliefs, feelings, rumour and prayers exist, see "Beliefs"), **buildings** made of pieces that break, are salvaged and repaired (M5-07, M5-49 to M5-52; "A grounded world" in DESIGN.md), healing, rain and the other god powers (M5-17, M5-18), volcanoes and disasters, hostile AI (M6). Each will be a module under `src/sim/<system>/` with its own section on a page in `docs/systems/`, listed in the index below, before implementation, stepped from `Sim.tick()`; heavy ones run in a worker like the weather and the wildlife. Built powers: placing effigies ("Effigies") and shaping the land ("Terrain edits").

## Performance budgets (mid-range phone, as a starting point; adjust with measurements)
- 30 FPS minimum, 60 FPS target during rotation/zoom
- Visible triangles: <= 150k
- Draw calls: <= 150
- Triangles per settlement model: person 180, far version 48, building 320 (full table on the performance page)
- Main-thread frame work: <= 10 ms
- People, of that: 0.1 ms per frame at 1x on the VM; 1 ms at 100x is a guide for the development tool, not a limit (per tier in "Where people think")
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
| [simulation](systems/simulation.md) | fixed timestep, driver, day and year length, time speeds, sun and seasons, where people think, how a new world begins | `src/sim/sim.ts`, `loop.ts`, `clock/`, `opening/`, `src/shared/scale.ts` | Simulation loop; Scale and world clock (`src/shared/scale.ts`, `src/sim/clock/`); Day/night and seasons (M2-08, `src/sim/`, `src/render/seasons.ts`, `src/world/seasonalTemperature.ts`, `src/ui/time*.ts`); The opening (M5-40, `src/sim/opening/`); Where people think |
| [shared](systems/shared.md) | RNG, math, cube-sphere, coordinates, ids, commands and events | `src/shared` | Shared module (`src/shared`) / within: Coordinate conventions; RNG rules; Commands and events |
| [planet-generation](systems/planet-generation.md) | stage pipeline, planet worker, planet cache, timings | `src/world/planet/`, `src/workers/planet*.ts` | Living planet (overview); Planet generation (`src/world/planet/`, `src/workers/planet*.ts`) / within: Planet cache (M2-13) |
| [planet-grid](systems/planet-grid.md) | the coarse grid: cells, neighbours, sampling | `src/world/planetGrid.ts` | Planet grid (`src/world/planetGrid.ts`) |
| [geology](systems/geology.md) | plates, landforms, drainage, coast types, ores, fish stocks | `src/world/planet/{tectonics,hydrology,coasts,deposits}/` | Tectonics (M3-01, `src/world/planet/tectonics/`); Hydrology (`src/world/planet/hydrology/`); Coasts (M3-02, `src/world/planet/coasts/`, `src/world/coastDetail.ts`, `src/render/shore.ts`); Deposits and fish (M5-01, `src/world/planet/deposits/`, `src/world/fish.ts`) |
| [climate](systems/climate.md) | temperature, rain, biomes, winds, ocean currents | `src/world/planet/{climate,winds,currents}/` | Winds (M3-15, `src/world/planet/winds/`, `src/world/planet/latLonGrid.ts`); Climate (`src/world/planet/climate/`); Ocean currents (M3-03, `src/world/planet/currents/`, `src/render/currentArrows.ts`) |
| [terrain](systems/terrain.md) | heights and colours from planet data, river network, fine detail | `src/world/terrain.ts`, `planetTerrain.ts`, `riverNetwork.ts` | Terrain and biomes (`src/world`); Terrain from planet data (M2-07, `src/world/planetTerrain.ts`, `src/world/riverNetwork.ts`) |
| [chunks](systems/chunks.md) | chunk workers, builder, mesh data, skirts, normals | `src/world/faceMesh.ts`, `chunkBuilder.ts`, `src/workers/chunk*.ts` | Chunk generation pipeline; Chunk mesh data (`src/world/faceMesh.ts`) |
| [god-powers](systems/god-powers.md) | reach, faith and worship, power and rank, costs, placing rules, land edits | `src/sim/{fog,effigies,faith,worship,rank,miracles,hand,trees}/`, `src/world/terrainEdits.ts` | Fog of war; Effigies; Faith; Power and rank; Terrain edits; Rain and lightning; The hand |
| [rendering](systems/rendering.md) | scene, LOD, camera, gestures, input, the controls on the screen (HUD), the hints of the first minutes | `src/render`, `src/world/quadtree.ts`, `src/ui` | Rendering and camera (`src/render`); The first minutes (M5-45, `src/ui`) / within: Quadtree LOD |
| [water-and-light](systems/water-and-light.md) | sea surface, sky, night, light effects, shadows, occlusion, quality low/high | `src/render/water.ts`, `atmosphere.ts`, `quality.ts`, `shadows.ts` | Water and atmosphere (M1-09, `src/render/atmosphere.ts`, `water.ts`, `planetMaterials.ts`); Light effects and the quality setting (M3-31, `src/render/quality.ts`, `ripples.ts`, `cloudField.ts`, `shine.ts`, `src/ui/quality*.ts`); Close-up shadows and ambient occlusion (M3-32, `src/render/shadowFormulas.ts`, `shadows.ts`, `groundOcclusion.ts`, `src/world/occlusion.ts`) |
| [rivers-and-lakes](systems/rivers-and-lakes.md) | drawn rivers, lakes, shore, snow and ice | `src/world/riverNetwork.ts`, `src/render/planetMaterials.ts` | Rivers and lakes rendering (M2-09, `src/world/planetTerrain.ts`, `riverNetwork.ts`, `faceMesh.ts`, `src/render/planetMaterials.ts`, `seasons.ts`) |
| [weather](systems/weather.md) | weather model, worker, events, reports for settlements, clouds, rain and snow | `src/sim/weather/`, `src/render/clouds.ts`, `precipitation.ts` | Weather (M2-10, `src/sim/weather/`, `src/workers/weather*.ts`, `src/render/clouds.ts`, `src/render/precipitation.ts`) / within: Opening sky; The settlements' sky |
| [world-queries](systems/world-queries.md) | what gameplay may ask of the planet; inspector, place card, overlays, developer mode | `src/world/worldQuery.ts`, `inspect.ts`, `overlay.ts`, `src/ui/` | World queries (M2-11, `src/world/worldQuery.ts`); World inspector and overlays (M2-04); Developer mode (M5-56) |
| [vegetation](systems/vegetation.md) | cover, plants per chunk, instanced drawing, canopy, clearings, trees off their place | `src/world/vegetation/`, `src/render/{vegetation,looseTrees,treePick}.ts` | Vegetation (M3-04, `src/world/vegetation/`); Vegetation rendering (M3-05, `src/render/instancing.ts`, `vegetation.ts`, `canopy.ts`, `src/world/vegetation/snap.ts`) |
| [wildlife](systems/wildlife.md) | animal populations, herds, their drawing; insects, birds, leaves | `src/sim/wildlife/`, `src/render/{wildlife,ambient}/` | Wildlife (M3-07, `src/sim/wildlife/`, `src/workers/wildlife*.ts`); Wildlife rendering (M3-08, `src/render/wildlife/`, `src/world/chunkSurface.ts`); Ambient life (M3-16, `src/render/ambient/`) |
| [people](systems/people.md) | person records, generator, first settlement, stocks, the sky over it, where the huts stand and how they are drawn | `src/sim/people/`, `src/sim/settlements/`, `src/render/buildings.ts` | People (M5-02, `src/sim/people/`); Settlements (M5-03, layout M5-05, `src/sim/settlements/`); Buildings (M5-05, `src/render/buildings.ts`) |
| [daily](systems/daily.md) | needs, the hours of a day, rain and storm, what people do and why | `src/sim/daily/` | Needs and the day (M5-05, `src/sim/daily/`) |
| [movement](systems/movement.md) | where people are and go, paths, `Thinker`; how they are drawn, signs of talk | `src/sim/movement/`, `src/render/people/` | Movement (M5-04, `src/sim/movement/`); People rendering (M5-04, `src/render/people/`); Signs of talk (M5-47, `src/render/people/signs.ts`) |
| [models](systems/models.md) | buildings, people and first effigy as data: parts, pivots, supports; Sculta scripts, build, preview | `src/shared/models/`, `src/render/models.ts`, `tools/models/` | Settlement models (M5-31, `src/shared/models/`, `src/render/models.ts`, `tools/models/`) |
| [chronicle](systems/chronicle.md) | the record of events, ids, forgetting, witnesses, beliefs, feelings, rumour, the card of a person and its sentences, prayers; designed only: legends | `src/sim/worship/`, `src/sim/chronicle/`, `src/sim/beliefs/`, `src/sim/people/beliefs.ts`, `src/sim/ids.ts`, `src/shared/{chronicle,readingMarks}.ts`, `src/ui/{storyText,person*}.ts` | The event record; Beliefs; Memories, inner life and dreams; Legends, prayers and notices; Forgetting; Size and cost; Left out on purpose |
| [save](systems/save.md) | save format, migrations, slot, IndexedDB, resuming | `src/sim/save/`, `src/storage/` | Save system |
| [performance](systems/performance.md) | CI limits, triangle shares, latest measurements, perf HUD, M4 costs | `src/ui/perfStats.ts`, `perfHud.ts` | Performance budgets: limits in CI, shares, measurements; Perf HUD (M1-08, `src/ui/perfStats.ts`, `src/ui/perfHud.ts`); The hand (M5-58, 2026-12-29); Milestone 4 review (M4-06, 2026-12-23) / within: Triangle budget split; Latest measurements; Initial load |
| [testing](systems/testing.md) | budget, water and seam test helpers in detail | `tests/` | Testing strategy: details / within: Cube-face seam scan |

## Decisions log
The log is [archive/decisions.md](archive/decisions.md): search it, do not read it through. A new decision goes on the page of the system it concerns, stating the rule as it is now, and as one line at the end of the log (`YYYY-MM-DD - decision - reason`). Direction and scope decisions go to DESIGN.md.
