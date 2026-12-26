# Roadmap

Rules: one task = one branch = one PR. Tick the box in the same PR and move the finished task to [archive/roadmap-done.md](archive/roadmap-done.md); what it leaves over for an open task goes into that task. Keep tasks small. If a task grows, split it and add the new tasks here.

A task named here that is not listed is finished (look its id up in the archive) or still far off ([roadmap/later.md](roadmap/later.md)).

Task format: `ID - Title` / Goal / Acceptance criteria / Notes.

## Next up
The order for "Continue, go ahead with N PRs" (see CLAUDE.md). Remove a task here when it merges and keep at least six listed.
1. M5-31 - Settlement models from Sculta scripts
2. M5-04 - Follower movement and rendering
3. M5-05 - Needs and daily schedule
4. M5-32 - Chronicle core
5. M5-33 - Witnesses, beliefs and feelings
6. M5-34 - Rumour
7. M5-35 - Small person card: what they believe and who told them
8. M5-36 - Weather the village feels
9. M5-37 - Rain and lightning
10. M5-38 - Worship, faith and first prayers
11. M5-39 - Power and the first two zoom ranks
12. M5-40 - The small opening
13. M5-41 - Phone test of the opening (**the owner's**; the next three do not wait for it, M5-06 does)
14. M3-32 - Close-up shadows and ambient occlusion
15. M3-33 - Mist and rim light
16. M5-42 - People at 100x: does thinking need a worker?
17. M5-06 - Activities, job choice and priorities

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

Rules for every task here: state the cost (worker ms, main-thread ms, draw calls, memory) and measure it against the budget it names; what people could still tell tomorrow goes into the chronicle ("The event record"), nowhere else; extend the save format with a migration; document the module on its page in `docs/systems/` and list its interface in ARCHITECTURE.md; tune numbers in params modules.

### Phase A: people, belief and a first opening
In playable slices (D-01): **1** people walk and live (M5-31, 04, 05); **2** they talk about you (M5-32 to 35: shape land near today's settlement and follow the story); **3** the small opening (M5-36 to 41); then daily work and building (M5-42, 06 to 11), in the order the phone test suggests. Design: [chronicle](systems/chronicle.md) and "Where people think" in [simulation](systems/simulation.md). "People budget" below means the table there.

M5-01 to M5-03 (deposits and fish, person records, first settlement) are done, see the [archive](archive/roadmap-done.md).

- [ ] **M5-31 - Settlement models from Sculta scripts**
  Goal: buildings and people have a shared look, made from small text scripts instead of hand-placed geometry.
  Acceptance: [Sculta](https://github.com/wrong-nebula/sculta) scripts and a shared palette in the repo for the trial models; a build-time script turns them into one merged mesh per model (position plus `tint` with glow, as `effigyGeometry()` makes) in a compact committed file, same input same bytes; no GLB loader and nothing of Sculta in the shipped bundle; at least a home, a storage building and four people of different age and look; a triangle limit per model documented in "Performance budgets" and checked by a test, with a cheaper far version for people (150 of them at 180 triangles would be 27k); added download size measured; screenshots in the game's own light. Ready to animate (owner, 2026-12-24): moving parts (arms, legs, head, a carried tool; flames, a sail) are separate parts in the script, and the merged mesh carries a part number per vertex with a pivot per part, so a vertex shader can move them without extra draw calls.
  Notes: Sculta is GPL-3.0, so it stays a development tool at a pinned version. It exports one mesh per material, z up and in metres. Trial of 2026-12-24: 17 models of 116-378 triangles; the bronze effigy has 360 and the straw one 378, against 136 for today's statue (16 may be drawn). Tokens for the same three models: 839 in Sculta, 1,037 in three.js, plus about 1,370 against 340 for the language reference and helpers, so it pays off only over many models or shapes that need cutting. Replacing the effigy statue is not part of this task. M5-04 (people) and M5-07 (buildings) draw the models; do this before them, or they use placeholders.
  The owner liked the trial models (2026-12-24). Their scripts are `sources.txt` of the owner's private artifact "Sculta model set" (https://claude.ai/artifact/SVnitaNbSztoBMiSucebW9); start from those.
  Depends on: no other task.

- [ ] **M5-04 - Follower movement and rendering**
  Goal: people are seen walking the world.
  Acceptance: paths that respect water, slope and terrain edits; positions interpolated between ticks; instanced low-poly people that vary by age and look, with a walk and an idle motion in the vertex shader, as the animals have (M3-08); work motions come with the activities (M5-06); hidden in fog; 150 people inside the triangle, draw-call and frame budgets, with the sim inside the people budget, 0.1 ms per frame at 1x. People get a fixed share in "Triangle budget split", ahead of the plants (views reach 141k of 150k triangles now). Tests: paths avoid water, follow new edits, determinism at all time speeds.
  Notes: a tent on a sign stands for the settlement until people and buildings are drawn (`CAMP_PX` in `render/effigies.ts`); decide then from which distance it is still needed. The sim runs on the main thread, up to 1,000 ticks per second at 100x, and one tick costs 0.15 us today: follow the seven points of "Where people think" from the start (positions as a function of the tick, steps spread over ticks, paths asked for ahead from an in-process `Thinker`, a "People" row in the perf HUD), and plan paths on a coarse grid, since one exact height costs 1-2 us. Measure turning and shaping close up before and after ("Milestone 4 review").
  Depends on: M5-03, M3-30.

- [ ] **M5-05 - Needs and daily schedule**
  Goal: people have a day.
  Acceptance: hunger, thirst, rest, warmth and company; blocks for work, worship, free time and sleep following local dawn and dusk, with the clock-time fallback; needs can break the schedule, with the reason in `SimView`. Needs are saved with the person. Until M5-07, places to be: a simple layout worked out from the settlement and not saved (a hut per house, the store, a fire), drawn with the M5-31 models and dry like the site. Tests: winter and summer days, polar day and night, 100x agrees with 1x, save and resume in the middle of a day.
  Notes: people budget; the layout costs at most 2 draw calls and 5k triangles, out of the plants' share. If it grows too large, the layout is a PR of its own.
  Depends on: M5-04, M5-31.

- [ ] **M5-32 - Chronicle core**
  Goal: one record of what happened, before anything reads it.
  Acceptance: `sim/chronicle/` as in "The event record" and "Forgetting": store, registry `EVENTS`, `record`, merging, daily sweep, caps; `Fact` and `FACTS` moved into it, histories and feuds hold event ids, the generator returns its events; effigies raised, land shaped and people settled are reported; `EventRecorded` signal; `SimView.chronicle`; saved packed, with a migration that turns old facts into events. Nothing to see yet. Tests: migration of a real older save (no fact lost, equal ones joined), merging of a stroke, sweep keeps what is referred to and clears dangling causes, ids and order deterministic, broken links refused.
  Cost: the chronicle's line of the people budget; size against "Size and cost".
  Depends on: M5-03.

- [ ] **M5-33 - Witnesses, beliefs and feelings**
  Goal: people make up their minds about what they saw.
  Acceptance: beliefs, `READINGS` and the reading function as in "Beliefs", with leanings of the traits (values come with M5-43); witnesses found in the tick of the event; feelings worked out from settled feelings and beliefs, devotion from those; caps and letting go; saved, old saves keep their feelings; a debug hook lists beliefs. Tests: the same deed read differently by a devout, a doubting and a harmed person; the reading never depends on the true author; repeats count less; sleepers; determinism at all speeds and across a save.
  Cost: the chronicle's line of the people budget (~10 us per event for 150 people).
  Depends on: M5-05, M5-32.

- [ ] **M5-34 - Rumour**
  Goal: stories spread and change.
  Acceptance: telling, trust, changed readings, growing stories and no circles, as in "Beliefs"; feuding houses hardly believe each other; numbers in params. Tests: half of a village of 36 knows a great deed within half a game day; a doubted or feuding teller fails; no chain has a circle over a long run; stories turn at a rate within set bounds over many seeds; 100x agrees with 1x.
  Cost: the chronicle's line of the people budget (~0.5 ms per game hour for 150, spread).
  Depends on: M5-33.

- [ ] **M5-35 - Small person card: what they believe and who told them**
  Goal: being misunderstood is a story, not a riddle.
  Acceptance: a tap picks a person before the ground; a card with name, age, what they are doing and why, devotion, and the belief that weighs most (reading, how sure, the reason, from whom); the name of the teller leads to that person, step by step to a witness or to someone who has forgotten; what truly happened stands beside it, unless its place is under the fog; the settlement's card says what the village believes, as shares; sentences are made when shown, for every event kind, reading and growth step. Tests: picking, a sentence for every combination, a chain to its end, nothing told from under the fog; readable at 412 x 860.
  Cost: main thread < 0.2 ms per frame while open, nothing while closed; no draw calls. The full sheet is M5-09.
  Depends on: M5-34.

- [ ] **M5-36 - Weather the village feels**
  Goal: nature does things the god can be praised or blamed for.
  Acceptance: the weather worker watches the settlements' cells and reports storm, rain and dry spell there, compared with what is normal for the place; reports enter the chronicle at a fixed tick and the sim waits for a late worker, not for a failed one ("How a system reports"); in a dry spell people bring home less water and grow thirsty (nobody dies of it yet), rain ends that. Tests: same events at 1x and 100x and with a slow fake worker, a failed worker does not stop the game, a storm read as wrath by some and as chance by others.
  Cost: worker < 0.05 ms per weather step; main thread nothing measurable; at 100x the wait must not show (time runs at 95 % or more of its speed).
  Depends on: M5-34.

- [ ] **M5-37 - Rain and lightning**
  Goal: two small miracles, one kind and one frightening, that look like nature.
  Acceptance: `CastMiracle` with `rain` and a new `lightning`, by touch at a revealed place, with cost, refusals and `Sim.check` like the others; rain is a local shower of its own in the sim (place, size, end; saved) that is drawn and eases thirst like natural rain, the weather model does not know it; lightning is one bolt with light and a scorched spot, it frightens but hurts nobody before M5-12; both in the chronicle with the right author. Tests: costs and refusals, both readings possible for each, ends of showers across a save; screenshots by day and night.
  Cost: at most 2 draw calls and 1k triangles from the 2k reserve; full-screen rain is the existing pass.
  Depends on: M5-36. Split from M5-17.

- [ ] **M5-38 - Worship, faith and first prayers**
  Goal: faith comes from people.
  Acceptance: worship hours give faith by the devotion of who prays, in whole units; this replaces the effigy rate of M4-03, but an effigy alone keeps a trickle, so that a world without people is not stuck; a founding group of today gives about what it had before; people with an urgent need pray for it (`Prayed`, open prayers, answered by a miracle, which names the prayer as its cause, or by nature, unanswered after a day, "Legends, prayers and notices"); the readout says where faith comes from. Tests: exact amounts at any speed, one believer's day of worship pays for one rain, prayers close and expire, an old save goes on.
  Cost: people budget. At 100x faith is still almost free ("Milestone 4 review"): do not solve it here, M5-41 asks the owner.
  Depends on: M5-37. Split from M5-15.

- [ ] **M5-39 - Power and the first two zoom ranks**
  Goal: growing in the world can be felt.
  Acceptance: `SimView.power` apart from faith and never spent, `rank` whisper or village; the rank sets how far the camera can rise (whisper: effigy, path and the smoke of the village; village: the whole village and its fields), with a soft stop and one clear moment when it opens; zoom reached is never taken back (highest rank saved); placing effigies opens with the village rank in worlds that start with an effigy; worlds saved before this and `?view=` keep the whole zoom. What raises power is **open**: use the sum of the adults' devotion / 100 as a trial, in params. Tests: ranks, no way back, old saves; the camera cannot pass the limit by pinch, wheel or a resumed view.
  Cost: none per frame beyond noise. The higher ranks are not part of this.
  Depends on: M5-38.

- [ ] **M5-40 - The small opening**
  Goal: a new world starts with one worshipper and a village that does not believe.
  Acceptance: opening registry with "the lone believer" as first entry and default: a crude effigy (the straw model of M5-31, small reveal) outside a village of 30-42 people who all have records, almost no devotion, and are not controlled; one believer who built it, with an event as the reason for believing and kin in the village; a dry spell that has begun; the camera starts low at the effigy; one line of text at a time leads to tap, prayer, rain and rumour; the village counts as won when its devotion first reaches 60. No dead end: if nobody believes any more, whoever doubts least starts to visit the effigy. The arrival of M5-03 stays for saved worlds. Tests: valid effigy, path and village over 100 seeds; determinism; scripted runs win the village by rain alone and by lightning alone; a player who does nothing does not win.
  Cost: people budget; triangles and draw calls of the start view within the split; loading < 0.3 s more on the VM.
  Depends on: M5-35, M5-36, M5-39. First form of M5-21.

- [ ] **M5-41 - Phone test of the opening**
  Goal: the owner plays it on a phone and decides what follows.
  Acceptance: a short list to play through (20 minutes); measured there: the perf HUD at whisper and village height, at 1x and 100x, with "People"; answers written into DESIGN.md: is being misunderstood fun and understandable, does the story spread at a good pace, what raises power, time speeds by rank or "skip until something happens", is attachment to people the first aim; "Next up" reordered (daily work M5-06, the hand and wounds M5-12 and M5-18, inner life M5-43, or a wider first village).
  Notes: needs the owner. M1-10, M2-12 and the phone parts of M3-09 and M4-06 can be done with it.
  Depends on: M5-40.

- [ ] **M5-42 - People at 100x: does thinking need a worker?**
  Goal: a number decides, not a feeling.
  Acceptance: a repeatable scene with 150 people, real paths and a made-up job choice of 15 kinds of work x 8 places per person and choice; production build, headless Chromium, 100x at the ground view, CPU slowed 4x, on a real phone too if M5-41 brought one. **Pass**: thinking takes <= 1.5 ms per frame on average and <= 4 ms in the longest frame, and people in all <= 4 ms and <= 8 ms: it stays in process. **Fail**: a task "Thinking in a worker" (a client behind `Thinker`, as for the wildlife) goes in before M5-06. Result in [performance](systems/performance.md) either way.
  Depends on: M5-34.

- [ ] **M5-06 - Activities, job choice and priorities**
  Goal: people choose sensible work.
  Acceptance: activity registry (forage, hunt, fish, cut wood, collect water, haul first) with yields, capacities used, skill, depletion and regrowth; job scoring by urgency, priority, skill, capacities and distance; one urgent target; `WildlifeModel.adjust` through a worker message applied at a fixed step. What was taken (animals, fish, wood) is saved: today wildlife starts again from the seed at every load, so hunted herds would be back after a reload. Tests: depletion survives save and resume, no idle worker while reachable work exists, reduced capacity changes output and job choice, determinism. Job choice is a request to the `Thinker`; people budget.
  Notes: left by M5-01: how much of the fish can be caught (their masses are those of the thin M3-07 numbers, richest in deep water). Left by M5-03: what people gather is not yet taken from the land, nor does the land limit it.
  Depends on: M5-05, M5-42.

- [ ] **M5-07 - Building catalog, homes and construction**
  Goal: people build and live in houses.
  Acceptance: building registry (footprint, cost, era, needs, effects) with shelter, storage, water collector and woodcutter's camp; player placement with refusal reasons, by the rules of effigies (`check` before the command, fog before the ground, cost last); no shaping under buildings; construction as an activity; families assigned to homes, by default and by the player; home quality computed; buildings replace the simple huts of M5-05. Tests: placement rules, assignment, cost accounting.
  Notes: house children with their parents (`parents`), not by the name of their house: after a second marriage 4% live with no parent of their own house, and 3% are orphans.
  Depends on: M5-06.

### Rest of phase A, phases B and C, milestone 6 and later layers
In full in [roadmap/later.md](roadmap/later.md): the rest of phase A is M5-08 to M5-11 (zones, the person sheet, farming, review), phase B is M5-12 to M5-22, M5-43 and M5-44 (bodies, belief and the hand), phase C is M5-23 to M5-30 (settlements that run themselves). Move a phase here when its first task gets near "Next up".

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
