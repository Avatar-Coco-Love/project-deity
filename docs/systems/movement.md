# Movement of people
Part of the [architecture index](../ARCHITECTURE.md). A section named in quotes ("Fog of war") that is not on this page is found through that index.

**Interfaces** (stable: a change updates this list in the same PR):
- Walks (M5-04, `src/sim/movement/`): `SimView.whereabouts: Whereabouts { id, walk, faces, indoors, doing, needs, thought }[]` (the last ones in [daily](daily.md)), `Walk { path, startTick, speed, by? }`, `walkPose(walk, tick, out)` (place, heading, metres walked, moving; `tick` may be a fraction), `arrivalTick(walk)` (see "Movement")
- Thinking: `Thinker { ask(request), answer(id) -> ThoughtAnswer | undefined, forget(id) }`, `createThinker(work?)` (in process), `think(request)` (pure); `SimOptions.thinker`, `SimOptions.peopleMeter` (a stopwatch for the HUD: the sim has no clock)
- Ground: `createWalkGround(world, middle, obstacles?) -> WalkGround { cell, at, isOpen, window, prepare, changed, rounds }`, `pathRequest(id, ground, from, to)`, `findPath(request) -> { path, by? } | null`
- Things smaller than a cell: `Round { east, north, radius }`, `bend(points, rounds, isOpen)`, `isClearOfRounds(ground, walk, tick, indoors)` (`rounds.ts`, `path.ts`)
- `SimView.layouts: VillageLayout[]` comes from here (see "Settlements"); `MovementSystemOptions.take(settlement, resource, units)` is how meals reach the stores; `held`, `lift(id, tick)`, `setDown(at | null, tick)` are the hand of the god (M5-58, "The hand" in [god-powers](god-powers.md)), and `MovementSystemOptions.lost(id, tick)` says who does not find home, and where
- Flat map: `localPlane(p) -> { at(east, north), locate(p, out) }` (`src/shared/localPlane.ts`)
- Drawing (`src/render/people/`): `createPeopleLayer({ radius, uniforms, surfaceAt, surfaceHeight, lifeAt? }) -> PeopleLayer { object, stats, reservedTriangles, places, update(frame), talked(talk), shown(), pick(x, y, view, isSeen) -> { id, px, onSign, story } | null, dispose() }`, `PEOPLE_TRIANGLES`; `PlanetScene.setPeople(people, whereabouts)` every frame, `PlanetScene.showTalk(StoryToldEvent)` for every telling
- For worship (M5-38): `Movement.whereIs(id)` and `isWorshipping(id, tick)`: it is their hour of worship and they spend it so, on the way too (saying a prayer needs them to be there)
- Signs of talk (M5-47, `src/render/people/signs.ts`): `createTalkSigns(uniforms) -> TalkSigns { mesh, count, shown, add, setPrayers, clear, begin, isWaiting, offer, end, of, dispose }`, used by the people layer alone; the marks are `READING_MARKS` in `src/shared/readingMarks.ts`

## Movement (M5-04, `src/sim/movement/`)
Everyone in a settlement with a home has a place and walks about. The seven points of "Where people think" hold; this is how.

**A walk** is points on the ground, a start tick and a speed. Where somebody is follows from the tick alone; before the start they stand at the first point, after the arrival at the last. Somebody standing is a walk of one point. Nothing moves per tick, and the renderer may ask for any moment between two ticks. Speeds are metres per second at 1x: children 0.95-1.3, adults 1.15-1.45, from 60 on 0.75-1.

**A step**, once in 50 ticks per person at `(tick + id) % 50 === 0`:
1. A thought due now becomes the next walk. No way there: they stay, and rest again before the next try.
2. The ground under them and 60 ticks ahead is looked at (every ~4 m). If it is closed, they **react at once**: a path from where they are to the same goal, else to another (as a stroll without a need behind it, so that a need still urgent sends them off again), else they stop. This one rule covers land shaped under a walk, a path found before the edit, and an effigy raised on the way.
   So does whoever would walk into a hut, the store or the fire, or stands in one: the layout has changed.
3. The needs move on by one step, a meal is taken. If it is time for something else ("Needs and the day"), they ask for the walk that begins 100 ticks later, also in the middle of one.

**Ground**: one byte per 16 m cell of a flat map around the home, closed, steep, or how dear a metre is (32 = level). A cell is `CLOSED` if any of its 4 x 4 probes (5.3 m apart, edges included; the narrowest river is 5 m) is wet (`World.standingWaterAt`) or if it reaches within 14 m of an effigy, and `STEEP` if it is dry but steeper than 0.6 over ~11 m. Only the others are open. It is a function of the world as it is, whenever it is worked out; `TerrainEdited` and a new effigy only forget the cells they touch. What no edit changes is remembered per probe (`World.rememberGround`: the generated height, how far edits may move it), so looking again after an edit costs little and gives exactly the same. Cells within 240 m of the home are looked at ahead, 5 per tick, or all behind the loading box (`Sim.prepareArrival`).

**Paths** (`findPath`): A* over the 8 neighbours in the window sent with the request (the rectangle of both ends and 5 cells around), never across the corner of a closed cell, then pulled straight where every cell crossed is open. A detour longer than the window allows is no way. Goals beyond 1 km are refused.

**Round things** (`rounds.ts`): huts, store and fire are far smaller than a cell, so they do not close any (that would close the village). They are circles in `WalkGround.rounds`, sent with the request, and the way found over the cells is bent round them: along the tangents and an arc, on the shorter side unless that leads over closed ground. Whoever is in one leaves it straight outward. The way into a hut ends before the door, and the last step leads inside (`Thought.into`).

**Cut off**: a few dabs of land make a hill or pit with a steep ring around an open middle. If there is no way over open ground, a second search allows steep cells at 8 times the cost (`Walk.by` = `climb`), and they go at half their pace. Only then, so hills are walked around as long as that is possible. Nobody climbs from larger ground into a pocket of fewer than 6 cells: a hilltop is left, not sought. Water is never crossed: whoever is on an island stays there and walks about on it.

**Land that becomes sea**: miracles cannot do that (lowering stops 1 m above the sea), only a planet made anew by a later version. Whoever stands in water goes straight to the nearest open cell from which the goal can be reached, through whatever is between, and on (`by` = `escape`); a goal on an islet of fewer than 6 cells is refused, and another tried at the next step. If the settlement moves (`recheckSettlements`), all have places at the new home at once; while it has none, nobody has a place and nobody is drawn.

**Places**: a goal is at least 1.5 m from where any other member stands or goes. Whoever stands somewhere without having walked there (they came just now) thinks of nothing for 15-45 s, by person: meanwhile the ground around a new home is looked at, 5 cells a tick, and nobody pays for it with their first walk. This does not depend on that being finished, so nothing about it needs saving.

**Saved** (since version 3, needs and doings since 4): `whereabouts`, with the open request and its window of ground, so that it is asked again on load. People of older saves get a place as soon as the world is there, also in a paused world.

**Waiting**: `MovementSystem.isReady(tick)` tells whether all answers due then are there; if not, `Sim.tick()` applies commands but the clock stands. A `Thinker` over a worker that has failed must answer in some other way, or the world stands still.

**Cost** (150 people in 11 huts, node, 4-core VM, two whole days, needs and meals included): 0.03 ms per tick in the mean (0.010 before there was a day), 0.01 at night and 0.08 in the busiest hour, the morning; so 0.005-0.015 ms per frame at 1x, and at 100x 100 ticks take 3 ms (longest 8-9.5). Longest tick 0.8-2.2 ms, also while everybody gets up or goes to bed. All ground around a home 20-40 ms (up to 120 near a lake), behind the loading box or spread over 150 ticks after an arrival: the longest tick after one is 1.4-2.4 ms on four planets (15-17 before, in the first long walk). Shaping land (200 dabs on each of three planets, 36-41 people, M5-04): the longest of the 8 ticks after a dab is 0.1-0.2 ms in the median, 0.9 at p90 and 2.4 at most. Save: 72 KB as text with 150 people.

## People rendering (M5-04, `src/render/people/`)
**Everyone in 2 draw calls** (and one for the signs of talk and one for the dots, while there are any): one pool for the full models, one for the far versions, a table of vertices in a texture with a row per look, as for the animals. `looks.ts` chooses from the record: under 16 the child (0.62 to 1.38 of the model by age), from 60 on the elder, else hunter or gatherer if that is their best skill, else villager. Clothes take the dye of the house, skin is near that of the house, hair turns grey, height varies by sex and person. Nothing of it is stored.

**Triangles**: a share of at most 12,000 (`PEOPLE_TRIANGLES`), ahead of animals and plants ("Triangle budget split"): 150 far versions and about 40 of them in full, the nearest, from 10 px on. Kept is what those in range can use, whichever way the camera looks: 150 far ones need 6,300, and the whole share would take every tree from a forest seen from 400 m up.

**Size** (M5-65): true size at every height of the camera, so that nobody grows or shrinks against huts and trees while zooming: on a phone ~90 px high from 8 m, 12 from 60 m, 4 from 180 m, gone below 1.6 px (~450 m).

**Dots** (M5-65, `people/marks.ts`): from ~95 m on a light dot with a dark rim stands over everybody, 7 px wide at any distance, gone again at ~350 m, where the sign of the settlement stands for all; none under the fog, and the sign of a talk takes over as it fades in. Drawn as if 30 m nearer: crowns around a village do not hide them, hills do. Their triangles come out of the people's share.

**In their huts** (`isIndoors`) they are not drawn and leave their triangles to the plants.

**Motion** in the vertex shader, by part and pivot:
- Legs swing evenly back while on the ground, so the foot keeps its place there: one cycle covers `4 sin(swing)` leg lengths, and the phase follows the metres covered, divided by the size drawn. The hips sink as the legs open. Never more than 2.2 cycles per second, so at 10x and 100x they glide.
- Free arms swing against the legs; one that holds a spear or a stick hardly, and the tool with it; one that holds up a basket not at all (`heldBy`).
- Standing: breath, weight from foot to foot, a look around. All of it stops while the world is paused.
- They turn over ~0.2 s, and at the end toward what they came for (`faces`).

**On the ground**: height and slope of the terrain as drawn (`PlanetLod.surfaceAt`), feet on the slope, legs upright. Under the fog of war nobody is seen (`fogLife`). Hidden while an overlay is on.

**Tapped** (M5-35, `pick`): whoever was drawn last frame at least 3.6 px high (`TAP_PERSON_PX`, up to ~200 m on a phone) and is nearest to the finger, within 24 px of their body. `isSeen` (the scene) refuses those under the fog, drawn or by cell, and those behind a hill (a ray to their middle that meets the ground earlier). Worked out at the tap only.

**Cost**: 0.1-0.2 ms of main thread with 41 people in the app, 0.15 ms with 150 in node. Debug: `__deityDebug.people()` (with `?perf`).

**In the hand** (M5-58): `PeopleFrame.inHand { person, at, isDown }` draws one figure over `at` instead of where the sim has them, 5% of the distance over the ground (1.2 to 6 m), kicking, also while paused. `isDown`: they sink to the ground. `airOf(id)` is that height, for the name over them. Whoever stands with nothing to look at faces somewhere by hash.

## Signs of talk (M5-47, `src/render/people/signs.ts`)
Stories are seen passing from one to the next. Drawing only: the sim knows nothing of it, nothing is saved, and a new or loaded world starts without signs.

**Which talks**: those that are news to the listener, `new` or `turned` of `StoryTold`. The others (`surer`, `unmoved`, `doubted`) are most of all talks once a story is known; they show nothing, and nobody stops for them. So a village is busy while a story spreads and calm afterwards.
- Over the **teller** a speech bubble with the mark of what they believe.
- Over a **listener who changed their mind** (`turned`) a thought bubble (two drops in place of the tail) with the mark of what they believe now, from their record. Whoever hears a story for the first time gets no sign, also if they read it otherwise than it was told: they show it when they tell it.

**The marks** (`src/shared/readingMarks.ts`) have a shape as well as a colour, on the dark ground of the cards by day and night, unlit: mercy a green heart, wrath a red bolt, wonder a yellow star, neglect a blue ring, chance a grey die (never told, so only on cards). The card of a person shows the same mark beside what they think; that is where the player learns them. A test holds that no two shapes are alike.

**Prayers** (M5-38): over whoever prays for something (`setPrayers(SimView.prayers)`) a mark for what they ask for (`PrayedFor.sign`, in `SIGN_MARKS`): a light blue drop for rain, two hills for a way to the water, a fir for firewood (M5-59), a small figure for someone who is lost (M5-58), in the same draw call and among the same 12. It stays for as long as the prayer is open, makes room for a talk of theirs and comes back after it, or when they come out of their hut. A tap on it opens their card.

**How long**: 5 s of real time from the talk, 0.3 s of fading at each end, at any time speed. While the world is paused they stay, so that there is time to read and tap. One sign per person: another talk of theirs shows nothing meanwhile, but a changed mind takes the place of what they told.

**At most 12**, the nearest to the camera first. Whoever has a place keeps it until their sign ends; one that becomes free goes to the nearest who waits, for at most 3 s after their talk. So no sign lasts under 2 s because of others, and none comes and goes as the camera moves.

**Where**: over the head of the person as drawn, 20-28 px wide, in full up to ~150 m and gone at ~200 m on a phone (`TAP_PERSON_PX`: who has a sign can be tapped). None under the fog of war, over anybody in a hut or about to enter one within 1.5 s. The ground, trees and huts hide them (depth test, as if 6 m nearer, so that what stands beside a person does not cut into the sign). Whoever goes into a hut or off the screen loses the sign for good; it ends where it was, outside, once it has stood for 1.5 s, since at 100x people are inside from one frame to the next.

**Standing and facing each other**, up to 5x (all player speeds):
- Who stands turns to the other for 5 s, if they are within 20 m, then back to what they looked at.
- Who walks stands still for up to 1.5 s, but at most 3 m (or 40 ticks) behind where the sim has them, then goes 1.6 times as fast until they are there again: 2.5 s later at 1x. They are drawn at an earlier moment of their own way (`walkPose` at `tick - lag`), also from one walk into the next, so they never leave it, slide or jump. At 4x the stop is about 0.6 s.
- Faster than 5x nobody stops or turns.

**Tapped**: a finger on a sign means the person under it, before anything the sign covers (other people, animals, the sign of the settlement); beside it the thumb's 24 px count as for people. A tap on somebody with a sign, on either, opens their card at the story of the sign, not at the one that weighs most with them. Armed powers keep their taps.

**Cost**: 1 draw call and at most 24 triangles from the 2k reserve, none without signs. With 12 signs over 40 / 150 people 0.006 / 0.02 ms per frame more than without (node); in the app, 41 people, 0.21 ms for the whole people layer instead of 0.15, 36 draw calls instead of 35. Taps are worked out at the tap.
