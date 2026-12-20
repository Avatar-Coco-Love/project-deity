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
- **Workers** run heavy, parallelizable jobs (planet generation, terrain chunk generation, later pathfinding or climate). A worker entry binds `self` and delegates to a testable handler; its main-thread client also lives in `src/workers/`.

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
- Each chunk is a fixed-resolution grid (33x33 vertices) displaced by a height function.
- **LOD** by screen-space error with hysteresis, a leaf cap for the triangle budget, horizon and view-cone culling, and skirts to hide cracks between levels (see "Quadtree LOD" under "Rendering and camera").
- **Height data** is stored per chunk so terrain can be edited (volcano uplift, floods, erosion) by modifying heights and re-meshing that chunk only.
- **Biomes** derive from height, latitude, and noise-based moisture/temperature fields.
- World seed fully determines the generated base planet. Player edits are stored as a delta layer on top.

## Chunk generation pipeline
1. The LOD manager (`world/chunkLod.ts`) passes the chunks it is missing, most urgent first (the 6 roots, then coarse to fine lods, then larger screen-space error), to a `ChunkBuilder` (`world/chunkBuilder.ts`): `setWanted(ids)` replaces the queue, `poll() -> ChunkMeshData[]` returns finished meshes, `dispose()`. The LOD manager calls both once per frame and creates a resource for every mesh `poll()` returns.
2. **Terrain chunk build** (`world/terrainChunk.ts`): `TerrainChunkConfig { seed, radius, resolution }` (plain, structured-cloneable) and `createTerrainChunkBuild(config, terrain?) -> (id) => ChunkMeshData` (`buildChunkMesh` with `radius * terrain.heightAt`, `terrain.colorAt` and `skirtDepthForLod(lod, res, R)`, moved here from `render/planetLod.ts`, which re-exports it). The workers and the main-thread fallback both use it, so they produce bit-identical meshes (tested; screenshots of both paths are pixel-identical).
3. **Worker pool (M1-07, default in the browser)**: `workers/chunkWorkerClient.ts` `createTerrainChunkBuilder(config, { workers?, maxInFlightPerWorker?, maxResultsPerPoll?, terrain?, shared? }) -> ChunkBuilder` spawns module workers (`new Worker(new URL('./chunkWorker.ts', import.meta.url), { type: 'module' })`, bundled by Vite as a separate ~12 kB asset) and returns `createWorkerChunkBuilder` over them. Without `Worker` (node, tests), with `workers: 0` (or `?workers=0` in the URL, a perf/debug toggle read by `planetScene.ts`), or if constructing a worker throws, it returns `createSyncChunkBuilder` over the same build.
   - **Protocol** (`world/chunkWorkerProtocol.ts`, plain data): main -> worker `ChunkWorkerInit { type: 'init', config, shared? }` (first message; the worker runs `createTerrain(seed)` once) and `ChunkWorkerBuild { type: 'build', key, id }`; worker -> main `ChunkWorkerBuilt { type: 'built', key, mesh, ms }` with every mesh buffer in the transfer list (`meshTransferables`, zero-copy) or `ChunkWorkerError { type: 'error', key | null, message }`. The worker side is `createChunkWorkerHandler(post)`, a plain function unit-tested in-process; `workers/chunkWorker.ts` only wires it to `self`.
   - **Init-payload seam**: `ChunkWorkerInit.shared?: ChunkWorkerSharedData` is empty today. M2-07 puts the `PlanetData` the chunk build needs there (sent once per worker, typed arrays transferred or shared, never per chunk) and passes it to `createTerrainChunkBuild`.
   - **Pool** (`world/workerChunkBuilder.ts`, pure, tested with a fake in-process `ChunkWorkerTransport { post(msg), listen(onMessage, onFatal), terminate() }`): size `chunkWorkerCount(navigator.hardwareConcurrency) = clamp(hc - 1, 1, 4)` (1 when unknown). Jobs are dispatched in `setWanted` order to the least busy live worker, at most `WORKER_MAX_IN_FLIGHT` = 2 per worker (one building, one waiting, so a worker never idles while the main thread renders), so everything not started is re-prioritised by every `setWanted`. Dispatch happens on `setWanted`, on `poll` and as soon as a result arrives.
   - **Cancellation**: ids dropped from the wanted list are never dispatched; in-flight jobs finish, and their result is kept until the next `poll()` (in case the id is wanted again) and then discarded if still unwanted (`stats.discarded`). An id is never built twice while in flight or ready; once delivered it leaves the wanted list.
   - **Upload cap**: `poll()` returns at most `WORKER_MAX_RESULTS_PER_POLL` = 6 meshes per call (per frame), wanted ones in priority order; the rest wait. Uploading is only wrapping the transferred arrays in a `BufferGeometry` (`computeBoundingSphere` is the only loop) plus the GPU upload at render, well under 1 ms per chunk.
   - **Failures**: a job error marks the chunk failed (not retried, reported through `onError`, default `console.error`); a worker that dies (`onerror`, init failure) is terminated and its jobs go back to the queue; if every worker dies the pool switches to the fallback sync builder. `dispose()` terminates all workers and drops queued, in-flight and ready work; late messages are ignored.
   - Counters: `WorkerChunkBuilder.stats { workers, inFlight, ready, queued, discarded, failed, usingFallback }` (for the M1-08 perf HUD).
4. **Sync builder** (fallback and tests): `createSyncChunkBuilder(build, { maxPerPoll = 4, budgetMs = 6, now })` builds on the main thread inside `poll()`: at least one chunk per call, then more while under 6 ms.
5. Main thread uploads to a `BufferGeometry` and swaps it in (the parent stays drawn until all its children are ready).
6. Chunks are cached with an LRU limit; evicted chunks have their geometry disposed (the material is shared and disposed only with the planet).
7. **Measured (M1-07)**, desktop headless Chromium (SwiftShader software GL, 4-core Xeon VM, 3 chunk workers, 1000x700 viewport, production build): main-thread time per animation frame (the whole rAF callback: input, LOD, uploads, three.js render submission) while zooming to the surface and then dragging fast back and forth for ~6 s: **sync builder** mean 7.2 ms, p50 7.8, p95 9.7, p99 10.5, max 15.1 ms, 12 of 532 frames over 10 ms; **worker pool** mean 1.0 ms, p50 0.8, p95 2.2, p99 4.5, max 5.9 ms, 0 of 523 frames over 10 ms (idle: ~0.7 ms either way). Long tasks reported by the browser are dominated by software GL rasterisation in this setup and appear in both modes. Not measured on a phone yet (M1-08).

## Fog of war
- A coarse spherical grid (separate from chunk resolution) stores revealed/unrevealed state.
- Effigies reveal radius based on faith level.
- Render uses the grid as a texture/lookup in the terrain shader.

## Module interfaces (initial)
Keep these stable; change them only with a doc update in the same PR.
- `WorldGenerator`: `generateChunk(seed, chunkId) -> ChunkData`
- `ChunkBuilder`: `setWanted(ids)`, `poll() -> ChunkMeshData[]`, `dispose()` (the M1-06/M1-07 seam; implementations: `createSyncChunkBuilder`, `createWorkerChunkBuilder`, picked by `createTerrainChunkBuilder`; see "Chunk generation pipeline")
- Chunk worker protocol: `ChunkWorkerRequest` (`init`, `build`) / `ChunkWorkerResponse` (`built`, `error`) over a `ChunkWorkerTransport` (see "Chunk generation pipeline")
- LOD: `LodSelector.select(view) -> LodSelection`, `ChunkLod.update(view) -> ChunkLodStats` (see "Quadtree LOD")
- `World`: `getHeightAt(lat, lon)`, `applyTerrainEdit(edit)`, `getChunkData(chunkId)`
- `Sim`: `enqueue(command)`, `tick()`, `on(event, handler)`, `getView()`
- `Renderer`: `attach(canvas)`, `setView(view)`, `onFrame(cb)`
- `Input`: emits camera and tap/hold intents; no game logic. Implemented by `attachOrbitInput(element, orbit, { onIntent }) -> { update(dt, now), detach() }`; intents are the `GestureIntent` union in `render/gestures.ts` (see "Rendering and camera")

## Shared module (`src/shared`)
Pure TypeScript used by sim, world, workers, and render alike: no three.js, no DOM, no `Math.random()`.
- `rng.ts` - seeded RNG (`createRng(seed)`, `Rng`), plus stateless `hash32(...ints)`, `hashToUnit(...ints)`, `hashString(str)`.
- `math.ts` - `clamp`, `lerp`, `inverseLerp`, `smoothstep`, `degToRad`, `radToDeg`, `EPSILON`, and a plain immutable `Vec3` with `vec3`, `add`, `sub`, `scale`, `dot`, `cross`, `length`, `normalize`, `distance`. Hot loops should use typed arrays instead.
- `cubeSphere.ts` - `Face`, face bases, `faceUvToCube`, `cubeToSphere`, `faceUvToSphere`, `sphereToFaceUv`, `sphereToFaceUvInto(x, y, z, out)` (allocation-free variant for hot loops: writes u, v to `out[0..1]`, returns the face), `faceOf`, `latLonToVec3`, `vec3ToLatLon`.
- `chunk.ts` - `ChunkId`, `chunkKey`, `parseChunkKey`, `isValidChunkId`, `chunkUvBounds`.
- `types.ts` - `SurfacePoint`, `EntityId` (branded number, `entityId(n)`), `Tick`, `assertNever`.
- `commands.ts` / `events.ts` - `Command` and `GameEvent` discriminated unions (on `type`), `CommandType`, `CommandOf<T>`, `GameEventType`, `EventOf<T>`, `EventHandler<T>` (the handler type for `Sim.on(type, handler)`).
- `constants.ts` - global constants (e.g. `SIM_TICKS_PER_SECOND`).
- `scale.ts` - physical scale: `PLANET_RADIUS_M`, `DEFAULT_LAND_RELIEF`, metre conversions (see "Scale and world clock").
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

## Chunk mesh data (`src/world/faceMesh.ts`)
Pure mesh building (no three.js), worker-ready: output is plain typed arrays.
- `buildChunkMesh(id: ChunkId, { resolution = 33, radius = 1, heightFn?, colorFn? }) -> ChunkMeshData`.
- `ChunkMeshData { id, resolution, positions: Float32Array, normals: Float32Array, colors?: Float32Array, indices: Uint16Array | Uint32Array }`.
- `ColorFn = (x, y, z, out: Float32Array, offset) => void` writes linear RGB (3 floats) for a unit direction; `colors` is present only when a `colorFn` is given. Like `HeightFn`, it must depend only on the direction, so shared seam vertices get identical colors. Per vertex the order of calls is `heightFn(dir)`, `colorFn(dir)`, then the normal samples (a terrain may cache the last elevation).
- Grid: `resolution x resolution` vertices, row-major, `i` along u (fastest), `j` along v; index = `j * resolution + i`. Vertex uv = `lerp(uMin, uMax, i / (res - 1))` (endpoints exact) within `chunkUvBounds(id)`, mapped with `faceUvToSphere`.
- Positions are planet-centered world units: `dir * (radius + heightFn(dir))`. `HeightFn = (x, y, z) => radialOffset` takes a unit direction (scalar args to avoid allocation in hot loops) and must depend only on the direction.
- Normals: the sphere direction when there is no `heightFn`; otherwise forward differences (the vertex itself plus two samples 1e-4 rad away, so 3 height evaluations per vertex) of the displaced surface in a tangent frame derived from the direction alone. Both depend only on the direction, so vertices shared by two faces/chunks get identical positions and normals (seam-free; tested over all 12 cube edges).
- Triangles: `(i,j),(i+1,j),(i+1,j+1)` and `(i,j),(i+1,j+1),(i,j+1)`, counter-clockwise seen from outside. Uint16 indices when the vertex count is <= 65536.
- **Skirts** (`skirtDepth` option, default 0 = none): after the grid, `4 * res` vertices (sides v0, u1, v1, u0, walked counter-clockwise), each a copy of an edge vertex moved radially inward by `skirtDepth` (`p * (|p| - depth) / |p|`) with the same normal and color, and `4 * (res - 1) * 2` triangles joining edge and skirt, facing away from the chunk. The grid (including the top of the skirt) is unchanged, so it stays a pure function of the direction; skirts only fill cracks between chunks of different LOD. Since the planet surface is closed, skirts are hidden everywhere except through such cracks. Helpers: `skirtVertexCount(res)`, `skirtIndexCount(res)`, `chunkTriangleCount(res, skirt)` (33 with skirt: 2048 + 256 = 2304).

## Rendering and camera (`src/render`)
- `planetMesh.ts`: `chunkMeshToGeometry(data) -> BufferGeometry` (adds a `color` attribute when `data.colors` is set).
- **Quadtree LOD (M1-06)**, pure core in `src/world` (no three.js, unit-tested headless) plus a thin three.js adapter:
  - `world/quadtree.ts`: `LodSelector(options).select(view: LodView) -> LodSelection { leaves, leafKeys, splitKeys, errors, capped }`, `reset()`. `LodView` is plain numbers: camera position, optional unit view direction, `fovY` (rad), `aspect`, `viewportHeight` (CSS px). `LodOptions { radius, maxHeight, resolution, maxLod, splitErrorPx, mergeErrorPx, maxLeaves }`. Helpers: `nodeBounds(id)` (center direction + angular radius from 8 boundary samples, +2% margin), `childIds`, `parentId`, `rootIds`, `aboveHorizon`, `distanceToShellCap`.
    - Each chunk is bounded by its "shell cap": directions within its angular radius, radii in `[R, R + maxHeight]` (the sea is flat at R, so nothing is lower). Distances and culling use this region exactly rather than a bounding sphere, which near the ground would be dominated by the 0.04R height range.
    - Screen-space error = projected cell diagonal (`2 * angle * R / (res - 1)` at the exact nearest distance to the shell cap) in CSS px. Every `select` starts from the 6 roots and greedily splits the visible leaf with the largest `error / threshold` (a max-heap) while it is > 1, until the next split would exceed `maxLeaves` (`capped`). Threshold = `splitErrorPx` normally, `mergeErrorPx` for nodes split in the previous selection (hysteresis; it also favours already-split nodes when the cap is hit, so the cap does not flicker either).
    - Culling: horizon (a chunk is kept while any of it up to `R + maxHeight` can rise above the sea-level horizon: `angle to camera - angular radius <= acos(R / D) + acos(R / (R + maxHeight))`) and view cone (half-angle = the frustum's diagonal half-angle). When the view direction points at the planet center (the orbit camera always does) the cone test is exact for the shell cap; otherwise a bounding sphere of the shell cap is tested. Culled nodes never become leaves.
  - `world/lruCache.ts`: `LruCache<K, V>(capacity, onEvict)` with `get` (touch), `peek`, `set`, `has`, `trim(keep)` (evicts oldest first, skipping protected entries), `clear()`.
  - `world/chunkLod.ts`: `ChunkLod<R>({ selector, builder, hooks: { create(data), setVisible(r, v), dispose(r) }, cacheCapacity })`, `update(view) -> ChunkLodStats { selected, drawn, cached, pending, built, capped }`, `drawnKeys`, `dispose()`. Per update: select; queue missing roots then missing leaves (coarse lods first, then larger error) with the builder; poll and cache results; resolve the drawn set (a selected leaf is drawn when built; a split node whose children cannot all be drawn is drawn itself if built, else falls back further up; culled nodes draw nothing), so the drawn set never overlaps, has no holes once the roots exist, and is never larger than the selection; toggle visibility; touch ancestors of the selection (likely merge targets) and drawn chunks; trim the LRU without evicting drawn chunks or the 6 roots. Resource type `R` is generic so the logic is tested without WebGL.
  - `render/planetLod.ts`: `createPlanetLod({ radius, maxHeight, heightFn?, colorFn?, lod?, builder?, cacheCapacity? }) -> PlanetLod { object: Group, material, update(camera, viewportHeightCss), stats, dispose() }` and `lodViewForCamera(camera, viewportHeightCss)`. One `Mesh` per cached chunk (`matrixAutoUpdate` off) sharing one `MeshStandardMaterial`; eviction removes the mesh and disposes its geometry; `dispose()` frees all geometry and the material. Skirt depth per chunk: `skirtDepthForLod(lod, res, R) = R * min(0.05, 8 * cellAngle(lod))`.
  - Constants (`render/planetLod.ts`): `LOD_CHUNK_RESOLUTION` 33, `LOD_MAX_LEVEL` 6 (chunk ~1.4 degrees, ~5 m between vertices at the 6,371 m planet scale; terrain's finest noise wavelength is ~0.026 rad, so deeper would be pure interpolation), `LOD_SPLIT_ERROR_PX` 10, `LOD_MERGE_ERROR_PX` 7, `LOD_MAX_LEAVES` 64 (`LOD_TRIANGLES_PER_CHUNK` 2304, so <= 147,456 triangles and <= 64 draw calls; 65 would be the most that fits 150k), `LOD_CACHE_CAPACITY` 192 chunks (~45 KB of buffers each, ~9 MB).
  - Measured (node, Xeon 2.1 GHz, seed `deity`, camera at lat 0.35/lon 0.5): selection 0.02-0.13 ms per frame; chunk build with terrain and skirt 3.1-5.1 ms (lod 6 to lod 0). Phone portrait (aspect 0.46, 800 CSS px): 6 chunks at 6R, 14 at 3R (home), 40 at 2R, 64 (capped) at 1.5R and 1.1R, 61 at 1.07R (58 at lod 6). Desktop (1.78, 1000 px): 21 at 6R, 57 at 3R, 64 (capped) from 2R to 1.1R, 46 at 1.07R. Tests assert <= 150k triangles and <= 150 draw calls over sampled camera states (distance 1.07-6R, all pitches, 4 viewport heights, 3 aspects), both for the selection and for the settled three.js scene, and a bounded cache with no leaked geometry over long random camera paths.
  - Chunk building runs in the worker pool (M1-07, see "Chunk generation pipeline"); the main thread only uploads finished meshes (at most 6 per frame). After a fast rotation, newly visible areas still show a coarse ancestor (ultimately a face root) until the workers catch up, now without frame spikes.
- `orbitCamera.ts`: plain `OrbitState { yaw, pitch, distance }` (pitch = camera latitude, yaw = longitude, same conventions as lat/lon) with pure, tested helpers `clampOrbitState`, `rotateOrbit`, `zoomOrbit`, `orbitPosition`, `wrapAngle`, `orbitLimitsForRadius` (distance in `[MIN_DISTANCE_FACTOR` 1.07R`, 6R]`, |pitch| <= 85 degrees; 1.07R keeps the camera 0.03R above the highest possible terrain), `clipPlanesForDistance(distance, R, maxSurfaceHeight)` (near = 0.8 x the height above the highest terrain, at least 1e-4 R; far = distance + R; far/near stays < 100 over the orbit range) and `approachOrbit(state, target, dt, tau)` (frame-rate independent exponential approach: shortest way in yaw, log space in distance, snaps to the target within 1e-3). `OrbitCamera(camera, radius, initial?, maxSurfaceHeight = 0.04R)` applies the state (position and clip planes) to a `PerspectiveCamera` looking at the origin and exposes `state` (get/set), `home` (the default view: yaw 0, `HOME_PITCH` 20 degrees, `HOME_DISTANCE_FACTOR` 3R; also the initial state), `rotate(dYaw, dPitch)`, `zoom(factor)`, `altitudeRatio()`.
- **Input (M1-05)**, three layers, the first two pure (no DOM) and unit-tested with synthetic events:
  - `gestures.ts`: `GestureTracker(emit)` state machine fed with `pointerDown/Move/Up(id, x, y, tMs)`, `pointerCancel(id, tMs)` and `update(nowMs)` (for holds). Tracks up to 2 pointers in a `Map` (extra pointers ignored); mouse and touch are the same, so a mouse double-click is a double-tap. Emits `GestureIntent` (CSS px, px/s): `grab` (first pointer down), `drag {dx, dy}` (one pointer, or the two-pointer midpoint), `pinch {scale, x, y}` (new / previous finger distance, > 1 = apart = zoom in), `release {vx, vy}` (last pointer up; zero unless flung), `tap`, `doubleTap` (fires instead of the second `tap`), `hold`. Every pointer-count change re-baselines the pinch distance, midpoint and velocity samples, so 2 -> 1 fingers never jumps. `estimateVelocity(samples, now)` averages over the last `VELOCITY_WINDOW_MS`.
  - `inertia.ts`: `Inertia` with `start(vx, vy)`, `step(dt) -> {dx, dy}` (exact integral of `v0 * exp(-t / tau)`, so identical paths at any frame rate), `stop()`, `active`.
  - `orbitController.ts`: `OrbitController(orbit: OrbitTarget, { onIntent? })` maps intents to the camera: `drag` -> `rotate(dragToRotation(dx, dy, altitudeRatio))` (0.005 rad/px at altitude >= 1R, down to 0.0005 near the surface, so the ground roughly tracks the finger), `release` -> inertia (in pixels, converted with the current altitude each frame), `pinch` -> `zoom(1 / scale)` (distance scales by the finger-distance ratio, clamped), `doubleTap` -> `recenter()`, `grab` -> stop inertia and recenter; `wheel(deltaY)` zooms. `update(dt, now)` (dt clamped to 0.1 s) steps hold detection, inertia and the recenter animation. Every intent is then forwarded to `onIntent` (tap/hold hooks for future god powers; no game logic here).
  - `orbitInput.ts`: the DOM adapter, `attachOrbitInput(element, orbit, { onIntent? }) -> OrbitInput { controller, update(dt, now), detach() }`. Pointer events (with `setPointerCapture`; `pointercancel`/`lostpointercapture` cancel), non-passive `wheel` with `preventDefault`. Blocks browser interference: sets `touch-action: none`, `user-select: none`, `-webkit-touch-callout: none` on the element and prevents `contextmenu`, `dblclick`, `selectstart` and iOS `gesturestart/change/end`; `index.html` also has `touch-action: none` / `overscroll-behavior: none` on the page and `maximum-scale=1, user-scalable=no` in the viewport meta.
  - Recenter: double-tap animates to `{ yaw: current yaw, pitch: HOME_PITCH, distance: home distance }` with `approachOrbit`, tau `RECENTER_TIME_CONSTANT_S` = 0.13 s (~90% in 0.3 s, done within ~1 s). Yaw is kept so the player does not lose the region they were looking at.
  - Constants: tap = press <= `TAP_MAX_DURATION_MS` 300 ms moving <= `TAP_SLOP_PX` 10 px; double-tap = second press <= `DOUBLE_TAP_INTERVAL_MS` 300 ms after the first release and <= `DOUBLE_TAP_SLOP_PX` 40 px away; hold = `HOLD_MS` 500 ms without moving past the slop; fling velocity over the last `VELOCITY_WINDOW_MS` 100 ms (the sample before the window is used if only one move is inside it, for slow frames), zero if the pointer was still for `POINTER_STOPPED_MS` 60 ms before lift-off or slower than `FLING_MIN_SPEED` 60 px/s, capped at `FLING_MAX_SPEED` 6000 px/s; inertia tau `INERTIA_TIME_CONSTANT_S` 0.35 s, stops below `INERTIA_STOP_SPEED` 15 px/s (a fling travels ~0.35 s worth of its release speed). Taps and pinches never start inertia.
  - Main-thread cost: O(1) per event and per frame (one exp per animation step).
- `planetScene.ts`: `createPlanetScene(canvas, { seed? }) -> dispose` wires terrain, renderer, lights, planet, camera, input and resize (pixel ratio capped at 2; horizontal FOV kept >= 50 degrees on portrait screens). Each frame: `input.update(dt, now)`, then `planet.update(camera, canvas.clientHeight)`, then render. The planet is `createPlanetLod` over `createTerrain(seed)` (`maxHeight` = `landRelief`, also passed to the camera for its near plane) with `builder: createTerrainChunkBuilder({ seed, radius, resolution })` (worker pool; option `chunkWorkers`, default `?workers=N` from the URL, else sized from the CPU count). `main.ts` parses `?seed=` with `parseWorldSeed` and calls this.

## Terrain and biomes (`src/world`)
Pure, seeded, worker-safe functions of a unit direction `(x, y, z)` from the planet center (no three.js, no `Math.random()`). Noise is sampled in 3D on the unit sphere, so there are no face seams and no polar pinching.
- `noise.ts`: `createSimplex3(seed) -> Noise3` (3D simplex, r^2 = 0.5 kernel so it is C1-continuous, output clamped to [-1, 1], permutation shuffled by `createRng(seed)`); `createFbm(noise, { octaves, frequency, lacunarity = 2, gain = 0.5 })` in [-1, 1]; `createRidged(noise, params)` ridged multifractal in [0, 1]. Octaves are offset in space to decorrelate them. ~35 ns per simplex sample in V8.
- `biomes.ts`: `Biome` ids (`DeepOcean, Ocean, SeaIce, Beach, Desert, Savanna, Grassland, Forest, Rainforest, Taiga, Tundra, Snow, Mountain`), `BIOME_NAMES`, `BIOME_COLORS` (sRGB `0xRRGGBB`), `BIOME_COLORS_LINEAR` (flattened linear RGB for vertex colors), `hexToLinearRgb`, `temperatureFor(latitude, elevation)` (`cos(lat)` minus a 0.55 lapse rate above sea level, in [0, 1]) and `classifyBiome(elevation, latitude, moisture)`: below sea level SeaIce (t < 0.1) / DeepOcean (e < -0.35) / Ocean; above `MOUNTAIN_ELEVATION` (0.62) Snow or Mountain; then a Whittaker-style table over temperature and moisture, with Beach below `BEACH_ELEVATION` (0.05) where it is not cold.
- `terrain.ts`: `createTerrain(seed, overrides?: Partial<TerrainParams>) -> Terrain`. Each noise field (`warp`, `continents`, `mountains`, `detail`, `moisture`, `climate`) is seeded from `createRng(seed).fork('terrain').fork(label)`, so retuning one field never changes the others.
  - `elevationAt(x, y, z)`: normalized elevation in [-1, 1], **sea level = 0**. Domain-warped (2-octave fbm, strength 0.3) continent fbm (5 octaves, frequency 1.1) minus `seaLevel` (0.05); land rises with slope 1.0, ocean falls with slope 2.2; ridged mountains (5 octaves, frequency 2.4, strength 0.65) masked to land and fading in over 0.2 continent units from the coast; small detail fbm (3 octaves, frequency 9, strength 0.06).
  - `heightAt(x, y, z)`: radial render offset in units of planet radius (a `HeightFn`): `elevation * landRelief` (0.04) on land, **0 on the ocean**: the sea is drawn as a flat surface at sea level and colored by depth. Bathymetry is kept in `elevationAt` for a real water surface (M1-09).
  - `moistureAt` (fbm, wetter near coasts, [0, 1]), `temperatureAt` (latitude jittered by +-0.14 rad of noise, then `temperatureFor`), `biomeAt`, `sample(x, y, z, out?) -> { elevation, moisture, temperature, biome }`.
  - `colorAt(x, y, z, out, offset)` (a `ColorFn`): biome color, ocean as a continuous shallow-to-deep gradient, land fading toward rock from elevation 0.35 to 0.62.
  - `getHeightAt(lat, lon)`: `heightAt` at `latLonToVec3(lat, lon)`. This is the base layer of `World.getHeightAt(lat, lon)`; the future `World` adds the player edit delta on top.
  - A one-entry elevation cache (keyed on the exact direction) lets mesh building reuse the vertex elevation for its color; results never depend on query order (tested).
- Measured with default parameters: 35-46% of the surface is land across test seeds (tested range 25-55%).

## Scale and world clock (`src/shared/scale.ts`, `src/sim/clock/`)
One source of truth for physical size and time. Both are pure (no three.js, no DOM, no state).

**Scale** (`shared/scale.ts`):
- `PLANET_RADIUS_M = 6371`. Render units: planet radius = 1, so 1 render unit = 6,371 m. `renderUnitsToMetres(u)`, `metresToRenderUnits(m)`.
- `DEFAULT_LAND_RELIEF = 0.04`: render units of radial displacement at normalized elevation 1. It lives in `shared` (not `world/terrain.ts`) because `shared` must not import `world`; `DEFAULT_TERRAIN_PARAMS.landRelief` uses it.
- `elevationToMetres(e, landRelief = DEFAULT_LAND_RELIEF) = e * landRelief * PLANET_RADIUS_M` (elevation 1 = 254.84 m by default) and its inverse `metresToElevation(m, landRelief?)`. Negative elevation gives a nominal depth below sea level with the same factor (the ocean surface is drawn flat).

**World clock** (`sim/clock/`, exported from `sim/clock/index.ts`). Every value is a pure function of the tick; time speed only changes how fast ticks advance.
- Constants: `DAY_LENGTH_S = 960` (solar day at 1x), `YEAR_LENGTH_DAYS = 8`, `SEASON_LENGTH_DAYS = 2`, `AXIAL_TILT_DEG = 23.44` / `AXIAL_TILT_RAD`, `TICKS_PER_DAY = DAY_LENGTH_S * SIM_TICKS_PER_SECOND` (9,600), `TICKS_PER_YEAR` (76,800).
- Epoch: tick 0 is midnight at longitude 0 on the northern vernal equinox (year 0, day 0).
- `timeOfDay(tick) = (tick mod TICKS_PER_DAY) / TICKS_PER_DAY` in [0, 1), 0 = midnight at lon 0, 0.5 = noon. `localTimeOfDay(tick, lon) = (timeOfDay + lon / 2pi) mod 1`: with lon increasing eastward (toward +X from +Z), places further east see noon earlier; the sun moves westward.
- `yearFraction(tick) = (tick mod TICKS_PER_YEAR) / TICKS_PER_YEAR`: 0 vernal equinox, 0.25 northern summer solstice, 0.5 autumnal equinox, 0.75 northern winter solstice.
- `worldClock(tick) -> WorldClock { tick, timeOfDay, dayIndex, dayOfYear, year, yearFraction, season, seasonProgress }` (day, day of year and year are 0-based integers).
- `Season` (`Spring=0, Summer=1, Autumn=2, Winter=3`, `SEASON_NAMES`), northern-hemisphere naming, **centred** on the solstices/equinoxes: Spring [0.875, 0.125) (wraps over the new year), Summer [0.125, 0.375), Autumn [0.375, 0.625), Winter [0.625, 0.875). `season(tick)`; `seasonAt(tick, lat)` gives the opposite season for lat < 0.
- Sun (planet fixed, sun orbits, sun at infinity): `solarDeclination(tick) = asin(sin(tilt) * sin(2pi * yearFraction))`; `subsolarPoint(tick) -> { lat: declination, lon: 2pi * (0.5 - timeOfDay) }` (lon in (-pi, pi]); `sunDirection(tick) = latLonToVec3(subsolarPoint)` (unit vector, world space).
- `solarElevation(tick, x, y, z)`: sine of the sun's altitude at surface direction (x, y, z) = `dot(sunDirection, normalize(p))` (1 overhead, 0 horizon, < 0 night). `solarElevationFor(sun, x, y, z)` takes a precomputed sun direction for hot loops. These drive lighting, day/night and insolation (M2-06).
- Simplifications: the solar day is exactly `DAY_LENGTH_S` (no separate sidereal day, no equation of time, circular orbit).

## Living planet (M2, planned)
The world exists in full before any follower. Unlike Minecraft, whose per-point noise rivers do not need to flow anywhere because players only see ~200 blocks, a god game shows the whole planet, so drainage and climate must be globally consistent. Rivers, lakes and rain shadows depend on non-local information (everything uphill or upwind), which pure per-point noise cannot provide. The world therefore has two scales:

1. **Planet data (coarse, built once per seed).** A cube-sphere cell grid (`PlanetGrid`, default 6 x 128 x 128 = 98,304 cells, ~72 m per cell at `PLANET_RADIUS_M` = 6371) holding typed-array fields: elevation, lake level, flow direction, discharge, seasonal temperature and precipitation, biome. Built by `generatePlanet(seed)` in a worker at world creation, in stages: elevation (M1-04 noise) -> hydrology (lakes by priority-flood, flow routing and accumulation, rivers, stream-power erosion) -> climate (insolation by latitude/tilt/season, lapse rate, ocean moderation, wind bands, moisture transport and orographic rain-out) -> biomes from climate. Deterministic from the seed and `PLANET_GEN_VERSION`, so it can always be regenerated; caching is an optimization.
2. **Chunk detail (fine, on demand).** Chunk generation (M1-06/M1-07) stays a pure function of a direction, now also reading `PlanetData`: elevation = M1-04 noise + interpolated planet correction (eroded minus original at cell centers), plus river channels carved from the river network and lake beds below their water level. Nothing is stored unless the player edits it (delta layer).
3. **Runtime systems (coarse, in workers).** World clock (day/night, seasons; planet fixed in world space, the sun orbits), dynamic weather on a coarser grid (default n = 32, 6,144 cells, ~1 Hz) driven by climate + season + time of day; rain feeds river discharge (floods), drought lowers it. All runtime systems share grid fields so they interact (pillar 4): e.g. volcanic ash lowers temperature, which moves the snow line and changes crops.

Heightmap rule still holds: canyons, cliffs and gorges yes; caves and overhangs no.

Followers and later systems read the world only through `World` queries (to be specified in M2-11): elevation, water (lake/river/ocean, discharge), temperature and precipitation now and per season, biome, fertility at a point.

## Planet grid (`src/world/planetGrid.ts`)
Coarse, seam-free cell grid over the cube-sphere for planet-scale fields (elevation, lake level, flow, discharge, climate; a coarser instance for weather). Pure TypeScript and typed arrays, worker-safe.
- `createPlanetGrid(n = DEFAULT_PLANET_GRID_N /* 128 */) -> PlanetGrid` (`n` integer in [2, 4096]). `6 * n * n` cells (n = 128: 98,304).
- **Layout:** cell `(face, i, j)` covers the face-uv square `u in [-1 + i*h, -1 + (i+1)*h]`, `v in [-1 + j*h, -1 + (j+1)*h]`, `h = 2/n` (`i` along u, `j` along v). **Cell index = `face * n*n + j * n + i`.** Helpers: `cellIndex(face, i, j)`, `faceOfCell`, `cellI`, `cellJ`. Per-cell fields are plain typed arrays of length `cellCount` indexed the same way.
- `centers: Float64Array` - unit cell-center directions, xyz interleaved (the spherified-cube image of the uv center of the square).
- `areas: Float64Array` - solid angle per cell in steradians (sums to 4*pi to ~1e-15). Measured by splitting each cell into k x k sub-squares (`n*k >= 256`, k >= 2), mapping their corners to the sphere and summing the exact solid angles of the geodesic triangles (Van Oosterom & Strackee); the triangles tile the sphere, and per-cell relative error is < 1e-4 (tested against a 64x finer measurement). Max/min area ratio ~1.19.
- `neighbours: Int32Array` - 8 slots per cell, `neighbours[cell * 8 + k]`, slot k = direction `(NEIGHBOUR_DI[k], NEIGHBOUR_DJ[k])` in the cell's **own** face frame: E, NE, N, NW, W, SW, S, SE (k * 45 degrees counter-clockwise from +u). Across a face edge the neighbour is the geometrically adjacent cell of the adjacent face, derived by folding the cube lattice over the edge (the target center is the cube point half a cell beyond the edge on the adjacent face, mapped through the cube-sphere and `cellOf`), not by hand-written tables. The diagonal of a face-corner cell that points into a cube corner has no cell and holds `NO_NEIGHBOUR` (-1): the 24 corner cells (3 per cube corner, mutual neighbours) have 7 neighbours, all others 8. Relations are symmetric and distinct (tested). Note that direction slots do not carry over across an edge (the neighbour's frame is rotated); use center directions for geometry (e.g. D8 slope = elevation drop / angle between centers).
- `cellOf(x, y, z)` - cell containing a direction (any non-zero length; normalized internally). Allocation-free; ~55 ns.
- `sampleField(field: Float32Array, x, y, z)` - interpolates a per-cell field at a **unit** direction. Continuous everywhere on the sphere (tested across all 12 face edges and around all 8 corners down to 1e-9 rad separations with a random field), exact for constant fields and at cell centers, second-order accurate everywhere (max error for the field `x` at n = 128: ~5e-5, including face edges and corners; roughly quarters as n doubles). Method in the point's face frame, with `s, t` = continuous cell coordinates (centers at integers):
  - between four cell centers: bilinear in (s, t);
  - within half a cell of a face edge: linear from the nearest center row/column to the **edge value** on the same (s, t) line. The edge value is a function of the edge point alone, so both faces agree: piecewise linear along the edge through the pair means `(A + B) / 2` of the two cells facing each other across the edge, placed at their true midpoints on the edge (grid lines shear at face edges, so these are not at the lattice positions; plain ghost-cell bilinear is only first-order there, ~2e-3 error at n = 128), and through the cube-corner value (mean of the three corner cells) at the edge ends;
  - in the quarter cell at a face corner: a Coons patch between the corner cell, the two edge curves and the cube-corner value.
  Allocation-free (module scratch only). Measured ~80 ns per sample over random directions, ~120 ns in edge strips (n = 128, node, desktop Xeon 2.1 GHz), well under the 1 us per-vertex target.
- `toBuffers() -> PlanetGridBuffers` (`{ n, centers, areas, neighbours, edgeTau }`, the grid's own arrays, not copies) and `PlanetGrid.fromBuffers(buffers)` / `new PlanetGrid(n, buffers)`: adopt previously built geometry without recomputation (lengths validated). Used to ship the grid from the planet worker to the main thread (see "Planet generation").
- **Cost (n = 128):** creation ~45-100 ms (one-off; dominated by the area measurement); memory 6.0 MiB (`centers` 2.25 MiB, `areas` 0.75 MiB, `neighbours` 3.0 MiB, plus 24 KiB edge tables). A Float32 field is 384 KiB.

## Planet generation (`src/world/planet/`, `src/workers/planet*.ts`)
Builds the planet's coarse data (`PlanetData`) once per seed, in a worker. Everything under `world/planet/` is pure (no DOM, no three.js, no `Math.random`) and synchronous, so tests call it directly.
- `generatePlanet(seed, { onProgress?, gridN = 128, stages? }) -> PlanetData`. Runs `PLANET_STAGES` in order over a mutable `PlanetBuildContext { seed, gridN, grid, fields }`; then checks that every registered field exists with length `cellCount`. Same seed + `gridN` + `PLANET_GEN_VERSION` -> bit-identical output.
- **Stages** (`stages.ts`, `PlanetStage { name, weight, run(ctx, report) }`; `weight` ~ ms at n = 128, for the overall progress):
  1. `grid` - `createPlanetGrid(gridN)`.
  2. `elevation` - `createTerrain(seed).elevationAt` at every cell center -> `fields.elevation`.
  M2-05 appends hydrology stages, M2-06 climate and biome stages. A new stage reads earlier results from `ctx` (`requireGrid(ctx)`, `ctx.fields.x`), writes its fields, gets its own RNG via `createRng(seed).fork('<stage>')`, and must call `report(fraction)` periodically in long loops.
- `onProgress(stage, fraction, overall)`: per stage at least `fraction` 0 and 1, in stage order; `fraction` and `overall` in [0, 1], `overall` (weighted by stage `weight`) never decreases and ends at 1.
- **`PlanetData`** (`planetData.ts`, plain data): `{ version, seed, gridN, cellCount, grid: PlanetGridBuffers, fields: PlanetFields }`. `fields` holds one typed array (`Float32Array | Int32Array | Uint16Array | Uint8Array`) of length `cellCount` per field, indexed by planet-grid cell. The **field registry** `PLANET_FIELD_INFO` (stage, array type, units, description per field; the compiler forces one entry per `PlanetFields` key) and `PLANET_FIELD_NAMES` list the fields; a stage that adds a field adds it to both. Current fields:

  | field | array | stage | meaning |
  |-------|-------|-------|---------|
  | `elevation` | f32 | elevation | M1-04 normalized elevation at the cell center, sea level 0, [-1, 1] (metres via `elevationToMetres`) |

  Planned: `lakeLevel`, `flowTo`, `discharge` (M2-05), seasonal temperature and precipitation, `biome` (M2-06). The grid buffers are derivable from `gridN`; caches and saves may drop them and rebuild the grid.
- **`PLANET_GEN_VERSION`** (currently 1): bump whenever generation output changes for any seed (new/changed stage, field, parameter, or terrain tweak). The snapshot test pins `hashPlanetField(elevation)` for seed `'deity'`, n = 16, next to the version: update both together. `createPlanetView` rejects data of another version (stale cache).
- `planetTransferables(data) -> ArrayBuffer[]`: every buffer (grid + fields), deduplicated, for `postMessage(data, transfer)`. `hashPlanetField(field) -> uint32`: hash of the exact bytes (snapshot tests, cache keys).
- `createPlanetView(data) -> PlanetView { data, grid, field(name), cellValue(name, x, y, z), sample(name, x, y, z) }`: rebuilds the `PlanetGrid` from the transferred buffers (`PlanetGrid.fromBuffers`, ~0.02 ms) and samples fields (`sampleField`, continuous across faces). This is what the main thread (inspector M2-04, chunk detail M2-07) reads.
- **Worker protocol** (`workers/planetProtocol.ts`, plain JSON + typed arrays):
  - main -> worker: `{ type: 'generate', requestId, seed, gridN? }`
  - worker -> main: `{ type: 'progress', requestId, stage, fraction, overall }` (throttled to >= 1% overall steps, plus every stage start/end), then `{ type: 'done', requestId, data: PlanetData, ms }` with all buffers transferred, or `{ type: 'error', requestId, message }`.
  - `workers/planetWorker.ts` is the entry (binds `self`), `workers/planetWorkerHandler.ts` the testable handler. The client `workers/planetClient.ts`: `requestPlanet(seed, { gridN?, onProgress?, createWorker? }) -> Promise<{ data, view, workerMs, totalMs }>` spawns a module worker (`new Worker(new URL('./planetWorker.ts', import.meta.url), { type: 'module' })`, bundled by Vite as a separate chunk, ~15 kB), and terminates it when the request settles. It lives in `workers/` (not `world/`) because it touches `Worker`.
- **App start-up** (`main.ts`): the scene starts rendering the M1-04 terrain immediately; `requestPlanet` runs in parallel while `ui/creatingWorldOverlay.ts` shows "Creating world...", the stage label (`STAGE_LABELS`, e.g. "Raising continents") and a progress bar (bottom of the screen, pointer-transparent so the planet stays rotatable). On completion the overlay fades out, a summary is logged (`[planet] seed=... v1 n=128 cells=98304 worker ... ms`) and the result is stored on `globalThis.deityPlanet` for debugging until M2-04 consumes it. Rendering does not read `PlanetData` yet (M2-04/M2-07).
- **Measured (n = 128, seed `'deity'`, node 22, desktop Xeon 2.1 GHz; 4 runs):** grid 45-140 ms (first run includes JIT warm-up), elevation 115-150 ms, **total 165-280 ms**. Estimated mid-range phone (3-5x slower): ~0.5-1.4 s, inside the 3 s target, leaving ~1.5 s for M2-05/M2-06 stages. In headless Chromium (swiftshader, same box): worker 200 ms, request-to-result 450 ms including worker start-up. Main-thread cost of receiving: transfer is zero-copy and `createPlanetView` ~0.02 ms (rebuilding the grid instead would cost 45-140 ms here, a visible hitch on a phone). Memory at n = 128: grid 6.0 MiB + 384 KiB per Float32 field. CI smoke test: one full n = 128 generation must take < 10 s.
- Caching to IndexedDB is not implemented (regeneration takes well under a second); `version` + `seed` + `gridN` are the cache key if it is added later.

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
- 2026-12-18 - Terrain noise is hand-written seeded 3D simplex (permutation shuffled by the seeded RNG) sampled on the unit-sphere direction - no new dependency, deterministic, and seamless across cube faces and poles.
- 2026-12-18 - Terrain elevation is normalized with sea level = 0 and rendered with the ocean clamped flat at sea level (colored by depth), land relief 0.04 R - simple readable look until the water surface (M1-09); bathymetry stays available in `elevationAt`.
- 2026-12-18 - Until the quadtree (M1-06) the planet renders at a fixed lod 1 with 49x49-vertex chunks (24 draw calls, 110,592 triangles, ~215 ms main-thread build on desktop) - lod 0 at 33x33 looked blobby, lod 2 at 33x33 is 196k triangles (over budget); lod 1 at 49 gives the same triangles as lod 2 at 25 with 4x fewer draw calls.
- 2026-12-18 - Height-function normals use forward instead of central differences - 3 instead of 5 terrain evaluations per vertex (~40% faster build), still a pure function of the direction, so seams stay closed.
- 2026-12-18 - Vertex colors are linear RGB floats computed in `src/world` from an sRGB biome table - colors are data, worker-ready, and three.js expects linear vertex colors.
- 2026-12-18 - World seed comes from `?seed=` (default `'deity'`); numeric strings parse as integers - shareable worlds without UI.
- 2026-12-18 - Touch input is a pure `GestureTracker` + `Inertia` + `OrbitController` fed by a thin pointer-events adapter (no gesture library, no Touch Events) - unit-testable with synthetic timestamps, one code path for mouse, touch and pen, no new dependency.
- 2026-12-18 - Inertia is an exponential velocity decay (tau 0.35 s) integrated exactly per frame, in screen pixels converted with the current altitude - identical motion at any frame rate, and the coast feels like the drag that started it.
- 2026-12-18 - Fling velocity uses the last 100 ms of moves and is zero if the pointer was still for 60 ms before lift-off - a deliberate pause never flings; 60 ms (vs ~40 ms on Android) tolerates janky phones whose frame-aligned pointermoves arrive 30-60 ms apart.
- 2026-12-18 - Double-tap (and mouse double-click) recenters by animating to the home pitch (20 degrees) and distance (3R) while keeping yaw - restores a framed planet without losing the area the player was looking at.
- 2026-12-18 - Taps emit immediately; a double-tap emits `tap` then `doubleTap` (not a delayed single tap) - no 300 ms latency on taps; future tap powers must tolerate the first tap of a double-tap or wait out `DOUBLE_TAP_INTERVAL_MS` themselves.
- 2026-12-18 - Pinch scales camera distance by the finger-distance ratio and two-finger drag also rotates (midpoint) - simplest predictable mapping; anchoring zoom on the pinch point is deferred.
- 2026-12-19 - World before people: a "Living planet" milestone (M2) comes before fog of war, effigies and followers - the world's systems (water, climate, weather, seasons) are what followers react to, and building them first keeps the follower layer consuming stable world queries.
- 2026-12-19 - Two-scale world: a coarse planet grid built once per seed in a worker (hydrology, climate) plus on-demand per-point chunk detail sampled from it - real drainage and rain shadows need global computation that per-point noise cannot give; chunk detail stays worker-safe and cheap.
- 2026-12-19 - Planet scale: radius 6,371 m (a 1:1000 Earth; circumference ~40 km, surface ~510 km^2), render units stay radius = 1 - big enough for hundreds of settlements and real climate bands, small enough for a ~72 m planet grid at 98k cells; terrain relief is stylized (exaggerated vs. Earth) for readability. Adjust with playtesting.
- 2026-12-19 - Time: a day is 960 s (16 min) at 1x, a year is 8 days (~2 h 8 min), seasons are 2 days (32 min), axial tilt 23.44 degrees - a player sees day/night in one short session and a season change in one long one. Time speed (pause, fast-forward) is a sim command.
- 2026-12-19 - The planet is fixed in world space and the sun orbits it - lat/lon, chunks and grids never move; only the light direction is time-dependent.
- 2026-12-19 - Biomes will come from simulated climate (temperature, precipitation) instead of a noise moisture field (M2-06) - deserts and rainforests must be explainable by wind, mountains and latitude.
- 2026-12-19 - Clock epoch and sun model: tick 0 is midnight at longitude 0 on the northern vernal equinox; the solar day is exactly `DAY_LENGTH_S` (no sidereal day or equation of time); subsolar latitude = asin(sin(tilt) sin(2pi * yearFraction)) - simplest model that still gives correct day length, seasons and polar day/night; everything is a pure function of the tick.
- 2026-12-19 - Seasons are centred on their solstice/equinox (northern summer solstice at year fraction 0.25 is mid-summer; Spring spans the new year) - the hottest/brightest part of the year reads as the middle of summer; southern hemisphere gets the opposite season via `seasonAt`.
- 2026-12-19 - `DEFAULT_LAND_RELIEF` (0.04) moved to `shared/scale.ts` and reused by terrain defaults - the metre conversion needs it and `shared` must not import `world`.
- 2026-12-19 - Planet grid cell index = `face * n*n + j * n + i` with 8 neighbour slots per cell in the cell's own face frame and `-1` for the missing cube-corner diagonal (24 cells have 7 neighbours) - flat typed arrays (worker-transferable, cache-friendly), same i-along-u / j-along-v order as chunk vertices; neighbours across edges are derived from the cube-sphere mapping, never hand-written.
- 2026-12-19 - Planet grid cell areas are measured by summing exact geodesic-triangle solid angles over a k x k subdivision (n*k >= 256) - sums to 4*pi to rounding by construction, per-cell error < 1e-4, ~50 ms once per grid.
- 2026-12-19 - `sampleField` uses bilinear inside faces plus a shared edge curve (pair means at their true edge midpoints, cube-corner value = mean of the three corner cells) and Coons patches at face corners - exactly continuous across edges and corners and second-order everywhere; plain ghost-cell bilinear was continuous but first-order at face edges (grid lines shear there), which would crease interpolated elevation along the 12 edges.
- 2026-12-19 - Planet grid centers and areas are Float64, per-cell fields Float32 - geometry precision for `cellOf(center) === cell` and area sums at ~3 MiB, fields at half the memory.
- 2026-12-19 - Quadtree LOD splits by screen-space error (projected cell diagonal, 10 px split / 7 px merge) with a greedy largest-error-first refinement capped at 64 leaves - the cap makes the triangle (147,456 <= 150k) and draw-call (64 <= 150) budgets hold at every camera state by construction, and spends the budget where the error is largest; hysteresis on both the threshold and the priority stops flicker.
- 2026-12-19 - Chunk bounds are "shell caps" (angular radius x [R, R + maxHeight]) with exact nearest distance and an exact view-cone test for a center-looking camera - bounding spheres inflated by the 0.04R height range selected ~3x more chunks near the ground than are visible.
- 2026-12-19 - Cracks between LOD levels are hidden with skirts (an option of `buildChunkMesh`, depth 8 cells of the chunk's own lod, capped at 0.05R), not stitched index buffers or a 2:1 balanced tree - no neighbour knowledge needed, so chunks stay independent pure functions of their id (worker-friendly), and the closed planet surface hides skirts except through cracks.
- 2026-12-19 - The drawn set falls back to the nearest built ancestor (never to cached descendants), with the 6 face roots pinned in the cache - no holes and no overlap while refining, and the drawn chunk count never exceeds the selection, so budgets also hold during transitions.
- 2026-12-19 - LOD logic is pure and generic over the chunk resource (`ChunkLod<R>`), with chunk building behind a `ChunkBuilder` (`setWanted`/`poll`) - testable headless without WebGL, and M1-07 only swaps the synchronous builder for a worker-backed one.
- 2026-12-19 - Chunks are 33x33 with max lod 6 (~5 m vertex spacing at 6,371 m radius) - finer than the terrain's smallest noise features (~0.026 rad); M2 detail (river channels) may justify a deeper max lod.
- 2026-12-19 - Orbit min distance lowered from 1.2R to 1.07R and the near plane scales with altitude (0.8 x height above the highest terrain, far = distance + R) - close-ups are what LOD is for, and depth precision stays good (far/near < 100) at every distance.
- 2026-12-19 - The sync builder builds at least one chunk per frame, then more while under 6 ms - progress is guaranteed even on slow phones; frame spikes while refining remain until workers (M1-07).
- 2026-12-19 - Planet generation is a list of named stages over a mutable build context, returning plain `PlanetData` (typed-array fields + `{ version, seed, gridN }`) with a compiler-checked field registry - later milestones (hydrology, climate) append stages and fields without touching the pipeline, and the result crosses threads and storage as plain data.
- 2026-12-19 - The planet grid geometry is transferred from the worker with the fields (`PlanetGrid.toBuffers/fromBuffers`), not rebuilt on the main thread - zero-copy, ~0.02 ms to rebuild the view vs. 45-140 ms (node) for recomputing the grid, which would be a visible hitch on a phone; costs 6 MiB that is transferred, not copied.
- 2026-12-19 - The planet worker client lives in `src/workers/planetClient.ts` and the progress UI in `src/ui/`; `src/world/planet` stays DOM-free - keeps world code headless-testable; the worker handler is split from the `self` binding so the protocol is tested in node with a fake worker.
- 2026-12-19 - `PLANET_GEN_VERSION` starts at 1 and is pinned next to a snapshot hash of the elevation field in tests - any change to generation output fails the snapshot, forcing a version bump so caches and saves can detect stale planet data.
- 2026-12-19 - No IndexedDB cache for planet data yet - generation is ~0.2 s in node (~1 s estimated on a phone); revisit when hydrology and climate stages make it slower.
- 2026-12-20 - Chunk workers rebuild the terrain from the seed (`init { config }`) instead of receiving height data - the build is a pure function of seed + chunk id, so only the id crosses per job and results are bit-identical to the main-thread build; planet-scale data (M2-07) goes in the one-time `init.shared` payload, never per chunk.
- 2026-12-20 - The chunk pool keeps at most 2 jobs in flight per worker and schedules the rest on the main thread in `setWanted` order - priorities stay fresh during fast camera moves (no stale queue inside workers to cancel) while a worker never idles between frames.
- 2026-12-20 - Finished chunks no longer wanted at the next `poll()` are discarded rather than cached - keeps the upload cap for what is on screen and the LRU free of stale chunks; at most `2 x workers` builds are wasted per camera jump.
- 2026-12-20 - Pool size `clamp(hardwareConcurrency - 1, 1, 4)` and at most 6 uploads per frame - leaves a core for the main thread on phones; beyond 4 workers the selection (<= 64 leaves) refines in a few frames anyway.
- 2026-12-20 - Pool scheduling is pure (`world/workerChunkBuilder.ts`) over a `postMessage`-like `ChunkWorkerTransport`, and only `workers/chunkWorkerClient.ts` touches `Worker` - tests drive the pool with an in-process fake transport and the real worker handler.
