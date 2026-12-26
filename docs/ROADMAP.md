# Roadmap

Rules: one task = one branch = one PR. Tick the box in the same PR and move the finished task to [archive/roadmap-done.md](archive/roadmap-done.md); what it leaves over for an open task goes into that task. Keep tasks small. If a task grows, split it and add the new tasks here.

A task named here that is not listed is finished (look its id up in the archive) or still far off ([roadmap/later.md](roadmap/later.md)).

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

## Milestone 1: Rotatable procedural planet
9 tasks done; goal, design notes and finished tasks are in the [archive](archive/roadmap-done.md). Open:

- [ ] **M1-10 - Milestone review**
  Goal: measure and decide.
  Acceptance: real-device performance notes added to `docs/systems/performance.md`; budgets adjusted with evidence; M2 tasks refined based on findings.

## Milestone 2: Living planet (world before people)
12 tasks done; goal, design notes and finished tasks are in the [archive](archive/roadmap-done.md). Open:

- [ ] **M2-12 - Real-device measurements**
  Goal: check the M2 budgets on real hardware.
  Acceptance: real-device planet generation time and frame budget notes in `docs/systems/performance.md` (worker and total generation time, main-thread frame work and FPS while rotating, at the surface, with weather on); budgets or generation stages adjusted with evidence.
  Notes: needs a physical mid-range phone; can be done together with M1-10. Once M3-31 is in, compare quality low and high and decide what phones start on. The IndexedDB cache exists since M2-13: measure both a cold start (`?cache=0`) and a return visit (cache hit), (the 3 s target is no longer a hard limit since 2026-12-21: generation runs behind the loading overlay; record the times and check the overlay's progress feels right). Also measure (from M3-23 and earlier reviews): edge-morph uploads while rotating (bytes and buffer calls per frame), height samples per drag event (~380 for 100 px), wind and current arrow builds while zooming, the sun disc on a 16-bit mediump GPU, and the lighting of plants close up there (their facet normal is highp since M3-23).

## Milestone 3: Breathtaking world
27 tasks done; goal, design notes and finished tasks are in the [archive](archive/roadmap-done.md). Each task keeps the M1/M2 rules: pure world/sim data from the seed, generation in workers, budgets met, seam-free across cube faces. Open:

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

- [ ] **M3-09 - Milestone review**
  Goal: check the world is worth exploring and decide on M4.
  Acceptance: visual and performance pass on a real phone (with M1-10 and M2-12 if not done yet); screenshots of several seeds in the README; generation time and frame budgets updated with measurements; M4 tasks re-checked against the new world queries.

## Milestone 4: Fog of war and effigies
6 tasks done; goal, design notes and finished tasks are in the [archive](archive/roadmap-done.md). Open:

- [ ] **M4-06 - Milestone review**
  Goal: check the loop on a phone and decide on M5.
  Acceptance: play the M4 loop on a real phone (place effigies, reveal, spend faith, raise land, close and resume); notes and measured costs (fog texture upload, effigy system per tick, save size and save/load time) in `docs/systems/performance.md`; M5 tasks refined into concrete tasks.
  Done (2026-12-23): everything but the phone. The loop played in headless Chromium, measured, three small bugs fixed, M5-01 to M5-07 sharpened. See "Milestone 4 review" in ARCHITECTURE.md.
  Still open: the owner's check on a real phone (the list is in that section). It does not block M5; what it finds becomes tasks.

- [ ] **M4-07 - Water and climate follow edited land**
  Goal: big changes of the land matter to the water and the weather over them.
  Acceptance: decide and build what is re-derived from the terrain edits (`SimView.terrainEdits`), off the main thread and without a hitch while shaping: rivers that find a new way or are dammed, lakes that fill or drain, coast and ocean cells (raised sea floor keeps its sea biome, coast fields and lack of plants today), rain shadow, biomes, vegetation cover and wildlife habitat; edits near water no longer held back (`EDITED_GROUND`) where the water can follow; deterministic, and valid for a loaded save.
  Depends on: M4-04, M4-05. Not urgent: only worth it if playing shows that players miss it.

- [ ] **M4-09 - Nights the player can read**
  Goal: night looks like night, and one can still play.
  Acceptance: land, water, fog and effigies can be told apart at midnight from orbit and at ground level on a phone screen; day, dusk and dawn unchanged; no extra draw calls. Before/after screenshots.
  Notes: found in M4-06, on screenshots only. Wait for the owner's look at a real phone.

- [ ] **M4-10 - Long shaping does not pile up edits**
  Goal: a player can shape a coast for an hour without reaching the cap or slowing the chunks there.
  Acceptance: strokes that go back and forth over an area no longer grow the edit list without end (H-02 fixed this for one spot only); the ground the player sees never jumps when edits are merged; old saves load; chunk build time and edit count for a scripted long session before/after.
  Notes: found in M4-05 and H-02. The cap is 2,048 edits.

---

## Milestone 5: Followers and settlements
Depends on: Milestone 4.
Goal: a small settlement of named people whose days, bodies, beliefs and histories make stories, ruled through love, fear or awe.
Design: "Settlements: control, planning and survival" and "People, daily life and the god's character" in `docs/DESIGN.md`.

Rules for every task here: state the cost (worker ms, main-thread ms, draw calls, memory) and measure it; extend the save format with a migration; document the module on its page in `docs/systems/` and list its interface in ARCHITECTURE.md; tune numbers in params modules.

### Phase A: people and their day

M5-01 to M5-03 (deposits and fish, person records, first settlement) are done, see the [archive](archive/roadmap-done.md).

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
  Notes: left by M5-01: how much of the fish can be caught (their masses are those of the thin M3-07 numbers, richest in deep water). Left by M5-03: what people gather is not yet taken from the land, nor does the land limit it.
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

### Phases B and C, milestone 6 and later layers
In full in [roadmap/later.md](roadmap/later.md): phase B is M5-12 to M5-22 (bodies, belief and the hand), phase C is M5-23 to M5-30 (settlements that run themselves). Move a phase here when its first task gets near "Next up".

---

## Maintenance and health checks (triggered, not scheduled)
Run one of these when its trigger fires, as its own PR, between milestone tasks.

- [ ] **H-01 - Test suite audit**
  Trigger: `npm test` takes more than ~60 s locally or CI takes more than ~10 min (2026-12-23, H-02: 1,228 tests in 108 files, ~41 s locally, CI 1.2-2.1 min: not fired).
  Acceptance: profile the slowest test files; share full-planet generations between tests through cached fixtures; replace duplicate full-planet tests with small synthetic fixtures; drop tests that only repeat others; keep coverage of every acceptance criterion; before/after wall time and test count in the PR.

H-02 (health check after M4) and H-04 (docs split: small core, system pages, archive; 2026-12-26) are done, see the [archive](archive/roadmap-done.md).

- [ ] **H-03 - Next health check / audit**
  Trigger: the next milestone review (M5 phase A), or when budgets or CI start failing often.
  Acceptance: as H-02: hard rules (what ESLint cannot see: heavy main-thread work), docs match the code and ARCHITECTURE.md and the pages in `docs/systems/` have not grown back into a history, "Left over" notes newer than M4-06 collected into tasks, unused exports removed, bundle sizes recorded, H-01's trigger checked.

---

## Task template
```
- [ ] **Mx-yy - Title**
  Goal:
  Acceptance:
  Notes / dependencies:
```
