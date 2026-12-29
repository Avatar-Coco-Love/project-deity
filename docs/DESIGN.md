# Design horizon

Read this when planning a milestone or designing a new system, not for every task. It records the long-term direction the owner has set, and the structural decisions that let the game grow to that size without rewrites (pillar 5). PILLARS.md still decides what is in v1.

## Direction (owner, 2026-12-20)
The game combines **Black & White** (indirect god influence, miracles, effigies) with **Age of Empires** (peoples who gather, build and advance through eras) on a living planet that rewards zooming in.

- **Detail when zoomed in close**: forests, plants, animals, bugs, fish. The close-up view should feel alive, not just look sharp.
- **Many kinds of peoples**: nomadic bands, tribes, villages, cities, civilizations.
- **Many things to build**: from early needs (shelters, water collectors, docks, farms) to advanced ones (solar panels, automation). The list will be long and will keep growing.
- **Quality over speed**: a big, beautiful, fun, high-quality game. Decisions should be deliberate, and they should be written down here or on the page of the system (index in ARCHITECTURE.md).
- **Optimise as we go**: implementation time, test time and session context are costs too (see "Working efficiently").

## Structural decisions this implies
1. **Level of detail for life, not only terrain.** Four tiers, each derived from the one above:
   - *Planet*: per-cell fields (climate, vegetation, later wildlife density, territory). Generated or stepped coarsely in workers.
   - *Region*: populations and densities as numbers (a herd's size, a forest's wood). The sim reasons at this tier almost everywhere.
   - *Local*: individual entities (followers, animals in a herd, buildings), simulated only where they matter (near settlements, near the camera, or when the player is acting).
   - *Ambient*: render-only detail near the camera (insects, small fish, birds in flight, grass motion, leaf litter). It is spawned deterministically from seed + cell + time out of world queries. It has no sim state and costs nothing when off screen. Most of the "bugs and fish" detail lives here. If a species later matters to play (fish as food, for example), its numbers live at the region tier and the ambient tier only draws them.
2. **Content is data.** Plants (already: `world/vegetation/palette.ts`), animal species, resources, buildings, recipes and eras are typed registries with ids and versioned schemas. Adding a building means adding an entry (footprint, cost, era, needs, effects) plus an optional behaviour hook, never a new subsystem. A new registry follows the M3-04 palette pattern: data in one module, rules in pure functions, overlays and inspector rows generated from the registry.
3. **One model for every society.** A *group* (band, tribe, village, city, civilization) differs by stage, size and whether it has a fixed home (nomads have none). Eras and knowledge unlock building categories. Rival gods (DLC) reuse the same groups with a different patron.
4. **Simulation LOD keeps the sim affordable.** Individuals are promoted from aggregates where detail is visible or needed, and demoted back otherwise, without changing outcomes in a way the player could notice. Exception (2026-12-23): people of controlled settlements keep a permanent record and only their movement is simplified (see "Persons"). Determinism (seeded RNG, fixed tick) holds at every tier. Budgets per tier get added to "Performance budgets" before each tier is built.
5. **Every new system states its cost** (worker ms, main-thread ms, draw calls, memory, test time) in its roadmap entry and measures it in its PR, as M3 already does.

## Settlements: control, planning and survival (owner direction 2026-12-21; design for M5)
The owner's ideas, refined into one model. Built so far: the group with its stage, home, members and stocks (M5-03, "Settlements" in ARCHITECTURE.md). M5 tasks are written from this section.

### Control
- **Controlled settlements** (inside the god's reach, with enough devotion; see "Decisions made for the owner") have a per-settlement **planning toggle**:
  - *Steward* (default): the player places buildings and assigns work.
  - *Autonomous*: the villagers plan for themselves.
- **The player can always override.** Under autonomy, the player can place, move or cancel anything. An override becomes a *directive* the planner respects and plans around. It is not undone at the next planning pass.
- **Settlements outside control are always autonomous.** That includes neutral, rival and hostile ones (pillar 1: the world surprises the player). Autonomy is not a separate AI: it is the same planner the player can lean on.
- **Resolves the open question.** Placement is direct where the player rules, and the people still act on their own needs everywhere else.

### One planner, two users
- **Placement is data-driven.** Every building type in the catalog (see "Content is data") declares:
  - what it needs: a resource in a catchment radius, terrain (slope, flood risk, water access, soil), and distance to homes, storage and roads;
  - what it avoids: hazards, and buildings it conflicts with;
  - what it enables: jobs, storage, and adjacency bonuses.
- **Site score.** The planner scores candidate sites on a settlement-local grid from these terms, using the `World` queries (vegetation wood, wildlife and fish density, fertility, water, later ore and stone). Ties break by seeded RNG, so results are deterministic.
- **Autonomous settlements** build on the best-scoring site for their most urgent need.
- **For the player, the same scores** draw placement hints: good spots glow while a building is being placed. A tap still places anywhere legal. This gives one system to test, tune and explain ("why did they build there?" becomes an inspector row listing the score terms).

### Needs, stocks and urgency
- **Stocks and flows.** Each settlement keeps stocks and flows per resource: food (by source), water, wood, stone, and later more.
- **The key number is days of supply:** stock / net consumption. Urgency grows as days of supply fall and with how much of production was lost: a lost farm that was 80% of the food is an emergency, one that was 10% is a nuisance.
- **Urgency levels** are comfortable, strained, shortage, emergency and famine. They drive:
  - how fast workers are reassigned;
  - what the planner builds or rebuilds first;
  - risk taking: longer hunting trips, fishing in storms, raiding neighbours;
  - migration as a last resort;
  - prayer: urgent settlements ask their god for help, which is a natural faith hook (a miracle that ends a famine earns devotion).
- **Food sources** are hunting, fishing, farming, herding and foraging.
- **Other work** includes water collection, wood cutting, mining and quarrying, and harvesting (reeds, clay, fibres, ...).
- **Each activity is a registry entry** with:
  - the resource it reads and depletes at the region tier (wildlife, fish, vegetation, deposits);
  - yield per worker, by season and weather;
  - the tools or buildings it needs, and its regrowth rules.
- Depletion and regrowth live at the region tier, so over-hunting and clear-cutting are real, slow consequences.

### Catchments and relocation
- **Catchment yield.** Every production building has a catchment (for example a woodcutter's camp: wood within radius r), and it tracks its catchment yield against its design yield.
- **When to move.** When the yield stays below a threshold for N days, the planner compares the best new site's score, minus the move cost, against staying. The move cost is a new building less what the pieces of the old one give back ("A grounded world"). Hysteresis stops flip-flopping.
- **Autonomous settlements** move by themselves: salvage, then rebuild near the resource.
- **Steward settlements** raise a notice instead ("woodcutter's catchment is exhausted: move?"), with the suggested site highlighted.
- **Nomads use the same mechanism.** Their camps are cheap and portable and their move threshold is high, so moving is their normal life rather than an exception. A band that settles is a group whose move threshold drops as it invests in buildings.

### Cost and determinism
- **Planning is coarse.** It runs about once per game day per settlement, at the region tier, and moves to a worker if large settlements need it.
- **Individuals take jobs from it.** Simulated individuals near the camera take jobs from the plan; everywhere else, work is applied as aggregate flows (simulation LOD).
- **Everything is a pure function** of the sim state and the seeded RNG, testable headless.

### What the world offers
Deposits of stone, clay, salt, iron, copper and tin, and the fish each water can hold (M5-01, "Deposits and fish" in ARCHITECTURE.md). Stone or clay is near almost all good land; ores are a journey, tin the longest, so the bronze and iron ages pull people into the mountains.

## A grounded world: buildings, damage and wreckage (owner direction 2026-12-26; design for M5)
Agreed with the owner; not built. Tasks: M5-31 (models in pieces), M5-49 (goods), M5-07 (buildings), M5-50 (damage and repair), M5-51 (fire), M5-52 (people caught inside).

**Everything has a place.** What exists is somewhere on the planet: people, buildings, goods, wreckage. Wood lies in a store, in a pile or on a shoulder, and a store that burns takes the food inside with it. A settlement's stocks are the sum of what lies in its places, not a number of their own. This holds in full for controlled settlements and what the player can see. Distant settlements are simplified (simulation LOD), and must agree with what is found when one looks closer.

**Buildings are made of pieces**, about 8 to 20 each: posts, wall sections, roof halves, a door. Fewer would not be worth breaking; more cannot be read on a phone.
- A piece has a material, the amount that went into it, what holds it up, and one of four states:

| State | In the building | As salvage |
|---|---|---|
| Sound | does its work | used again whole |
| Damaged | does its work worse (draughty, leaking), still holds | used again after some work |
| Broken | does nothing, holds nothing | some raw material |
| Destroyed | gone | nothing |

- **The cause decides the state.** A storm tears off roofs and leaves good timber; fire eats wood and thatch and leaves stone; a flood carries light pieces away. So how a building was lost matters afterwards.
- **Collapse follows simple support rules**, no physics engine: a piece whose supports no longer hold comes down, and the fall damages it and what is under it. The sim decides the result at a fixed tick; the falling itself is animation. This keeps it the same at every speed and after a reload.
- A building works as well as its pieces do: home quality, storage room and work follow from them.
- Salvage never gives back more than went in.

**People repair, the god directs.** Repair and salvage are work like any other: people take what lies nearest, first from the wreckage, then from the stores. The player sets priorities and can help; nobody manages single planks.

**Limits that keep it fun:**
- Damage comes from events worth a story (storm, fire, flood, attack, the god), not from constant wear.
- A loss must not end a village: the simplest shelter can always be built from what the wreckage gives and what can be gathered by hand nearby, also when a fire left nothing.
- Wreckage goes away: it is used, cleared, or rots slowly, and loose piles are capped and merged.

**People inside** a collapsing building get out in time until wounds exist (M5-12). From M5-52 on they can be hurt or trapped; others dig them out, or the god lifts the wreckage off them. That is a deed people witness and talk about.

## People, daily life and the god's character (owner direction 2026-12-23; design for M5)
How the ideas the owner likes from other games fit into one design. Only the records of persons are built (M5-02). It adds to "Settlements" above; it does not replace it.

- **Dwarf Fortress is the person**: body, mind, history.
- **Oxygen Not Included is the day**: who does what, and when.
- **Necesse is the place**: homes, zones, storage, jobs.
- **Black & White is the player**, above all of it.

The systems meet in one question: *who does this job next, and how well?* A flood takes the farm, food runs short, hunting becomes urgent, someone goes with a bad leg and is mauled, the wound festers, the family prays, and the god answers or does not. New features should join this chain rather than stand beside it.

**Rules of thumb.** The player sets rules and does not give constant orders: a settlement runs acceptably if its menus are never opened. Every detail shown about a person has an effect. Every feeling and refusal can show its reason.

### Persons
- **Everyone in a controlled settlement has a permanent record**: name, birth, family, body, traits, skills, likes and dislikes, relationships, feelings about the god, history. A record is never turned back into a number. Far from the camera only movement and job steps are simplified. Settlements outside control stay aggregates with a few notable persons; the rest get records, generated from the seed and consistent with the aggregate, when control is gained. If control is lost, existing records stay.
- **Size**: 30 to 150 named people per settlement. The founding group has 30 to 42 (M5-02): few enough to get to know, enough for three to five houses, a third of them children. A person belongs to a **house**, the family name; couples join the smaller house of the two.
- **Traits, likes and dislikes are registries** ("Content is data"). An entry must name its effect (mood, work speed, job choice, relationships), or it is not added.
- **Age** advances one year per game year (8 days).

### Body and wounds
- Parts: head, torso, two arms, two legs, eyes. Their state gives four **capacities**: moving, handling, sight, stamina. Every activity declares how much it depends on each, so a one-armed woodcutter is slow but can be a good shepherd or priest.
- A **wound** has a part, kind, severity, bleeding, cleanliness and infection. Infection races healing. Rest, clean water, warmth, food and a healer help; dirt, swamps, hunger and overwork hurt.
- Injuries are fairly common, infection is usually survivable with care, and limb loss is rare. Loss is permanent except for prosthetics by era (peg leg, iron hand) or a very expensive miracle.
- **Disease** can travel downstream through rivers, so a village upstream can sicken one below it.
- Body data exists from the first person record, all healthy, so wounds do not need a save migration of every person.

### Mind and relationships
- Mood comes from needs, home quality, food variety, family nearby, likes and dislikes, and recent events. Low mood builds stress; stress breaks out according to traits (sulking, quarrels, binge eating, refusing work).
- Relationships (kin, friendship, grudge) change through events. Grief is real and lasts.

### Day, priorities, homes and zones
- **Schedule blocks**: work, worship, free time, sleep. They follow local dawn and dusk, so winter workdays are short. Where the sun does not rise or set that day, they fall back to local clock time.
- **Worship hours are the main trade-off**: more faith for the god, less food for the people.
- **Job choice** scores urgency, the settlement's priority for the activity, personal priority, skill, capacities and distance. One target can be marked urgent.
- **Presets first** ("Harvest", "Holy day", "Danger"), with overrides per person. No full person-by-job grid on a phone.
- **Homes** are assigned to families. **Zones** (farming, woodcutting, grazing, storage, no-go) are painted. Unassigned people and unpainted settlements get sensible defaults from the planner.

### History
- Persons, houses, effigies, settlements, herds and famous objects have histories. A history is a list of references to short **events** (`tick`, kind, place, ids, numbers, cause) in one shared record, the [chronicle](systems/chronicle.md); sentences are written only when shown. Nothing stores prose.
- Major facts are permanent; minor memories fade and are dropped past a cap per person.
- The first settlers arrive with generated ancestors, friendships and feuds. There is always at least one feud between two houses, begun 2 to 55 years ago by a deed both remember (a killing, a stolen herd, a burned store, a broken betrothal), and no marriage crosses it.
- Names in a history are links: a person leads to a spouse, a famine, a wolf pack.
- Persons can be marked as **favourites**, which raises notices about them.

### The person sheet
A tap on a person opens a small card (name, age, job, what they are doing and why). Swiping it up opens the full sheet, in tabs (2026-12-29): **Now, Body, Mind, Family, Faith, Life**. They hold body, mood, traits, skills, likes and dislikes, family and relationships, feelings about the god with the facts behind each, and the history.

### The god: love, fear and awe
- At the start the player picks a name and **god, goddess or neither**. It changes effigies, forms of address, prayers and legends, never powers.
- There is **no choice of good or evil and no single alignment slider**. Reputation comes from deeds, as witnessed or heard about, and can differ between settlements.
- Each person holds three feelings from 0 to 100:

| Feeling | Earned by | Strength | Weakness |
|---|---|---|---|
| Love | healing, rescue, good harvests | lasts, survives bad years | slow; they come to expect help |
| Fear | punishment, disasters, sacrifice | fast faith, strict obedience | fades; people hide, flee, revolt |
| Awe | rare, spectacular miracles | spreads to distant settlements | repeats are worth less |

- **Devotion** (the number that decides control) is derived, not stored: per person `100 x (1 - product(1 - w x feeling / 100))` over the three, and the mean over adults for a settlement. The weights are for tuning. The mix gives a settlement its look and behaviour (festivals, or silent streets and altars). A god who does nothing gets doubters.
- **Fear is a real strategy with its own problems**, not a losing one.
- **Followers can turn on the god**: they flee, stop praying or tear down an effigy, always after visible warning signs.
- **Obedience**: devoted followers follow the rules reliably and break them only for reasons such as hunger, fear or grief, which are always shown.

### The hand
- Holding on a **person** lifts them, inside the god's reach. Setting them down gently is a rescue or a carry; on a workplace it gives them that job; on an altar it is a sacrifice; letting go with speed throws them.
- A **throw** is a command carrying the release point and velocity. The sim computes the flight and the landing, and the result goes through the body system: they may die, break legs, drown, or swim home and become a legend.
- A **sacrifice** gives a burst of faith, fear in witnesses and grief in the family. Each repeat is worth less.
- **Children can never be sacrificed or thrown.** A child can be lifted, and is always set down gently.
- Holding on **land** already places an effigy (M4-02). A person under the finger wins, with a generous touch target, a distinct highlight before the lift, and a clear way to cancel.
- **Tone**: dark comedy. Funny throws, serious grief, no graphic gore.

### Openings
The owner's idea (2026-12-23): start with a single effigy outside a small village, built by your only worshipper, and work your way up from one.
- **The lone believer** is the default opening (a small first form in M5-40 and M5-45, complete in M5-21). The effigy is crude and stands outside the village because the others do not believe. The believer is a full person with a reason for believing, kin in the village and people who mock them.
- **It starts without control.** The village is neutral and runs itself; its devotion is far below 60. The player has the hand, small miracles and one person's prayers. Belief spreads person by person through witnessed deeds and rumour, and planning controls unlock when the village is won. This also teaches the game one step at a time.
- **Everyone in the starting village has a permanent record from the start**, an exception to the rule that settlements outside control are aggregates.
- **Losing the only believer hurts but does not end the game**: after a while someone else is drawn to the effigy.
- **Openings are data** (group and stage, effigy, starting feelings and relationships, season, stocks, history facts), so more can be added as content grows. Ideas: a wandering band that carries its effigy; a forgotten god with a ruined effigy and old legends; a god blamed for a disaster; shipwreck survivors. Each has to begin with one effigy and one believer ("The one who finds you"), so an empty world where the player chooses the site is dropped.

### Zoom decides the controls
| Zoom | The player controls |
|---|---|
| Planet | effigies, weather, which settlement needs attention |
| Settlement | zones, buildings, priorities, schedule |
| House | who lives there, comfort, storage |
| Person | body, mood, skills, family, history |

### The screen and the camera
Owner, 2026-12-27, from [mock-ups](https://claude.ai/artifact/4FiHwoQNsw97qk2pF5fdbt) (private to the owner; the tasks M5-53 to M5-55 say all that is needed):
- The owner plays upright: design for that first, sideways must work.
- Less on the screen, as in Genshin Impact and Honkai: Star Rail. Taken from them are principles, not looks: the world has the middle, controls sit at the edges, actions in an arc around the thumb, details on a tap, the rare things on one full page.
- Chosen: **one hand button** that fans out into the powers (Option A), plus **a hold on a place** that opens the same powers around the finger (from Option C). Both are built (M5-54, M5-55, "The controls on the screen" in [rendering](systems/rendering.md)), as is the full page behind the menu button. Not chosen: a bar of tabs along the bottom (Option B), as it always covers the world; its labelled trays are the fallback if the powers outgrow the fan.
- Camera first: one finger moves, two fingers zoom, turn and tilt, a double tap flies there, a compass jumps between heights, the camera can follow a person (built in M5-53, "Camera controls" in [rendering](systems/rendering.md)).

### Time
**The published game has low speeds only (owner, 2026-12-26).** 100x, and 10x with it, are tools for development and testing. Players get pause, 1x and something much lower than 100x; the trial is 2x and 4x (built in M5-48), judged in M5-41. A day is 16 minutes at 1x and 4 at 4x; a year of 8 days is 2 h 8 min and 32 min. So whatever has to happen for the fun of it must happen within minutes at 1x to 4x: tune the pace for that, never for 100x.

Even so an infection could kill unseen. Serious events (danger to a favourite, a festering wound, famine, revolt) lower the time speed and raise a notice. The player can turn this off.

### Kept for later, or left out
- Later: trade, specialists who can be recruited, artifacts, progress through harder biomes.
- Automation expansion: ONI's pipes, gases and machines.
- Left out: Necesse's hero combat, because the player has no body in the world.

## Rank, belief and inner life (owner discussion 2026-12-26)
Agreed in discussion; of it the record of events (M5-32) and witnesses, beliefs and feelings (M5-33) are built. Designed in D-01 ([chronicle](systems/chronicle.md)) and split into tasks (M5-32 to M5-47). It adds to "People, daily life and the god's character".

**The arc.** The player starts by knowing one person and ends by holding a world, and can always zoom back to a single life. When goals conflict, attachment to people wins (confirmed by the owner, 2026-12-26, for now). The owner also likes the other three, power and spectacle, building, and exploring: they stay goals, they only give way.

**Rank and zoom.**
- *Faith* is spent on miracles. *Power* is the god's rank. It rises from depth of devotion: the sum of the adults' devotion (chosen by the owner, 2026-12-26; not from great deeds as such). The first numbers are set (M5-39, "Power and rank" in [god-powers](systems/god-powers.md)), judged in M5-41.
- Rank sets how far the camera can rise: whisper (effigy, path, village smoke), village, valley, region (the world's curve), world (the whole planet). Each rank brings a new kind of play, not only a wider view.
- The first two ranks are built (M5-39), the others come later (M5-67). They begin to count when people live there: before, the player looks for a place and sees the planet. Zoom is never taken back. Lost power costs miracles or control.
- The faster player speeds (see "Time") may also unlock with rank, or give way to "skip until something happens". Open; asked in M5-41. That faith is almost free at 100x ("Milestone 4 review") no longer matters, since players do not get it.

**Beliefs about the god (strong form, chosen by the owner).** The religion is what people think the god did.
- A deed is stored once, as a fact. A person holds only a short belief about it: which deed, how they read it (mercy, wrath, ...), how sure they are, and who told them.
- Witnesses read the same deed differently, by their values and by what it did to them. Stories change as they are passed on, and the god can be loved or feared for things never done.
- Feelings (love, fear, awe) follow the belief, not the truth.
- The player can always tap a person and see what they believe and who told them. Without that, being misunderstood is only frustrating.
- Old beliefs settle into legends of the settlement, and may become customs such as festivals.
- What truly happened, and who did it, stays in the record; the player sees it next to the belief. The god can be credited or blamed for what nature or people did (a rescue, a burned store). Every story starts from a real event, and the wrong part is who did it, why, and how great it was.
- Settled by the owner (2026-12-26): rumours change only the *meaning* and the *size* of a story, never whom or where it happened, and nobody invents one. So the player can always be shown what truly happened.
- Beliefs per person are capped, and rumour spreads at coarse steps, so the cost stays bounded.

**Inner life**, borrowed from Dwarf Fortress in a small form: *memories* that can change a trait for good (a rescued child turns a doubter devout), a few *values* that decide how deeds are read, and one *dream* per person, which gives natural prayers. No tissue layers and no long lists of personality scales: a few strong traits a player can remember.

**Prayers are the quests.** They come from real needs, and they can conflict.

**Build order.** People walk and have needs (M5-31, M5-04, M5-05); they see, believe and talk (M5-32 to M5-35, M5-47), and the owner has a first short look (M5-46); a small playable opening with one devotee, one village, rain and lightning, and the first two ranks (M5-36 to M5-40, M5-45); then the owner plays it on a phone and decides what follows (M5-41). Wounds, sacrifice and revolt come after that.

**Where people think.** The owner prefers it off the main thread. Settled in D-01: their state and quick rules stay on the main thread, because the hand, the miracles and the saves need them at once; slow thinking (paths, choice of work) is cut into jobs from the first task on and moves to a worker when a measurement says so (M5-42). Reasons and budgets: "Where people think" in [simulation](systems/simulation.md).

## The first believer, guidance and touch (owner discussion 2026-12-27)
Design only; nothing here is built. It sharpens "Openings", "The hand" and "Rank, belief and inner life" above. The idea that ties it together: *you are something immense, and you come to love someone small.*

### The one who finds you
- **Every new world starts with one effigy and one person at it** (owner). They find the god by being the first to believe; the player does not pick them. They belong to a small village that does not believe yet. What the bond becomes, loving, fearful or awed, is up to the player.
- They are the thread through the game: a face to care about, a place to return to (one tap brings the camera back to them), and the first voice the player hears. They are a favourite from the start.
- **When they die, the bond passes to their child** (owner). The child knows the god from the parent's stories, but their own feelings are their own: the bond can begin in love, in fear or in doubt.
- **With no child to inherit it, the player chooses** someone whose faith is strong enough (owner). If nobody's is, someone finds the god again after a while, as the first one did (no dead end, "Openings").
- So the long story is a family rather than one whole life: at player speeds a year takes 32 minutes to 2 hours, and nobody ages faster for it. Other turns can come later (owner). Open: which child, a child who is still small, what happens when the believer loses faith but lives, and how strong is enough (M5-63).

### Why they need you
- **The need differs from world to world** (owner). It follows from what is true there: place, season, weather, the village, the believer's kin and character. The seed decides between those that fit, so the same seed tells the same story.
- **It is real.** The need exists in the sim before anyone prays for it, others may suffer from it too, and helping changes it. No need is only a line of text.
- **There is always a way to help** (owner). A need is offered only if a power the player has now, at a place in reach, eases it, and the faith of a new world pays for that. This holds for later prayers too: people do not pray to this god for what no power can do. The faith for it may have to be saved up first, and then the prayer says so.
- **The player can see what would help** (owner): the prayer says what is wrong, a mark shows where, and the powers that would help are lit in the hand. It does not say how the deed will be read; that stays the surprise.
- Not helping is a choice with consequences, never the end of the game: nature may solve it, or it gets worse, and another need follows.
- Needs are a registry, so each new power adds some:

| Need | What helps | Possible from |
|---|---|---|
| The dry spell: the village is thirsty | rain | M5-40 (done) |
| Cut off: steep ground on the way to water or kin | raising or lowering land | M5-40 (to water, done) |
| Someone lost, out in the wild | carrying them home | M5-58 (done) |
| No wood, a cold hearth | a tree set down at the store | M5-59 (done) |
| Someone sick or hurt | healing | M5-17 |

### Guidance
Something always tells the player what they could do next, and none of it is mandatory (owner).
- **The believer is the guide.** Their prayers are the hints; there is no separate tutorial. Ignoring them is play too.
- **The world points before the screen does**: a glow, smoke, a sign over a head. Then a mark at the edge of the screen for what is out of view.
- **Notices are rare** and about someone by name ("Oda is calling you").
- **The first minutes** (M5-45) say it in one line at a time: look closer, hear the prayer, help, see the word spread, change the speed. Each goes for good once it was done, in whatever order ("The first minutes" in [rendering](systems/rendering.md)).
- **A written guide** in the menu fills in as things are discovered (M5-60).

### Touch what is there, call what is not
- **What can be seen is touched**: a hold on a person, tree or rock lifts it; it is set down or thrown.
- **What is not there yet is called**: a hold on empty ground opens the ring (rain, lightning, effigy).
- **The god never explains.** What a deed meant is decided by those who saw it.
- Not chosen: drawn gestures. They are easy to get wrong on a phone and compete with moving the world.
- **Help has a price in meaning.** Pulling up trees for the village or speeding up a building (ideas of the owner) makes some grateful, some lazy, and angers whoever loved that tree. Otherwise a god who does all the work turns people into spectators. For trees this is built (M5-59): the first gift is mostly kindness or a wonder, each further one that nobody prayed for is more and more "the god does our work", which brings little love and takes awe and fear away.
- A first small form of the hand comes early (M5-58, M5-59); throwing people and wounds stay with M5-18.

### Mood follows reputation
The mood on opening the game depends on how the god is seen: *loved*, warm light, songs, flowers at the effigy; *feared*, long shadows, hushed ways, people who flinch; *in awe*, mist, distant fires, pilgrims. Height matters too: far up is vast and lonely, close down intimate. It is read from the feelings that exist and changes nothing in the sim (M5-61).

### Sound and voice
The game has no sound yet. The owner wants the spoken word to be part of the guidance. Proposed, not yet decided: an invented language of murmurs, chants and cries, with the meaning as text, because names and stories are generated and cannot all be recorded. Music by reputation. Files are made outside (a music or voice tool, or an actor) and added to the project, with their licence noted; the game calls no such service while it runs. (M5-62.)

### Pace of faith
Faith came too fast for what there is to spend it on (owner): one effigy paid for a dab of land every 13 seconds at 1x.
- As a trial an effigy gave 6 per game hour instead of 15 (M5-57). Since M5-38 people give it: a founding group about 3.3 an hour by its worship and its effigy 1, never more than 6 together. That is the frame all later sources of a village share in (numbers: "Faith" in [god-powers](systems/god-powers.md)). It is tuned again whenever there is more to buy.
- **Income is planned as a whole, not per source.** The measure is how many minutes a player saves up for a typical miracle. A new source (worship, legends, festivals, sacrifice) shares in that income or replaces some of it, and does not simply add to it.
- Slower must not mean only more waiting: shaping land, rain and lightning (since M5-37) are all one can do so far.

### Developer mode
One switch, off by default (owner's idea). Off, only the game is seen. On, the tools appear: performance figures, raw values and coordinates, the map overlays that are no help in playing, 10x and 100x (M5-48), later "make it rain" or "give faith". It changes what is shown and offered, never the rules. (M5-56.)

## Animals, effigies and what we borrow (owner discussion 2026-12-29)
Ideas of the owner; the owner accepted the recommendations below as a whole.

### Herds and single animals
- **Believable first** (M5-68): herds rest, sleep at night, keep clear of villages and walk around huts. **Then they react** (M5-69): they flee lightning, hunters, predators and the hand, gather at water, and grow bold or shy by how they are treated.
- **An animal can be lifted** (M5-70). Herds stay one point in the sim; an animal becomes a saved individual only when it matters: held, kept, named or part of a story. One set free joins its herd again and is forgotten.
- **Where it is set down gives it its meaning** (M5-71): a pen makes livestock, a butcher food, an altar an offering, a hungry family's door a miracle they talk about. An offering may answer a prayer or come unasked; those who saw it decide what it meant. It is the gentler step before human sacrifice (M5-19).
- Animals can be named and have histories, such as the wolf that killed three people.

### The effigy is yours
The player designs it by category: body, head, pose, material, what it holds, aura (M5-72). Some parts are free from the start, others are earned through deeds, so a feared god is offered other parts than a loved one. Looks never change powers.

### Control
The god has full say over their own choices and the land. People keep their will: they can be guided, not steered like units.

### Callings and commandments (owner, 2026-12-29)
How much of Oxygen Not Included's management we take: enough to rule, never a job of its own.
- **For the village**: a few priorities (food, wood, building, worship), presets for the day, one target marked urgent.
- **A calling** is for one person: "you are my fisher", or a job they may not do. Everyone else chooses by skill and liking.
- **A commandment** is for all: "no one eats deer", "fast before the holy day". At most three hold at a time (a starting value). It replaces food rules per person.
- **Obedience follows devotion.** The devoted obey; those who barely believe ignore both. Hunger, grief or love can break a commandment, always with the reason shown; it leaves guilt, and some resent the rule, such as a hunter. One kept for long can become a custom (M5-44).
- **A village that is never managed does fine.** Control makes it the player's own; it does not keep it alive.
- Left out: a grid of persons and jobs, and food settings per person.

### Borrowed from other games
| Game | Taken | Where |
|---|---|---|
| Black & White | people learn from what the god does; the world shows what kind of god it is | M5-43, M5-61 |
| Dwarf Fortress | named animals with histories; art that shows real events | M5-70, M5-44 |
| Oxygen Not Included | overlays (warmth, water, food, belief, fear); a "why" behind every problem; priorities and schedules in a light form | M5-74, M5-08, M5-78 |
| Necesse | zones that are drawn and then worked | M5-08 |
| Terraria | people arrive when conditions are right; rare nights change the rules | M5-75 |
| Core Keeper | something of worth glimpsed at the edge of the fog | M5-76 |
| The Planet Crafter | visible stages as barren land turns green through the god | M5-77 |

Left out: hero combat, crafting menus and the hunt for gear, because the player has no body in the world.

## Decisions made for the owner (2026-12-22)
The owner delegated these; the owner can change any of them, best before the milestone named.
- **v1 ends at an early iron age.** Eras in v1: stone, bronze, iron (shelters, water collectors, docks, farms, workshops). Solar panels and automation come later as entries in the same building catalog plus the "Technology, logistics and automation" layer. This keeps v1 finishable and matches PILLARS.md. (Before M5.)
- **Control needs reach and devotion.** A settlement is controlled when it lies inside the reach of any of the god's effigies and its devotion is at least 60 of 100. No effigy has to stand in it. Control is lost when devotion stays under 40 for 3 days, or at once when no effigy reaches it any more; the gap stops flip-flopping. A lost settlement becomes autonomous, keeps its buildings and drops the player's directives. The numbers are starting values to tune. (Before M5.)
- **The world pauses while the app is closed in v1.** Offline simulation stays a later option (M6). M4-05 saves the state on close and resumes it. (Before M4-05.)
- **Close-up life stays in two tiers.** Herds, birds and shoals are simulated (M3-07); insects and small fish are ambient and render-only (M3-16).

- **Models are animated in the shader (2026-12-24).** People and moving parts of buildings are animated the way the animals are (M3-08): each vertex knows its part, the vertex shader turns the part about its pivot. No skeletons and no animation files. M5-31 prepares the meshes, M5-04 brings walking and idling, M5-06 working. (Before M5-31.)
- **Defaults for people and the god (2026-12-23).** Proposed in discussion and accepted by the owner as defaults: reliable obedience with shown reasons, rare permanent limb loss, 30 to 150 named people per settlement, fear as a viable strategy, followers who can turn on the god, dark comedy without gore. (Before M5.)
- **The default opening is the lone believer (2026-12-23)**: one worshipper, one effigy, a village to win (see "Openings"). It replaces the player placing the first effigy, which stays only for worlds saved before it. (M5-40, complete in M5-21.)
- **Visual effects (2026-12-25).** The owner asked for richer light and water. Chosen, in this order: ripples, caustics, glowing leaves, cloud shadows (M3-31); close-up shadows and baked ambient occlusion (M3-32); mist and rim light (M3-33). Left out because they cost a phone too much for what they show: planar reflection (a second scene pass, and it needs one flat mirror while the sea is curved and lakes lie at many heights), ray-marched fog, screen-space ambient occlusion, true subsurface scattering, texture maps for roughness. All effects sit behind a quality setting.

## Working efficiently
- Keep docs as memory, but keep them lean: each session reads CLAUDE.md, PILLARS, ARCHITECTURE and ROADMAP in full (under 60 KB together, checked by `tests/docs.test.ts`), then only the pages in `docs/systems/` its task touches. Aim for pages under ~25 KB. Put long measurement tables and history in PR descriptions; the system pages keep the latest numbers, `docs/archive/` the decisions and finished tasks.
- Tests: share full-planet fixtures and prefer small synthetic fixtures (H-01). Watch the suite time (~34 s at 1,512 tests after H-01).
- Stack tasks whose data changes overlap (`PLANET_GEN_VERSION` and snapshot hashes) instead of running them in parallel.
