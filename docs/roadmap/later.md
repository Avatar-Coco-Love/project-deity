# Later tasks
Open tasks that are not next, moved out of [ROADMAP.md](../ROADMAP.md) to keep it short. The rules at the top of the roadmap and those of milestone 5 apply here too. Read this when planning, or when a task from here gets into "Next up".

## Milestone 3: Breathtaking world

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
  Acceptance: grass near the camera at true scale and density, inside its own triangle share taken from the vegetation's (tufts are drawn 1.6 times too large there, shrubs 1.2 times, and no size may change while zooming near people, M5-65); frame budget test extended; before/after screenshots at the ground view.
  Notes: collected in H-02 from M3-05, M3-06 and M3-16. Done in M5-65: a plant around the camera or in its way is seen through (`sight.ts`).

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

- [ ] **M3-34 - Animals keep their size**
  Goal: animals do not grow and shrink against trees and people while zooming.
  Acceptance: one size at every height of the camera, as for people since M5-65; herds are still found from afar (the group dots there are, or a sign for each animal); taps still find them; budgets met. Tests: size by distance, taps.
  Notes: found in M5-65. `MAX_BOOST` and `MIN_ANIMAL_PX` in `render/wildlife/layer.ts`.

## Milestone 4: Fog of war and effigies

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

## Milestone 5: Followers and settlements

### Phase A, the rest

- [ ] **M5-42 - Does thinking need a worker?**
  Goal: a number decides, not a feeling.
  Acceptance: a repeatable scene with 150 people, real paths and a made-up job choice of 15 kinds of work x 8 places per person and choice; production build, headless Chromium, at the ground view at the fastest player speed (4x, M5-48), CPU slowed 4x, on a real phone too if M5-41 brought one. **Pass**: thinking takes <= 1.5 ms per frame on average and <= 4 ms in the longest frame, and people in all <= 4 ms and <= 8 ms: it stays in process. **Fail**: a task "Thinking in a worker" (a client behind `Thinker`, as for the wildlife) goes in before M5-06. Measure 100x too, for information: it is a test tool and decides nothing. Result in [performance](../systems/performance.md) either way.
  Depends on: M5-34.

- [ ] **M5-06 - Activities, job choice and priorities**
  Goal: people choose sensible work.
  Acceptance: activity registry (forage, hunt, fish, cut wood, collect water, haul first) with yields, capacities used, skill, depletion and regrowth; job scoring by urgency, priority, skill, capacities and distance; one urgent target; `WildlifeModel.adjust` through a worker message applied at a fixed step. What was taken (animals, fish, wood) is saved: today wildlife starts again from the seed at every load, so hunted herds would be back after a reload. Tests: depletion survives save and resume, no idle worker while reachable work exists, reduced capacity changes output and job choice, determinism. Job choice is a request to the `Thinker`; people budget.
  Notes: left by M5-01: how much of the fish can be caught (their masses are those of the thin M3-07 numbers, richest in deep water). Left by M5-03: what people gather is not yet taken from the land, nor does the land limit it. Left by M5-05: `Act.Work` and `Act.Haul` only look like work (out and back by turns); jobs replace them in `actForBlock`. Whoever can reach the store only by a detour longer than the path window (`PATH.marginCells`), such as around a river gap that an effigy has closed, finds no way and is visibly starving (1 of 273 cases): search again in a wider window, or let them move.
  Owner, 2026-12-29: cutting wood is seen: a tree is felled, cut up and hauled.
  Left by M5-59: a felled tree joins `SimView.trees.taken` (one saved list, 2,048 places) or gets a list of its own; people also haul the trunks that lie (`trees.lying`, `woodKg`); `Reading.Ease` (the god does our work) wants an effect on how much they work; trunks do not block paths yet.
  Depends on: M5-05, M5-42.

- [ ] **M5-49 - Goods have a place**
  Goal: what a settlement owns lies somewhere.
  Acceptance: goods are in a store, in a pile on the ground or carried by a person; `stocks` becomes the sum of them; gathering, hauling and using move real amounts between places; who has no room to store makes a pile; piles are merged and capped; what a dying person carried is left there. Saved, with a migration that puts today's stocks into one pile at the settlement's home. Tests: nothing is made or lost by moving, sums agree at every step, caps, old saves, determinism at all speeds.
  Cost: people budget; piles drawn in at most 1 draw call, with a share in "Triangle budget split"; save size stated.
  Notes: owner, 2026-12-26; "A grounded world" in DESIGN.md. Split from M5-06. From M5-59: a tree from the hand goes straight into `stocks` (`SettlementSystem.giveWood`), at `woodPlaceOf(layout)`; it should land in the pile there.
  Depends on: M5-06.

- [ ] **M5-07 - Building catalog, homes and construction**
  Goal: people build and live in houses.
  Acceptance: building registry (footprint, cost, era, needs, effects) with shelter, storage, water collector and woodcutter's camp; player placement with refusal reasons, by the rules of effigies (`check` before the command, fog before the ground, cost last); no shaping under buildings; construction as an activity; families assigned to homes, by default and by the player; home quality computed; buildings replace the simple huts of M5-05. A building has a fixed place, blocks paths and is built piece by piece ("A grounded world" in DESIGN.md) from goods carried to it; the state of every piece is saved (2 bits each) from the start; storage buildings hold the goods of M5-49. Drawn instanced, the piece states as instance data, so an unfinished or damaged building costs no extra draw call. Tests: placement rules, assignment, cost accounting (what went into the pieces is what left the stores), paths around buildings.
  Notes: house children with their parents (`parents`), not by the name of their house: after a second marriage 4% live with no parent of their own house, and 3% are orphans. Left by M5-05: `layoutVillage` is worked out anew when a house dies out or is founded, so huts may move then; built houses stay.
  Owner, 2026-12-29: the player and the people can also take a building down on purpose, and get part of its material back.
  Depends on: M5-31, M5-49.

- [ ] **M5-50 - Damage, collapse, salvage and repair**
  Goal: buildings can be lost piece by piece, and won back.
  Acceptance: as in "A grounded world" in DESIGN.md: four states per piece; damage by cause (storm and lightning first; other causes are entries in a table of cause and material); collapse by support, decided by the sim at a fixed tick, the fall as animation; the building's use follows its pieces; wreckage lies where it fell, is searched for salvage by the state of each piece, and rots in the end; salvage and repair are activities, nearest material first, with a priority per building; damage, collapse and rebuilding are events with their cause, so people credit and blame the god for them (a role `building` beside `house`, which means the family). A tap shows what is broken and what is missing for the repair. People inside get out in time. Tests: collapse follows the supports, salvage per state and never more than went in, storm and fire leave different wreckage, a village that lost every building shelters everyone again, caps on wreckage, save in the middle of a collapse, determinism at all speeds.
  Cost: nothing per frame while nothing breaks; a collapse < 1 ms in the sim; no draw call per building; wreckage inside the buildings' triangle share; save size stated.
  Notes: owner, 2026-12-26. If it grows too large, split it: damage and collapse first, then salvage and repair.
  Depends on: M5-07, M5-37.

- [ ] **M5-51 - Fire that spreads**
  Goal: one bolt can become the night everyone remembers.
  Acceptance: fire passes between pieces, and to buildings, piles and plants nearby, by material, dryness (`sky` of M5-36), wind and rain; it burns out by itself; people flee, fight it with water and save goods; rain puts it out, also the god's; burned stores lose what was in them. Tests: rain stops it, stone holds, a gap between houses helps, an upper limit on what burns at once, determinism at all speeds.
  Cost: people budget while burning, nothing otherwise; at most 1 draw call.
  Depends on: M5-50.

- [ ] **M5-08 - Zones, presets and settlement controls**
  Goal: rule a settlement with one thumb.
  Acceptance: painted zones (farming, woodcutting, grazing, storage, no-go) respected by job choice; schedule and priority presets with overrides per person; controls shown by zoom level; every action works by touch at 412 x 860. Tests: zone rules, presets, a settlement whose menus are never opened stays fed in a normal year.
  Owner, 2026-12-29: zones are drawn (pen, wood, field) and then worked, as in Necesse. The overrides per person are the callings of M5-78; no grid of persons and jobs.
  Depends on: M5-07.

- [ ] **M5-10 - Farming, herding, mining and weather**
  Goal: the remaining livelihoods exist and weather matters to people.
  Notes: the deposit overlay is softened at patch edges and its legend names only the two ends beside their colours (review of M5-01); choosing a mine needs exact cells and a legend with a name at every colour.
  Acceptance: farm building and crops from seasonal temperature, rain and fertility; herding, mining/quarrying and harvesting (reeds, clay) as registry entries; cold, storms and floods affect needs, work and buildings; winter needs stores. Tests: crop response by climate, flood damage, a year in three climates.
  Depends on: M5-08, M5-50 (storms and floods damage buildings by its rules; the flood is a new cause there).

- [ ] **M5-11 - Phase A review**
  Goal: check that daily life is fun and affordable.
  Acceptance: phone test by the owner, measured costs, tuning, tasks for phase B adjusted.
  Depends on: M5-09, M5-10, M5-51.

- [ ] **M5-60 - The written guide**
  Goal: whoever wants to read up can.
  Acceptance: a page in the menu whose entries appear once discovered (powers, needs, signs, the three feelings), short and plain; never opens by itself; saved. Tests: what unlocks each entry, readable at 412 x 860.
  Depends on: M5-45.

- [ ] **M5-67 - Valley, region and world: the higher ranks**
  Goal: the god who grows further sees further, up to the whole planet again.
  Acceptance: three more ranks in `RANKS`, `RANK.from` and `RANK_ZOOM.limitM`, each with its moment and something new to do there; thresholds from played worlds (what power several villages have). Until then a new world never shows more than the village's land once people live in it. Tests: as M5-39, a save of each rank.
  Notes: from M5-39. The rest is ready: the compass, the limit and the save take whatever ranks there are. Worlds from before M5-39 have the whole zoom for good (`rules.isZoomWhole`).
  Depends on: M5-41 (are the first two right), more than one village.

- [ ] **M5-66 - A reload keeps the angle of the view**
  Goal: the game opens again with the view it was left with.
  Acceptance: the player's tilt is saved with the camera (`saveSource` in `main.ts` keeps only place, distance and heading, so a reload goes back to the automatic tilt); older saves open as before. Tests: there and back, a save without it.
  Notes: found in M5-64; since then zooming keeps the tilt, so it differs from the automatic one more often.
  Depends on: M5-64 (done).

- [ ] **M5-61 - Mood by reputation**
  Goal: the player sees what kind of god they have been.
  Acceptance: light, mist and small things in the village follow its strongest feeling, slowly; the sim knows nothing of it; readable at night and on quality low; budgets met. Tests: which mood follows from which feelings, no flicker between two.
  Notes: "Mood follows reputation" in DESIGN.md. Shares mist with M3-33.
  Depends on: M5-41, M3-33.

- [ ] **M5-62 - First sound and voice**
  Goal: the world can be heard, and the believer speaks.
  Acceptance: the owner has decided on the kind of voice; wind, rain, thunder and the village fire; a voice with a prayer, its meaning as text; music by reputation if there is any by then; starts only after a touch, as phones demand, with volume and mute; loaded after the world, within the 5 MB of the first load; the game is complete without sound. Tests: what plays when, mute saved.
  Notes: needs the owner: audio files with a licence that allows publishing. "Sound and voice" in DESIGN.md.
  Depends on: M5-45.

### Phase B: bodies, belief and the hand

- [ ] **M5-12 - Wounds, infection and healing**
  Goal: injuries change lives.
  Acceptance: wounds with severity, bleeding, cleanliness and infection; causes from work, animals and weather; healer activity and building; limb loss and prosthetics by era; capacities drive jobs. Tests: care improves survival, a lost limb changes job choice, rates over long runs match the design (common injuries, rare loss).
  Notes: left by M5-38: if somebody can die here (else in M5-13), their open prayer must be closed with it.
  Depends on: M5-11.

- [ ] **M5-52 - Caught in the wreckage**
  Goal: a collapse puts lives at stake.
  Acceptance: people inside a collapsing building can be hurt or trapped, by the pieces that fall on them; the trapped live for a limited time and call for help; others drop their work and dig them out, kin and friends first; the god can help, with the hand once M5-18 is there (lifting wreckage off someone); a rescue and a death are events with readings. Tests: warning signs give most people time to get out, rescue in time saves, nobody stays trapped for ever, determinism at all speeds.
  Notes: owner, 2026-12-26. Lifting wreckage belongs to whichever of this task and M5-18 comes second.
  Depends on: M5-12, M5-50.

- [ ] **M5-13 - Mood, stress and relationships**
  Goal: people care about each other.
  Acceptance: mood from the listed sources with reasons; stress outbreaks by trait; friendships, grudges, deaths and grief; all shown in the sheet. Tests: every like and dislike has a measurable effect, no runaway stress spiral in a well-run settlement; a dead person and an event that only name each other both go, and over 100 game years the numbers of the dead and of events level off.
  Notes: keep to what `readPeople` requires (parents 16 or older, marriages mutual among the living, caps). The dead have to be forgotten, or a long game grows without end, by the sweep in "Forgetting" on the chronicle page: marked from the living, never from the dead themselves; a parent is forgotten only together with the other (`parents` is both or none). A death closes the open prayer of the dead (M5-38), if M5-12 has not done it.
  Owner, 2026-12-29: courtship, births and growing up are M5-73.
  Depends on: M5-11.

- [ ] **M5-63 - The bond passes on**
  Goal: the story goes on when the believer dies.
  Acceptance: the bond is saved as one person's id; at their death it passes to a living child, whose feelings stay their own; without one the player is asked to choose among those whose devotion reaches a threshold (in params), may take their time, and the world does not wait; if nobody reaches it, whoever doubts least finds the god after a while; the passing is an event people tell; guidance, favourite and the way back of the camera follow the new one. Tests: child, choice, nobody, a save while the choice is open, determinism.
  Notes: owner, 2026-12-27; "The one who finds you" in DESIGN.md, with the open questions to settle here.
  Depends on: M5-13, M5-45.

- [ ] **M5-14 - Notices and event slowdown**
  Goal: nothing important happens unseen.
  Acceptance: notices that jump to the place; serious events lower the time speed through the sim, with a setting to turn it off; favourites raise more notices; no flood of notices at 100x. Tests: which events trigger, rate limit, setting saved.
  Depends on: M5-12.

- [ ] **M5-15 - Control, neglect and three ways to rule**
  Goal: the god is known by deeds, and what people feel decides who rules.
  Acceptance: devotion used for control (60 / 40 rule of DESIGN.md, also for a village won in M5-40); settled feelings fade, so neglect creates doubters; the balance of love, fear and awe with all miracles there are by then. Tests: loving, fearsome and awesome play each sustain faith, hysteresis of control, neglect creates doubters, repeated miracles lose awe over a long run.
  Notes: done before it: feelings from witnessed deeds and rumour, each with its event (M5-33, M5-34), faith from worship (M5-38). Left by M5-40: `Settlement.won` never goes back to null, and the repeated wonder that counts against itself (`DOUBT.same`) works only until the village is won.
  Depends on: M5-13, M5-34, M5-38.

- [ ] **M5-16 - God identity**
  Goal: choose who you are.
  Acceptance: name and god, goddess or neither when a world is created; used in effigies, forms of address, prayers and history sentences; no effect on powers; saved. Tests: sentences for all three, migration of saves without an identity.
  Depends on: M5-15.

- [ ] **M5-17 - Healing, and prayers that conflict**
  Goal: answer a prayer.
  Acceptance: a heal miracle that costs faith; restoring a limb is very expensive; prayers also for the sick and wounded and out of hunger, shown as notices, and able to conflict (rain for one, dry weather for another); the feelings of witnesses follow from what they believe; the rain of M5-37 counts for fields (M5-10) and rivers if playing asks for it. Tests: costs, reach and fog gating, effect on wounds and weather.
  Notes: rain and lightning are M5-37, the first prayers M5-38.
  Depends on: M5-12, M5-15, M5-38.

- [ ] **M5-18 - The hand: lift, place and throw**
  Goal: pick people up and decide what happens.
  Acceptance: hold on a person lifts, as described in DESIGN.md, and never conflicts with holding on land, which opens the ring of powers (M5-55; today a person counts as the ground they stand on); gentle set-down, job by workplace, throw with sim-computed flight and landing (damage, drowning, swimming home); children cannot be thrown; commands are plain data. Tests: gesture arbitration, deterministic flight, landing outcomes, child rule enforced in the sim.
  Notes: lifting and setting down gently are M5-58, trees M5-59 (both done; rocks are left, and need an id as trees have one). From M5-58: whoever adds a death that can meet somebody who is lost must end `Settlement.lost` with it, or `readLost` refuses the save. Somebody carried in or behind a hut is hidden by it.
  Depends on: M5-12, M5-15, M5-58.

- [ ] **M5-19 - Altar and sacrifice**
  Goal: power at a price.
  Acceptance: altar building; sacrifice through the hand; faith burst with diminishing returns, fear in witnesses, grief and grudges in the family, permanent facts; refused for children in the sim. Tests: diminishing returns, reactions, child rule.
  Depends on: M5-18.

- [ ] **M5-20 - Doubt, flight and revolt**
  Goal: followers can turn on the god.
  Acceptance: visible warning signs, then hiding, fleeing, refusing worship and tearing down an effigy; each stage can be calmed by more than one kind of play. Tests: no revolt without earlier warnings, recovery paths, a well-run fearful settlement can last.
  Depends on: M5-15, M5-19.

- [ ] **M5-21 - Opening: the lone believer, complete**
  Goal: the small opening of M5-40 becomes the full one of "Openings" in DESIGN.md.
  Acceptance: the first minutes (M5-45: tap, prayer, miracle, rumour, time) also teach the hand, through the believer and without a separate tutorial; kin and people who mock are felt in what they do; the name and nature of the god (M5-16) are part of it; the village can be lost again and can turn on the god (M5-20); losing the last believer by death is recoverable; existing saves are untouched. Tests: the village can be won through love, fear or awe, no dead end after the believer dies, valid over many seeds.
  Notes: registry, site, records, believer, dry spell and winning are M5-40, the hints M5-45. Left by M5-40: whoever doubts least takes the believer's place in prayer, but `SimView.believer` stays the first one. Found in M5-59 (older than it): at the first look of seed 8 the hour of worship is already over for the believer (`shiftOf`), who strolls instead of praying at the effigy; one of the seeds 1 to 40.
  Depends on: M5-16, M5-17, M5-18, M5-20, M5-45.

- [ ] **M5-22 - Phase B review**
  Goal: check that love and fear are both worth playing.
  Acceptance: phone test by the owner, measured costs, balance runs for each style, tasks for phase C adjusted.
  Depends on: M5-14, M5-19, M5-21, M5-43, M5-44, M5-52.

- [ ] **M5-43 - Inner life: values, turning points and dreams**
  Goal: a deed can change who someone is.
  Acceptance: as in "Memories, inner life and dreams" on the chronicle page: about eight values, each with its effect on readings; turning points that change a trait, as events with a cause; one dream per person that leads to prayers and can come true or be lost; all on the person sheet; saved people get theirs from seed and id. Tests: every value changes a reading, a rescued child can turn devout and never holds opposites, limits per life, migration.
  Cost: within the people budget; ~40 bytes per person.
  Owner, 2026-12-29: people learn from what the god does, as in Black & White. From M5-59: who reads gift after gift as `Reading.Ease` could turn lazy for good.
  Depends on: M5-09, M5-13, M5-38.

- [ ] **M5-44 - Legends and customs**
  Goal: old deeds become what a village is.
  Acceptance: legends as in "Legends, prayers and notices" on the chronicle page, told in the wording most people hold, also when it is wrong; children grow up with them; at least one custom that follows from a legend (a yearly feast that costs a day's work and gives faith); a list on the settlement's card, each with the truth beside it. Tests: threshold, cap, beliefs replaced without a jump in feelings, custom tied to its legend.
  Cost: within the people budget, once per season; < 1 KB per settlement.
  Owner, 2026-12-29: art shows real events of the chronicle, as in Dwarf Fortress.
  Depends on: M5-13, M5-15.

- [ ] **M5-79 - The camp fire's light up close**
  Goal: zooming in and out on a fire at night looks right.
  Acceptance: the pool of light stays round the fire from 120 m to the nearest view, at any tilt and heading, with no hard edge; flame and stones stay readable close up; the halo is not cut by the ground. Tests: the projection as a GLSL function run by `tests/render/glslEval.ts` for a tilted camera at 35, 16 and 8 m (`w` is the view depth, corners behind the camera keep `w < 0`).
  Notes: seen by the owner on a phone, reproduced 2026-12-29. Cause: `GLOW_VERTEX` in `src/render/buildings.ts` divides by `c.w` itself and outputs `w = 1`, and moves corners behind the camera to (2,2,2); right for a flat sprite, wrong for the tilted 14 m pool, which slides off below 35 m and is gone below about 14 m. Fix: `gl_Position = vec4(c.xy + position.xy * iPos.w / uHalfViewport * c.w, near.z / iGlow.y, c.w)` without the `c.w <= 0.0` test. Tried: it holds from 120 to 8 m, but then the depth lift `max(0.5, 1 - 4/d)` meets the near plane at 8 m (a floor of 0.85 for the pool helped), and pool and halo together are too bright below 25 m. The halo cut at 16-24 m is a second fault, probably that same lift. The beacon of an effigy uses a flat sprite and should be fine (not looked at).
  Depends on: M5-31.

### Animals, effigies and borrowed ideas (2026-12-29)
Design: "Animals, effigies and what we borrow" in DESIGN.md. The order against the phases above is set when Phase A is reviewed.

- [ ] **M5-69 - Herds that react**
  Goal: animals notice what happens near them.
  Acceptance: scares (lightning, hunters, predators, the hand) reach the worker as messages applied at a fixed step; the herd flees from them and calms down; herds visit water; each herd grows bolder or shyer by how it is treated. Tests: flight away from the scare, calming, determinism, village radius still kept.
  Left by M5-68: `HerdState` (`sim/wildlife/rest.ts`) is where a new state goes, it reaches the drawing in `HerdSnapshot.states`; what the player or people do reaches the worker as the `villages` message does, in force from the step after the tick. Birds at rest on the ground are not drawn.
  Depends on: M5-68 (done).

- [ ] **M5-70 - Animals in the hand**
  Goal: lift one animal, and it is that one.
  Acceptance: a hold on an animal lifts the one under the finger, by the rules of M5-58; it becomes a saved, capped individual only while held, kept, named or in a story; the herd is one smaller (`WildlifeModel.adjust`), also after a load; set free near its kind it joins the herd again; a named animal has a history. Tests: identity, counts, caps, saves, determinism.
  Notes: what the hand holds is a union (`Held` in `sim/hand/held.ts`, `Lifted` in `ui/liftFlow.ts`): an animal is a third kind of it.
  Depends on: M5-69, M5-06 (saved `adjust`).

- [ ] **M5-71 - Pens, butcher and offerings**
  Goal: where an animal is set down gives it a meaning.
  Acceptance: pen (livestock, bred and fed), butcher (food in the store) and altar (an animal offering: faith with diminishing returns, less than a human one); set down at a hungry home it is a gift; prayers may ask for an offering; witnesses read each by who they are. Tests: each target, goods counted once, reactions.
  Depends on: M5-70, M5-07, M5-10 (herding), M5-19 (shares its altar; whichever comes first builds it).

- [ ] **M5-72 - Design your effigy**
  Goal: the effigy looks like the god the player wants to be.
  Acceptance: registry of parts by category (body, head, pose, material, what it holds, aura); a screen with a turning preview, usable with one thumb; some parts free, others unlocked by deeds, with the reason shown; saved; no effect on powers; raised effigies take the design. Tests: registry, unlocks, saves without a design, triangle and draw budgets.
  Depends on: M4-02. Could come early; M5-16 adds god or goddess.

- [ ] **M5-73 - Courtship and families**
  Goal: people find a mate and raise children.
  Acceptance: courtship from bonds, likes and closeness over days, seen in the world; marriage as an event; no close kin (`closeKin`), nobody under age, no marriage across a feud without a story; pregnancy, birth and growing up; the group neither dies out nor explodes. Tests: rules, population over 100 game years.
  Depends on: M5-13, M5-07.

- [ ] **M5-74 - Overlays of life, and why**
  Goal: the player understands land and people at a glance.
  Acceptance: overlays for warmth, water, food, belief and fear, one at a time, with a legend; every problem of a person or settlement leads by tap to its cause. Tests: values against the sim, legend, readable on a phone.
  Depends on: M5-06.

- [ ] **M5-75 - Newcomers and rare nights**
  Goal: the unexpected comes when conditions are right.
  Acceptance: a registry of visitors with conditions (room, food, reputation) who may stay; a registry of rare nights that change a rule until dawn, announced by the sky. Tests: conditions, seeded determinism, caps.
  Depends on: M5-11.

- [ ] **M5-76 - Glimpses at the edge of the fog**
  Goal: a reason to push the fog back.
  Acceptance: now and then something of worth shows as a glint or shape just beyond the reach, true to what lies there. Tests: only real things, spacing, determinism.
  Depends on: M5-11.

- [ ] **M5-77 - Barren land turns green**
  Goal: the player sees the land change through them.
  Acceptance: rain and care over time move barren ground through visible stages of growth, saved within a cap; neglect lets it fall back. Tests: stages, caps, saves, chunk budgets.
  Depends on: M5-10, M4-07.

- [ ] **M5-78 - Callings and commandments**
  Goal: rule by faith, not by menus.
  Acceptance: a calling or a forbidden job given to a person from their sheet, weighed in job choice; a registry of commandments (food, work, worship, fasting), at most three at a time; obedience by devotion; who breaks one has a reason that is shown, and guilt; keeping and breaking are events that others witness and judge; saved. Tests: obedience at low and high devotion, hunger breaks a food rule, no village starves by a commandment without warning, cap, saves, determinism.
  Notes: "Callings and commandments" in DESIGN.md. Look at real jobs in play (M5-06) before deciding on more control.
  Depends on: M5-08, M5-15.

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
  Acceptance: neutral settlements as aggregates with notable persons; records generated when control is gained; permanent records for controlled ones; far movement simplified; goods and the state of buildings agree with the aggregate when one looks closer; planning in a worker if measurements ask for it. Tests: promotion agrees with the aggregate, no person changes by leaving the view, budgets hold.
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
- More openings (wanderers, forgotten god, blamed god, survivors), each with one effigy and one believer
Direction and structural decisions for these are in `docs/DESIGN.md` (societies from nomadic bands to civilizations, a data-driven building catalog, simulation LOD).
- Rival gods
- Eras and buildings beyond v1 (e.g. solar panels), from a data-driven catalog
- Technology, logistics, and automation
- Space: rockets, other planets, asteroid mining, colonies
