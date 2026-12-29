# Shared module
Part of the [architecture index](../ARCHITECTURE.md). A section named in quotes ("Fog of war") that is not on this page is found through that index.

## Shared module (`src/shared`)
Pure TypeScript used by sim, world, workers, and render alike: no three.js, no DOM, no `Math.random()`.
- `rng.ts` - seeded RNG (`createRng(seed)`, `Rng`), plus stateless `hash32(...ints)`, `hashToUnit(...ints)`, `hashString(str)`.
- `math.ts` - `clamp`, `lerp`, `inverseLerp`, `smoothstep`, `degToRad`, `radToDeg`, `EPSILON`, and a plain immutable `Vec3` with `vec3`, `add`, `sub`, `scale`, `dot`, `cross`, `length`, `normalize`, `distance`. Hot loops should use typed arrays instead.
- `cubeSphere.ts` - `Face`, face bases, `faceUvToCube`, `cubeToSphere`, `faceUvToSphere`, `sphereToFaceUv`, `sphereToFaceUvInto(x, y, z, out)` (allocation-free variant for hot loops: writes u, v to `out[0..1]`, returns the face), `faceOf`, `latLonToVec3`, `vec3ToLatLon`, `localEastNorth(x, y, z, out)` (allocation-free local tangent basis: east toward +lon in `out[0..2]`, north toward +lat in `out[3..5]`; used by the climate upwind stencil and coast wave exposure).
- `chunk.ts` - `ChunkId`, `chunkKey`, `parseChunkKey`, `isValidChunkId`, `chunkUvBounds`.
- `types.ts` - `SurfacePoint`, `EntityId` (branded number, `entityId(n)`), `Tick`, `assertNever`.
- `chronicle.ts` - the plain record of something that happened: `EventId`, `Author`, `EventKind`, `ChronicleEvent`, `SeenEvent` (what people can know of it: all but `by`), `Reading` (M5-32, M5-33; what the kinds mean is in `sim/chronicle`, see "The event record").
- `readingMarks.ts` - `READING_MARKS`: colour and shape of each `Reading` for signs and cards, `markPath(shape)` as an SVG path, `MARK_GROUND` (M5-47).
- `commands.ts` / `events.ts` - `Command` and `GameEvent` discriminated unions (on `type`), `CommandType`, `CommandOf<T>`, `GameEventType`, `EventOf<T>`, `EventHandler<T>` (the handler type for `Sim.on(type, handler)`). `TIME_SPEEDS` (`[0, 1, 10, 100]`), `TimeSpeed`, `isTimeSpeed(x)` (M2-08).
- `constants.ts` - global constants (e.g. `SIM_TICKS_PER_SECOND`).
- `scale.ts` - physical scale: `PLANET_RADIUS_M`, `DEFAULT_LAND_RELIEF`, metre conversions (see "Scale and world clock").
- `solar.ts` - pure solar geometry shared by the clock and climate: `AXIAL_TILT_RAD` (23.44 degrees; re-exported by `sim/clock`), `SOLAR_CONSTANT` (1361 W/m^2), `SEASON_CENTRE_YEAR_FRACTIONS` (`[0, 0.25, 0.5, 0.75]`, indexed by `Season`), `declinationAt(yearFraction)`, `dailyMeanInsolation(lat, decl)` (see "Climate"), `seasonBlendWeights(yearFraction, out?)`, `seasonTrendWeights(yearFraction, out?)`, `seasonalValue(spring, summer, autumn, winter, yearFraction)` (see "Day/night and seasons"). It lives in `shared` because `world` must not import `sim`.
- `seed.ts` - `DEFAULT_WORLD_SEED` (`'deity'`), `parseWorldSeed(search)`: reads `?seed=` from a URL query; decimal integers up to 9 digits become numbers, anything else stays a string (truncated to 64 chars), blank/missing gives the default.

### Coordinate conventions
- Right-handed, **Y-up**. The planet is the unit sphere at the origin; terrain height and planet radius are applied on top.
- **Faces:** `PX=0, NX=1, PY=2, NY=3, PZ=4, NZ=5`. Face-local `(u, v)` in `[-1, 1]`; cube point = `normal + u*uAxis + v*vAxis`; every basis satisfies `uAxis x vAxis = normal` (outward, CCW winding from outside).

  | face | normal | uAxis | vAxis |
  |------|--------|-------|-------|
  | PX   | +X     | -Z    | +Y    |
  | NX   | -X     | +Z    | +Y    |
  | PY   | +Y     | +X    | -Z    |
  | NY   | -Y     | +X    | +Z    |
  | PZ   | +Z     | +X    | +Y    |
  | NZ   | -Z     | -X    | +Y    |
- **Cube -> sphere:** spherified-cube mapping, `x' = x*sqrt(1 - y^2/2 - z^2/2 + y^2*z^2/3)` (cyclic). Over a 16x16 grid the max/min cell solid-angle ratio is ~1.19 (plain normalization: ~4.5).
- **Sphere -> face uv:** face = dominant axis (exact ties on edges/corners resolve X, then Y, then Z); uv via a closed-form inverse, round-trip error ~1e-15.
- **Lat/lon (radians):** latitude from the equator, +Y = north pole (`lat = +pi/2`). Longitude in `(-pi, pi]`, `lon = 0` along +Z, increasing toward +X (eastward, CCW seen from above the north pole). `vec3ToLatLon` returns `lon = 0` at the poles.
- **SurfacePoint:** a unit-length direction from the planet center (`Vec3`).
- **ChunkId** `{ face, lod, x, y }`: at `lod` L a face is a 2^L x 2^L grid of chunks (lod 0 = whole face); `x` runs along u, `y` along v, both in `[0, 2^L)`. Key format `"face/lod/x/y"`.

### RNG rules
- Algorithm: sfc32 (128-bit state), seeded from a uint32 via splitmix32. String seeds are hashed with `hashString`.
- Every system gets its own stream via `rng.fork('label')`. A fork depends only on the parent's seed and the label, so it never advances the parent and adding a system never changes another system's stream.
- Never share one stream across unrelated systems. Never call `Math.random()` in sim or world code.
- For per-cell / per-chunk values that must not depend on generation order, use `hash32(seed, ...)` instead of a stream.
- Save games store `rng.getState()` (`[seed, a, b, c, d]`, five uint32) and restore with `Rng.fromState`.

### Commands and events
Commands and events are plain JSON-serializable data (no classes, functions, Maps, or three.js objects) so they can be saved, replayed, and posted to workers. Switches over them end with `assertNever` for exhaustiveness.
- Commands: `PlaceEffigy { position }` (M4-02), `CastMiracle { miracle, target }` (`raiseLand` / `lowerLand` M4-04, see "Terrain edits"; `rain` is accepted and ignored), `SetTimeSpeed { speed: 0 | 1 | 10 | 100 }` (M2-08; 0 = pause; invalid or unchanged speeds are ignored), `LiftPerson` to `SetDownTree` (M5-58, M5-59, see [god-powers](god-powers.md)), `SetFavourite { person, on }` (M5-09, see [people](people.md)).
- Events: `EffigyBuilt`, `FogRevealed`, `PeopleSettled { settlementId, position, count, newcomers, tick }` (M5-03), `EventRecorded { event }` (M5-32: something people could still tell tomorrow is new in the chronicle), `StoryTold { teller, listener, event, reading, heard, tick }` (M5-34: one person told another), `CommandRejected { command, reason, tick }` (M4-02, reasons in "Effigies" and "Terrain edits"), `TerrainEdited { center, radius, metres, tick }` (M4-04), and M2-08's `DayStarted { day, tick }` (first tick of each solar day at lon 0), `SeasonChanged { season: 0..3, year, tick }` (northern season, at the season boundaries 1/8 year either side of the solstices/equinoxes), `TimeSpeedChanged { speed, previous, tick }` (tick = the tick at whose start the command applied). M2-10 weather events (`WeatherEvent`): `StormStarted { stormId, position, intensity, tick }`, `StormEnded { stormId, position, tick }`, `SnowfallStarted { position, tick }`, `DroughtStarted { position, tick }`, `FloodStarted { position, flowFactor, tick }`; positions are unit-sphere `SurfacePoint`s; see "Weather" for thresholds.
