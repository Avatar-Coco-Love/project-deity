# Roadmap

Rules: one task = one branch = one PR. Tick the box in the same PR. Keep tasks small. If a task grows, split it and add the new tasks here.

Task format: `ID - Title` / Goal / Acceptance criteria / Notes.

## Next up
The order for "Continue, go ahead with N PRs" (see CLAUDE.md). Remove a task here when it merges and keep at least six listed.
1. M5-31 - Settlement models from Sculta scripts
2. M5-04 - Follower movement and rendering
3. M3-32 - Close-up shadows and ambient occlusion
4. M3-33 - Mist and rim light
5. M5-05 - Needs and daily schedule
6. M5-06 - Activities, job choice and priorities
7. M5-07 - Building catalog, homes and construction

Needs the owner and a real phone, so it does not block the list: M1-10, M2-12, and the phone parts of M3-09 and M4-06 (list in "Milestone 4 review", ARCHITECTURE.md).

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

- [x] **M1-08 - Perf HUD and budget checks**
  Goal: make performance visible and enforced.
  Acceptance: toggleable HUD with FPS, triangles, draw calls, chunk counts, heap estimate; a CI smoke test for generation time; budgets documented with measured numbers.

- [x] **M1-09 - Atmosphere and water (visual pass)**
  Goal: make the planet read as a world.
  Acceptance: water surface at sea level, simple atmosphere/horizon glow, lighting with a day/night direction (visual only); budgets still met.

- [ ] **M1-10 - Milestone review**
  Goal: measure and decide.
  Acceptance: real-device performance notes added to ARCHITECTURE.md; budgets adjusted with evidence; M2 tasks refined based on findings.

---

## Milestone 2: Living planet (world before people)
Goal: a complete, physically plausible planet exists before any follower does: real drainage (lakes, rivers, canyons), climate from sunlight, wind and moisture, biomes that follow from climate, day/night, seasons and dynamic weather. Followers (M5) read the world through stable queries, so the world can keep deepening later without breaking them.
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

- [x] **M2-07 - Terrain detail from planet data**
  Goal: zoomed-in chunks agree with the planet: rivers, lakes, canyons and climate biomes visible up close.
  Acceptance: `elevationAt` = M1-04 noise + interpolated planet correction (eroded minus original at cell centers), so fine noise detail is kept and macro changes appear; river channels carved into chunk heights with width/depth from discharge; lake beds below their water level; biome and colors from M2-06 climate; all seam tests still pass; chunk generation time within budget; still a pure function of direction + PlanetData (worker-safe).
  Depends on: M1-06, M1-07, M2-05, M2-06.

- [x] **M2-08 - Day/night and seasons**
  Goal: the planet visibly turns through days and years.
  Acceptance: the sun light follows `sunDirection` from the clock; night side has dim moon/ambient light and a readable terminator; seasonal visuals: snow line and sea ice follow seasonal temperature, vegetation tint shifts with season; HUD shows time of day and season; time controls: pause, 1x, fast-forward (sim command); budgets met.

- [x] **M2-09 - Rivers and lakes rendering**
  Goal: water you can read from orbit and admire up close.
  Acceptance: lake surfaces at their water level, river ribbons following the channels with width from discharge, both LOD-aware and seam-free; shares the water look with M1-09; budgets met.
  Depends on: M1-09, M2-07.

- [x] **M2-10 - Dynamic weather**
  Goal: weather that moves, changes with the seasons and feeds the rivers.
  Acceptance: a coarse weather grid (default n = 32, 6,144 cells) advanced in a worker at ~1 Hz: temperature, humidity, wind, cloud, precipitation, driven by the M2-06 climate, season and time of day; deterministic from seed + tick; emits events (e.g. `StormStarted`, `SnowfallStarted`); recent rain raises river discharge (floods possible), drought lowers it; clouds and rain/snow rendered within budgets; tests for determinism and that seasonal averages track the climate fields.

- [x] **M2-11 - World queries and M4 refinement**
  Goal: give followers and later systems a stable way to read the world, and plan M4 concretely.
  Acceptance: `World` query interface for followers implemented and documented (climate, water, fertility at a point; `world/worldQuery.ts`, "World queries" in ARCHITECTURE.md); M4 outline refined into concrete tasks.
  Notes: split from the original "Milestone review"; the real-device part moved to M2-12.

- [ ] **M2-12 - Real-device measurements**
  Goal: check the M2 budgets on real hardware.
  Acceptance: real-device planet generation time and frame budget notes in ARCHITECTURE.md (worker and total generation time, main-thread frame work and FPS while rotating, at the surface, with weather on); budgets or generation stages adjusted with evidence.
  Notes: needs a physical mid-range phone; can be done together with M1-10. Once M3-31 is in, compare quality low and high and decide what phones start on. The IndexedDB cache exists since M2-13: measure both a cold start (`?cache=0`) and a return visit (cache hit), (the 3 s target is no longer a hard limit since 2026-12-21: generation runs behind the loading overlay; record the times and check the overlay's progress feels right). Also measure (from M3-23 and earlier reviews): edge-morph uploads while rotating (bytes and buffer calls per frame), height samples per drag event (~380 for 100 px), wind and current arrow builds while zooming, the sun disc on a 16-bit mediump GPU, and the lighting of plants close up there (their facet normal is highp since M3-23).

- [x] **M2-13 - Planet cache (IndexedDB)**
  Goal: returning to a seed loads the planet in well under its generation time; generation stays the source of truth.
  Acceptance: `PlanetData` cached in IndexedDB inside the planet worker, keyed by `PLANET_GEN_VERSION` + grid n + seed; records validated (version, seed, n, field names, types, lengths, checksum), mismatched or corrupt ones discarded and regenerated; at most 3 planets (LRU), stale versions cleaned up; unavailable or failing storage (node, private mode, quota, blocked open) falls back to generation silently; writes after the result is posted; `?cache=0` disables it; "Loading world..." on a hit and "(cached)" in the perf HUD; tests through a store interface with an in-memory fake (hit/miss, version, corruption, eviction, failures, bit-identical round trip, handler hit skips generation); cold vs cached times measured in the app.
  Notes: done 2026-12-20; see ARCHITECTURE.md "Planet generation", "Planet cache (M2-13)". Hit ~250-300 ms vs ~0.9-1.1 s generated (headless Chromium). The terrain detail is recomputed on a hit (~2/3 of it); caching it needs a key over the `planetTerrain` code, a possible follow-up.

---

## Milestone 3: Breathtaking world
Goal: a believable planet people want to explore before any follower exists: geography shaped by plate tectonics, varied coasts, oceans that steer the climate, forests and grasslands you can see up close, and wildlife that moves with the seasons. Every new layer is also exposed through the `World` queries (landform, coast, vegetation, wildlife), so the gameplay milestones (fog and effigies M4, followers M5) build on it without rework.
Design: decisions log entry 2026-12-20 ("Breathtaking world milestone"). Each task keeps the M1/M2 rules: pure world/sim data from the seed, generation in workers, budgets met, seam-free across cube faces.

- [x] **M3-01 - Tectonic plates and landforms**
  Goal: continents, mountain ranges, rifts and island arcs that come from plate motion instead of pure noise.
  Acceptance: `world/planet/tectonics/`: a seeded plate partition of the planet grid (documented count, e.g. 10-16 plates, mix of continental and oceanic) with a motion per plate (rotation pole + rate); boundary classification per cell (convergent / divergent / transform, with the relative speed); base elevation from crust type plus boundary features: fold mountains at continent-continent collisions, coastal ranges and trenches at ocean-continent subduction, island arcs at ocean-ocean subduction, mid-ocean ridges and rift valleys at divergent boundaries, smoothed with distance from the boundary; the M1-04 noise stays as detail on top; the result feeds the existing hydrology, erosion and climate stages unchanged; `PlanetData` gains `plateId` and `boundary` fields (shown in the inspector and as an overlay); `PLANET_GEN_VERSION` bumped; tests: every cell belongs to exactly one plate, plates are contiguous, boundaries are symmetric, collision zones are higher than plate interiors on average, ocean/land fraction within a documented range across test seeds, determinism; generation time stays within the M2-03 budget (CI smoke test).

- [x] **M3-01a - Tectonics follow-up**
  Goal: fix the weaknesses M3-01 left: generation time, polygonal plate outlines, blocky categorical overlays, the planet changing shape when its data loads, and mountains that are hard to see from orbit.
  Acceptance: tectonics stage substantially cheaper with before/after measurements in ARCHITECTURE.md (target: about half; determinism kept, `PLANET_GEN_VERSION` and snapshot hashes bumped together); plate outlines read as irregular curves (metric test: little boundary length in straight grid-aligned runs), plates stay contiguous with every cell in one plate; categorical overlays (plateId, crust, boundary, landform) have smooth, antialiased, seam-free edges and show each cell's own category at cell centres; no continent appears and then changes while "Creating world..." is up (ocean globe until the planet-aware chunks are ready, then a fade); mountain belts readable from the home/orbit view without breaking picking, the inspector or seams; before/after screenshots.
  Notes: done 2026-12-20. Measured: tectonics stage ~-25% (median warm 364 -> 279 ms in node), in-app planet worker ~-25% (chunk workers idle during generation); halving was not reached, the M1-04 noise at cell centres (~90 ms) is the floor (see "Planet generation", measured after M3-01a). Overlay edges at orbit are still limited by the coarse chunks' vertex spacing.

- [x] **M3-10 - Close-up terrain quality**
  Goal: close-up terrain looks crisp, not blurry.
  Acceptance: close-up terrain is sharp: no smeared or blurry colour from interpolating the coarse planet-grid colour fields across many vertices; per-vertex or shader detail colour variation by biome and slope (e.g. noise-modulated tints, rock/scree on steep ground, grass/soil variation) so a zoomed-in view shows texture-like detail at every LOD; thin rivers are continuous ribbons at every LOD (no dashed segments where a channel is narrower than the vertex spacing: e.g. a minimum drawn width per LOD or a shader-side line from the river network); no streaky vertical/directional shading artefacts (normals computed consistently across chunks, LOD levels and skirts, and filtered to the chunk's vertex spacing so coarse LODs do not alias the full-detail height); lake shores and coasts without cell-sized stair steps; measured chunk build time in workers within budget (numbers in ARCHITECTURE.md, CI chunk-time test still passing); before/after screenshots at three zoom levels for two seeds.
  Notes: these issues predate M3-01 (M2-07/M2-09 follow-ups); the M3-01a relief accent (tilted lighting normal from orbit) makes aliased normals more visible, so the normal filtering belongs here. Numbered after M3-09 to avoid renumbering; schedule it right after M3-01a.
  Done (2026-12-20): grid normals, band-limited colour detail + curvature shading, river ribbons, near-surface facets and grain, skirt shading, narrower lake fade. Left over: shallow lake shelves still follow the bilinear lake-core push (soft cell-shaped shallows seen through the water) and drawn-water shorelines are triangle-serrated at mid zoom (M3-02 coasts and shores); ridged-noise creases narrower than a lod-6 vertex spacing show as zigzags up close (needs a band-limited ridge function in the noise detail, which changes heights: PLANET_GEN_VERSION).

- [x] **M3-11 - Lake and river shorelines**
  Goal: lake and river edges look as clean as the sea coasts from M3-02.
  Acceptance: shallow lake shelves follow the actual lake shoreline, not the cell-shaped bilinear lake-core push (no soft cell-shaped shallows seen through the water); drawn lake and river water edges are smooth curves at mid zoom, not triangle-serrated (e.g. a shader-side shoreline from a signed distance to the water edge instead of per-vertex water masks); lake shores get the M3-02 shallow tint and a calm foam band where it fits (no surf on small lakes); river ribbons meet lakes, coasts and cliffs without dashed ends; skirts under lake or river water are shaded as water, not dry land; continuous across chunk, LOD and cube-face borders; chunk build time in workers within budget (numbers in ARCHITECTURE.md); tests for the shoreline distance/shelf profile on synthetic lakes; before/after screenshots at mid and close zoom for two seeds.
  Notes: leftovers from M3-10 and M3-02 (see their "Left over" notes; the dashed river ends at cliffs are listed as pre-existing in the M3-02 PR, #27). Numbered after M3-10 to avoid renumbering; schedule after M3-04, or earlier if the shoreline artefacts get in the way of screenshots.
  Depends on: M3-02.
  Done (2026-12-21): per-cell signed shore distance `lakeShoreDist` (vector distance transform of the smoothed lake indicator, derived with the detail in the worker, +~4 ms; detail cache format 3), C1-sampled per vertex plus 8 m shore noise; the ground follows an exact 0.12 beach ramp within 8 m of the shoreline, a shelf profile (0 -> 5 m over ~83 m) in the lake and a bank >= min(0.12 d, 1 m) above the level, so the shallows follow the shoreline (no cell-shaped push). Drawn water depth within max(8 m, 1.5 spacings) of a lake or river edge is 0.12 x the smooth distance (river: chord distance to the channel edge), so the interpolated waterline is a smooth curve at every lod. Still lake water gets the shallow tint and a calm swash foam line (no surf). The skirt attribute is now the Float32 drop below the edge vertex, so skirts under lake / river water are drawn as water. Gated by the M3-14 support-mask pattern (bit-identical test green); M3-12 seam scan and M3-20 dry-triangle test green. Chunk builds within noise of the base (lake-shore lod 3-6 best 4.4-4.8 ms), triangles and draw calls unchanged; 748 tests in 22-25 s. Tests: synthetic round lakes (shore distance within a cell, signed, 1-Lipschitz, also across a face edge and near a corner), shore / shelf / shaped-depth profiles, skirt water mirror on real chunks, smooth waterline on lod-6 lake-shore chunks, lake tint / foam mirrors. No `PLANET_GEN_VERSION` change (planet data untouched). Left over: where a river channel cuts a lake bank the lake foam line stair-steps for a few vertices and crosses the inlet mouth (lake and river edges are shaped separately; seen at deity 10.1S 51.3W); two lakes at different levels joined by a strait meet in a straight foam seam (deity 3.7N 64.1W); `lakeWeight` / `lakeSurface` stay bilinear (only the level and the region gate, no visible edge found); dashed river ends at cliffs were not reproduced at the checked mouths (deity 27.9S 55.2W), so not specifically changed.

- [x] **M3-12 - Cube-face seam audit**
  Goal: no visible trace of the cube-sphere's face edges anywhere: geography, colour or shading (the M1/M2/M3 seam-free rule).
  Acceptance: find and fix the two known face-edge artefacts (from the M3-02 PR, #27): a straight coastline along a cube-face line (near 9.9N 89.7E on the M3-02 screenshot seed) and a faint vertical seam line in the terrain; trace each to its stage (planet-grid fields, tectonics/hydrology/climate/coast neighbour lookups, chunk detail sampling or shader) and fix the cause, not the symptom; an automated check that scans every face edge (all 12) for discontinuities in elevation, every categorical/continuous planet field and chunk vertex colour/normal, run on several seeds; before/after screenshots of both spots; `PLANET_GEN_VERSION` and snapshot hashes bumped together if planet data changes; budgets met.
  Notes: seams are a hard requirement, so schedule this next after M3-04 (before M3-11 if both are waiting). M3-04 found a third candidate: on seed deity `precipitationAnnual` climbs from ~75 to ~170 mm/yr over the last ~3 cells before the PY / PX edge near 45 N 100 E, which draws a straight desert/grassland (and vegetation) boundary along the edge.
  Depends on: M3-02.
  Done (2026-12-20): automated seam scan (all 12 cube edges vs 36 in-face control lines, every registry field, seeds deity / atlas / 7 at n = 64, ~2 s; plus a 45-degree longitude-shift equivariance test for climate and a lod-4 face-border chunk attribute test); climate transport rewritten as a semi-Lagrangian two-neighbour stencil (the PY / PX precipitation ramp came from one-pointer upwind lanes along face grid lines; also fixed a sign error in its north basis that zeroed the wind's north part at 45 degrees and reversed it poleward); plate-feature distances measured from the sub-cell plate boundary and a shelf coastline constraint (the 9.9N 89.7E straight coast: a plate boundary along a grid column, pinned to it by boundary-cell distances and by the constant 6 m first shelf ring); PLANET_GEN_VERSION 9; generation +~7% (climate +~40 ms). Left over: the "faint vertical seam line" is not a face seam but the bilinear crease along cell-centre lines of the terrain correction (every cell line, strongest next to steep coasts), now M3-17; the coast at 9.9N 89.7E is no longer grid-aligned but still nearly straight for ~500 km because the plate boundary there is (plate warp noise is interpolated on a 4-cell lattice, so boundaries are straight below ~4 cells); the coasts' `waveExposure` has the same north-basis sign error (M3-18); `discharge` is the field closest to the scan threshold (atlas PX / NY 0.91 of it; D8 routing on the face grids).

- [x] **M3-17 - C1 terrain interpolation**
  Goal: no lighting creases along planet cell-centre lines up close.
  Acceptance: the planet-aware terrain samples the M2-07 correction (and the fields that shape heights: uplift for the noise amplitude, coast cliff / lake shape weights where they move the surface) with a C1 interpolant (e.g. Catmull-Rom or a quadratic B-spline on the planet grid, with stencils that cross face edges through the neighbour table so face edges stay seam-free) instead of bilinear; cell-centre values (coast crossings, lake beds, river carving) unchanged or within a stated tolerance; before / after screenshots at `?view=9.86,89.68,1.07&speed=0` on deity (the vertical line ~130 px left of the coast) and one more spot; the M3-12 chunk seam tests still pass; chunk build time within budget (measured before / after).
  Notes: found in M3-12 (the M3-02 PR's "faint vertical seam line"); also listed as an M2-07 follow-up.
  Done (2026-12-21): `correction`, `uplift`, `lakeShape` and `coastCliff` are sampled with a partition of unity of per-cell limited linear models (`world/planetGridSmooth.ts`: harmonic-mean lattice slopes, smootherstep tensor weights on the same 2 x 2 stencil inside a face, smooth face weights over extended face charts with neighbour-table ghosts at face edges and a two-model mean at the missing cube-corner cell): exact at cell centres, C2 inside faces, C1 across all face edges and corners (tested on random data), second-order like bilinear; colours, `lakeWeight` and `lakeSurface` stay bilinear. Slope jump across cell-centre lines on deity land 2.5 / 10 / 33 m per cell (median / p90 / p99) -> 0.004 / 0.017 / 0.19; coast crossings move 0.08 cell median, 0.19 p95, 0.47 max; lake cell centres stay >= 1.5 m under water; M3-12 seam scan, face-border chunk tests and the M3-14 gating bit-identity test green. Slopes derived with the detail in the worker (`heightSlopes`, +3.0 MiB per thread, detail cache format 2); chunk builds +1 to +7% (0.04-0.24 ms), detail derivation +~20 ms cold, triangles and draw calls unchanged; no `PLANET_GEN_VERSION` change (planet data untouched; the detail cache is keyed by the worker bundle hash). Left over: a few faint straight lines remain in close-ups (e.g. the deity face-edge view at 39.5N 124.6E), likely the still-bilinear colour fields (not checked); the vertex-scale sawtooth of the sand / rock colour band along steep coasts (atlas 18.5N 64E) is mesh / shader, not the interpolant; the M3-12 shelf coastline constraint still reasons with bilinear crossings (now up to ~0.2 cell p95 off the drawn coast); the owner-reported glitches and surface flashing while rotating were not looked at here.

- [x] **M3-19 - LOD fallback flashes while rotating**
  Goal: rotating the planet never flashes coarse geometry in place of detailed chunks.
  Acceptance: when a selected leaf is not built yet, only that leaf's own region falls back (resolve each child of a split node separately: complete children stay drawn, the incomplete child falls back to its own nearest cached ancestor, a subtree with nothing cached draws nothing, the sky pass shows sea there), never a whole face root over 20-60 built chunks; chunks just outside the view are built ahead (e.g. a second selection with fov and horizon widened ~15-25%, built but not drawn, lower priority than visible leaves), and/or the parent of each missing leaf is queued; tests in `chunkLod` for per-child fallback and for no drawn-set collapse while rotating (scripted yaw at 1.5R, 1.08R and near a pole: drawn count never drops to a root); ARCHITECTURE.md "Quadtree LOD" updated (the "no holes once roots exist" invariant changes); budgets met (triangles, draw calls, build queue).
  Notes: owner report 2026-12-21 ("glitchy behaviour when rotating"). Diagnosed in headless Chromium: `src/world/chunkLod.ts:147-162` falls back to the nearest *cached* ancestor and hides all its descendants; only the 6 roots and selected leaves are ever built (`:120-127`), so intermediate ancestors are rarely cached. Example: missing leaf `4/5/9/31`, ancestors `4/4/4/15`, `4/3/2/7`, `4/2/1/3`, `4/1/0/1` uncached -> root `4/0/0/0` drawn. Measured: 4 events / 60 frames at 1.5R, 41 of 64 chunks swapped at 1.08R, near the pole (84 deg, 1.3R) the drawn count drops 57 -> 1. One frame headless, several on a phone. Schedule first (before M3-11).
  Done (2026-12-21): per-region fallback in `world/chunkLod.ts`: every built selected leaf is drawn whole; a missing leaf is drawn from last frame's descendants (zooming out), else from the matching **part** of its nearest cached ancestor up to 5 lods up (chunk cells are now in Morton order, so a descendant's region is one index range, drawn with a geometry group; `faceMesh.ts` `chunkPartIndexRange`), else a hole (sea); sibling parts merge, so zooming in still keeps the parent until the first child arrives. Never overlapping, never more pieces than the 64-leaf cap. The ancestor 5 lods up of a leaf that would be a hole is queued first; a build-ahead selection (culling x1.2, `LodView.cullScale`, 96 leaves) queues the chunks just outside the view after the visible ones. Headless rotation (1000 x 700, SwiftShader, 3 workers), drawn whole chunks min / median before -> after: 1.5R 3 / 24 -> 28-42 / 39-47, 1.08R 1 / 1 -> 18-25 / 28-30 (throughput-bound there; the rest drawn from coarser parts), pole 84 deg 1.3R 1 / 61 -> 59-60 / 63; root-drawn frames 56/57, 96/98, 21/52 -> 4-8, 2, 0 (a root now only over a face with nothing finer built). Chunk builds unchanged; `ChunkLod.update` +0.2-0.25 ms per frame in node (0.15 of it the build-ahead selection); triangles and draw calls within budget in every frame (tested). Tests: per-child fallback, no collapse while rotating at 1.5R / 1.08R / the pole, zoom-out keep, cover invariants, part ranges, three.js groups. `window.__deityDebug` (with `?perf`) scripts the camera for headless checks. Left over: at 1.08R headless the workers fall behind the view (half the selection drawn from coarser parts while rotating); on a phone check whether more workers or a larger upload cap are needed (M1-10); the coarse parts still show the M3-20 lake grid where they cover land.

- [x] **M3-20 - Dry land drawn as lake water on coarse chunks**
  Goal: no grid pattern on land at orbit distances.
  Acceptance: no dry-land fragment of a lod-0/1 chunk is shaded as lake water or ice (from ~3.3R to 6R on desktop the land shows a cell grid, with diamond "stars" on snow, toggling as chunks switch between lod 0 and 1); fix in the shader by interpolating a per-vertex signed water depth `(R + level) - |p|` as a varying and testing its sign (consistent with the flat triangle), or by scaling the dry margin with the chunk's sag; a test that no dry lod-0/1 triangle interior counts as under water; before/after screenshots at ~4R and 5R.
  Notes: owner report 2026-12-21 ("flashing pattern on the surface"; it also fills every M3-19 flash). Cause: dry land stores its lake level `DRY_WATER_MARGIN_M` = 1 m below ground (`src/world/planetTerrain.ts:642`, measured exactly ground - 1.000 m on root `2/0/0/0`), and `src/render/planetMaterials.ts:244-251` tests `length(vWorldPos) < R + vWaterLevel`, a sphere against a flat triangle that sags 2-4 m inside a lod-0 cell (~1 m at lod 1). A temporary 10 m margin removed the grid. Schedule before M3-11 (both touch the lake test in the water shader).
  Done (2026-12-21): the terrain vertex shader writes a signed water depth `vWaterDepth = R + level - |p|` and the fragment shader draws lake / river water where its interpolation is > 0 (level above the sea, not a dry-topped skirt); the water surface is that depth above the fragment (`oceanPath` radius `|p| + depth`), so lake colour, ice, the shore tint split and skirts all follow one test. Linear across the flat triangle, so a triangle with three dry vertices is dry everywhere; up close (lod 6, 0.5 mm of sag) real lakes and rivers render the same (headless before / after over two lakes at 1.12R and 1.2R: no pixel change outside the HUD). Lod 0 at 5R and 6R: the land cell grid and ice stars on snow are gone; lod 1 (4R) had no visible grid in the tested view (sag ~0.5 m < the 1 m margin). No mesh change: chunk builds, triangles and draw calls unchanged; tests 741 in 20.2-21.9 s. TS mirror `faceMesh.ts` `vertexWaterDepth` / `drawnLocalWaterAt` and shared helpers `tests/world/drawnWaterHelpers.ts` (`scanDryTriangles`, `interiorBarycentrics`, ...): on all 30 production lod-0/1 chunks of the shared planet, ~60k all-dry triangles with 0 interior points drawn as water (the old test: ~9%), lake vertices wet at lods 0, 1, 6, shader-string check. Left over: at lod 0 the coastal shore tint (per-vertex `shore` attribute) shows cell-sized glowing squares around small islands (pre-existing, not lake water; candidate for M3-21 or a shore follow-up).

- [x] **M3-21 - LOD border dots in shallow water**
  Goal: no dotted lines along LOD borders.
  Acceptance: fine-chunk edge vertices match the coarser neighbour's edge (snap edges to the coarse neighbour's interpolated height, or blend lods in the vertex shader), so shallow water along LOD borders shows no light dots (the shore tint follows the floor depth) and land shows no border creases; continuous across face edges; tests for edge agreement between lods; budgets met.
  Notes: diagnosed 2026-12-21 with M3-19/M3-20 (skirts and holes ruled out: almost no skirt pixels). Also seen and ruled out then: z-fighting and depth precision (near/far ratio < 100; water is drawn in the terrain shader), transparent sort flips, stale culling. Low: flat-normal shimmer of small triangles at 1.2-1.8R (`planetMaterials.ts:218-229`); day/night and snow sweeping every few seconds at 100x is by design; the weather worker fell 11-24 steps behind at 100x headless (clouds jump; check on a phone, M2-12). Touch inertia jitter untested (headless never flings).
  Done (2026-12-21): the dots were not T-junctions: they also lined same-lod borders (e.g. deity `?view=30,60,2`, the PX u = -0.75 line between two lod-3 chunks with bit-identical edges). They were multisampled skirt pixels: a pixel partly covered by a thin skirt triangle is shaded at its centre, often outside the triangle and above its top edge (`vSkirt < 0`, metres up the edge-on wall), so shallow sea came out light on half of every cell (the other half is where the neighbour wins the depth test). The terrain shader now shades every skirt fragment at the chunk-edge point above it (view ray, floor depth, land / sea, ocean path, grain): the dots are gone at 2R and 1.4R (before / after crops), with no other pixel change. T-junctions are removed too (the acceptance): `world/lodEdgeMorph.ts` morphs the fine side's edge vertices (all attributes, skirts included) onto the coarse neighbour's edge in place in the uploaded buffers, for whole chunks and M3-19 parts, any lod difference up to 5, across cube edges; incremental (only meshes next to cover changes), at most 6 chunks applied per frame with partial uploads; tests: edge agreement at 1-3 lods apart, across two cube edges, toward and from parts, finer parts among finer neighbours, incremental = full recompute over a rotating `ChunkLod` cover, settled three.js scene at 1.6R and 1.1R. Triangles, draw calls and chunk builds unchanged; main-thread work while rotating +0.5-1.4 ms mean in headless Chromium (3.3-4.2 -> 3.9-5.5 ms), 0 when settled; tests 758 in 21.2 s -> 773 in 21.6-22.8 s. No land border creases were visible before at the tested view (`?view=35,75,1.2`), so the morph's visible effect is small. Left over: the lod-0 shore-tint squares around small islands (M3-20) are a different mechanism (per-vertex `shore` at coarse spacing), not addressed; plants are snapped in the worker to the unmorphed triangles (sub-metre offsets next to morphed borders); if the frame budget gets tight on phones (M1-10), defer or drop the morph first.

- [x] **M3-18 - Coast wave-exposure wind basis**
  Goal: wave exposure that follows the real wind direction at every latitude.
  Acceptance: `waveExposure` (`coasts/computeCoasts.ts`) builds the local north vector with the right signs (M3-12 found `nx = -cy * ez; nz = cy * ex`, which scales the wind's north part by cos(2 lat) / cos(lat): zero at 45 degrees, reversed poleward), shared with the climate's `createUpwindGeometry` basis or tested the same way; coast-class shares before / after for deity, atlas and 7; `PLANET_GEN_VERSION` and snapshot hashes bumped together.
  Notes: left out of M3-12 to keep that PR to seams.
  Done (2026-12-21): one local tangent basis helper `shared/cubeSphere` `localEastNorth(x, y, z, out)` (east toward +lon, north toward +lat) used by the climate's `createUpwindGeometry` (bit-identical: only the `coast` / `coastExposure` snapshot hashes changed) and by `waveExposure` (fixes the flipped north X / Z signs, which also tilted the openness ring out of the tangent plane so its north / south points collapsed onto the cell near 45 degrees); the wind stays a plain `(windEast, windNorth)` parameter for M3-15. Tests: basis orthonormal, tangent, right-handed and matching finite differences of `latLonToVec3` at -89.9 to 89.9 degrees and at the poles; synthetic land block at 50 / 60 degrees in both hemispheres: the windward coast beats the lee by > 0.3 for northward, southward and south-west winds and > 0.2 for the prevailing wind (fail on the old basis). Land shore classes before -> after (beach / cliff / rocky / marsh-delta / coral, %): deity 39.2 / 21.1 / 16.9 / 8.9 / 14.0 -> 39.3 / 21.1 / 17.1 / 8.5 / 13.9; atlas 38.2 / 15.6 / 18.0 / 8.7 / 19.4 -> 38.5 / 15.7 / 18.0 / 8.4 / 19.4; 7: 37.2 / 20.2 / 16.3 / 8.1 / 18.3 -> 37.2 / 20.4 / 16.3 / 7.9 / 18.2 (deity: 78 of 5,146 land shore cells change class, mostly marsh -> beach and beach -> rocky); mean land-shore exposure at 30-60 degrees +0.02-0.03 (lee coasts gain openness, windward coasts fetch), other bands within 0.01 except the sparse polar caps. Coasts stage 26-37 ms (unchanged within noise), generation total unchanged within noise; chunk meshes, triangles and draw calls unchanged (headless 50N 31.5E: 131,449 / 40 at 1.08R, 117,506 / 52 at 1.25R both builds); PLANET_GEN_VERSION 11; tests 779 in ~21 s. Left over: the prevailing wind's meridional part is small (<= 1.2 m/s against up to 8 m/s zonal), so the fix moves few classes; M3-15's pressure-driven winds will move more. `sim/weather/stencils.ts` builds the same (correct) basis with `Math.hypot`, not switched to the helper to keep weather bit-identical.

- [x] **M3-13 - Band-limited ridged noise**
  Goal: mountain crests stay clean up close instead of zigzagging.
  Acceptance: the ridged-noise detail (M1-04 noise on top of tectonics) is band-limited so creases narrower than a lod-6 vertex spacing do not alias into zigzags (e.g. a smooth-abs ridge with a sharpness that falls with octave frequency, or octave fade-out against the finest vertex spacing); mountains keep their sharp look from orbit and mid zoom (before/after screenshots at three zoom levels on two seeds); no change to seams, picking, hydrology or the M3-02 coast classes beyond what the new heights imply; `PLANET_GEN_VERSION` and snapshot hashes bumped together; generation and chunk times within budget.
  Notes: left over from M3-10 (PR #26).
  Done (2026-12-20): each ridge octave's `|n|` is `sqrt(n^2 + w^2) - w` with `w = creaseWidth x f x |grad n|` (analytic simplex gradient), i.e. every crease rounded over ~2 lod-6 vertex spacings either side (`FINEST_VERTEX_SPACING` from `DRAWN_MAX_LOD` and the chunk resolution); one function for planet cells, chunk vertices and picking; slope change per lod-6 vertex along lines p90 22 -> 10 (crease-free floor ~9); `ridgeMean` 0.3 -> 0.335 keeps the mean mountain lift; PLANET_GEN_VERSION 10; chunks +0.1-0.3 ms, planet generation unchanged within noise. Left over: some remaining stair-steps up close are not ridged noise (they stay with 10x wider rounding): e.g. atlas `?view=18.5,64,1.08` along the foot of a mountain belt (likely the bilinear correction / uplift interpolation, see M3-17); the octave weight `min(1, 2r)` keeps a small kink (measured negligible).

- [x] **M3-14 - Start-up and chunk cost follow-up**
  Goal: win back the time the M3 stages added, before vegetation and wildlife add more.
  Acceptance: cache the terrain detail (`planetDetailDataFor`, ~2/3 of a planet-cache hit since M2-13) with a key that also covers the terrain-detail code (e.g. the hashed worker bundle URL), with a measured cache-hit time; per-cell gating so coastal chunk builds only sample coast data where a cell is near a coast (M3-02 added ~0.7 ms per coastal chunk); before/after numbers in ARCHITECTURE.md; tests for the cache key invalidation and for identical chunk output with and without gating.
  Notes: left over from M2-13 (PR #25) and M3-02 (PR #27). Real-phone numbers still come from M2-12.
  Done (2026-12-20): terrain detail cached next to the planet (own IndexedDB store, DB v2), versioned by the planet worker's hashed bundle name and not cached without one (dev server, tests); cache-hit worker time 183-228 -> 82-105 ms, request-to-result 277-377 -> 185-250 ms (headless Chromium; detail was ~60% of a hit). Coast sampling gated per vertex by `sampleField`'s own four-cell stencil against a coast-support mask, with that stencil shared by all fields sampled at a vertex (bit-identical chunks, tested on ~45 chunks per seed at lods 0-6 incl. face edges): coastal chunks -3 to -8% (the M3-02 coast cost re-measured at 0.3-0.6 ms), inland -1 to -3%. Unrolled colour smoothing (bit-identical): detail derivation 103-171 -> 36-59 ms warm in node, 154 -> 94 ms cold. No PLANET_GEN_VERSION change. Left over: chunk workers still build their own grid (~65 ms) and derive the detail (~95 ms cold) before the first planet chunk (send them the cached detail instead, without main-thread copies per worker); vegetation's two per-vertex samples could share the vertex stencil (~2%); the 7 MiB detail record could drop the mostly-zero coast fields.

- [x] **M3-15 - Pressure-driven winds and monsoons**
  Goal: winds that follow land and sea instead of latitude alone, so the M3-03 currents actually shape coastal climates (mild, wet west coasts in the westerlies; humid east coasts in the subtropics; monsoon coasts).
  Acceptance: a coarse seasonal sea-level pressure field from latitude bands plus land-sea thermal contrast (subtropical highs over the oceans, continental highs in winter and lows in summer, shifted with the thermal equator); seasonal surface winds from it (geostrophic turned toward low pressure by friction, blended with the M2-06 bands so the global pattern stays Earth-like) replacing the zonal-mean `prevailingWind` in climate transport, the M3-03 wind stress and the M3-02 wave exposure; tests on the existing aquaplanet-with-continents fixture: mid-latitude west coasts next to warm currents are warmer in winter than east coasts at the same latitude, subtropical east coasts (25-40 degrees) are wetter than west coasts, a large tropical continent gets a summer-wet / winter-dry monsoon coast; the currents overlay arrows thin out with zoom so they stay readable; generation time within budget (stage measured before/after); `PLANET_GEN_VERSION` and snapshot hashes bumped together; M2-10 weather keeps reading the stored wind fields.
  Notes: left over from M3-03 (PR #30; "Left over / known limits" in ARCHITECTURE.md "Ocean currents"). Deliberately not planned (realism beyond what play needs): equatorial cold tongue, thermohaline circulation, sea-ice coupling, seasonal current reversal, the island rule and straits under ~300 km. Schedule before M3-09 (the milestone review screenshots the climates); it does not block M3-05 to M3-08.
  Depends on: M3-03.
  Done (2026-12-21): new `winds` stage (before currents and climate) on the currents' 128 x 64 latitude-longitude grid (shared `latLonGrid.ts`): pressure anomaly = land-sea thermal contrast (1 hPa per C of the land-minus-ocean seasonal anomaly x land fraction smoothed over 900 km) + oceanic subtropical highs (6 hPa at 30 degrees), row mean removed; winds = M2-06 bands + frictional geostrophic anomaly wind (friction 4e-5 ocean / 8e-5 land, capped 8 m/s, faded out at 66-78 degrees). Stored: 8 seasonal wind fields, annual `windEast` / `windNorth` (moved from climate), `pressureSummer` / `pressureWinter`; per-cell anomalies passed to later stages in `ctx.transient` (not stored). Consumers: climate transport and per-season continentality, a pressure / poleward-flow rain factor, per-cell 2D wind stress in the currents, coast exposure averaged over the four seasonal fetches (annual-mean exposure), weather sim reading the stored seasonal winds. Overlays "Winds (northern summer / winter)" (pressure + wind arrows lifted over land); arrows thin out with zoom (10 / 5 / 2.5 / 1.25 degree levels, >= 40 px apart, still one draw call). Tests on the shared aquaplanet fixture (n = 32): west coasts > 5 C warmer in winter than east coasts, east coasts at 25-40 degrees > 1.2 x wetter than west (bands alone are not), tropical continent south coast > 500 mm in summer with summer / winter ratio > 6. Generation (n = 128, 5-run median, 7 / deity / atlas) 655 / 855 / 659 -> 737 / 1,032 / 726 ms (+10-20%: winds 25-47, climate +40-60, coasts +15 ms); planet record +3.75 MiB; triangles and draw calls unchanged; PLANET_GEN_VERSION 12; tests 800 in ~22 s. Biome share of land, Desert / Forest / Grassland / Savanna before -> after: deity 24.1 / 13.7 / 26.7 / 11.4 -> 26.5 / 16.9 / 21.6 / 9.3; atlas 22.0 / 12.3 / 23.1 / 10.6 -> 25.1 / 15.6 / 18.1 / 8.9; 7: 18.8 / 11.6 / 25.8 / 16.1 -> 24.5 / 14.5 / 20.6 / 13.4. Left over: winter continental highs dry the subtropical interiors (deserts +2.5-6 points of land; could be softened by a weaker thermal term in winter or moisture recycling over land); no elevation effect on pressure or flow (no Tibetan low, no blocking by ranges); monsoon westerlies just north of the equator stay weak; precipitation transport hits its 24-sweep cap with non-zonal winds (~25 ms; a cached downwind order per season would save ~12 ms for ~8 MB scratch); spring / autumn pressure not stored; wind arrows over high ground can still dip into the terrain at close zoom (lifted by cell-mean elevation); the weather input copy at planet arrival grows by the 8 seasonal wind fields (~1.5 ms node, est. 5-7 ms phone; the M2-10 MessageChannel follow-up would remove it).

- [x] **M3-02 - Coastlines and shores**
  Goal: coasts that read as places: beaches, cliffs, shelves and surf.
  Acceptance: per-cell coast classification (beach, cliff, rocky, marsh/delta at river mouths, coral/tropical shallows) from slope, wave exposure (open fetch along the prevailing wind) and temperature; continental shelf depth profile so shallow water is lighter; chunk detail: sandy beach band, cliff faces where steep; render: depth-tinted water near shore and a shoreline foam/wave band animated in the water shader; `World.coastAt(dir)`; tests for the classification on synthetic coasts; budgets met.
  Depends on: M3-01.
  Done (2026-12-20): `coast` + `coastExposure` planet fields (beach, cliff, rocky, marsh / delta, coral shallows; fetch-based wave exposure), `shelf` stage (light shelves, narrow on active margins), chunk cliffs and shore colours, shore attribute + shader depth tint, murk and animated foam, `World.coastAt`, coast overlay and inspector (PLANET_GEN_VERSION 6). Left over: the M3-10 lake items (shallow lake shelves following the bilinear lake-core push; triangle-serrated drawn lake/river shorelines at mid zoom) concern per-vertex lake/river water and are still open; coast classes are per ~78 m cell (tiny islands take neighbours' class); coastal chunks build ~0.7 ms slower (per-cell gating of the coast sampling could win most of it back).

- [x] **M3-03 - Ocean currents and climate coupling**
  Goal: oceans that move heat, so coasts differ (warm western Europe, cold-current deserts).
  Acceptance: coarse surface currents from wind stress and continents (gyres, equatorial currents, boundary currents), sea surface temperature anomaly from them feeding the M2-06 coastal temperature and moisture; currents overlay with arrows; tests: subtropical gyres turn clockwise in the north and counter-clockwise in the south on an aquaplanet-with-continents fixture, west coasts beside cold currents are drier than east coasts at the same latitude; generation time within budget.
  Depends on: M3-01.
  Done (2026-12-20): `currents` stage (Stommel wind-driven circulation on a fixed 128 x 64 lat-lon grid: gyres, western boundary currents, equatorial drift; coastal upwelling; advected SST anomaly) -> `currentEast`, `currentNorth`, `sstAnomaly` fields; climate coupling (anomaly on the season temperatures weighted by maritime exposure, stable-air rain factor); "Ocean currents" overlay (SST anomaly + one-draw-call arrow layer), inspector Current row, `World.currentAt` / `seaTemperatureAnomalyAt` (PLANET_GEN_VERSION 7). Generation +~70 ms cold / +~25 ms warm (desktop; ~+10% in the app). Left over: zonal-mean winds limit the east-coast humidity and the warm-current effect on land (no subtropical highs or monsoons); no equatorial cold tongue, thermohaline circulation, seasonal currents or sea-ice coupling; straits under ~300 km are closed; arrows do not thin out with zoom.

- [x] **M3-04 - Vegetation data**
  Goal: where plants grow and what they look like, as pure data.
  Acceptance: per-biome plant palettes (tree, shrub and grass types with density, height and colour ranges, seasonal behaviour: evergreen, deciduous, dry-season); density from fertility, slope, water and altitude; deterministic scatter per chunk in the chunk worker (blue-noise / jittered grid from the seeded RNG keyed by chunk id, identical across LOD and rebuilds); `World.vegetationAt(dir)` (cover fraction, dominant type, wood/forage estimates for later gameplay); tests: determinism, no scatter in water or on ice, density ranks by fertility, chunk borders have no duplicated or missing instances.
  Depends on: M2-11.
  Done (2026-12-20): 16 plant types and per-biome palettes (cover, floor, tree / shrub shares, weighted species with temperature conditions, wood density; evergreen / deciduous / dry-season foliage and a seasonal forage index); `vegetation` planet stage -> `vegetationCover`, `treeCover`, `vegetationType` (fertility without slope, slope, altitude, tree line; smoothed among vegetated cells; overlays and inspector rows from the registry; PLANET_GEN_VERSION 8); jittered 1,024-per-face lattice scatter keyed by lattice cell in the chunk worker (lod 6 all kinds, lod 5 trees, 20 bytes per plant, plus a 2-byte per-vertex cover at every lod); `World.vegetationAt` (cover split, dominant type, wood t/ha, seasonal forage). Vegetated lod-5/6 chunks build ~0.8-1.6 ms slower. Left over: no rendering (M3-05: snap plants to the drawn mesh, crossfade, use the per-vertex cover); a straight desert/grassland boundary along the PY/PX cube edge near 45 N 100 E (deity) from the planet precipitation ramping up over the last ~3 cells before the edge (for M3-12); grass is 10 m clumps only; cover is static over the seasons (foliage and forage are seasonal).

- [x] **M3-05 - Vegetation rendering**
  Goal: forests, savannas and meadows that look good up close and from orbit.
  Acceptance: instanced low-poly trees and shrubs near the camera, impostor/billboard or terrain-tint far away with a smooth crossfade, grass tufts at the lowest altitudes; seasonal colour (autumn, bare winter, snow on conifers) from the M2-08 season, gentle wind sway from the weather wind; draw calls and triangles within budget at every camera distance (measured numbers in ARCHITECTURE.md).
  Depends on: M3-04.
  Done (2026-12-21): reusable instancing layer (`render/instancing.ts`: `InstancePool`, frame triangle budget, nearest-first planning; for M3-08 / M3-16); three instanced pools (low-poly trees 13 tris, shrubs 10, grass tufts 5; 3 draw calls) for chunks drawn whole near the camera, plants snapped to the drawn mesh in the chunk worker with per-plant season climate and foliage (autumn tint, bare deciduous winter, dry-season browning, snow on crowns, grass under snow), wind sway from the weather at the view centre, grow-in and shrink-out fades; far forests as a tree-cover terrain tint that fades out where trees are drawn (plant material variant); plants kept 8 m off lake beaches. Budget split: terrain keeps its cap, vegetation gets min(90k, 150k - 2k - visible terrain); measured max 147.6k triangles / 60 draw calls (phone and desktop, 6R-1.07R), main thread +0-0.3 ms; CI budget test over sampled camera states. Left over: between ~1.12R and 1.25R trees are budget-cut to ~0 size (only the tint shows; no longer drawn since M3-22); no impostors; a ground view (M3-06) needs a new budget split or true-scale grass; generic crown shapes per type.

- [x] **M3-22 - Vegetation follow-up: sub-visible trees**
  Goal: no triangles for plants drawn at size 0; settle the "Winter" HUD question from M3-05.
  Acceptance: between ~1.12R and 1.25R, where the budget cuts the tree fade distance below the camera height, the dropped pool packs no instances, costs no triangles and hides its draw call; trees still drawn at 1.07-1.08R; no visible change (before / after screenshots); the canopy tint shows where no trees are drawn; measured before / after triangles and draw calls.
  Depends on: M3-05.
  Done (2026-12-21): `render/vegetation.ts` packs a chunk's pool only if `plantDistanceBound` = max(bounding-sphere distance, |camera| - the chunk's highest plant base radius) is nearer than the pool's current fade distance (the shader fades by the base distance, so every skipped plant was at size 0; per chunk, not the sea-level altitude, so plants on high ground stay); the budget plan and fade dynamics are unchanged, dropped chunks leave `treeChunks` (full terrain tint) and come back through the normal grow-in. Seed deity forest (-7.47, -114.53), triangles / draw calls before -> after: desktop 1.25R 143,969 / 47 -> 103,682 / 46, 1.2R 139,694 / 52 -> 115,202 / 51, 1.15R 140,922 / 41 -> 89,858 / 40, 1.12R 144,085 / 35 -> 75,510 / 34, 1.08R / 1.07R unchanged; phone 1.15R -51k, 1.12R -61k, 1.08R 147,082 -> 130,546 (1,077 zero-size trees dropped), 1.07R 147,625 -> 144,011; screenshots at 1.2R and 1.08R identical outside the HUD; no chunk or planet change; tests 758 in ~20.1-20.3 s (was 756 in 20.1-20.7 s). The HUD "Winter" at deity ?view=-7.47,-114.53,1.07 is not a bug: the start tick is year fraction 0.25 (northern Summer) and the HUD shows the local season (`seasonAt` flips it south of the equator), so 7.47 S is in southern Winter; the terrain and plant shaders use the global season weights (`uSeasonW` / `uSeasonTrendW` from the year fraction) with per-cell season temperatures (each northern-named slot holds that cell's temperature at that time of year, from the signed-latitude insolation), so plants there show southern winter too (no M3-05 doc claimed summer). Left over: the deep tropics might read better as a wet / dry season than Winter / Summer in the HUD (not planned); the budget split for a ground view is still M3-06.

- [x] **M3-06 - Explorer camera and close-up beauty**
  Goal: make exploring the surface feel breathtaking.
  Acceptance: as the camera descends it tilts toward the horizon (smooth blend from orbit to a low ground view, touch-first: pinch to descend, drag to look/move); aerial perspective (distance haze coloured by the atmosphere and time of day), sun glare and sky colour visible from the ground; terrain detail texture/normal variation by biome so close ground is not flat colour; no clipping into terrain; budgets met.
  Depends on: M3-05 (can start earlier without vegetation).
  Done (2026-12-21): target-centric explorer camera (`orbitCamera.ts`): below 1.5R the camera tilts smoothly toward the horizon about the point it looks at (up to 76 degrees at 76 m range, log-range smoothstep), minimum range 60 m (was 446 m), stays 6 m above 5 surface samples (terrain or water) and its target follows the ground; pinch below 2R zooms the range quadratically, drag moves the target along the heading (vertical) and turns the view (horizontal) at the ground; near / far planes from the local clearance and the horizon distance (far/near <= ~3,000); orbit views (>= 1.5R) run the old code path, identical screenshots. `?view=lat,lon,dist,headingDeg,tiltDeg`, `__deityDebug.orbit` heading / tilt and `__deityDebug.camera()`. Aerial perspective (exponential-atmosphere optical depth per pixel toward a ground sky with horizon brightening, sunset glow, sun glare and a sun disc; one `applyHaze` for terrain, plants, sea and clouds), full-screen sky quad when tilted, clouds seen from below; ground detail by biome (micro-relief normals, meadow patches, leaf litter, pebbles, rock cracks). Budget split by camera state: terrain leaf cap 64 -> 40 with the ground blend, vegetation min(90k, 150k - 2k - visible terrain), so >= 55.8k plant triangles at the ground; plant sizes blend to shrubs x1.2 / grass x1.6 (trees true size). Measured (deity forest, desktop / phone, triangles / draw calls): 6R, 3R, 1.5R unchanged (32,258 / 15, 133,634 / 59, 124,418 / 55; phone 11,522 / 6, 39,170 / 18, 131,330 / 58); 1.07R 145,051 / 32 -> 146,644 / 42 (phone 142,950 / 42 -> 125,367 / 32); ground view 111,121 / 32 (phone 96,002 / 27), max 146,372 / 38 while turning; no holes or root fallbacks turning at 0.5 rad/s or walking at the ground; main thread mean 0.9-1.7 ms. Tests 801 -> 818 in ~22.3 s (CI budget tests over ground views: 3 altitudes x 3 headings x 2 pitches x 2 aspects). Left over: no keyboard controls (WASD / arrows) and no compass or heading indicator in the HUD; trees 2-5 m from the eye are not faded and can fill part of the screen; around 1.1R the budget-cut trees are drawn at almost zero size (~40k triangles, within budget: the nearest are just inside the cut fade distance, so M3-22 cannot drop them); real-phone feel of the touch mapping is M1-10; true-scale dense grass is M3-16. Also left over: the heading persists into orbit after zooming out (north is not up again until a double-tap); the view target stops at 85 degrees latitude, a wall near the poles that also stops turns toward them. Fixed 2026-12-22 (review): turning no longer drifts the camera, and the sun disc and glare cosines are highp.

- [x] **M3-23 - Review follow-ups from M3-15, M3-21 and M3-06**
  Goal: close the small findings of the 2026-12-22 reviews of PRs #44 to #48.
  Acceptance: wind and current arrow levels are not built inside one animation frame (the 1.25 degree level, 26k arrows, took ~30 ms in node against the 10 ms budget: spread it over frames or use a worker; do not build the 2.5 degree level when another replaces it at once) and the arrow count and cost in ARCHITECTURE.md are current; ARCHITECTURE.md says that subtropical east coasts get wetter than before, not that they are wetter than west coasts on every planet (false on 5 of 11 seeds tried), and that the zonal mean wind is close to the M2-06 bands, not exactly them (drift up to 0.64 m/s); LOD edge-morph uploads cover only the changed rows (one u-side border uploads ~84% of a chunk today); turning at the 85 degree latitude limit is never blocked in both directions; mixed drags are split by pan length as well as turn angle.
  Notes: phone measurements moved to M2-12. Known and accepted: plants next to a morphed LOD border sit up to ~1 m off the ground.
  Done (2026-12-22): arrows built in 2 ms slices per frame (worst frame ~22 -> 5-9 ms), edge-morph uploads of the changed vertices only (worst frame 375 -> 39 KB), turns never blocked at 85 degrees, drags split by pan length, docs corrected; also the plants' facet normal is highp. Numbers in ARCHITECTURE.md.
  Left over: selecting the first overlay with arrows no longer compiles their shader (it is prepared while the planet loads), but that frame can still take ~9-13 ms; pans still stop at 85 degrees; optional: rank the vegetation budget by `plantDistanceBound`, so the triangles M3-22 frees can show trees at 1.12-1.2R (changes the look).

- [x] **M3-07 - Wildlife: herds and ecology**
  Goal: animals that make the world feel alive and later feed followers.
  Acceptance: pure `sim/wildlife/` system: species per biome (grazers, predators, birds, fish shoals) with populations per region driven by vegetation and water; herds as entities that wander and migrate with the seasons toward forage and water; deterministic from seed + tick, stepped coarsely (documented rate) and cheap at 100x; `World`/`SimView` expose wildlife density per region (food for M5); tests: determinism, herds avoid water/ice, migration follows seasonal forage, populations stay bounded.
  Depends on: M3-04.
  Done (2026-12-22): `src/sim/wildlife/` in its own worker: 17 species in a registry, populations on a 6,144-region grid (step every 600 ticks), up to a few hundred herds, flocks and shoals that migrate (step every 100 ticks); `SimView.wildlife` with density and herd queries, inspector rows, four overlays. Numbers in ARCHITECTURE.md "Wildlife".
  Left over: ~2.7 % of land-herd positions are in drawn river or lake water (M3-08 should snap or hide them); groups are replaced (52-106 new ones a year in all, parrots up to 53 a year) and 0.9-1.0 % of group sizes change by more than 1.5x in a population step, so M3-08 needs to fade groups in and out and ease sizes; with few herds per hemisphere, bison and reindeer herds follow their animals' seasonal shift only roughly (0.6-2.4x for bison); attraction is not weighted by region area (areas vary 1.25x); hunting and fishing need a worker message for `adjust` (M5); wildlife is not saved and starts cold at the start tick; costs not measured on a phone.

- [x] **M3-08 - Wildlife rendering**
  Goal: see the herds.
  Acceptance: instanced low-poly animals with simple vertex animation near the camera, flocks of birds and dots/trails from orbit; a herd in the inspector shows species and size; budgets met.
  Depends on: M3-07.
  Done (2026-12-22): `src/render/wildlife/`: 17 species as instanced animals near the camera (3 draw calls, at most 14k triangles), a dot with a trail per group farther out (1 draw call), tap a group for its species and size. Details and numbers in ARCHITECTURE.md "Wildlife rendering".
  Left over: costs not measured on a phone; forest animals are hidden under tree crowns from above and walk through trunks; no shadows; trails are faint below 100x.

- [x] **M3-24 - Land facets poking through rivers**
  Goal: near rivers look whole from the ground.
  Acceptance: no green terrain triangles show through the river surface near the camera at `?seed=deity&view=49.670,93.741,1.0094&tick=30800` (a row of them along the bends today) nor at a few other rivers on two seeds; channel depth, banks and shallow fords stay as designed; a test for the cause; budgets met.
  Notes: found in the review of M3-16 (2026-12-22); the same with `?ambient=0`, so not caused by it.
  Done (2026-12-22): the facets were not raised ground: they were centimetres-deep river water, drawn at the few vertices a narrow channel touches, hiding the river ribbon around them and showing its grass-coloured bed. The shader now carries the ribbon on over shallow river water. Heights, levels and mesh data are unchanged. Details in ARCHITECTURE.md "Rivers and lakes rendering".

- [x] **M3-25 - See-through edges of mid-size rivers**
  Goal: rivers of 15-30 m look as whole up close as the narrow ones do since M3-24.
  Acceptance: at ground level no bed-coloured facets along channels 3 or more vertex spacings wide (22-29% of sampled points at 3-4 spacings still show the bed) and no triangle-shaped colour steps where a river meets the sea (`?seed=gaia&view=-4.097,128.014,1.0094&tick=39486&fog=0`), on two seeds; rivers of 6-13 m keep some sky reflection instead of flat blue; tests for the cause; budgets met.
  Notes: found in the review of M3-24 (2026-12-22). Cosmetic, so it comes after the M4 loop.
  Done (2026-12-23): the drawn depth of a river is a shoreline shape, 0 to ~1 m over most of a channel, and clear, so its ground-coloured bed showed at every width, more so from 3 spacings on, where the ribbon steps back. The shader now gives all river water one river colour under its sky reflection. Mouths fade into the sea by a smooth per-vertex value, and banks lower than the water no longer pull the shoreline into stairs. Details in ARCHITECTURE.md "Rivers and lakes rendering".
  Left over: faint colour wedges and foam along the channel edge at some mouths; small kinks of about a metre at some bank lines of rivers near 2.5 spacings wide.

- [ ] **M3-26 - Faster first ground**
  Goal: the real ground appears sooner after the loading box, above all on phones.
  Acceptance: chunk workers no longer each build their own grid (~65 ms) and derive the terrain detail (~95 ms cold) when the planet cache already holds both (read them from IndexedDB in the worker, no copies through the main thread); chunks bit-identical; time from planet result to first planet chunk before/after; find out why `setPlanet` holds the main thread for 95-195 ms after a fresh generation (~11 ms from the cache) and bring it down; the detail record loses its mostly-zero coast fields if that is simple.
  Notes: collected in H-02 from M3-14. Worth doing once a phone shows the wait (M2-12).

- [ ] **M3-27 - Rivers that reach the sea and follow the rain**
  Goal: no river ends in a puddle behind the beach, and floods and droughts can be seen.
  Acceptance: rivers that end in a one-cell sea pocket cut off by fine noise are carved on to open water (two seeds; `PLANET_GEN_VERSION` bumped only if planet data changes); drawn river levels follow the weather's `riverFlowAt` within the banks, with nothing (effigies, herds, plants) put under water by surprise; tests; budgets met.
  Notes: collected in H-02 from M3-02, M2-10 and "Rivers and lakes rendering" (`setRiverRise` exists, the app does not call it). Before the floods of M6.

- [ ] **M3-28 - Plants next to the ground camera**
  Goal: standing in a meadow or a wood looks right once followers are watched from there (M5-04).
  Acceptance: a crown within a few metres of the eye no longer fills the screen (faded or thinned); grass near the camera at true scale and density, inside its own triangle share taken from the vegetation's; frame budget test extended; before/after screenshots at the ground view.
  Notes: collected in H-02 from M3-05, M3-06 and M3-16.

- [ ] **M3-29 - Desktop controls and heading**
  Goal: the game plays well with a keyboard, and nobody loses north.
  Acceptance: arrow keys / WASD turn or move, keys for zoom, tilt and pause; typing in a field or a dialog is not taken; a small heading indicator when the view is turned away from north, a tap on it turns back to north, also in orbit, where the heading stays after zooming out; touch unchanged. Tests for the key mapping and the heading reset.
  Notes: collected in H-02 from M3-06. Phone first: not urgent.

- [x] **M3-30 - Water the player sees is the water the game knows**
  Goal: ground that looks dry is dry for the game, and water that looks like water is water, before people settle and walk beside rivers.
  Acceptance: one rule for "wet here" shared by effigy placement, paths, settlement sites, animals and the inspector (`waterLevelAt`, `standingWaterAt`), which matches the close-up picture: low banks beside a channel that are drawn dry count as dry (today ~45% of the river area of `waterLevelAt` at lod 6). From afar (lods 2-4), where 22-68% of a painted river is dry ground for the queries, either the ribbon is no wider than needed to be seen, or placing something there shows or uses the true river, so nothing ends up standing on painted water by surprise. A test samples drawn chunks against the queries along rivers, lakes and mouths on two seeds, with a stated tolerance; saved effigies stay where they are; planet data unchanged; budgets met.
  Notes: the place card (M4-08) calls such a painted river dry land from afar. Measured in M3-25 and its review (2026-12-23). Before M5-03 and M5-04, which choose sites and paths with these queries.
  Done (2026-12-25): a river is wet inside its channel only, as drawn, for effigies, shaping, fish, plants and the place card alike (`World.standingWaterAt`), within 2.4 m of the close-up picture; from afar a tap or hold on a painted river means the real river. Details in ARCHITECTURE.md "World queries".

- [x] **M3-31 - Water and light, with a quality setting**
  Goal: water moves and sparkles, sunlight plays on land and leaves, and a slow phone can turn it off.
  Acceptance: ripples in the water's lighting normal (sea, lakes, rivers) that move the glint and the sky reflection, filtered by pixel footprint so nothing shimmers from afar; caustics on the bed of clear shallows, close up and by day only; leaves that glow with the sun behind them; soft cloud shadows on the ground that match the clouds as drawn (also in the cleared opening); wet sand, ice and snow shine by a simple value, no texture maps. No extra triangles, draw calls or chunk rebuilds. A quality setting (low = today's picture, high) the player can reach, kept on the device and not in the world save, with a URL switch for measuring; off means the shader work is not done, not only hidden. Nothing shows under the fog, overlays unchanged. Tests for the TS mirrors and the setting; before/after screenshots at orbit, coast and ground view, by day and at night.
  Notes: owner request 2026-12-25 ("Visual effects" in DESIGN.md). GPU cost cannot be measured here: until M2-12 has numbers, phones start on low.
  Depends on: M3-30 (same water shader).
  Done (2026-12-25): "Graphics: low / high" in the menu or `?quality=`, low on touch devices; high adds all of the above by shader maths only, low is the picture as before. Its cost on a real GPU is not measured (M2-12). Details in ARCHITECTURE.md "Light effects and the quality setting".

- [ ] **M3-32 - Close-up shadows and ambient occlusion**
  Goal: trees, animals, people and buildings stand on the ground instead of floating over it.
  Acceptance: one soft directional shadow map around the camera's target, near the ground only, faded out with distance and height and as the sun sets, steady while the camera moves; cast by trees, animals, people and effigies (buildings join in M5-07), received by terrain and models, and matching their vertex-shader motion. The shadow pass counts in the triangle and draw-call budgets: it gets a fixed share in "Triangle budget split" and `PERF_BUDGETS` stays as it is; if the plants would visibly thin out for it, only the nearest objects cast and the rest get a soft blob. Ambient occlusion darkens valleys and gullies, baked per vertex in the chunk workers, continuous across chunks and lods, right after terrain edits, and not doubling the curvature shading (M3-10) or the canopy tint (M3-05); chunk build time before/after. Part of the quality setting (M3-31). Nothing hidden by the fog casts a shadow. Tests: budget over sampled views, seams, fading; screenshots.
  Notes: views reach ~147k of 150k triangles already, so this is the task most likely to need a split: ambient occlusion can go alone. No screen-space ambient occlusion.
  Depends on: M3-31, M5-04.

- [ ] **M3-33 - Mist and rim light**
  Goal: mornings have a mood, and small people are easy to find.
  Acceptance: mist by height in the existing haze (`applyHaze`), no ray marching: over lakes, rivers and valley floors around dawn, by humidity, season and wind from the `World` and weather queries; it thins as the sun climbs; the same on terrain, plants, animals, people and effigies. It cannot be mistaken for the fog of war (pale and see-through against dark and solid) and never hides what the player must tap. A subtle rim light on people and effigies, readable at small sizes by day and night. No extra draw calls or triangles; part of the quality setting (M3-31). Tests for the mist rules; screenshots at dawn, noon and midnight, with the fog's edge in view.
  Notes: render only, the sim does not know it. Check against M4-09 (nights) if that is done first.
  Depends on: M3-31, M5-04.

- [x] **M3-16 - Ambient life (close-up detail)**
  Goal: the close-up view feels alive: insects over meadows and water, small fish in clear shallows, birds crossing the sky, falling leaves in autumn forests.
  Acceptance: render-only "ambient tier" (see DESIGN.md): effects spawned deterministically from seed + cell + time out of the `World` queries (vegetation, coast, climate, season, time of day, weather), only within a short distance of the camera, with no sim state; a small data registry of ambient kinds (biome, season, time-of-day and weather conditions, density); pooled instancing with a fixed draw-call and triangle cost (measured numbers in ARCHITECTURE.md); fades in with altitude so orbit views pay nothing; tests for determinism and condition rules (no insects in snow or rain, fish only in shallow, clear water, no birds at night).
  Notes: owner direction 2026-12-20 (DESIGN.md: "bugs, fish"). Distinct from M3-07/08 wildlife (simulated populations). Schedule after M3-08 so the two share instancing and animation code.
  Depends on: M3-05, M3-08.
  Done (2026-12-22): `src/render/ambient/`: a registry of seven kinds (butterflies, dragonflies, fireflies on warm nights, small fish, falling leaves, land birds, gulls), at most 320 individuals in one draw call and 2,560 triangles, nothing above ~480 m camera range; `?ambient=0` turns it off. Details and numbers in ARCHITECTURE.md "Ambient life".
  Left over: not measured on a phone; leaves fall anywhere in a wood, not from the drawn crowns; nothing reacts to taps, animals or the camera; the true-scale dense grass that M3-06 left to this task is not built (it needs its own triangle budget).

- [ ] **M3-09 - Milestone review**
  Goal: check the world is worth exploring and decide on M4.
  Acceptance: visual and performance pass on a real phone (with M1-10 and M2-12 if not done yet); screenshots of several seeds in the README; generation time and frame budgets updated with measurements; M4 tasks re-checked against the new world queries.

---

## Milestone 4: Fog of war and effigies
Depends on: Milestone 3 (the world comes first).
Goal: reach is earned (pillar 2): the planet starts hidden except around the god's first effigy, effigies lift the fog, faith pays for them, and the first god power works inside the revealed area. The world can be saved and resumed.
Design: "Fog of war" and "Save system" in ARCHITECTURE.md; followers do not exist yet, so effigies are placed directly by the player (M5 hands this to settlements).

- [x] **M4-01 - Fog grid and terrain shader lookup**
  Goal: a revealed/unrevealed state over the sphere that the terrain draws.
  Acceptance: pure `sim/fog/` module: `createFogGrid(n = 64)` on a `PlanetGrid` of its own (6 * n * n cells, separate from chunk resolution) holding a `Uint8Array` reveal value per cell (0 = hidden, 255 = revealed); `reveal(center, radiusRad)` marks every cell whose centre is within the great-circle radius (returns the number of newly revealed cells, idempotent), `isRevealed(x, y, z)` and `revealedFraction()` (area-weighted); `FogView` is plain data (`n`, the `Uint8Array`, a version counter that changes only when cells change). Render: the terrain, water and river materials sample the fog as a texture (or per-vertex attribute rebuilt only when the version changes) and draw hidden ground as a dark, desaturated cloud layer with a soft edge (~1 fog cell) that is continuous across cube faces; `?fog=0` disables it for debugging. Tests: reveal radius is exact at cell centres (cells inside revealed, outside not), reveal across face edges and at a pole, idempotence, area fraction of a full reveal = 1, version changes only on change, determinism. Budgets met (no chunk rebuilds on reveal; at most one texture upload per reveal).
  Notes: no effigies yet: a debug reveal at the start-up point is enough to see it. The `FogRevealed` event already exists in `shared/events.ts`.
  For M4-02: the start-up reveal is one marked call in `main.ts` (`START_REVEAL_RAD`) to replace; the default start view looks at open sea with an island on the left, so the first effigy may want another start point.

- [x] **M4-02 - Effigy placement command and reveal radius**
  Goal: placing an effigy lifts the fog around it.
  Acceptance: the existing `PlaceEffigy { position }` command is handled by a pure `sim/effigies/` system stepped from `Sim.tick()`: it validates the point through the `World` queries (rejects ocean and lake points, slopes above a documented limit, and points outside the revealed area except for the first effigy), creates an effigy (`EntityId`, position, level 1, tick), emits `EffigyBuilt` and then `FogRevealed { center, radius }` with `radius = effigyRevealRadius(level)` (documented constant, e.g. 0.12 rad at level 1) and reveals the fog grid; rejected placements emit a `CommandRejected { command, reason }` event (new, documented). `SimView` exposes the effigies (read-only) and the `FogView`. Render draws a simple low-poly effigy marker at each effigy (instanced, 1-2 draw calls total); UI: a long-press (hold) on revealed land places an effigy, with a short confirmation. Tests: valid placement emits both events and reveals exactly the cells in the radius, invalid placements are rejected with the right reason and change nothing, effigies and fog are deterministic for the same command sequence, first-effigy rule. Budgets met.
  Depends on: M4-01, M2-11.

- [x] **M4-03 - Faith resource and HUD**
  Goal: a simple faith economy that gates effigies.
  Acceptance: faith is sim state (`SimView.faith`), starting at a documented value and growing per tick from effigies (rate per effigy, documented; followers replace this source in M5); placing an effigy costs faith (rejected with `CommandRejected { reason: 'faith' }` when short); HUD shows faith and its rate, readable on a phone; tests for accrual over N ticks, cost, rejection and pause (no accrual while paused).
  Depends on: M4-02.

- [x] **M4-04 - First god power: raise/lower land**
  Goal: the first miracle the god can cast.
  Acceptance: `CastMiracle { miracle: 'raiseLand' | 'lowerLand', target }` (extend `MiracleKind`) costs faith and only works in revealed area; edits are stored as a sim-owned delta layer (a list of radial brush edits: centre, radius, metres) applied on top of the generated terrain by `elevationAt`, so the generated base stays a pure function of the seed; only chunks overlapping an edit rebuild; the `World` queries see the edited elevation (slope and fertility change), and the `applyTerrainEdit` interface is documented; hold-and-drag on touch (raise) and a toggle for lower; tests: edit is local and continuous at its rim, chunks outside the radius are untouched, cost and fog gating, determinism of the edit list. Rivers, lakes and climate are not re-derived in this task (follow-up: M4-07).
  Depends on: M4-02, M4-03.

- [x] **M4-05 - Save/load (IndexedDB, versioned)**
  Goal: leave and come back to the same world.
  Acceptance: save = seed + `PLANET_GEN_VERSION` + sim tick + time speed + faith + effigies + fog grid + terrain edit list, as plain versioned JSON + typed arrays (`SAVE_VERSION` with a migration table from version 1); stored in IndexedDB (autosave every N seconds of real time and on `visibilitychange` to hidden; one slot plus "new world"); load regenerates the planet from the seed and reapplies the deltas; a stale `PLANET_GEN_VERSION` is reported (world regenerated, deltas kept where valid); tests: save -> load round trip gives an identical `SimView` and fog, migration from a v1 fixture, corrupt data is rejected without crashing (fake IndexedDB in tests, no new dependency unless justified).
  Depends on: M4-02, M4-03, M4-04.

- [ ] **M4-06 - Milestone review**
  Goal: check the loop on a phone and decide on M5.
  Acceptance: play the M4 loop on a real phone (place effigies, reveal, spend faith, raise land, close and resume); notes and measured costs (fog texture upload, effigy system per tick, save size and save/load time) in ARCHITECTURE.md; M5 tasks refined into concrete tasks.
  Done (2026-12-23): everything but the phone. The loop played in headless Chromium, measured, three small bugs fixed, M5-01 to M5-07 sharpened. See "Milestone 4 review" in ARCHITECTURE.md.
  Still open: the owner's check on a real phone (the list is in that section). It does not block M5; what it finds becomes tasks.

- [ ] **M4-07 - Water and climate follow edited land**
  Goal: big changes of the land matter to the water and the weather over them.
  Acceptance: decide and build what is re-derived from the terrain edits (`SimView.terrainEdits`), off the main thread and without a hitch while shaping: rivers that find a new way or are dammed, lakes that fill or drain, coast and ocean cells (raised sea floor keeps its sea biome, coast fields and lack of plants today), rain shadow, biomes, vegetation cover and wildlife habitat; edits near water no longer held back (`EDITED_GROUND`) where the water can follow; deterministic, and valid for a loaded save.
  Depends on: M4-04, M4-05. Not urgent: only worth it if playing shows that players miss it.

- [x] **M4-08 - Clear first minutes**
  Goal: a new player knows what they see and what to do next, without instructions.
  Acceptance: a tap on land shows a short card in plain words (place, height, biome, water, weather, animals); the raw planet fields only with `?perf`; the faith readout shows what the next effigy costs and when it can be paid; at ground level the player can see how far the brush reaches; the overlay selector and the perf button no longer take the best places on the screen; the opening is not hidden by rain and cloud, without breaking determinism. Tests for the texts and rows; screenshots at 412 x 860.
  Notes: found in M4-06. M5-01 adds rows to this card, M5-09 a card for people.
  Depends on: M4-06 (its phone check does not block this).

- [ ] **M4-09 - Nights the player can read**
  Goal: night looks like night, and one can still play.
  Acceptance: land, water, fog and effigies can be told apart at midnight from orbit and at ground level on a phone screen; day, dusk and dawn unchanged; no extra draw calls. Before/after screenshots.
  Notes: found in M4-06, on screenshots only. Wait for the owner's look at a real phone.

- [ ] **M4-10 - Long shaping does not pile up edits**
  Goal: a player can shape a coast for an hour without reaching the cap or slowing the chunks there.
  Acceptance: strokes that go back and forth over an area no longer grow the edit list without end (H-02 fixed this for one spot only); the ground the player sees never jumps when edits are merged; old saves load; chunk build time and edit count for a scripted long session before/after.
  Notes: found in M4-05 and H-02. The cap is 2,048 edits.

## Milestone 5: Followers and settlements
Depends on: Milestone 4.
Goal: a small settlement of named people whose days, bodies, beliefs and histories make stories, ruled through love, fear or awe.
Design: "Settlements: control, planning and survival" and "People, daily life and the god's character" in `docs/DESIGN.md`.

Rules for every task here: state the cost (worker ms, main-thread ms, draw calls, memory) and measure it; extend the save format with a migration; add the module's interface to ARCHITECTURE.md; tune numbers in params modules.

### Phase A: people and their day

- [x] **M5-01 - Resource deposits and fish stocks**
  Goal: settlement placement and gathering have something to read.
  Acceptance: stone, clay, ore and salt deposits as a deterministic planet stage that follows geology and hydrology (`PLANET_GEN_VERSION` bumped; heights, water and climate bit-identical, so saved worlds keep every effigy and the player is not told of a loss); how much fish each sea region and lake can hold, a function of the planet that agrees with the habitat of the fish in M3-07; both in the `World` queries, the inspector and an overlay (nothing told under the fog); generation time and planet cache size before/after (20.6 MiB per planet now).
  Notes: these are the amounts at the start. What is left after mining and fishing is sim state and comes with M5-06. Terrain edits do not move deposits.
  Done (2026-12-24): see "Deposits and fish" in ARCHITECTURE.md. Copper, tin and iron are separate ores. Left for M5-06: how much of the fish can be caught (their masses are those of the thin M3-07 numbers, richest in deep water).
  Depends on: M4-06, whose open phone check does not block this.

- [x] **M5-02 - Person records and generator**
  Goal: every follower is somebody.
  Acceptance: pure `sim/people/` with the versioned person record (name, birth, family, body parts all healthy, traits, skills, likes, dislikes, relationships, three feelings, history facts); registries for traits and likes in which every entry names its effect; a seeded generator for a founding group with ancestors, kinship and feuds; bytes per person measured. Records are plain data with a check that believes nothing (types, ranges, caps, links to existing ids), ready for `readSave`; they enter the save with M5-03. Tests: determinism, consistent family trees, registry validation, cap on minor facts, broken records refused.
  Done (2026-12-24): see "People" in ARCHITECTURE.md. ~0.5 KB per person, ~97 KB for 150 with their dead.
  Depends on: M4-05.

- [x] **M5-03 - First settlement and stocks**
  Goal: a founding group arrives and lives somewhere.
  Acceptance: `sim/settlements/` group model (stage, home, members, stocks and flows for food, water and wood); the first group settles near the first effigy on a site valid for the `World` queries; it counts as controlled until M5-15 brings belief (M5-21 replaces this start); stocks and members in `SimView`. The group comes once an effigy stands and there is none yet, so saved worlds of M4 get one too. The site is inside the revealed area, clear of effigies, and land under it cannot be shaped (`occupied`, as for effigies). First new save fields: `SAVE_VERSION` 2 with a migration and a v1 fixture, people included; save size with 150 people measured (28 KB without). `recheckEffigies` gets its counterpart for a site that another planet version put in water. Effigies stay the source of faith until M5-15. Tests: site rules, conservation of stocks, determinism, a v1 save gets its group.
  Done (2026-12-25): see "Settlements" in ARCHITECTURE.md. Left for M5-06: what people gather is not yet taken from the land, nor does the land limit it. People grow older but nobody is born or dies before M5-13.
  Depends on: M5-01, M5-02, M3-30.

- [ ] **M5-31 - Settlement models from Sculta scripts**
  Goal: buildings and people have a shared look, made from small text scripts instead of hand-placed geometry.
  Acceptance: [Sculta](https://github.com/wrong-nebula/sculta) scripts and a shared palette in the repo for the trial models; a build-time script turns them into one merged mesh per model (position plus `tint` with glow, as `effigyGeometry()` makes) in a compact committed file, same input same bytes; no GLB loader and nothing of Sculta in the shipped bundle; at least a home, a storage building and four people of different age and look; a triangle limit per model documented in "Performance budgets" and checked by a test, with a cheaper far version for people (150 of them at 180 triangles would be 27k); added download size measured; screenshots in the game's own light. Ready to animate (owner, 2026-12-24): moving parts (arms, legs, head, a carried tool; flames, a sail) are separate parts in the script, and the merged mesh carries a part number per vertex with a pivot per part, so a vertex shader can move them without extra draw calls.
  Notes: Sculta is GPL-3.0, so it stays a development tool at a pinned version. It exports one mesh per material, z up and in metres. Trial of 2026-12-24: 17 models of 116-378 triangles; the bronze effigy has 360 and the straw one 378, against 136 for today's statue (16 may be drawn). Tokens for the same three models: 839 in Sculta, 1,037 in three.js, plus about 1,370 against 340 for the language reference and helpers, so it pays off only over many models or shapes that need cutting. Replacing the effigy statue is not part of this task. M5-04 (people) and M5-07 (buildings) draw the models; do this before them, or they use placeholders.
  The owner liked the trial models (2026-12-24). Their scripts are `sources.txt` of the owner's private artifact "Sculta model set" (https://claude.ai/artifact/SVnitaNbSztoBMiSucebW9); start from those.
  Depends on: no other task.

- [ ] **M5-04 - Follower movement and rendering**
  Goal: people are seen walking the world.
  Acceptance: paths that respect water, slope and terrain edits; positions interpolated between ticks; instanced low-poly people that vary by age and look, with a walk and an idle motion in the vertex shader, as the animals have (M3-08); work motions come with the activities (M5-06); hidden in fog; 150 people inside the triangle, draw-call and frame budgets, with a sim budget per tier added to ARCHITECTURE.md. People get a fixed share in "Triangle budget split", ahead of the plants (views reach 141k of 150k triangles now). Tests: paths avoid water, follow new edits, determinism at all time speeds.
  Notes: a tent on a sign stands for the settlement until people and buildings are drawn (`CAMP_PX` in `render/effigies.ts`); decide then from which distance it is still needed. The sim runs on the main thread, up to 1,000 ticks per second at 100x, and one tick costs 0.15 us today: step people at a fixed coarse interval, and plan paths on a coarse grid, since one exact height costs 1-2 us. Measure turning and shaping close up before and after ("Milestone 4 review").
  Depends on: M5-03, M3-30.

- [ ] **M5-05 - Needs and daily schedule**
  Goal: people have a day.
  Acceptance: hunger, thirst, rest, warmth and company; blocks for work, worship, free time and sleep following local dawn and dusk, with the clock-time fallback; needs can break the schedule, with the reason in `SimView`. Needs are saved with the person. Tests: winter and summer days, polar day and night, 100x agrees with 1x, save and resume in the middle of a day.
  Depends on: M5-04.

- [ ] **M5-06 - Activities, job choice and priorities**
  Goal: people choose sensible work.
  Acceptance: activity registry (forage, hunt, fish, cut wood, collect water, haul first) with yields, capacities used, skill, depletion and regrowth; job scoring by urgency, priority, skill, capacities and distance; one urgent target; `WildlifeModel.adjust` through a worker message applied at a fixed step. What was taken (animals, fish, wood) is saved: today wildlife starts again from the seed at every load, so hunted herds would be back after a reload. Tests: depletion survives save and resume, no idle worker while reachable work exists, reduced capacity changes output and job choice, determinism.
  Depends on: M5-05.

- [ ] **M5-07 - Building catalog, homes and construction**
  Goal: people build and live in houses.
  Acceptance: building registry (footprint, cost, era, needs, effects) with shelter, storage, water collector and woodcutter's camp; player placement with refusal reasons, by the rules of effigies (`check` before the command, fog before the ground, cost last); no shaping under buildings; construction as an activity; families assigned to homes, by default and by the player; home quality computed. Tests: placement rules, assignment, cost accounting.
  Notes: house children with their parents (`parents`), not by the name of their house: after a second marriage 4% live with no parent of their own house, and 3% are orphans.
  Depends on: M5-06.

- [ ] **M5-08 - Zones, presets and settlement controls**
  Goal: rule a settlement with one thumb.
  Acceptance: painted zones (farming, woodcutting, grazing, storage, no-go) respected by job choice; schedule and priority presets with overrides per person; controls shown by zoom level; every action works by touch at 412 x 860. Tests: zone rules, presets, a settlement whose menus are never opened stays fed in a normal year.
  Depends on: M5-07.

- [ ] **M5-09 - Person card, sheet and history**
  Goal: tap anyone and read their life.
  Acceptance: tap picks a person before the ground; card with name, age, job and current reason; swipe up for the full sheet described in DESIGN.md; facts turned into sentences only when shown; names are links; favourites. Tests: picking, sentence for every fact kind, readable on a phone.
  Depends on: M5-05; shows more as later tasks land.

- [ ] **M5-10 - Farming, herding, mining and weather**
  Goal: the remaining livelihoods exist and weather matters to people.
  Notes: the deposit overlay is softened at patch edges and its legend names only the two ends beside their colours (review of M5-01); choosing a mine needs exact cells and a legend with a name at every colour.
  Acceptance: farm building and crops from seasonal temperature, rain and fertility; herding, mining/quarrying and harvesting (reeds, clay) as registry entries; cold, storms and floods affect needs, work and buildings; winter needs stores. Tests: crop response by climate, flood damage, a year in three climates.
  Depends on: M5-08.

- [ ] **M5-11 - Phase A review**
  Goal: check that daily life is fun and affordable.
  Acceptance: phone test by the owner, measured costs, tuning, tasks for phase B adjusted.
  Depends on: M5-09, M5-10.

### Phase B: bodies, belief and the hand

- [ ] **M5-12 - Wounds, infection and healing**
  Goal: injuries change lives.
  Acceptance: wounds with severity, bleeding, cleanliness and infection; causes from work, animals and weather; healer activity and building; limb loss and prosthetics by era; capacities drive jobs. Tests: care improves survival, a lost limb changes job choice, rates over long runs match the design (common injuries, rare loss).
  Depends on: M5-11.

- [ ] **M5-13 - Mood, stress and relationships**
  Goal: people care about each other.
  Acceptance: mood from the listed sources with reasons; stress outbreaks by trait; friendships, grudges, births, deaths and grief; all shown in the sheet. Tests: every like and dislike has a measurable effect, no runaway stress spiral in a well-run settlement.
  Notes: keep to what `readPeople` requires (parents 16 or older, marriages mutual among the living, caps). The dead no living person's family or facts lead to have to be forgotten, or a long game grows without end; a parent is forgotten only together with the other (`parents` is both or none).
  Depends on: M5-11.

- [ ] **M5-14 - Notices and event slowdown**
  Goal: nothing important happens unseen.
  Acceptance: notices that jump to the place; serious events lower the time speed through the sim, with a setting to turn it off; favourites raise more notices; no flood of notices at 100x. Tests: which events trigger, rate limit, setting saved.
  Depends on: M5-12.

- [ ] **M5-15 - Love, fear, awe and faith**
  Goal: the god is known by deeds.
  Acceptance: feelings change through witnessed deeds and rumour, each change with a fact behind it; devotion derived as in DESIGN.md and used for control (60 / 40 rule); worship produces faith and replaces the M4-03 effigy rate; repeated miracles lose awe. Tests: loving, fearsome and awesome play each sustain faith, hysteresis of control, neglect creates doubters.
  Depends on: M5-13.

- [ ] **M5-16 - God identity**
  Goal: choose who you are.
  Acceptance: name and god, goddess or neither when a world is created; used in effigies, forms of address, prayers and history sentences; no effect on powers; saved. Tests: sentences for all three, migration of saves without an identity.
  Depends on: M5-15.

- [ ] **M5-17 - Healing and rain miracles**
  Goal: answer a prayer.
  Acceptance: heal and rain miracles that cost faith; prayers from urgent needs appear as notices; restoring a limb is very expensive; the feelings of witnesses follow. Tests: costs, reach and fog gating, effect on wounds and weather.
  Depends on: M5-12, M5-15.

- [ ] **M5-18 - The hand: lift, place and throw**
  Goal: pick people up and decide what happens.
  Acceptance: hold on a person lifts, as described in DESIGN.md, and never conflicts with holding on land for effigies; gentle set-down, job by workplace, throw with sim-computed flight and landing (damage, drowning, swimming home); children cannot be thrown; commands are plain data. Tests: gesture arbitration, deterministic flight, landing outcomes, child rule enforced in the sim.
  Depends on: M5-12, M5-15.

- [ ] **M5-19 - Altar and sacrifice**
  Goal: power at a price.
  Acceptance: altar building; sacrifice through the hand; faith burst with diminishing returns, fear in witnesses, grief and grudges in the family, permanent facts; refused for children in the sim. Tests: diminishing returns, reactions, child rule.
  Depends on: M5-18.

- [ ] **M5-20 - Doubt, flight and revolt**
  Goal: followers can turn on the god.
  Acceptance: visible warning signs, then hiding, fleeing, refusing worship and tearing down an effigy; each stage can be calmed by more than one kind of play. Tests: no revolt without earlier warnings, recovery paths, a well-run fearful settlement can last.
  Depends on: M5-15, M5-19.

- [ ] **M5-21 - Opening: the lone believer**
  Goal: the game starts with one worshipper and a village that does not believe yet.
  Acceptance: opening registry with this as its first entry and default, as described in "Openings" in DESIGN.md; a new world starts with a crude effigy outside a small neutral village whose people all have records, and one believer who built it; the first minutes teach tap, hand, miracle and time through that person, without a separate tutorial; faith from one worshipper pays for a first small miracle; losing the last believer is recoverable; existing saves are untouched. Tests: valid site and village over many seeds, determinism, the village can be won through love, fear or awe, no dead end after the believer dies.
  Depends on: M5-16, M5-17, M5-18, M5-20.

- [ ] **M5-22 - Phase B review**
  Goal: check that love and fear are both worth playing.
  Acceptance: phone test by the owner, measured costs, balance runs for each style, tasks for phase C adjusted.
  Depends on: M5-14, M5-19, M5-21.

### Phase C: settlements that run themselves

- [ ] **M5-23 - Days of supply and urgency**
  Goal: settlements know what they lack.
  Acceptance: urgency levels from days of supply and lost production, driving labour, risk, building order and prayer as in DESIGN.md. Tests: levels, reaction to a lost farm by its share of production.
  Depends on: M5-22.

- [ ] **M5-24 - Site planner and placement hints**
  Goal: one planner for the people and the player.
  Acceptance: site scores from the building registry; planner runs about once per game day; hints while placing; inspector row with the score terms. Tests: determinism, avoidance rules, cost per run.
  Depends on: M5-23.

- [ ] **M5-25 - Steward and autonomous settlements**
  Goal: the player chooses how much to run.
  Acceptance: toggle per settlement; overrides become directives the planner respects; autonomous settlements survive a normal year in each habitable climate. Tests: directives persist, survival runs over several seeds.
  Depends on: M5-24.

- [ ] **M5-26 - Catchments, relocation and nomads**
  Goal: people follow resources.
  Acceptance: catchment yields, moving with cost and hysteresis, notices for steward settlements, nomad bands on the same model. Tests: no flip-flopping, depletion leads to a move.
  Depends on: M5-25.

- [ ] **M5-27 - Many settlements and simulation LOD**
  Goal: a peopled planet that a phone can run.
  Acceptance: neutral settlements as aggregates with notable persons; records generated when control is gained; permanent records for controlled ones; far movement simplified; planning in a worker if measurements ask for it. Tests: promotion agrees with the aggregate, no person changes by leaving the view, budgets hold.
  Depends on: M5-25.

- [ ] **M5-28 - Settlements build effigies**
  Goal: the people extend the god's reach.
  Acceptance: devoted settlements plan and build effigies as buildings with labour and materials; the player can suggest a site; direct placement remains only for openings that start without an effigy. Tests: fog lifts on completion, devotion gate.
  Depends on: M5-25.

- [ ] **M5-29 - Waterborne disease**
  Goal: a village upstream can sicken one downstream.
  Acceptance: contamination from settlements carried along the river network; illness uses the body system; wells, distance and healers help. Tests: only downstream is affected, recovery.
  Depends on: M5-12, M5-27.

- [ ] **M5-30 - Milestone review**
  Goal: decide on M6.
  Acceptance: full loop played on a real phone; measured costs, save size and load time; M6 refined into concrete tasks.
  Depends on: all of M5.

## Milestone 6: Threats and disasters (outline)
- Volcano and terrain-affecting disasters (ash cools climate locally, lava edits terrain and rivers)
- Hostile settlements
- Power gating by faith
- Optional offline simulation setting

## Later layers (designed for, not scheduled)
- Trade, recruitable specialists, artifacts
- More openings (wanderers, forgotten god, blamed god, survivors, empty world)
Direction and structural decisions for these are in `docs/DESIGN.md` (societies from nomadic bands to civilizations, a data-driven building catalog, simulation LOD).
- Rival gods
- Eras and buildings beyond v1 (e.g. solar panels), from a data-driven catalog
- Technology, logistics, and automation
- Space: rockets, other planets, asteroid mining, colonies

---

## Maintenance and health checks (triggered, not scheduled)
Run one of these when its trigger fires, as its own PR, between milestone tasks.

- [ ] **H-01 - Test suite audit**
  Trigger: `npm test` takes more than ~60 s locally or CI takes more than ~10 min (2026-12-23, H-02: 1,228 tests in 108 files, ~41 s locally, CI 1.2-2.1 min: not fired).
  Acceptance: profile the slowest test files; share full-planet generations between tests through cached fixtures; replace duplicate full-planet tests with small synthetic fixtures; drop tests that only repeat others; keep coverage of every acceptance criterion; before/after wall time and test count in the PR.

- [x] **H-02 - Health check / audit**
  Trigger: the review of milestone 4.
  Acceptance: check the hard rules across the codebase; docs match the code; open "Left over" notes collected into tasks; dead code and unused exports removed; bundle sizes recorded.
  Done (2026-12-23): no hard rule was broken; ESLint now also covers `src/shared` and wall-clock and DOM globals. Unused code and ~290 needless exports removed. Repeated edits on one spot fold together; a load that times out no longer takes the save slot; heavy tests have a 30 s limit. ARCHITECTURE.md was brought up to date and cut from 407 to ~330 KB (measurement history is in the PRs and git). Bundle ~360 KB gzip, warning limit 1,000 KB.
  Collected from the notes up to M4-06: M3-26, M3-27, M3-28, M4-10. Phone measurements are in M1-10, M2-12 and M3-09; hunting's worker message is part of M5-06; snow and wet ground from the weather stay noted in "Weather".
  Dropped on purpose (too small to see, or realism beyond what play needs; add a task if it shows in play): foam seams where a river cuts a lake bank or two lakes meet; faint colour lines and the colour sawtooth on steep coasts; shore-tint squares around small islands at lod 0; straight stretches of plate-boundary coasts; winter-dry subtropics, monsoon strength and mountains that block wind; swell and currents of enclosed straits; lakes as a source of rain; cover that changes with the seasons; the one-time copy of the weather input at planet arrival; tree impostors and crown shapes per type; animals walking through trunks, their shadows and faint trails; leaves not falling from drawn crowns; pans stopping at 85 degrees; the 9-13 ms frame when an arrow overlay is first chosen; wind arrows dipping into high ground; ranking the plant budget by `plantDistanceBound`.

- [ ] **H-03 - Next health check / audit**
  Trigger: the next milestone review (M5 phase A), or when budgets or CI start failing often.
  Acceptance: as H-02: hard rules (what ESLint cannot see: heavy main-thread work), docs match the code and ARCHITECTURE.md has not grown back into a history, "Left over" notes newer than M4-06 collected into tasks, unused exports removed, bundle sizes recorded, H-01's trigger checked.

---

## Task template
```
- [ ] **Mx-yy - Title**
  Goal:
  Acceptance:
  Notes / dependencies:
```
