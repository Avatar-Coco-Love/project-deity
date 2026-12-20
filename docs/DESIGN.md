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

## Open decisions for the owner
- **v1 scope.** PILLARS.md keeps factory automation and advanced tech out of v1. Solar panels and automation fit the "Technology, logistics and automation" layer. Should v1 end at an early era (stone to iron, water collectors, docks), with later eras added as layers?
- **How direct is the player?** Black & White is indirect (followers choose what to build); Age of Empires is direct (the player places buildings). Recommendation: indirect by default (pillar 1, living world), with miracles and effigies as the levers, and perhaps a "suggest" gesture rather than direct placement.
- **Wildlife ambition for M3.** M3-07/08 cover herds, birds and fish shoals. Insects and small fish fit the ambient tier and could be a separate M3 task after M3-08.

## Working efficiently
- Keep docs as memory, but keep them lean: each session reads PILLARS, ARCHITECTURE and ROADMAP in full. Put long measurement tables and history in PR descriptions; the docs keep the latest numbers and the decisions.
- Tests: share full-planet fixtures and prefer small synthetic fixtures (H-01). Watch the suite time (it was ~22 s at 682 tests after M3-04).
- Stack tasks whose data changes overlap (`PLANET_GEN_VERSION` and snapshot hashes) instead of running them in parallel.
