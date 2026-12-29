# Roadmap

Rules: one task = one branch = one PR. Tick the box in the same PR and move the finished task to [archive/roadmap-done.md](archive/roadmap-done.md); what it leaves over for an open task goes into that task. Keep tasks small. If a task grows, split it and add the new tasks here.

A task named here that is not listed is finished (look its id up in the archive) or still far off ([roadmap/later.md](roadmap/later.md)).

Task format: `ID - Title` / Goal / Acceptance criteria / Notes.

## Next up
The order for "Continue, go ahead with N PRs" (see CLAUDE.md). Remove a task here when it merges and keep at least six listed.
1. M5-46 - First phone look (**the owner's, 10 minutes**; nothing waits for it)
2. M5-79 - The camp fire's light up close
3. M5-41 - Phone test of the opening (**the owner's**; the next four do not wait for it, M5-06 and what follows do)

After the opening is built, full text in [later](roadmap/later.md) (bring it here when it is next):

4. M3-32 - Close-up shadows and ambient occlusion
5. M3-33 - Mist and rim light
6. M5-42 - Does thinking need a worker?
7. M5-60 - The written guide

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
In playable slices (D-01): **1** people walk and live (M5-31, 04, 05: done); **2** they talk about you (M5-32 to 35 and 47: done; M5-46: shape land near today's settlement and follow the story); **3** the small opening (M5-36 to 40, 45, 48, 56 to 59, 64, 65: done; M5-41); then daily work and building (M5-42, 06 to 11), in the order the phone test suggests. Design: [chronicle](systems/chronicle.md) and "Where people think" in [simulation](systems/simulation.md). "People budget" below means the table there.

M5-01 to M5-05 (deposits and fish, person records, first settlement, walking, needs and the day), M5-09 (the person sheet), M5-31 (settlement models), M5-32 (the record of what happened), M5-33 (witnesses, beliefs and feelings), M5-34 (rumour), M5-35 (the card of a person), M5-36 (storm, rain and dry spells), M5-37 (rain and lightning), M5-38 (worship and prayers), M5-39 (power and ranks), M5-40 (the lone believer), M5-45 (the first minutes), M5-47 (signs over people who talk), M5-53 (camera controls), M5-54 (the one-button HUD) M5-55 (the ring and the menu's page), M5-58 (the hand lifts people), M5-59 (and trees), M5-64 (movement without jank) and M5-65 (close to a person) are done, see the [archive](archive/roadmap-done.md).

- [ ] **M5-46 - First phone look**
  Goal: the owner sees early whether beliefs are fun, before the opening is built on them.
  Acceptance: ten minutes on a phone with today's start: shape land near the settlement, follow the story from person to person; notes on readable cards and signs, pace, frame rate; tasks adjusted.
  Notes: needs the owner. The work goes on meanwhile. From M5-05: are huts and people large enough to read, is the pace of a day right, can the village be found in a dense forest from ~130 m, where the trees near the camera still hide it. From M5-47 (signs, "Signs of talk" in movement.md): are heart, bolt, star and ring told apart at arm's length by day, at night and in rain, and is it learned from the card what they mean; is the thought bubble (a changed mind) seen as something else than the speech bubble; are 5 s long enough, 12 at once too many; does it look right that who walks stops for a moment; is a sign easy to hit with a thumb; should who hears a story for the first time and reads it otherwise get a sign too. From M5-36: is it seen why people go in when it rains, and is a village that hides for half a day dull to watch. From M5-37: does the thumb reach five powers in the fan; is a flash at night too bright, and is lightning frightening without sound; is a shower smooth when the camera stands in it (many soft layers), and seen from straight above; are 20 and 10 faith right; do natural bolts come often enough to leave a doubt. From M5-53 (numbers to tune: `src/render/cameraFeel.ts`): does the ground stay under the finger, also near the horizon; does a pinch ever turn or tilt by accident, does a twist or tilt start too late; is "two fingers up = to the horizon" the right way round; does a flick glide too far; are the four heights right; is double tap and slide found, and is down = closer right; is following calm enough at 1x, and does it end when expected. From M5-65 (`CLOSE_UP`, `FOLLOW`): is 8 m near enough, is Ground at 25 m the right first stop, do the dots over far people read as signs, does it disturb that trees and huts in the way are seen through. From M5-54: does the thumb reach all three powers without shifting the grip, also with the phone in the left hand; is it clear that the cross puts a power away; does a tap or a stroke with Raise ever happen by accident while two fingers are meant (`TAP.drawMs`); is the ring around the flame understood as "the next effigy"; is pausing with two taps too slow. From M5-55 (the ring; numbers: `ui/fanLayout.ts`, `SLIDE_REST_MS`): is it found that one can slide to a power and lift, and is that or the tap used; does the hand cover a power, also with the left hand and near the edges; is half a second the right time, does the ring ever come when only a pause in moving the land was meant; ring or hand for an effigy; does Effigy as the only power before the first one need the ring at all; is it right that the world stands still behind the menu's page, and is anything on it needed so often that it belongs on the screen. From M5-56: is developer mode found at the end of the menu, are the overlays that are left the ones wanted while playing, and is a place on the card missed. From M5-57 and M5-38: is saving up for the second effigy (13 to 15 minutes at 1x since people give the faith) a choice against rain and shaping land, or only waiting; is it understood from the readout that worship gives it; is the drop over who prays seen and tapped; do prayers come too seldom (only in a dry spell; 9 of 12 worlds had 2 to 8 in 16 days; for more raise `PRAYER.waterDays` from 1 to 1.5). From M5-39 (numbers: `RANK_ZOOM`, `RANK`): is it a loss that the camera comes down to the effigy when the people come, or does it feel like arriving; does the soft stop feel like an edge or like a fault; are 120 and 350 m right; is "Rise" after about 2 minutes a moment or too soon to be noticed; is the whole planet missed afterwards; is the smoke found. From M5-09: is the swipe up found, or only More; is the text of the sheet large enough and are the tabs at the bottom easy for one thumb; does a swipe down close it when one only wants to scroll; is the pale mark over the head told apart from the gold one.
  Depends on: M5-47 (done).

- [ ] **M5-79 - The camp fire's light up close**
  Goal: zooming in and out on a fire at night looks right.
  Acceptance: the pool of light stays round the fire from 120 m to the nearest view, at any tilt and heading, with no hard edge; flame and stones stay readable close up; the halo is not cut by the ground. Tests: the projection as a GLSL function run by `tests/render/glslEval.ts` for a tilted camera at 35, 16 and 8 m (`w` is the view depth, corners behind the camera keep `w < 0`).
  Notes: seen by the owner on a phone, reproduced 2026-12-29. Cause: `GLOW_VERTEX` in `src/render/buildings.ts` divides by `c.w` itself and outputs `w = 1`, and moves corners behind the camera to (2,2,2); right for a flat sprite, wrong for the tilted 14 m pool, which slides off below 35 m and is gone below about 14 m. Fix: `gl_Position = vec4(c.xy + position.xy * iPos.w / uHalfViewport * c.w, near.z / iGlow.y, c.w)` without the `c.w <= 0.0` test. Tried: it holds from 120 to 8 m, but then the depth lift `max(0.5, 1 - 4/d)` meets the near plane at 8 m (a floor of 0.85 for the pool helped), and pool and halo together are too bright below 25 m. The halo cut at 16-24 m is a second fault, probably that same lift. The beacon of an effigy uses a flat sprite and should be fine (not looked at).
  Depends on: M5-31.

- [ ] **M5-41 - Phone test of the opening**
  Goal: the owner plays it on a phone and decides what follows.
  Acceptance: a short list to play through (20 minutes); measured there: the perf HUD at whisper and village height, at 1x and 4x, with "People", and the longest frame when a new event is witnessed (also the first after loading) and at the start of a day, against 8 ms ("Budgets per tier"); answers written into DESIGN.md: is being misunderstood fun and understandable, does the story spread at a good pace, is it right that a village is nearly certain of any story by the third day ("A village talks itself into certainty" in chronicle.md), are the numbers of power and rank right, whether 2x and 4x are the right speeds, by rank or not, or "skip until something happens", does attachment to people, which wins for now, still feel right, is it always clear what one could do next, is faith too fast or too slow; is a village won at a good pace, by each way ("Can a village be won?" in chronicle.md), and is it clear why the same wonder stops working (M5-40); "Next up" reordered (daily work M5-06, the hand and wounds M5-12 and M5-18, inner life M5-43, or a wider first village).
  Notes: needs the owner. M1-10, M2-12 and the phone parts of M3-09 and M4-06 can be done with it. Left by M5-36: measure the tick of the first dry spell and the first storm of a big village too (with 150 people 3.4 and 2.8 ms on the VM, one sample each, against a guide of 3 ms). Left by M5-48: at 4x, look whether animal legs lag the ground (animation is capped at 2x in `tracks.ts`), and set a "People" budget for 2x and 4x (the HUD warns only above the 1 ms of 100x). From M5-45, with somebody who has never seen the game if possible: are the lines read or tapped away, is each clear without an explanation, does it show that a story spreads, though nearly all saw the first deed themselves (a first listener comes after half a minute to more than an hour), is the button beside the menu understood as the way to the believer, does the card of the won village feel like a moment. Left by M5-58: does the hold that lifts feel right (500 ms, 24 px around a person, 56 px over the finger, the speed at the edge), is somebody ever lifted who was not meant, are people at whisper height large enough to take hold of, does a player think of carrying before the hint says it, and is the ring still easy to open in a village, where a hold now mostly takes a person. Left by M5-59: is a tree ever lifted when the ring was wanted (in a dense wood seen from 120 to 250 m a hold hits a tree on 54 to 100 % of the screen, so the ring needs zooming out or the button of the hand: is that found, and is it right), is the right one of two trees taken, does a player think of a tree when firewood is prayed for, does the lazy reading show in time to be understood. Left by M5-68: do herds look alive or lazy (land animals rest about a third of the day and sleep 8 to 11 hours), is lying down readable at whisper height, do animals that step aside for people look natural at 1x and 4x, and what does it cost there. Left by M5-09: should the world stand still while the full sheet is open (it goes on now), and does reading a life make people care about them.
  Depends on: M5-45, M5-48, M5-57, M5-58, M5-59 (all done).

### Everything later
In full in [roadmap/later.md](roadmap/later.md): open tasks of milestones 3 and 4 that are not next (M3-26 to M3-29, M3-32, M3-33, M4-07, M4-09, M4-10), the rest of phase A, M5-42, M5-06 to M5-08, M5-10, M5-11, M5-49 to M5-51 and M5-60 to M5-63 (measuring, work, goods, building, damage and fire, zones, farming, review, guide, mood, sound, the bond), phase B is M5-12 to M5-22, M5-43, M5-44 and M5-52 (bodies, belief and the hand), phase C is M5-23 to M5-30 (settlements that run themselves). Move tasks here when they get near the top of "Next up".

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
