# Roadmap

Rules: one task = one branch = one PR. Tick the box in the same PR and move the finished task to [archive/roadmap-done.md](archive/roadmap-done.md); what it leaves over for an open task goes into that task. Keep tasks small. If a task grows, split it and add the new tasks here.

A task named here that is not listed is finished (look its id up in the archive) or still far off ([roadmap/later.md](roadmap/later.md)).

Task format: `ID - Title` / Goal / Acceptance criteria / Notes.

## Next up
The order for "Continue, go ahead with N PRs" (see CLAUDE.md). Remove a task here when it merges and keep at least six listed.
1. M5-46 - First phone look (**the owner's, 10 minutes**; nothing waits for it)
2. M5-40 - The small opening: a world that starts with one believer
3. M5-45 - The small opening: the first minutes
4. M5-58 - The hand, first form: lift and set down
5. M5-41 - Phone test of the opening (**the owner's**; the next four do not wait for it, M5-06 and what follows do)

After the opening is built, full text in [later](roadmap/later.md) (bring it here when it is next):

6. M5-59 - Lift trees
7. M3-32 - Close-up shadows and ambient occlusion
8. M3-33 - Mist and rim light
9. M5-42 - Does thinking need a worker?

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
In playable slices (D-01): **1** people walk and live (M5-31, 04, 05: done); **2** they talk about you (M5-32 to 35 and 47: done; M5-46: shape land near today's settlement and follow the story); **3** the small opening (M5-36 to 39, 48, 56, 57, 64, 65: done; M5-40, 45, 58, 41); then daily work and building (M5-42, 06 to 11), in the order the phone test suggests. Design: [chronicle](systems/chronicle.md) and "Where people think" in [simulation](systems/simulation.md). "People budget" below means the table there.

M5-01 to M5-05 (deposits and fish, person records, first settlement, walking, needs and the day), M5-31 (settlement models), M5-32 (the record of what happened), M5-33 (witnesses, beliefs and feelings), M5-34 (rumour), M5-35 (the card of a person), M5-36 (storm, rain and dry spells), M5-37 (rain and lightning), M5-38 (worship and prayers), M5-39 (power and ranks), M5-47 (signs over people who talk), M5-53 (camera controls), M5-54 (the one-button HUD) M5-55 (the ring and the menu's page), M5-64 (movement without jank) and M5-65 (close to a person) are done, see the [archive](archive/roadmap-done.md).

- [ ] **M5-46 - First phone look**
  Goal: the owner sees early whether beliefs are fun, before the opening is built on them.
  Acceptance: ten minutes on a phone with today's start: shape land near the settlement, follow the story from person to person; notes on readable cards and signs, pace, frame rate; tasks adjusted.
  Notes: needs the owner. The work goes on meanwhile. From M5-05: are huts and people large enough to read, is the pace of a day right, can the village be found in a dense forest from ~130 m, where the trees near the camera still hide it. From M5-47 (signs, "Signs of talk" in movement.md): are heart, bolt, star and ring told apart at arm's length by day, at night and in rain, and is it learned from the card what they mean; is the thought bubble (a changed mind) seen as something else than the speech bubble; are 5 s long enough, 12 at once too many; does it look right that who walks stops for a moment; is a sign easy to hit with a thumb; should who hears a story for the first time and reads it otherwise get a sign too. From M5-36: is it seen why people go in when it rains, and is a village that hides for half a day dull to watch. From M5-37: does the thumb reach five powers in the fan; is a flash at night too bright, and is lightning frightening without sound; is a shower smooth when the camera stands in it (many soft layers), and seen from straight above; are 20 and 10 faith right; do natural bolts come often enough to leave a doubt. From M5-53 (numbers to tune: `src/render/cameraFeel.ts`): does the ground stay under the finger, also near the horizon; does a pinch ever turn or tilt by accident, does a twist or tilt start too late; is "two fingers up = to the horizon" the right way round; does a flick glide too far; are the four heights right; is double tap and slide found, and is down = closer right; is following calm enough at 1x, and does it end when expected. From M5-65 (`CLOSE_UP`, `FOLLOW`): is 8 m near enough, is Ground at 25 m the right first stop, do the dots over far people read as signs, does it disturb that trees and huts in the way are seen through. From M5-54: does the thumb reach all three powers without shifting the grip, also with the phone in the left hand; is it clear that the cross puts a power away; does a tap or a stroke with Raise ever happen by accident while two fingers are meant (`TAP.drawMs`); is the ring around the flame understood as "the next effigy"; is pausing with two taps too slow. From M5-55 (the ring; numbers: `ui/fanLayout.ts`, `SLIDE_REST_MS`): is it found that one can slide to a power and lift, and is that or the tap used; does the hand cover a power, also with the left hand and near the edges; is half a second the right time, does the ring ever come when only a pause in moving the land was meant; ring or hand for an effigy; does Effigy as the only power before the first one need the ring at all; is it right that the world stands still behind the menu's page, and is anything on it needed so often that it belongs on the screen. From M5-56: is developer mode found at the end of the menu, are the overlays that are left the ones wanted while playing, and is a place on the card missed. From M5-57 and M5-38: is saving up for the second effigy (13 to 15 minutes at 1x since people give the faith) a choice against rain and shaping land, or only waiting; is it understood from the readout that worship gives it; is the drop over who prays seen and tapped; do prayers come too seldom (only in a dry spell; 9 of 12 worlds had 2 to 8 in 16 days; for more raise `PRAYER.waterDays` from 1 to 1.5). From M5-39 (numbers: `RANK_ZOOM`, `RANK`): is it a loss that the camera comes down to the effigy when the people come, or does it feel like arriving; does the soft stop feel like an edge or like a fault; are 120 and 350 m right; is "Rise" after about 2 minutes a moment or too soon to be noticed; is the whole planet missed afterwards; is the smoke found.
  Depends on: M5-47 (done).

- [ ] **M5-40 - The small opening: a world that starts with one believer**
  Goal: a new world starts with one worshipper and a village that does not believe.
  Acceptance: opening registry with "the lone believer" as first entry and default: the straw effigy (small reveal) outside a village of 30-42 people who all have records, almost no devotion, and are not controlled; one believer who built it, with kin in the village and an event as the reason: a rescue the believer takes for mercy and the others do not; the believer's need from a registry, chosen by seed among those that are true at that place, with at least two entries, the dry spell that has begun and a way cut off by steep ground ("Why they need you" in DESIGN.md); the camera starts low at the effigy; the village counts as won when its devotion first reaches 60. No dead end: if nobody believes any more, whoever doubts least starts to visit the effigy. The arrival of M5-03 stays for saved worlds. Tests: valid effigy, path, village and need over 100 seeds, where a power of the start, in reach and paid by the starting faith, really eases that need; every entry occurs; what follows if nobody helps; determinism; scripted runs win the village by love, by fear and by awe, each within 40-120 minutes of play at 1x ("Can a village be won?"), and one kind of wonder alone or doing nothing does not.
  Notes: left by M5-34: with rumour, devotion rises faster than in the table of "Can a village be won?" (one great shaping: 70 % of a village without faith take it for a wonder after three days, 18 % at once). Left by M5-36: the weather alone moves the devotion of a founding group by -6 to +11 in a year, storms and rain by awe and love, so check "doing nothing" with it; a dry spell that has begun is a `Settlement.sky` with `dry` set and low `wetness`, plus its event, but the real weather may end it soon. Left by M5-38: a lone believer gives up to 20 faith a day, less with less devotion, and their effigy 24; they pray only from a devotion of 20 and in reach; a second need is an entry in `PRAYED_FOR` ("Legends, prayers and notices"), and a cut-off way needs an event that `answers` it; a village that was always there must have a `founded` long before the start, else it gives thanks like newcomers; visits to the effigy count only through `isWorshipping`. Left by M5-39: pass `createSim` `rules: { isZoomWhole: false, startsWithEffigy: true }`, then further effigies wait for the village rank (`SimView.canRaiseEffigies`; the faith readout still speaks of the next effigy and has to follow it); the camera is held at the whisper as soon as people live there, and `whisperView` is the low view of the start; the village rank comes from 6 power, a mean devotion of 25 with 24 adults, at the first end of a worship after that, so well before the village is won at 60: check that it is neither the first evening nor the second hour.
  Cost: people budget; triangles and draw calls of the start view within the split; loading < 0.3 s more on the VM.
  Depends on: M5-31, M5-35, M5-36, M5-39 (all done). First form of M5-21.

- [ ] **M5-45 - The small opening: the first minutes**
  Goal: a new player knows what to do without a tutorial.
  Acceptance: one line of text at a time, each about the believer and gone once done: look closer (tap), what they pray for, help them (rain or whatever their need asks for: the place is marked, also from the edge of the screen, and the powers that would help are lit), see the word spread (follow a name), let time run faster or stop it (the time buttons); the moment the village is won is shown and named; one tap brings the camera back to the believer at any time; hints never come back in a saved world and can be switched off. Tests: order, skipping ahead by doing it early, resume in the middle, readable at 412 x 860.
  Notes: left by M5-38: a prayer already says what is wrong, which power helps and what it costs (notice, cards, a drop over the person), but the place is not marked from the edge of the screen and the power is not lit in the hand; `prayedFor(need).miracle` names it. Left by M5-39: who zooms out against the limit is not told why there, only in the notice when the people came; the moment of the village rank has its notice (`villageRankNotice`).
  Cost: nothing measurable per frame.
  Depends on: M5-40.

- [ ] **M5-58 - The hand, first form: lift and set down**
  Goal: touch the world, not only command it.
  Acceptance: a hold on a person inside the reach lifts them, moving carries, letting go sets them down gently on ground where one can stand, else back where they were; a hold on empty ground still opens the ring; a highlight before the lift and a clear way to cancel; being lifted and set down is an event that people witness and read; a need "someone lost" that carrying home solves joins the registry of M5-40. Children too. No throwing, no harm. Commands are plain data. Tests: person against ground under the finger, where one can be set down, event and readings, a save while someone is held.
  Notes: split from M5-18, which keeps throwing, jobs and landings; "The hand" and "Touch what is there, call what is not" in DESIGN.md.
  Cost: nothing measurable per frame beyond one highlighted person.
  Depends on: M5-40.

- [ ] **M5-41 - Phone test of the opening**
  Goal: the owner plays it on a phone and decides what follows.
  Acceptance: a short list to play through (20 minutes); measured there: the perf HUD at whisper and village height, at 1x and 4x, with "People", and the longest frame when a new event is witnessed (also the first after loading) and at the start of a day, against 8 ms ("Budgets per tier"); answers written into DESIGN.md: is being misunderstood fun and understandable, does the story spread at a good pace, is it right that a village is nearly certain of any story by the third day ("A village talks itself into certainty" in chronicle.md), are the numbers of power and rank right, whether 2x and 4x are the right speeds, by rank or not, or "skip until something happens", does attachment to people, which wins for now, still feel right, is it always clear what one could do next, is faith too fast or too slow; "Next up" reordered (daily work M5-06, the hand and wounds M5-12 and M5-18, inner life M5-43, or a wider first village).
  Notes: needs the owner. M1-10, M2-12 and the phone parts of M3-09 and M4-06 can be done with it. Left by M5-36: measure the tick of the first dry spell and the first storm of a big village too (with 150 people 3.4 and 2.8 ms on the VM, one sample each, against a guide of 3 ms). Left by M5-48: at 4x, look whether animal legs lag the ground (animation is capped at 2x in `tracks.ts`), and set a "People" budget for 2x and 4x (the HUD warns only above the 1 ms of 100x).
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
