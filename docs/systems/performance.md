# Performance
Part of the [architecture index](../ARCHITECTURE.md). A section named in quotes ("Fog of war") that is not on this page is found through that index.

## Performance budgets: limits in CI, shares, measurements
The limits themselves are in ARCHITECTURE.md, "Performance budgets".

**Enforced in CI** (generous limits for slow runners): full planet generation (n = 128) in `tests/world/planet/generatePlanet.test.ts`; mean chunk build time (production 33 x 33 terrain chunk with skirt and colors, 4 chunks at each lod 0-6 through the synchronous builder) < 25 ms in `tests/world/chunkGenTime.test.ts` (~4 ms locally); LOD selection and the settled three.js scene <= 150k triangles and <= 150 draw calls over sampled camera states in `tests/world/quadtree.test.ts` and `tests/render/planetLod.test.ts`; terrain + ambient life + 150 people + animals + vegetation + the 2k reserve <= 150k triangles and <= 144 draw calls over sampled camera states with a synthetic dense forest and a crowd of 68 large groups in `tests/render/vegetation.test.ts` (M3-05, M3-08, M3-16).

**Triangle budget split (M3-05, camera-dependent since M3-06):** terrain first, capped at `terrainLeafCap(g)` = round(64 - 24 g) leaves (`LOD_MAX_LEAVES` 64 at orbit, `LOD_GROUND_MAX_LEAVES` 40 at the full ground view, `g` = the camera's ground blend: 0 at and above 1.5R, so orbit views are unchanged), passed to the selector as `LodView.maxLeaves` (the drawn cover and the build-ahead scale with it); then the ambient life's (M3-16) fixed 2,560 while the camera is within 480 m (else 0); then the effigies' statues (M4-02), at most 16 x 136 = 2,176 and only what still fits; then the buildings' (M5-05), at most 5,000 and only what is near enough (five huts, store and fire 2,244); then the people's (M5-04) share of at most 12,000, by need: the full or far version of everyone in range (~600 m on a phone), else 0; then animals (M3-08), at most `min(14k, 150k - 2k reserve - visible terrain - ambient - buildings - people)`; vegetation gets `min(90k, 150k - 2k reserve - visible terrain - ambient - buildings - people - animals)`. Last, the close-up shadows (M3-32, quality `high`, up to 420 m from the target by day) take a steady 1,600 (`SHADOW_TRIANGLES`, map and blobs) of what all of that, as drawn, leaves over, less if less is left: no plant goes for them. So in every camera state terrain <= cap x 2,304 triangles and the frame <= 150k triangles and <= cap + 8 + ~6 draw calls (up to 8 more with shadows); at the ground view the plants are guaranteed >= 150k - 2k - 2.6k - 5k - 12k - 14k - 40 x 2,304 = 22,280 triangles beside the largest settlement (39,280 elsewhere, ~3,000 trees; 14,000 more with no animals in sight; 2,176 less among 16 effigies), and in practice get 79-90k because many of the 40 chunks are outside the frustum.

**Triangles per settlement model** (M5-31, `triangleLimit` in `tools/models/pipeline.ts`, checked by the build and `tests/tools/models.test.ts`):

| Model | Limit | Now |
|---|---|---|
| Person, near | 180 | 124-172 |
| Person, far version | 48 | 38-42 |
| Home / storage | 320 each | 308 / 320 |
| Straw effigy | 280 | 264 |
| Campfire | 130 | 124 |
| Trial models, not drawn yet | 380 | 116-360 |

So 150 people cost at most 7.2k triangles in the far version, 27k if all were near: their share of 12,000 (M5-04) is all of them in the far version and about 40 in full. Five homes and a store are 1.9k.

**Latest measurements** (4-core VM, headless Chromium with SwiftShader or node 22, seed `deity`, n = 128; the only real phone so far is under "Real phones" below). Before/after tables of single tasks are in their pull requests.

| | |
|---|---|
| Whole frame by view: triangles, draw calls, main-thread work | see the table in "Milestone 4 review" (all within budget; turning and shaping close up go over 10 ms with the CPU slowed 4x) |
| Terrain and plants, desktop 1280 x 800 (deity forest): triangles / draw calls | 6R 32,258 / 15, 3R 133,634 / 59, 1.5R 124,418 / 55, 1.07R 146,644 / 42, ground view 111,121 / 32 |
| Chunk build, 33 x 33 + skirt, node | lod 2 ~3.7 ms, lods 4-6 3.3-4.9 ms, +0.8-1.6 ms where plants grow (lods 5-6); M3-25 (chunks along rivers, median of 7 runs, before / after): lod 4 4.8 / 4.6 ms, lod 6 4.5 / 4.6 ms, no change beyond the noise (its review measured 3.08 / 3.23 ms); in the app 10-17 ms per chunk with 3 workers on 4 cores |
| Ambient occlusion in chunk builds (M3-32, planet with land, node, median of 7, before / after) | lod 3 5.0 / 6.5 ms, lod 4 4.8 / 5.5, lod 5 5.9 / 6.3, lod 6 4.9 / 5.2, lods 0-2 the same; mean 5.5 / 6.0 ms |
| Close-up shadows (M3-32, phone 412 x 860, first village by day, quality low / high): triangles, draw calls | 14 m 120.6k, 32 / 121.8k, 36; 60 m 134.7k, 34 / 136.1k, 38; 130 m 97.9k, 34 / 99.3k, 38; 260 m 114.2k, 41 / 115.7k, 45; 380 m 120.3k, 42 / 121.8k, 46; from 420 m on and at night no difference. Plants are the same in all of them. Choosing the casters 0.1-0.8 ms per frame |
| The same while the camera turns once, zooms 60-220 m and moves 200 m (M3-32, village and thick wood, 412 x 860 and 860 x 412) | left for shadows 1.6k-82k from frame to frame; they use 1.2-1.9k; the reach of the map changes by at most 0.8 m in a frame; at most 147.9k triangles |
| Thick wood on a wide screen, 1376 x 860, 180 m (M3-32; plants and their fades the same) | low 137.6k triangles, high 139.0k; just after a jump of the camera up to 6.8k for shadows, of what is left, until their reach has settled |
| Worst sampled view of the budget test near the ground (thick synthetic forest, 150 people, 68 herds), low / high | 144.7k / at most 146.6k triangles, 46 / 50 draw calls; at least 3.3k left for shadows; the same plants |
| LOD: selection, cover and build-ahead per frame | 0.35-0.5 ms mean; edge morph 0.5-1.4 ms while turning, 0 when settled |
| Planet generation (worker, seeds 7 / deity / atlas) | 737 / 1,032 / 726 ms: tectonics 170-410, climate 230-280, hydrology 90-200, grid 25-140, currents 20-70, winds 25-47, vegetation 40-130, coasts 34-39, shelf 21-31; M5-01 adds deposits 65-95 |
| Terrain detail (worker) | 36-60 ms warm, 95-130 ms cold |
| Planet from the cache | worker 82-105 ms, request to result 185-250 ms |
| Main thread at planet arrival (`setPlanet` / weather start) | from the cache ~11 / 3-5 ms, once; freshly generated 95-195 / 8-11 ms, once, behind the loading box (measured in H-02, cause not looked into: M3-26) |

| People (M5-04, with a day since M5-05) | sim 0.03 ms per tick with 150, 0.08 in the busiest hour, longest 0.8-2.2 ms, 100 ticks 3 ms (longest 8-9.5), after a dab of land 0.9 ms at p90 and 2.4 at most, ground around a home 20-120 ms once, behind the loading box; drawing 0.1-0.2 ms per frame; 12 signs of talk (M5-47) 0.006-0.02 ms in node, ~0.06 in the app, 1 draw call, 24 triangles |
| Rain and lightning (M5-37) | main thread 0.002 ms with nothing there, 0.013 a shower, 0.04 with bolts, 0.17 all full (node); 1 draw call, 54 triangles a shower, 870 at most seen, 1,000 the limit; no worker |

**The weather over the village** (M5-36, headless Chromium, 4-core VM, 412 x 860, a storm and rain over 33-37 people): time runs at 10.0 ticks/s at 1x, 100 at 10x and 1,000 at 100x, so the wait for the hourly report does not show; worker ~0.01 ms per weather step more. Not measured on a phone.

**With huts and a day** (M5-05; as below, one run each, before -> after):

| View | Triangles / draw calls | Main thread, mean (max) | CPU slowed 4x |
|---|---|---|---|
| Village, 1.02R, still | 109,599 / 36 -> 110,287 / 38 | 1.7 (2.7) -> 1.9 (3.0) ms | 7.3 (10.6) -> 7.7 (13.0) ms |
| 1.06R, turning | not settled | 3.5 (7.7) -> 4.1 (9.9) ms | 11.0 (18.7) -> 10.8 (19.7) ms |
| 1.06R, shaping | 133,743 / 41 -> 135,407 / 42 | 3.3 (10.1) -> 3.3 (8.9) ms | 9.1 (13.5) -> 8.6 (12.1) ms |

The row "People" showed 0.03-0.05 ms per frame (0.01-0.02 before) and 0.1 while land was shaped; slowed 4x 0.1-0.33 (0.14-0.24 before).

**With people** (M5-04; phone viewport 412 x 860, the first settlement, two runs each, before -> after):

| View | Triangles / draw calls | Main thread, mean (max) | CPU slowed 4x |
|---|---|---|---|
| Village, 1.02R, still | 104,053 / 34 -> 109,700 / 36 | 1.6-2.0 (5.4) -> 1.7-1.8 (3.5) ms | 6.7-7.4 (10.9) -> 7.0-7.3 (11.4) ms |
| 1.06R, turning | not settled | 3.8-3.9 (10.0) -> 3.7-4.2 (15.1) ms | 10.0-11.4 (20.9) -> 11.6-12.4 (24.2) ms |
| 1.06R, shaping | 132,021 / 40 -> 133,163 / 40 | 2.9 (7.9) -> 3.1-3.2 (8.5) ms | 8.7-9.3 (13.6) -> 9.0-9.2 (13.7) ms |

The row "People" showed 0.01-0.03 ms per frame, and 0.16-0.19 while land was shaped at the village, one frame 2.6 ms: over 0.1 there, since the ground is looked at again; measured before what no edit changes was remembered (then up to 17 ms in one tick, now 2.4), and this machine draws so few frames that each holds a tick or more.

Frame rates from these runs say nothing about a real GPU: they are bound by the software rasterizer's fill rate. The first frames after a load take up to 104 ms (shader compile, first uploads), behind or just after the loading box.

**Real phones** (read off the FPS row by the owner; view and 1% low not noted):

| Phone | Date | Quality | FPS |
|---|---|---|---|
| Galaxy S26 Ultra (SM-S948U, 12 GB RAM, performance profile Standard) | 2026-12-26 | high | roughly 90-110 |

Well over the 60 FPS target, but this is a flagship: it says nothing yet about the mid-range phone the budgets are written for, so budgets and the `low` default on touch devices stay as they are (M2-12).

**Initial load** (H-02, 2026-12-23, gzip): `index.html` 0.5 KB, `index` 286 KB (958 KB minified; three.js is ~500 KB of it; M5-03 added 13 KB, mostly the people and their generator), `planetWorker` 40 KB, `chunkWorker` 28 KB, `wildlifeWorker` 17 KB, `weatherWorker` 12 KB: **~390 KB**, 7% of the 5 MB budget. M5-04 draws the settlement's models (11.6 KB with their decoder; the trial models would be another 12.6) and adds the walking: **313 KB** as Vite reports it against 290 before; M5-05 (needs, layout, buildings) **322 KB**. One file would have passed Vite's warning at 1,000 KB minified, so three.js, half of it and changed only by its updates, is a file of its own (`codeSplitting` in `vite.config.ts`): `three` 538 KB (133 gzip) and `index` 480 KB (180). `index.html` preloads both, so nothing waits longer, and after a release a returning player keeps three.js from the browser's cache. All of it is needed for the first frame, so the app itself stays one file. The warning is now at 700 KB per file: when it comes, look at what grew before raising it.

## Perf HUD (M1-08, `src/ui/perfStats.ts`, `src/ui/perfHud.ts`)
- `perfStats.ts` (pure, no DOM/three, tested): `FrameStats(capacity = 1200)` ring buffer of frame start time and main-thread work (`record(timeMs, workMs)`, O(1), allocation-free) with `summary(nowMs?) -> FrameSummary { fps, fpsLow1, worstFrameMs, workMeanMs, workMaxMs, frames }`: `fps` over the last `FPS_WINDOW_MS` 1 s; the rest over `LOW_WINDOW_MS` 5 s; "1% low" = 1000 / the 99th-percentile frame interval. `PERF_BUDGETS` (the list in [ARCHITECTURE.md](../ARCHITECTURE.md), "Performance budgets"), `perfRows(snapshot) -> PerfRow { label, value, level: 'ok' | 'warn' | 'over' }[]` (one per `PERF_ROW_LABELS`: FPS, Frame, Main thread, Triangles, Draw calls, Chunks, Workers, Chunk build, Sim, People, Weather, Heap, Planet gen), `parsePerfFlag(search)`, `heapMbFrom(performance)`. Levels: FPS over when the smoothed FPS or the 1% low is < 30, warn when the smoothed FPS is more than `FPS_TARGET_SLACK` 5 under 60; main thread over when the mean > 10 ms, warn when one frame is; triangles/draw calls/heap over their budgets; worst frame > 33 ms warn; chunks built on the main thread (no pool or fallback) warn.
- `PerfSnapshot extends PerfCounters { frame, heapMb | null, planet: { workerMs, totalMs, fromCache? } | null }` (M2-13: `fromCache` adds "(cached)" to the Planet gen row); `PerfCounters { triangles, drawCalls, chunks: { selected, drawn, cached, pending }, pool: { workers, inFlight, queued, built, meanBuildMs, usingFallback } | null, sim?: { tick, speed, stepMeanMs, stepMaxMs } | null }`, which `PlanetScene.perf` satisfies structurally; `main.ts` adds `sim`, the time speed and the per-frame cost of the sim driver + `setTime` + time widget over the last 5 s, from a second `FrameStats`; HUD row "Sim"; M2-10 adds `weather?: { step, stepMs, lagSteps } | null` from `WeatherSystem.stats`, row "Weather": mean step time in the worker and steps behind the sim, warn above 50 behind). M5-04 adds `people?: { count, rulesMeanMs, rulesMaxMs, thinkingMeanMs, thinkingMaxMs } | null`, row "People": settlements and steps, and apart from them the thinking, per frame, from `SimOptions.peopleMeter` (`src/ui/peopleMeter.ts`); warn over the people budget (0.1 ms mean at 1x, 1 ms faster, one frame over 3 ms).
- `PlanetScene` (render) gains option `onFrame(startMs, workMs)`, called at the end of every animation-loop callback with the time spent in it (input, LOD update, uploads, marker, `renderer.render` submit), and getter `perf -> PlanetScenePerf { triangles, drawCalls (renderer.info.render of the last frame), chunks: ChunkLodStats, pool: WorkerChunkBuilderStats | null }`.
- `perfHud.ts` (thin DOM): `createPerfHud({ counters, developer, visible?, menu, parent? }) -> PerfHud { frame(startMs, workMs), setPlanetTiming(workerMs, totalMs, fromCache?), snapshot(), toggle(visible?), visible, dispose() }`. Every frame is recorded (also while hidden, so the windows are full when opened); the DOM is rewritten at most every `PERF_HUD_REFRESH_MS` 250 ms and only while visible, by updating fixed text spans (no element churn). In developer mode only (M5-56): without it neither the toggle nor the key does anything. Layout: "Performance figures" in the menu, the panel at the left below the faith readout (monospace, `pointer-events: none`, wraps within `100vw - 210px` so it never reaches the 180 px overlay legend at the top right) and clear of the inspector bottom sheet. Toggles: the button, the backquote key (desktop), `?perf=1` to start visible. Values over budget are red, below target yellow.
- `main.ts` wires it: `onFrame -> hud.frame`, `counters: () => scene.perf`, planet timings from `requestPlanet`. **Debug hook**: with `?perf` only, `window.__deityPerf()` returns `hud.snapshot()` (read-only, a fresh object), for automated measurement (headless Playwright). M3-19 adds `window.__deityDebug` (also only with `?perf`): `orbit` (get/set the orbit state `{ yaw, pitch, distance, heading?, tilt? }`, to script rotations; heading / tilt M3-06), `camera()` (M3-06: `{ position, tilt, ground, clearanceM, near, far, leafCap }`) and `chunks() -> { stats, drawn, partial }` (the LOD stats and the keys drawn whole / in parts), through `PlanetScene.debug { orbitState, drawnChunkKeys(), partialChunkKeys() }`; nothing else is global. The Chunks row shows `+N parts` and `N holes` when non-zero (`PerfChunkStats.parts?`, `holes?`).

## The hand (M5-58, 2026-12-29)
"Can they stand here", node on the VM, seeds 1, 5, 6 and 10, a drag over 900 m in eight directions, a step of 6 m each time. While carrying it is asked at most eight times a second.

| | Before | Now |
|---|---|---|
| First time over a piece of ground, mean / worst | 0.46-0.78 / 5-26 ms | 0.31-0.42 / 4-6 ms per frame, unknown ground 20 cells a frame |
| Over ground already asked about, mean / worst | 0.20-0.37 / 1-2.6 ms | 0.01 / 0.5 ms |
| Finger and camera at rest | every 120 ms, and one pick a frame | once a second, no pick |

All the hand costs per frame in the app while somebody is carried (headless Chromium, 4 frames a second): 0.1 to 0.5 ms in the mean, at most 2.0; a second run by the reviewer had 0.3 to 1.35 ms, at most 3.2. A phone that drops frames far from home: lower `HAND.cellsAtOnce`.

**Trees (M5-59)**: same view, seed 6, 412 x 860, headless Chromium on the VM, medians of 10 samples in 2 runs, builds taking turns.

| | Before | Now | Now, 64 trees lying near |
|---|---|---|---|
| Main thread per frame, mean / worst | 2.6 / 4.5 ms | 2.5 / 3.8 ms | 2.4 / 3.5 ms |
| Sim step | 0.46 ms | 0.46 ms | 0.45 ms |
| Triangles / draw calls | 70,968 / 38 | 70,968 / 38 | 71,832 / 39 |

A tree that is lifted, let go or put back fills the instance buffers of the plants again, in one frame: 0.9 to 2 ms with 3,800 plants (deity). Which tree is under the finger is asked once for a press: 2 ms.

## Milestone 4 review (M4-06, 2026-12-23)
Played in headless Chromium (SwiftShader, 4-core VM, production build) at 412 x 860 with touch on five planets, and briefly at 1280 x 800 with a mouse. No real phone yet.

**Verdict:** the loop works from the opening to resume, and the save brings back the same world. It is enough to build M5 on. It is still thin: after the first effigy a player has little to do but wait.

**Works:** the hint, the question and the refusals explain themselves; the buttons used while playing are 44 px or more, and all but the three at the top are in reach of a thumb; shaping shows at once; pause holds the clock and the faith; reload goes on at the same tick, faith and camera.

**Open** (M4-08 closed the ones about the first minutes: raw fields, effigy cost, brush, controls, weather over the opening):
- Nights are very dark, close up almost black, and last half the time (M4-09).

**Pacing** (since M5-38; faith comes from worship, "Faith" in [god-powers](god-powers.md)): first to second effigy 13 to 15 min at 1x, 3 to 4 at 4x (with 6 faith per effigy and hour, M5-57, 5.6 min). A day of a founding group gives about 100 faith: five showers, or one more effigy. How speed and faith go together is asked in M5-41.

**Worship and prayers** (M5-38, node, 38 people, 6 days with a dry spell): 0.001 ms per tick on average (0.1 ms per frame at 100x), 0.01 at p99, longest 0.7; the whole tick is unchanged within the noise (0.10-0.12 ms). Main thread: the signs of prayers are part of the draw call of the talk signs, 2 triangles each, at most 2 a settlement; nothing on the cards when nobody prays. No worker. Save: under 0.2 KB per settlement. **With 152 people**, before -> after: `getView()` 2.7-2.9 -> 15-17 us on average (p99 40-44), of which a third went again when the end of the next worship was remembered (12.2-13.7 -> 8.6-11.1 in a second measurement); `worship.advance` 1.8 us per tick, 6.2 in a dry spell (longest 0.8 ms); the whole tick 35 -> 41 us, in a dry spell 54 -> 58.

| Measured on the finished loop | |
|---|---|
| Sim tick, effigies, faith, fog and edits (node 22) | 0.12-0.15 us with 1 to 300 effigies; 0.4-0.5 us with a new view |
| Placing an effigy / one dab, in the sim (median) | 0.17-0.23 ms / 0.03-0.04 ms |
| Sim, scene and UI updates per frame in the app, 1x / 100x | 0.13 / 0.45 ms |
| Fog upload | 48 KB per reveal in 6 calls, 0.1 ms or less on the main thread; GPU time not measured |
| Save | 24 KB fog + 40 bytes per edit + ~110 bytes per effigy; 0.1-0.5 ms on the frame that writes |
| Reading a save with 300 effigies: check / make the sim | 1.4 / 0.8 ms |
| Reload to playing, planet cached | 2.1 s |
| JS heap of the page (workers not included) | 55-76 MB; 114 MB just after a reload |
| Load, gzip | 359 KB in all, of which 262 KB main bundle |

| Phone viewport, one effigy | Triangles / draw calls | Main thread, mean (max) | The same with the CPU slowed 4x |
|---|---|---|---|
| 3R | 73,960 / 36 | 1.4 (2.3) ms | 5.8 (12.2) ms |
| 1.5R | 131,432 / 61 | 1.9 (4.3) ms | 7.7 (13.4) ms |
| Start, 1.3R, while the fog lifts | 115,281 / 55 | 1.8 (2.5) ms | 7.3 (9.9) ms |
| 1.06R, turning | not settled | 3.7 (8.4) ms | 11.9 (23.7) ms |
| 1.06R, shaping | 140,847 / 45 | 3.9 (11.8) ms | 14.7 (26.3) ms |
| Ground view | 101,566 / 30 | 1.8 (2.5) ms | 8.4 (21.0) ms |

Triangles, draw calls, heap and load are within budget. The slowed CPU is only a hint of a phone, but turning and shaping close up are then over the 10 ms: check them first, before M5 adds people. The first frames after a load take up to 104 ms, behind or just after the loading box. Frame rates say nothing here (software GL).

**To check on a real phone (owner):**
1. Frame rate with "Performance figures" shown (menu, top right): while turning low over a forest, and during a long stroke with Raise.
2. Hold on land: does the ring of powers come when meant, and never when turning the world?
3. Can you see enough at night, outdoors and indoors?
4. Is the wait for the second effigy at 1x too long, and do you reach for 100x?
5. Close the app in the middle of play, also by swiping it away, and open it again: same place, same land?
6. Can Raise and Lower be used with one thumb, in the hand you hold the phone in?
