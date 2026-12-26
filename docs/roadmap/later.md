# Later tasks
Open tasks after M5 phase A, moved out of [ROADMAP.md](../ROADMAP.md) to keep it short. The rules at the top of the roadmap and those of milestone 5 apply here too. Read this when planning, or when a task from here gets into "Next up".

## Milestone 5: Followers and settlements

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
