# Needs and the day
Part of the [architecture index](../ARCHITECTURE.md). A section named in quotes ("Fog of war") that is not on this page is found through that index.

**Interfaces** (stable: a change updates this list in the same PR):
- What someone does and why: `Whereabouts.doing: Doing { act, block, why }`, their needs: `Whereabouts.needs` (by `Need`), whether they are in a hut: `isIndoors(whereabouts, tick)`, whether they sleep: `isAsleep(whereabouts, tick)`; words for a card: `ACTS[act].name` (when they are there; on the way `ui/personCard.ts` has its own), `NEEDS[need].name`
- Needs: `needsAfter(needs, surroundings) -> Needs`, `urgentNeed(needs, asleep, canEase) -> Need | null`
- Hours: `createSchedule(place) -> { blockAt(tick, shift?, earlier?), timeOfDay(tick) }`, `sunOfDay(day, lat, lon) -> { dawn, dusk, rises }`
- Choosing: `actForBlock(person, block, needs, last, tick, seed) -> Act`, `chooseGoal(id, act, tick, place) -> { to, faces, into } | null`, `shiftOf(id, seed)`, `stayTicks`

## Needs and the day (M5-05, `src/sim/daily/`)
Pure rules without state; the movement system ("Movement") calls them at each person's own step, every 50 ticks. Numbers in `params.ts`. `Need`, `Block` and `Act` are saved ids: append only.

**Five needs**, whole numbers from 0 (satisfied) up, one step at a time (a day has 192 steps, an hour 8), so they are the same at every speed:

| Need | Grows | Urgent / full | Seen to by |
|---|---|---|---|
| Hunger | 1 per step | 27 h / 36 h | eating at the store |
| Thirst | 1 per step | 13.5 h / 18 h | drinking at the store, also with a meal or when bringing something |
| Rest | 1 awake, 2 for small children and from 60 on | 25 h (12.5 h) / 30 h | sleep, 3 per step |
| Warmth | 1 to 4 below 12 C, the colder the faster | 72 / 96 steps | a burning fire (8 per step), a hut (6), mild weather (3) |
| Company | 1 alone or at work | 18 h / 24 h | the fire, meals, prayer |

- Temperature is that of the season at the home, colder at night and warmer at noon by 4 C. The weather is not in it (M5-36).
- **Meals take from the stores exactly what was missed**: hunger is the number of steps without food, and a meal costs that many steps' worth of the person's need. So in the long run a settlement uses what M5-03 said it needs per day, in lumps, whatever anyone does. If there is less, they eat what there is and stay hungry. Nobody dies of it yet: needs stop at full.
- **An urgent need breaks the schedule** (`Doing.why`) and is seen to until it is well down (`eased`), so two needs never take turns. A need nothing can be done about (empty store, no wood) is passed over. A sleeper is woken only by a need that is full.

**The hours** follow the sun of the local day, taken at its noon, so that dusk does not move while the day goes on: up half an hour before dawn, free (breakfast), an hour of worship from 1 h after dawn, work until 1.5 h before dusk, free (supper, the fire), bed 1 h after dusk, or later if the night is longer than the 9 h they sleep. So winter workdays are short (at 50 degrees about 4.5 h against 12). Daylight counts as 8 to 16 h; where the sun does not rise or set at all, the clock counts (6:00 and 18:00). Children go to bed 1.5 h earlier, the old half an hour. Everyone's clock is up to 0.6 h off (`shiftOf`), so the village gets up over an hour, not in one step.

**What they do**, until there are jobs (M5-06): adults go out 45-110 m and bring something back to the store, by turns; children play, the old sit by the fire. In free time whoever is hungry or thirsty eats or drinks before it is urgent, most others go to the fire. For worship they stand behind the fire and face the nearest effigy; children up to 6 do not. An act lasts for a time by chance, or as long as its hour; a meal is finished.

**What they do is the walk's purpose**: a new act is a thought ("Where people think"), asked 100 ticks ahead, also in the middle of a walk.
