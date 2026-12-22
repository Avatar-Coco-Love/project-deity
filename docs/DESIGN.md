# Design horizon

Read this when planning a milestone or designing a new system, not for every task. It records the long-term direction the owner has set, and the structural decisions that let the game grow to that size without rewrites (pillar 5). PILLARS.md still decides what is in v1.

## Direction (owner, 2026-12-20)
The game combines **Black & White** (indirect god influence, miracles, effigies) with **Age of Empires** (peoples who gather, build and advance through eras) on a living planet that rewards zooming in.

- **Detail when zoomed in close**: forests, plants, animals, bugs, fish. The close-up view should feel alive, not just look sharp.
- **Many kinds of peoples**: nomadic bands, tribes, villages, cities, civilizations.
- **Many things to build**: from early needs (shelters, water collectors, docks, farms) to advanced ones (solar panels, automation). The list will be long and will keep growing.
- **Quality over speed**: a big, beautiful, fun, high-quality game. Decisions should be deliberate, and they should be written down here or in ARCHITECTURE.md.
- **Optimise as we go**: implementation time, test time and session context are costs too (see "Working efficiently").

## Structural decisions this implies
1. **Level of detail for life, not only terrain.** Four tiers, each derived from the one above:
   - *Planet*: per-cell fields (climate, vegetation, later wildlife density, territory). Generated or stepped coarsely in workers.
   - *Region*: populations and densities as numbers (a herd's size, a forest's wood). The sim reasons at this tier almost everywhere.
   - *Local*: individual entities (followers, animals in a herd, buildings), simulated only where they matter (near settlements, near the camera, or when the player is acting).
   - *Ambient*: render-only detail near the camera (insects, small fish, birds in flight, grass motion, leaf litter). It is spawned deterministically from seed + cell + time out of world queries. It has no sim state and costs nothing when off screen. Most of the "bugs and fish" detail lives here. If a species later matters to play (fish as food, for example), its numbers live at the region tier and the ambient tier only draws them.
2. **Content is data.** Plants (already: `world/vegetation/palette.ts`), animal species, resources, buildings, recipes and eras are typed registries with ids and versioned schemas. Adding a building means adding an entry (footprint, cost, era, needs, effects) plus an optional behaviour hook, never a new subsystem. A new registry follows the M3-04 palette pattern: data in one module, rules in pure functions, overlays and inspector rows generated from the registry.
3. **One model for every society.** A *group* (band, tribe, village, city, civilization) differs by stage, size and whether it has a fixed home (nomads have none). Eras and knowledge unlock building categories. Rival gods (DLC) reuse the same groups with a different patron.
4. **Simulation LOD keeps the sim affordable.** Individuals are promoted from aggregates where detail is visible or needed, and demoted back otherwise, without changing outcomes in a way the player could notice. Determinism (seeded RNG, fixed tick) holds at every tier. Budgets per tier get added to "Performance budgets" before each tier is built.
5. **Every new system states its cost** (worker ms, main-thread ms, draw calls, memory, test time) in its roadmap entry and measures it in its PR, as M3 already does.

## Settlements: control, planning and survival (owner direction 2026-12-21; design for M5)
The owner's ideas, refined into one model. Nothing here is built yet. M5 tasks are written from this section.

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
- **When to move.** When the yield stays below a threshold for N days, the planner compares the best new site's score, minus the move cost, against staying. The move cost is a new building less a salvage fraction of the old one. Hysteresis stops flip-flopping.
- **Autonomous settlements** move by themselves: salvage, then rebuild near the resource.
- **Steward settlements** raise a notice instead ("woodcutter's catchment is exhausted: move?"), with the suggested site highlighted.
- **Nomads use the same mechanism.** Their camps are cheap and portable and their move threshold is high, so moving is their normal life rather than an exception. A band that settles is a group whose move threshold drops as it invests in buildings.

### Cost and determinism
- **Planning is coarse.** It runs about once per game day per settlement, at the region tier, and moves to a worker if large settlements need it.
- **Individuals take jobs from it.** Simulated individuals near the camera take jobs from the plan; everywhere else, work is applied as aggregate flows (simulation LOD).
- **Everything is a pure function** of the sim state and the seeded RNG, testable headless.

### Data the world still needs
Resource deposits (stone, clay, ores, salt) as a planet stage, and fish stocks per water body (M3-07 covers fish shoals). These should be added before M5 so settlement placement has something to read.

## Decisions made for the owner (2026-12-22)
The owner delegated these; the owner can change any of them, best before the milestone named.
- **v1 ends at an early iron age.** Eras in v1: stone, bronze, iron (shelters, water collectors, docks, farms, workshops). Solar panels and automation come later as entries in the same building catalog plus the "Technology, logistics and automation" layer. This keeps v1 finishable and matches PILLARS.md. (Before M5.)
- **Control needs reach and devotion.** A settlement is controlled when it lies inside the reach of any of the god's effigies and its devotion is at least 60 of 100. No effigy has to stand in it. Control is lost when devotion stays under 40 for 3 days, or at once when no effigy reaches it any more; the gap stops flip-flopping. A lost settlement becomes autonomous, keeps its buildings and drops the player's directives. The numbers are starting values to tune. (Before M5.)
- **The world pauses while the app is closed in v1.** Offline simulation stays a later option (M6). M4-05 saves the state on close and resumes it. (Before M4-05.)
- **Close-up life stays in two tiers.** Herds, birds and shoals are simulated (M3-07); insects and small fish are ambient and render-only (M3-16).

## Working efficiently
- Keep docs as memory, but keep them lean: each session reads PILLARS, ARCHITECTURE and ROADMAP in full. Put long measurement tables and history in PR descriptions; the docs keep the latest numbers and the decisions.
- Tests: share full-planet fixtures and prefer small synthetic fixtures (H-01). Watch the suite time (it was ~22 s at 682 tests after M3-04).
- Stack tasks whose data changes overlap (`PLANET_GEN_VERSION` and snapshot hashes) instead of running them in parallel.
