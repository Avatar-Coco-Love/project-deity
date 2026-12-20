# Roadmap

Rules: one task = one branch = one PR. Tick the box in the same PR. Keep tasks small. If a task grows, split it and add the new tasks here.

Task format: `ID - Title` / Goal / Acceptance criteria / Notes.

---

## Milestone 1: Rotatable procedural planet
Goal: prove a procedurally generated planet can be rotated and zoomed smoothly on a mid-range phone, deployed publicly via GitHub Pages.

- [x] **M1-01 - Repo scaffold, CI, Pages deploy**
  Goal: working toolchain and automatic deployment.
  Acceptance: Vite + TS strict + Three.js + Vitest + ESLint/Prettier configured; GitHub Actions runs lint, typecheck, test, build on PRs; merge to `main` deploys to GitHub Pages; a page shows a spinning cube; README explains commands.

- [x] **M1-02 - Shared foundations**
  Goal: seeded RNG, math helpers, shared types.
  Acceptance: deterministic seeded RNG with tests; cube-to-sphere mapping utilities with tests; command/event type skeletons in `shared/`.

- [x] **M1-03 - Cube-sphere mesh and camera**
  Goal: render a smooth sphere made of 6 face grids with an orbit camera.
  Acceptance: sphere renders without visible seams at one fixed LOD; orbit camera with distance limits; runs at target FPS on desktop.

- [x] **M1-04 - Terrain heights and biomes**
  Goal: noise-based terrain on the sphere.
  Acceptance: height function from seeded fractal noise (continents, mountains); sea level; basic biome coloring by height/latitude/moisture; same seed gives identical heights (test).

- [x] **M1-05 - Touch controls**
  Goal: phone-quality rotation and zoom.
  Acceptance: one-finger drag rotates with inertia; pinch zooms; double-tap recenters; works with mouse as secondary; no page scroll or browser zoom interference.

- [x] **M1-06 - Chunked quadtree LOD**
  Goal: detail where the camera is close, cheap elsewhere.
  Acceptance: per-face quadtree with distance-based splitting; no cracks between LOD levels (skirts acceptable); chunk cache with LRU disposal and no memory growth over a long camera session.

- [x] **M1-07 - Worker-based chunk generation**
  Goal: no main-thread stalls.
  Acceptance: chunk heights/vertices generated in workers and transferred as typed arrays; main-thread frame time stays within budget while moving the camera quickly; generation queue prioritizes visible chunks.

- [ ] **M1-08 - Perf HUD and budget checks**
  Goal: make performance visible and enforced.
  Acceptance: toggleable HUD with FPS, triangles, draw calls, chunk counts, heap estimate; a CI smoke test for generation time; budgets documented with measured numbers.

- [ ] **M1-09 - Atmosphere and water (visual pass)**
  Goal: make the planet read as a world.
  Acceptance: water surface at sea level, simple atmosphere/horizon glow, lighting with a day/night direction (visual only); budgets still met.

- [ ] **M1-10 - Milestone review**
  Goal: measure and decide.
  Acceptance: real-device performance notes added to ARCHITECTURE.md; budgets adjusted with evidence; M2 tasks refined based on findings.

---

## Milestone 2: Living planet (world before people)
Goal: a complete, physically plausible planet exists before any follower does: real drainage (lakes, rivers, canyons), climate from sunlight, wind and moisture, biomes that follow from climate, day/night, seasons and dynamic weather. Followers (M4) read the world through stable queries, so the world can keep deepening later without breaking them.
Design: "Living planet" in ARCHITECTURE.md (two scales: a coarse planet grid built once per seed, plus on-demand chunk detail sampled from it). Scale and time defaults are in the decisions log (2026-12-19).
Depends on M1-06/M1-07 for M2-07 onward; M2-01 to M2-03 are pure modules and may start earlier.

- [x] **M2-01 - Planet scale and world clock**
  Goal: one source of truth for physical scale and time.
  Acceptance: `shared/scale.ts` exports `PLANET_RADIUS_M` (6371) and helpers converting normalized elevation and render units to metres; `sim/clock/` exports a pure `WorldClock` view derived from the tick: time of day, day of year, year, season, and `sunDirection(tick)` (planet fixed in world space, sun orbits; axial tilt 23.44 degrees; northern summer solstice at day-of-year fraction 0.25 of `YEAR_LENGTH_DAYS`); constants `DAY_LENGTH_S` (960 s at 1x), `YEAR_LENGTH_DAYS` (8); tests: noon sun is overhead at the subsolar latitude, solstice subsolar latitude = +-tilt, equinox = 0, day length exact, values are pure functions of the tick.
  Notes: no rendering in this task. Time-speed control (pause/1x/fast) is a later sim command.

- [x] **M2-02 - Planet grid**
  Goal: a coarse, seam-free cell grid over the sphere for planet-scale data (elevation, water, climate, weather).
  Acceptance: `world/planetGrid.ts`: `createPlanetGrid(n)` over the cube-sphere (6 * n * n cells, default n = 128 = 98,304 cells), cell centers as unit directions, cell areas (solid angle), neighbour table (8-neighbour, correct across all 12 face edges and 8 corners, corner cells have 7), `cellOf(x, y, z)`, and `sampleField(field: Float32Array, x, y, z)` with bilinear interpolation that is continuous across face edges; tests: every neighbour relation is symmetric, areas sum to 4*pi, `cellOf(center(i)) === i`, sampling is continuous across every face edge (difference -> 0 as points converge), sampling a constant field returns the constant.
  Notes: pure TypeScript with typed arrays; must run in a worker.

- [x] **M2-03 - Planet generation pipeline**
  Goal: build the planet's coarse data once per seed, off the main thread.
  Acceptance: `world/planet/generatePlanet(seed, { onProgress }) -> PlanetData` (typed-array fields on the M2-02 grid, starting with elevation sampled from the M1-04 terrain); runs in a worker (`workers/planetWorker.ts`) with progress reporting and a simple "Creating world..." overlay; deterministic (snapshot hash test); measured generation time recorded in ARCHITECTURE.md (target < 3 s on a mid-range phone, CI smoke test with a generous limit); `PlanetData` is versioned (`PLANET_GEN_VERSION`) so caches and saves can detect changes.
  Notes: caching to IndexedDB is optional here; regeneration from the seed must always be possible.

- [x] **M2-04 - World inspector and map overlays**
  Goal: see the planet data (debug tool now, god-view information later).
  Acceptance: tapping the planet raycasts to a surface point and shows a small panel: lat/lon, elevation (m), biome, and any PlanetData fields present; overlay toggle recolors the terrain by a chosen field (elevation, temperature, precipitation, discharge) with a legend; works on touch; no frame budget regression.

- [x] **M2-05 - Hydrology: lakes, rivers, erosion**
  Goal: water that flows downhill and shapes the land.
  Acceptance: on PlanetData: depression filling (priority-flood) giving lakes with a flat water level and an outlet; flow direction and flow accumulation weighted by (initially uniform) precipitation; rivers where discharge exceeds a threshold; a few passes of stream-power erosion and deposition so valleys and canyons form along rivers; tests on synthetic grids: a bowl becomes a lake that spills at its lowest rim, every land cell drains to the ocean or a lake (no cycles), discharge is monotonic downstream, erosion conserves or reduces total elevation; generation time stays within the M2-03 budget.
  Notes: re-run flow accumulation with real precipitation once M2-06 lands (same PR as M2-06 or a follow-up).

- [x] **M2-06 - Climate and biomes**
  Goal: temperature and rainfall from physics, biomes from climate.
  Acceptance: per-season (4) temperature from insolation (latitude, tilt, season), altitude lapse rate and ocean moderation; prevailing wind bands (trade winds, westerlies, polar easterlies); moisture carried from oceans along the wind, rained out by uplift over mountains (rain shadows) and by distance inland; annual and seasonal precipitation fields; biomes classified from annual temperature and precipitation (replacing noise moisture); tests: equator warmer than poles in the annual mean, summer hemisphere warmer than winter, the lee side of a synthetic mountain range is drier than the windward side, deserts appear in the subtropical high band and continental interiors across test seeds.

- [ ] **M2-07 - Terrain detail from planet data**
  Goal: zoomed-in chunks agree with the planet: rivers, lakes, canyons and climate biomes visible up close.
  Acceptance: `elevationAt` = M1-04 noise + interpolated planet correction (eroded minus original at cell centers), so fine noise detail is kept and macro changes appear; river channels carved into chunk heights with width/depth from discharge; lake beds below their water level; biome and colors from M2-06 climate; all seam tests still pass; chunk generation time within budget; still a pure function of direction + PlanetData (worker-safe).
  Depends on: M1-06, M1-07, M2-05, M2-06.

- [ ] **M2-08 - Day/night and seasons**
  Goal: the planet visibly turns through days and years.
  Acceptance: the sun light follows `sunDirection` from the clock; night side has dim moon/ambient light and a readable terminator; seasonal visuals: snow line and sea ice follow seasonal temperature, vegetation tint shifts with season; HUD shows time of day and season; time controls: pause, 1x, fast-forward (sim command); budgets met.

- [ ] **M2-09 - Rivers and lakes rendering**
  Goal: water you can read from orbit and admire up close.
  Acceptance: lake surfaces at their water level, river ribbons following the channels with width from discharge, both LOD-aware and seam-free; shares the water look with M1-09; budgets met.
  Depends on: M1-09, M2-07.

- [ ] **M2-10 - Dynamic weather**
  Goal: weather that moves, changes with the seasons and feeds the rivers.
  Acceptance: a coarse weather grid (default n = 32, 6,144 cells) advanced in a worker at ~1 Hz: temperature, humidity, wind, cloud, precipitation, driven by the M2-06 climate, season and time of day; deterministic from seed + tick; emits events (e.g. `StormStarted`, `SnowfallStarted`); recent rain raises river discharge (floods possible), drought lowers it; clouds and rain/snow rendered within budgets; tests for determinism and that seasonal averages track the climate fields.

- [ ] **M2-11 - Milestone review**
  Goal: measure and decide.
  Acceptance: real-device generation time and frame budget notes in ARCHITECTURE.md; world queries for followers documented (`World` interface: climate, water, fertility at a point); M3+ tasks refined.

---

## Milestone 3: Fog of war and effigies (outline; refine after M2)
- Fog grid and terrain shader lookup
- Effigy placement command and reveal radius
- Simple faith resource and HUD
- First god power (e.g. raise/lower land)
- Save/load (IndexedDB, versioned)

## Milestone 4: Followers and settlements (outline)
- Follower entities with needs and simple behavior, reading climate, water and fertility from the `World` queries
- Settlements that build effigies
- Faith generation and belief model
- Weather and seasons affect followers (crops, shelter, floods)

## Milestone 5: Threats and disasters (outline)
- Volcano and terrain-affecting disasters (ash cools climate locally, lava edits terrain and rivers)
- Hostile settlements
- Power gating by faith
- Optional offline simulation setting

## Later layers (designed for, not scheduled)
- Rival gods
- Technology, logistics, and automation
- Space: rockets, other planets, asteroid mining, colonies

---

## Task template
```
- [ ] **Mx-yy - Title**
  Goal:
  Acceptance:
  Notes / dependencies:
```
