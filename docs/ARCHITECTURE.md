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
