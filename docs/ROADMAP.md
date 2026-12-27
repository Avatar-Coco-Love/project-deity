# Roadmap

Rules: one task = one branch = one PR. Tick the box in the same PR and move the finished task to [archive/roadmap-done.md](archive/roadmap-done.md); what it leaves over for an open task goes into that task. Keep tasks small. If a task grows, split it and add the new tasks here.

A task named here that is not listed is finished (look its id up in the archive) or still far off ([roadmap/later.md](roadmap/later.md)).

Task format: `ID - Title` / Goal / Acceptance criteria / Notes.

## Next up
The order for "Continue, go ahead with N PRs" (see CLAUDE.md). Remove a task here when it merges and keep at least six listed.
1. M5-46 - First phone look (**the owner's, 10 minutes**; nothing waits for it)
2. M5-64 - Movement without jank (planned, see its notes)
3. M5-65 - Close to a person
4. M5-56 - Developer mode
5. M5-48 - Time speeds for players
6. M5-57 - Slower faith
7. M5-37 - Rain and lightning
8. M5-38 - Worship, faith and first prayers
9. M5-39 - Power and the first two zoom ranks
10. M5-40 - The small opening: a world that starts with one believer
11. M5-45 - The small opening: the first minutes
12. M5-58 - The hand, first form: lift and set down
13. M5-41 - Phone test of the opening (**the owner's**; the next four do not wait for it, M5-06 and what follows do)

After the opening is built, full text in [later](roadmap/later.md) (bring it here when it is next):

14. M5-59 - Lift trees
15. M3-32 - Close-up shadows and ambient occlusion
16. M3-33 - Mist and rim light
17. M5-42 - Does thinking need a worker?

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
  Notes: needs a physical mid-range phone; can be done together with M1-10. Once M3-31 is in, compare quality low and high and decide what phones start on (first figure, a flagship on high: 90-110 FPS, "Real phones" in performance.md; a mid-range phone is still missing). The IndexedDB cache exists since M2-13: measure both a cold start (`?cache=0`) and a return visit (cache hit), (the 3 s target is no longer a hard limit since 2026-12-21: generation runs behind the loading overlay; record the times and check the overlay's progress feels right). Also measure (from M3-23 and earlier reviews): edge-morph uploads while rotating (bytes and buffer calls per frame), height samples per drag event (~380 for 100 px), wind and current arrow builds while zooming, the sun disc on a 16-bit mediump GPU, and the lighting of plants close up there (their facet normal is highp since M3-23).

## Milestone 3: Breathtaking world
27 tasks done; goal, design notes and finished tasks are in the [archive](archive/roadmap-done.md). Each task keeps the M1/M2 rules: pure world/sim data from the seed, generation in workers, budgets met, seam-free across cube faces. Open:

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

---

## Milestone 5: Followers and settlements
Depends on: Milestone 4.
Goal: a small settlement of named people whose days, bodies, beliefs and histories make stories, ruled through love, fear or awe.
Design: "Settlements: control, planning and survival" and "People, daily life and the god's character" in `docs/DESIGN.md`.

Rules for every task here: state the cost (worker ms, main-thread ms, draw calls, memory) and measure it against the budget it names; what people could still tell tomorrow goes into the chronicle ("The event record"), nowhere else; what exists has a place in the world ("A grounded world" in DESIGN.md); 100x is a test tool, so budgets count at 1x to 4x while results agree at every speed; extend the save format with a migration; document the module on its page in `docs/systems/` and list its interface there; tune numbers in params modules.

### Phase A: people, belief and a first opening
In playable slices (D-01): **1** people walk and live (M5-31, 04, 05: done); **2** they talk about you (M5-32 to 35 and 47: done; M5-46: shape land near today's settlement and follow the story); **3** the small opening (M5-36: done; M5-64, 65, 56, 48, 57, 37 to 40, 45, 58, 41); then daily work and building (M5-42, 06 to 11), in the order the phone test suggests. Design: [chronicle](systems/chronicle.md) and "Where people think" in [simulation](systems/simulation.md). "People budget" below means the table there.

M5-01 to M5-05 (deposits and fish, person records, first settlement, walking, needs and the day), M5-31 (settlement models), M5-32 (the record of what happened), M5-33 (witnesses, beliefs and feelings), M5-34 (rumour), M5-35 (the card of a person), M5-36 (storm, rain and dry spells), M5-47 (signs over people who talk), M5-53 (camera controls), M5-54 (the one-button HUD) and M5-55 (the ring and the menu's page) are done, see the [archive](archive/roadmap-done.md).

- [ ] **M5-46 - First phone look**
  Goal: the owner sees early whether beliefs are fun, before the opening is built on them.
  Acceptance: ten minutes on a phone with today's start: shape land near the settlement, follow the story from person to person; notes on readable cards and signs, pace, frame rate; tasks adjusted.
  Notes: needs the owner. The work goes on meanwhile. From M5-05: are huts and people large enough to read, is the pace of a day right, can the village be found in a dense forest from ~130 m, where the trees near the camera still hide it. From M5-47 (signs, "Signs of talk" in movement.md): are heart, bolt, star and ring told apart at arm's length by day, at night and in rain, and is it learned from the card what they mean; is the thought bubble (a changed mind) seen as something else than the speech bubble; are 5 s long enough, 12 at once too many; does it look right that who walks stops for a moment; is a sign easy to hit with a thumb; should who hears a story for the first time and reads it otherwise get a sign too. From M5-36: is it seen why people go in when it rains, and is a village that hides for half a day dull to watch. From M5-53 (numbers to tune: `src/render/cameraFeel.ts`): does the ground stay under the finger, also near the horizon; does a pinch ever turn or tilt by accident, does a twist or tilt start too late; is "two fingers up = to the horizon" the right way round; does a flick glide too far; are the four heights right; is double tap and slide found, and is down = closer right; is following calm enough at 1x, and does it end when expected. From M5-54: does the thumb reach all three powers without shifting the grip, also with the phone in the left hand; is it clear that the cross puts a power away; does a tap or a stroke with Raise ever happen by accident while two fingers are meant (`TAP.drawMs`); is the ring around the flame understood as "the next effigy"; is pausing with two taps too slow. From M5-55 (the ring; numbers: `ui/fanLayout.ts`, `SLIDE_REST_MS`): is it found that one can slide to a power and lift, and is that or the tap used; does the hand cover a power, also with the left hand and near the edges; is half a second the right time, does the ring ever come when only a pause in moving the land was meant; ring or hand for an effigy; does Effigy as the only power before the first one need the ring at all; is it right that the world stands still behind the menu's page, and is anything on it needed so often that it belongs on the screen.
  Depends on: M5-47 (done).

- [ ] **M5-64 - Movement without jank**
  Goal: moving over the world feels smooth and does what the fingers mean.
  Acceptance: the owner's complaints written down one by one, each with its cause (dropped frames or feel), then fixed or tuned; frame times before and after, scripted, for turning low, pinching in and out and following, with people in view and the CPU slowed 4x, against the 10 ms budget; the controls of M5-53 still work. Tests: for each cause that is found. The owner judges it on the phone.
  Notes: owner, 2026-12-27: movement is "janky" and annoys more than the screen does. What exactly is not known yet: ask when it happens (dragging, pinching, turning, tilting, following, after letting go), whether the picture stutters or goes the wrong way, near the ground or far up, on which phone. A lead, not a finding: turning low took 11.9 ms on average and 23.7 at most with the CPU slowed 4x ("Milestone 4 review"), before there were people; nobody has measured since. Numbers of the feel: `render/cameraFeel.ts`; "Camera controls" in rendering.md.
  Measured, asked and planned on 2026-12-27: build from the [plan](roadmap/m5-64/plan.md), numbers in the [findings](roadmap/m5-64/findings.md).
  Depends on: no other task.

- [ ] **M5-65 - Close to a person**
  Goal: a person can fill a good part of the screen.
  Acceptance: the camera comes near enough to see who someone is and what they do (trial: 8 m, a person ~90 px high on a screen 412 px wide, against ~16 px today, of which ~12 are real); people do not seem to change size while zooming; Follow goes there by itself; the look is at the body, not at the feet; no tree, hut or slope between camera and person hides them, nor does the camera end up inside one; ground, plants and people hold up at that distance; budgets met. Tests: limits, clearance over slopes, Follow, no jump at the change from far to near.
  Notes: owner, 2026-12-27: "I can't zoom close enough to the person". And: people change size a little while zooming. That is `MIN_PERSON_PX` and `MAX_BOOST` in `render/people/layer.ts`: they are drawn up to 2.2 times larger to be at least 16 px high, so between ~100 and ~45 m they stay the same on the screen while huts and trees grow. Coming nearer must not end in that; find a way to keep them visible from afar without it (a sign, or a fixed factor). Three limits today: `MIN_RANGE_M` 60 m (`orbitCamera.ts`), `FOLLOW.toM` 90 m and the compass stop Ground at 60 m (`cameraFeel.ts`), `GROUND_CLEARANCE_M` 6 m, which lifts a camera that comes nearer at a low angle. So near is possible anywhere, at any time, not only when following (owner, 2026-12-27); M3-28 (plants next to the camera) may be needed in part.
  Depends on: M5-64.

- [ ] **M5-56 - Developer mode**
  Goal: players see a game, the owner also sees the tools.
  Acceptance: one switch, off by default, that is easy to reach on a phone and remembered on the device; off, the menu and the cards show nothing meant for development (performance figures, raw values, coordinates, overlays that are no help in playing: list each and decide); on, all of it as today; `?perf` and the other flags still work. It changes what is shown, never the sim or a save. Tests: what shows with and without, the setting kept.
  Notes: "Developer mode" in DESIGN.md.
  Depends on: no other task.

- [ ] **M5-57 - Slower faith**
  Goal: faith is worth something before there is more to spend it on.
  Acceptance: `effigyPerHour` lowered from 15 to a trial value between 5 and 8 (whole numbers only); minutes at 1x for a dab, a second and a third effigy before and after in the PR; the first effigy always affordable; saves go on with the faith they have; docs that quote the old numbers follow.
  Notes: owner, 2026-12-27; "Pace of faith" in DESIGN.md. At 5 the second effigy takes about three times as long, so look at whether it only adds waiting. M5-38 tunes it again.
  Depends on: no other task.

- [ ] **M5-37 - Rain and lightning**
  Goal: two small miracles, one kind and one frightening, that look like nature.
  Acceptance: `CastMiracle` with `rain` and a new `lightning`, by touch at a revealed place, with cost, refusals and `Sim.check` like the others; rain is a local shower of its own in the sim (place, size, end; saved) that is drawn and eases thirst like natural rain, the weather model does not know it; lightning is one bolt with light and a scorched spot, a hut it hits is blackened (`house` in the event), but nobody is hurt before M5-12; storms over a settlement now strike by themselves too; miracle and nature are the same event kinds, only `by` differs. Tests: costs and refusals, both readings possible for each, ends of showers across a save; screenshots by day and night.
  Notes: from M5-54: both have their place in `ui/powers.ts`; a price there shows them in the hand, `onPlace` in `main.ts` casts them, and in the ring (M5-55) `onChoose` and `barAt` there do (first use of the arc of five: it reaches the clock on a screen 360 px wide). Left by M5-36: a shower joins as rain in the hour of the settlement's `sky` (`skyAfter`, "The sky" in people.md), and `Rain` is only recorded when a dry spell is on (`tellOfSky`): decide what a shower on an ordinary day tells. Natural rain is also a reason to go indoors and puts the fire out. About 40 % of dry spells end without a rain being told, so blame for neglect often gets no answering story: decide whether the end of a dry spell should be one.
  Cost: at most 2 draw calls and 1k triangles from the 2k reserve; full-screen rain is the existing pass.
  Depends on: M5-36 (done). Split from M5-17.

- [ ] **M5-38 - Worship, faith and first prayers**
  Goal: faith comes from people.
  Acceptance: worship hours give faith by the devotion of who prays, in whole units; this replaces the effigy rate of M4-03, but an effigy alone keeps a trickle, so that a world without people is not stuck; income follows "Pace of faith" in DESIGN.md: a founding group gives no more than after M5-57, and what later sources will share in is written down; nobody prays for what no power can ease; people with an urgent need pray for it (`Prayed`, open prayers, answered by a miracle, which names the prayer as its cause, or by nature, unanswered after a day, "Legends, prayers and notices"); the readout says where faith comes from. Tests: exact amounts at any speed, one believer's day of worship pays for one rain or two bolts, prayers close and expire, an old save goes on.
  Notes: left by M5-05: worship is the hour of `Block.Worship`, `Act.Worship` at the fire facing the nearest effigy; `needs` tell who has what to pray for. Left by M5-33: the prayer as a term and a reason of a reading; use `SimView.feelings`, `Person.feelings` are only the settled ones.
  Cost: people budget. Tune for 1x to 4x; that faith is almost free at 100x does not matter, players do not get it.
  Depends on: M5-37. Split from M5-15.

- [ ] **M5-39 - Power and the first two zoom ranks**
  Goal: growing in the world can be felt.
  Acceptance: `SimView.power` apart from faith and never spent, `rank` whisper or village; the rank sets how far the camera can rise (whisper: effigy, path and the smoke of the village; village: the whole village and its fields), with a soft stop and one clear moment when it opens; zoom reached is never taken back (highest rank saved); placing effigies opens with the village rank in worlds that start with an effigy; worlds saved before this and `?view=` keep the whole zoom. Power rises from depth of devotion (the owner's choice): the sum of the adults' devotion / 100, a first number to tune, in params. Tests: ranks, no way back, old saves; the camera cannot pass the limit by pinch, wheel or a resumed view.
  Cost: none per frame beyond noise. The higher ranks are not part of this.
  Depends on: M5-38.

- [ ] **M5-40 - The small opening: a world that starts with one believer**
  Goal: a new world starts with one worshipper and a village that does not believe.
  Acceptance: opening registry with "the lone believer" as first entry and default: the straw effigy (small reveal) outside a village of 30-42 people who all have records, almost no devotion, and are not controlled; one believer who built it, with kin in the village and an event as the reason: a rescue the believer takes for mercy and the others do not; the believer's need from a registry, chosen by seed among those that are true at that place, with at least two entries, the dry spell that has begun and a way cut off by steep ground ("Why they need you" in DESIGN.md); the camera starts low at the effigy; the village counts as won when its devotion first reaches 60. No dead end: if nobody believes any more, whoever doubts least starts to visit the effigy. The arrival of M5-03 stays for saved worlds. Tests: valid effigy, path, village and need over 100 seeds, where a power of the start, in reach and paid by the starting faith, really eases that need; every entry occurs; what follows if nobody helps; determinism; scripted runs win the village by love, by fear and by awe, each within 40-120 minutes of play at 1x ("Can a village be won?"), and one kind of wonder alone or doing nothing does not.
  Notes: left by M5-34: with rumour, devotion rises faster than in the table of "Can a village be won?" (one great shaping: 70 % of a village without faith take it for a wonder after three days, 18 % at once). Left by M5-36: the weather alone moves the devotion of a founding group by -6 to +11 in a year, storms and rain by awe and love, so check "doing nothing" with it; a dry spell that has begun is a `Settlement.sky` with `dry` set and low `wetness`, plus its event, but the real weather may end it soon.
  Cost: people budget; triangles and draw calls of the start view within the split; loading < 0.3 s more on the VM.
  Depends on: M5-31, M5-35, M5-36, M5-39. First form of M5-21.

- [ ] **M5-45 - The small opening: the first minutes**
  Goal: a new player knows what to do without a tutorial.
  Acceptance: one line of text at a time, each about the believer and gone once done: look closer (tap), what they pray for, help them (rain or whatever their need asks for: the place is marked, also from the edge of the screen, and the powers that would help are lit), see the word spread (follow a name), let time run faster or stop it (the time buttons); the moment the village is won is shown and named; one tap brings the camera back to the believer at any time; hints never come back in a saved world and can be switched off. Tests: order, skipping ahead by doing it early, resume in the middle, readable at 412 x 860.
  Cost: nothing measurable per frame.
  Depends on: M5-40.

- [ ] **M5-48 - Time speeds for players**
  Goal: the game is played at the speeds it is tuned for.
  Acceptance: the time buttons show pause, 1x, 2x and 4x (trial values, in one place); 10x and 100x stay for development, shown only in developer mode (M5-56), and `?speed=` still takes them; `SetTimeSpeed` accepts both sets. Tests: which buttons show with and without it, 2x and 4x agree with 1x, a world last played at 100x opens at 1x.
  Notes: owner, 2026-12-26: 100x is not part of the published game. See "Time" in DESIGN.md. Before M5-41, so that the test judges the real pace.
  Depends on: M5-56.

- [ ] **M5-58 - The hand, first form: lift and set down**
  Goal: touch the world, not only command it.
  Acceptance: a hold on a person inside the reach lifts them, moving carries, letting go sets them down gently on ground where one can stand, else back where they were; a hold on empty ground still opens the ring; a highlight before the lift and a clear way to cancel; being lifted and set down is an event that people witness and read; a need "someone lost" that carrying home solves joins the registry of M5-40. Children too. No throwing, no harm. Commands are plain data. Tests: person against ground under the finger, where one can be set down, event and readings, a save while someone is held.
  Notes: split from M5-18, which keeps throwing, jobs and landings; "The hand" and "Touch what is there, call what is not" in DESIGN.md.
  Cost: nothing measurable per frame beyond one highlighted person.
  Depends on: M5-40.

- [ ] **M5-41 - Phone test of the opening**
  Goal: the owner plays it on a phone and decides what follows.
  Acceptance: a short list to play through (20 minutes); measured there: the perf HUD at whisper and village height, at 1x and 4x, with "People", and the longest frame when a new event is witnessed (also the first after loading) and at the start of a day, against 8 ms ("Budgets per tier"); answers written into DESIGN.md: is being misunderstood fun and understandable, does the story spread at a good pace, is it right that a village is nearly certain of any story by the third day ("A village talks itself into certainty" in chronicle.md), are the numbers of power and rank right, whether 2x and 4x are the right speeds, by rank or not, or "skip until something happens", does attachment to people, which wins for now, still feel right, is it always clear what one could do next, is faith too fast or too slow; "Next up" reordered (daily work M5-06, the hand and wounds M5-12 and M5-18, inner life M5-43, or a wider first village).
  Notes: needs the owner. M1-10, M2-12 and the phone parts of M3-09 and M4-06 can be done with it. Left by M5-36: measure the tick of the first dry spell and the first storm of a big village too (with 150 people 3.4 and 2.8 ms on the VM, one sample each, against a guide of 3 ms).
  Depends on: M5-45, M5-48, M5-57, M5-58.

### Everything later
In full in [roadmap/later.md](roadmap/later.md): open tasks of milestones 3 and 4 that are not next (M3-26 to M3-29, M3-32, M3-33, M4-07, M4-09, M4-10), the rest of phase A, M5-42, M5-06 to M5-11, M5-49 to M5-51 and M5-59 to M5-63 (measuring, work, goods, building, damage and fire, zones, the person sheet, farming, review, lifting trees, guide, mood, sound, the bond), phase B is M5-12 to M5-22, M5-43, M5-44 and M5-52 (bodies, belief and the hand), phase C is M5-23 to M5-30 (settlements that run themselves). Move tasks here when they get near the top of "Next up".

---

## Maintenance and health checks (triggered, not scheduled)
Run one of these when its trigger fires, as its own PR, between milestone tasks.

- [ ] **H-05 - Next test suite audit**
  Trigger: `npm test` takes more than ~60 s locally or CI takes more than ~10 min (2026-12-26, H-01: 1,512 tests in 127 files, ~34 s locally).
  Acceptance: as H-01 in the archive: profile first, no check weakened, before/after wall time and test count in the PR. Known lead: `PlanetGrid.areas` is computed again for every grid (~6 s of CPU in the suite), a change in `src/`.

H-01 (faster tests, 2026-12-26), H-02 (health check after M4) and H-04 (docs split: small core, system pages, archive; 2026-12-26) are done, see the [archive](archive/roadmap-done.md).

- [ ] **H-03 - Next health check / audit**
  Trigger: the next milestone review (M5 phase A), or when budgets or CI start failing often.
  Acceptance: as H-02: hard rules (what ESLint cannot see: heavy main-thread work), docs match the code and ARCHITECTURE.md and the pages in `docs/systems/` have not grown back into a history, "Left over" notes newer than M4-06 collected into tasks, unused exports removed, bundle sizes recorded, H-05's trigger checked.

---

## Task template
```
- [ ] **Mx-yy - Title**
  Goal:
  Acceptance:
  Notes / dependencies:
```
