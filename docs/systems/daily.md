# Needs and the day
Part of the [architecture index](../ARCHITECTURE.md). A section named in quotes ("Fog of war") that is not on this page is found through that index.

**Interfaces** (stable: a change updates this list in the same PR):
- What someone does and why: `Whereabouts.doing: Doing { act, block, why }`, their needs: `Whereabouts.needs` (by `Need`), whether they are in a hut: `isIndoors(whereabouts, tick)`, whether they sleep: `isAsleep(whereabouts, tick)`; words for a card: `ACTS[act].name` (when they are there; on the way `ui/personCard.ts` has its own), `NEEDS[need].name`
- Needs: `needsAfter(needs, surroundings) -> Needs`, `urgentNeed(needs, asleep, canEase) -> Need | null`
- Weather: `wetOf(sky) -> 'rain' | 'storm' | null`, `keepsIn(sky, block, tick)`, `remedyOf(need, wet?)`, `isAtHome(act)`; `isFireLit(stocks, sky)` (`src/sim/movement`)
- Hours: `createSchedule(place) -> { blockAt(tick, shift?, earlier?), timeOfDay(tick) }`, `sunOfDay(day, lat, lon) -> { dawn, dusk, rises }`
- Choosing: `actForBlock(person, block, needs, last, tick, seed) -> Act`, `chooseGoal(id, act, tick, place) -> { to, faces, into } | null`, `shiftOf(id, seed)`, `stayTicks`

## Needs and the day (M5-05, `src/sim/daily/`)
**`Act.Astray` (M5-58)**: who does not find home looks for the way within 7 m of one place and goes for nothing else; their needs stand still. Set from outside through `MovementSystemOptions.lost`.

**`Act.Visit` (M5-40)**: in a village that does not believe the hour of worship is no hour by the fire. Whoever believes goes to the nearest effigy, stands 16 to 22 m before it, on the side of the village, for one to two hours and gives faith like anyone at worship; rain does not keep them in, a storm does. A meal, a drink or cold waits until they have prayed, even where the store is empty (0 of 192 days missed on seeds 1 to 48). The others go on with their day. `actForBlock(..., prays)` is told which: `'fire'`, `'effigy'` or null.

Pure rules without state; the movement system ("Movement") calls them at each person's own step, every 50 ticks. Numbers in `params.ts`. `Need`, `Block` and `Act` are saved ids: append only.

**Five needs**, whole numbers from 0 (satisfied) up, one step at a time (a day has 192 steps, an hour 8), so they are the same at every speed:

| Need | Grows | Urgent / full | Seen to by |
|---|---|---|---|
| Hunger | 1 per step | 27 h / 36 h | eating at the store |
| Thirst | 1 per step, 2 outdoors in a dry spell | 13.5 h / 18 h | drinking at the store, also with a meal or when bringing something |
| Rest | 1 awake, 2 for small children and from 60 on | 25 h (12.5 h) / 30 h | sleep, 3 per step |
| Warmth | 1 to 4 below 12 C, the colder the faster; at least 1 outdoors in rain or storm | 72 / 96 steps | a burning fire (8 per step), a hut (6), mild weather (3) |
| Company | 1 alone or at work | 18 h / 24 h | the fire, meals, prayer |

- Temperature is that of the season at the home, colder at night and warmer at noon by 4 C. Rain makes it feel 8 C colder, a storm 14 C.
- **Meals take from the stores exactly what was missed**: hunger is the number of steps without food, and a meal costs that many steps' worth of the person's need. So in the long run a settlement uses what M5-03 said it needs per day, in lumps, whatever anyone does. If there is less, they eat what there is and stay hungry. Nobody dies of it yet: needs stop at full.
- **An urgent need breaks the schedule** (`Doing.why`) and is seen to until it is well down (`eased`), so two needs never take turns. A need nothing can be done about (empty store, no wood) is passed over. A sleeper is woken only by a need that is full.

**The hours** follow the sun of the local day, taken at its noon, so that dusk does not move while the day goes on: up half an hour before dawn, free (breakfast), an hour of worship from 1 h after dawn, work until 1.5 h before dusk, free (supper, the fire), bed 1 h after dusk, or later if the night is longer than the 9 h they sleep. So winter workdays are short (at 50 degrees about 4.5 h against 12). Daylight counts as 8 to 16 h; where the sun does not rise or set at all, the clock counts (6:00 and 18:00). Children go to bed 1.5 h earlier, the old half an hour. Everyone's clock is up to 0.6 h off (`shiftOf`), so the village gets up over an hour, not in one step.

**What they do**, until there are jobs (M5-06): adults go out 45-110 m and bring something back to the store, by turns; children play, the old sit by the fire. In free time whoever is hungry or thirsty eats or drinks before it is urgent, most others go to the fire. For worship they stand behind the fire and face the nearest effigy; children up to 6 do not. It is what gives faith ("Faith" in [god-powers](god-powers.md)); `worshipOver(place, tick)` is when the next one is over for everybody. A group that has just come gives thanks for an hour before anything else (`givesThanks` in movement, M5-38). An act lasts for a time by chance, or as long as its hour; a meal is finished.

**In rain and storm** (M5-36, `shelter.ts`; when it is one: `Sky` in "Settlements"):
- The fire is out: it warms nobody, nobody sits by it, and it is not drawn. Whoever is cold goes to their hut.
- A storm keeps everyone in their hut (`Act.Shelter`: awake, less alone) at all hours, rain only in free time and working hours; they still pray in it. What they have begun they finish, an urgent need still sends them out, and in a free hour of rain they go for a meal.
- **Not for ever**: 12 h after a storm began, 6 h after the rain did, they live by their day again and only the cold drives them in, if they have a hut: at a dead fire nobody waits for warmth. In 16 villages over a year nobody was at home for longer than 18 h, the night included.
- Between sleep and shelter nobody walks: only what they do changes.
- Awake in one hut they tell each other stories ("Rumour").

**What they do is the walk's purpose**: a new act is a thought ("Where people think"), asked 100 ticks ahead, also in the middle of a walk.
