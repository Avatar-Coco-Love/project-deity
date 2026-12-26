# Later tasks
Open tasks from M5-08 on, moved out of [ROADMAP.md](../ROADMAP.md) to keep it short. The rules at the top of the roadmap and those of milestone 5 apply here too. Read this when planning, or when a task from here gets into "Next up".

## Milestone 5: Followers and settlements

### Phase A, the rest

- [ ] **M5-08 - Zones, presets and settlement controls**
  Goal: rule a settlement with one thumb.
  Acceptance: painted zones (farming, woodcutting, grazing, storage, no-go) respected by job choice; schedule and priority presets with overrides per person; controls shown by zoom level; every action works by touch at 412 x 860. Tests: zone rules, presets, a settlement whose menus are never opened stays fed in a normal year.
  Depends on: M5-07.

- [ ] **M5-09 - Person sheet and history**
  Goal: tap anyone and read their life.
  Acceptance: the card of M5-35 also shows the job; swipe up for the full sheet described in DESIGN.md, with all beliefs, the history and where each feeling comes from; events turned into sentences only when shown; names are links; favourites. Tests: sentence for every event kind, readable on a phone.
  Notes: picking, the small card and the chain of who told whom are M5-35.
  Depends on: M5-35; shows more as later tasks land.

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

- [ ] **M5-15 - Control, neglect and three ways to rule**
  Goal: the god is known by deeds, and what people feel decides who rules.
  Acceptance: devotion used for control (60 / 40 rule of DESIGN.md, also for a village won in M5-40); settled feelings fade, so neglect creates doubters; the balance of love, fear and awe with all miracles there are by then. Tests: loving, fearsome and awesome play each sustain faith, hysteresis of control, neglect creates doubters, repeated miracles lose awe over a long run.
  Notes: done before it: feelings from witnessed deeds and rumour, each with its event (M5-33, M5-34), faith from worship (M5-38).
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

- [ ] **M5-21 - Opening: the lone believer, complete**
  Goal: the small opening of M5-40 becomes the full one of "Openings" in DESIGN.md.
  Acceptance: the first minutes also teach the hand, through the believer and without a separate tutorial; kin and people who mock are felt in what they do; the name and nature of the god (M5-16) are part of it; the village can be lost again and can turn on the god (M5-20); losing the last believer by death is recoverable; existing saves are untouched. Tests: the village can be won through love, fear or awe, no dead end after the believer dies, valid over many seeds.
  Notes: registry, site, records, believer, dry spell and the first way to win are M5-40.
  Depends on: M5-16, M5-17, M5-18, M5-20, M5-40.

- [ ] **M5-22 - Phase B review**
  Goal: check that love and fear are both worth playing.
  Acceptance: phone test by the owner, measured costs, balance runs for each style, tasks for phase C adjusted.
  Depends on: M5-14, M5-19, M5-21, M5-43, M5-44.

- [ ] **M5-43 - Inner life: values, turning points and dreams**
  Goal: a deed can change who someone is.
  Acceptance: as in "Memories, inner life and dreams" on the chronicle page: about eight values, each with its effect on readings; turning points that change a trait, as events with a cause; one dream per person that leads to prayers and can come true or be lost; all on the person sheet; saved people get theirs from seed and id. Tests: every value changes a reading, a rescued child can turn devout and never holds opposites, limits per life, migration.
  Cost: within the people budget; ~40 bytes per person.
  Depends on: M5-09, M5-13, M5-38.

- [ ] **M5-44 - Legends and customs**
  Goal: old deeds become what a village is.
  Acceptance: legends as in "Legends, prayers and notices" on the chronicle page, told in the wording most people hold, also when it is wrong; children grow up with them; at least one custom that follows from a legend (a yearly feast that costs a day's work and gives faith); a list on the settlement's card, each with the truth beside it. Tests: threshold, cap, beliefs replaced without a jump in feelings, custom tied to its legend.
  Cost: within the people budget, once per season; < 1 KB per settlement.
  Depends on: M5-13, M5-15.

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
