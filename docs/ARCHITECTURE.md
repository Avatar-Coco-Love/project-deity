# Architecture

## Layers
```
UI (src/ui)  <--  Render (src/render)  <--  World + Sim (src/world, src/sim)
                                  ^                 ^
                                  |                 |
                             Workers (src/workers) -+
```
- **Sim/World** is pure TypeScript: no three.js, no DOM. It owns all game state and rules.
- **Render** reads sim/world state and draws it. It never mutates game state directly; it sends commands.
- **UI** displays state and issues commands (e.g. "cast miracle X at point P").
- **Workers** run heavy, parallelizable jobs (terrain chunk generation, later pathfinding or climate).

## Command / state flow
- Player input becomes a **Command** object (`shared/commands.ts`), e.g. `CastMiracle`, `PlaceEffigy`.
- The sim processes commands at the start of each tick, advances state, and emits **Events** (e.g. `EffigyBuilt`, `FogRevealed`).
- Render and UI subscribe to events and read immutable snapshots/views of state.

## Simulation loop
- Fixed timestep (start: 10 ticks/second), decoupled from render frame rate.
- Render interpolates between ticks.
- Sim must be runnable headless in tests with a fixed seed and a fixed number of ticks.

## Planet representation
- **Cube-sphere**: 6 faces, each a quadtree of chunks.
- Each chunk is a fixed-resolution grid (start: 33x33 vertices) displaced by a height function.
- **LOD** by camera distance with a seam-stitching strategy (skirts first; refine later).
- **Height data** is stored per chunk so terrain can be edited (volcano uplift, floods, erosion) by modifying heights and re-meshing that chunk only.
- **Biomes** derive from height, latitude, and noise-based moisture/temperature fields.
- World seed fully determines the generated base planet. Player edits are stored as a delta layer on top.

## Chunk generation pipeline
1. Main thread requests chunk `(face, lod, x, y)`.
2. Worker generates heights + biome data + vertex buffers into transferable typed arrays.
3. Main thread uploads to a `BufferGeometry` and swaps it in.
4. Chunks are cached with an LRU limit; out-of-range chunks are disposed (geometry and materials).

## Fog of war
- A coarse spherical grid (separate from chunk resolution) stores revealed/unrevealed state.
- Effigies reveal radius based on faith level.
- Render uses the grid as a texture/lookup in the terrain shader.

## Module interfaces (initial)
Keep these stable; change them only with a doc update in the same PR.
- `WorldGenerator`: `generateChunk(seed, chunkId) -> ChunkData`
- `World`: `getHeightAt(lat, lon)`, `applyTerrainEdit(edit)`, `getChunkData(chunkId)`
- `Sim`: `enqueue(command)`, `tick()`, `on(event, handler)`, `getView()`
- `Renderer`: `attach(canvas)`, `setView(view)`, `onFrame(cb)`
- `Input`: emits camera and tap/hold intents; no game logic

## Shared module (`src/shared`)
Pure TypeScript used by sim, world, workers, and render alike: no three.js, no DOM, no `Math.random()`.
- `rng.ts` - seeded RNG (`createRng(seed)`, `Rng`), plus stateless `hash32(...ints)`, `hashToUnit(...ints)`, `hashString(str)`.
- `math.ts` - `clamp`, `lerp`, `inverseLerp`, `smoothstep`, `degToRad`, `radToDeg`, `EPSILON`, and a plain immutable `Vec3` with `vec3`, `add`, `sub`, `scale`, `dot`, `cross`, `length`, `normalize`, `distance`. Hot loops should use typed arrays instead.
- `cubeSphere.ts` - `Face`, face bases, `faceUvToCube`, `cubeToSphere`, `faceUvToSphere`, `sphereToFaceUv`, `faceOf`, `latLonToVec3`, `vec3ToLatLon`.
- `chunk.ts` - `ChunkId`, `chunkKey`, `parseChunkKey`, `isValidChunkId`, `chunkUvBounds`.
- `types.ts` - `SurfacePoint`, `EntityId` (branded number, `entityId(n)`), `Tick`, `assertNever`.
- `commands.ts` / `events.ts` - `Command` and `GameEvent` discriminated unions (on `type`), `CommandType`, `CommandOf<T>`, `GameEventType`, `EventOf<T>`, `EventHandler<T>` (the handler type for `Sim.on(type, handler)`).
- `constants.ts` - global constants (e.g. `SIM_TICKS_PER_SECOND`).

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

## Chunk mesh data (`src/world/faceMesh.ts`)
Pure mesh building (no three.js), worker-ready: output is plain typed arrays.
- `buildChunkMesh(id: ChunkId, { resolution = 33, radius = 1, heightFn? }) -> ChunkMeshData`.
- `ChunkMeshData { id, resolution, positions: Float32Array, normals: Float32Array, indices: Uint16Array | Uint32Array }`.
- Grid: `resolution x resolution` vertices, row-major, `i` along u (fastest), `j` along v; index = `j * resolution + i`. Vertex uv = `lerp(uMin, uMax, i / (res - 1))` (endpoints exact) within `chunkUvBounds(id)`, mapped with `faceUvToSphere`.
- Positions are planet-centered world units: `dir * (radius + heightFn(dir))`. `HeightFn = (x, y, z) => radialOffset` takes a unit direction (scalar args to avoid allocation in hot loops) and must depend only on the direction.
- Normals: the sphere direction when there is no `heightFn`; otherwise central differences of the displaced surface in a tangent frame derived from the direction alone. Both depend only on the direction, so vertices shared by two faces/chunks get identical positions and normals (seam-free; tested over all 12 cube edges).
- Triangles: `(i,j),(i+1,j),(i+1,j+1)` and `(i,j),(i+1,j+1),(i,j+1)`, counter-clockwise seen from outside. Uint16 indices when `res^2 <= 65536`.

## Rendering and camera (`src/render`)
- `planetMesh.ts`: `chunkMeshToGeometry(data) -> BufferGeometry`; `createPlanetMesh(options) -> { object: Group, dispose() }` builds the 6 lod-0 face chunks (6 meshes, one shared `MeshStandardMaterial`). M1-03 only: synchronous, single fixed LOD; replaced by quadtree LOD (M1-06) and workers (M1-07).
- `orbitCamera.ts`: plain `OrbitState { yaw, pitch, distance }` (pitch = camera latitude, yaw = longitude, same conventions as lat/lon) with pure, tested helpers `clampOrbitState`, `rotateOrbit`, `zoomOrbit`, `orbitPosition`, `wrapAngle`, `orbitLimitsForRadius` (distance in `[1.2R, 6R]`, |pitch| <= 85 degrees). `OrbitCamera` applies the state to a `PerspectiveCamera` looking at the origin and exposes the input surface `rotate(dYaw, dPitch)`, `zoom(factor)`, `altitudeRatio()`.
- `orbitInput.ts`: `attachOrbitInput(element, orbit) -> detach`. Single-pointer drag rotates, wheel zooms. Touch gestures (pinch, inertia, double-tap) arrive in M1-05 and call the same `rotate`/`zoom`.
- `planetScene.ts`: `createPlanetScene(canvas) -> dispose` wires renderer, lights, planet, camera, input and resize (pixel ratio capped at 2; horizontal FOV kept >= 50 degrees on portrait screens). `main.ts` only calls this.

## Planned systems (not yet built)
Followers, faith economy, effigies, weather, volcanoes/disasters, settlements, hostile AI, god powers. Each will be a module under `src/sim/<system>/` with its own interface section added here before implementation.

## Performance budgets (mid-range phone, as a starting point; adjust with measurements)
- 30 FPS minimum, 60 FPS target during rotation/zoom
- Visible triangles: <= 150k
- Draw calls: <= 150
- Main-thread frame work: <= 10 ms
- Chunk generation never blocks a frame (workers only)
- JS heap: <= 300 MB
- Initial load: <= 5 MB transferred (excluding cached assets)

A perf HUD (M1) displays FPS, triangles, draw calls, and chunk counts. CI should include at least a smoke check that generation stays within time limits.

## Save system (design note)
- Save = world seed + delta layers (terrain edits, entity state, fog grid) + sim tick.
- Versioned format with migrations from the first save.
- Storage: IndexedDB.

## Testing strategy
- Unit tests for sim and world logic (headless, seeded).
- Snapshot tests for generation determinism (same seed -> same heights).
- Smoke test that the app builds and boots.
- Perf checks for generation time per chunk.

## Decisions log
Record decisions here as they are made. Format: `YYYY-MM-DD - decision - reason`.
- 2026-12-17 - Engine: Three.js (web-native), TypeScript - fully scriptable by agents, deploys via Pages, no hidden tooling.
- 2026-12-17 - v1 scope: core god-sim only; rival gods, automation, space are expansion layers.
- 2026-12-17 - Terrain edits via heightmap, not voxels - cheaper on mobile.
- 2026-12-17 - Offline simulation is a player option, not a default requirement.
- 2026-12-17 - RNG: sfc32 seeded via splitmix32, with `fork(label)` streams derived from seed + label - fast 32-bit ops, small serializable state, and adding a system never perturbs existing streams.
- 2026-12-17 - Cube-sphere uses the spherified-cube mapping, not a normalized cube - far more uniform cell areas (~1.19 vs ~4.5 max/min), which helps chunk LOD and the fog grid; closed-form inverse exists.
- 2026-12-17 - Coordinates: right-handed, Y-up; face order PX, NX, PY, NY, PZ, NZ with the basis table in "Shared module"; lat from equator with +Y north, lon = 0 at +Z increasing toward +X.
- 2026-12-17 - Commands and events are JSON-serializable discriminated unions on `type` - enables save/replay and worker messaging.
- 2026-12-18 - M1-03 renders lod 0 as 6 face meshes (33x33 vertices each, ~12k triangles, 6 draw calls) built on the main thread - one fixed LOD is all M1-03 needs; LOD and workers come in M1-06/M1-07 and reuse `buildChunkMesh` unchanged.
- 2026-12-18 - Chunk normals depend only on the surface direction (sphere direction, or finite differences in a direction-derived tangent frame with a height function) - shared edge vertices get bit-identical normals, so no lighting seams across faces or chunks.
- 2026-12-18 - Hand-written orbit camera (no OrbitControls) with pure state math - no new dependency, unit-testable, and touch input (M1-05) plugs into `rotate`/`zoom`.
