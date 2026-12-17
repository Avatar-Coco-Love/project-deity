# Roadmap

Rules: one task = one branch = one PR. Tick the box in the same PR. Keep tasks small. If a task grows, split it and add the new tasks here.

Task format: `ID - Title` / Goal / Acceptance criteria / Notes.

---

## Milestone 1: Rotatable procedural planet
Goal: prove a procedurally generated planet can be rotated and zoomed smoothly on a mid-range phone, deployed publicly via GitHub Pages.

- [ ] **M1-01 - Repo scaffold, CI, Pages deploy**
  Goal: working toolchain and automatic deployment.
  Acceptance: Vite + TS strict + Three.js + Vitest + ESLint/Prettier configured; GitHub Actions runs lint, typecheck, test, build on PRs; merge to `main` deploys to GitHub Pages; a page shows a spinning cube; README explains commands.

- [ ] **M1-02 - Shared foundations**
  Goal: seeded RNG, math helpers, shared types.
  Acceptance: deterministic seeded RNG with tests; cube-to-sphere mapping utilities with tests; command/event type skeletons in `shared/`.

- [ ] **M1-03 - Cube-sphere mesh and camera**
  Goal: render a smooth sphere made of 6 face grids with an orbit camera.
  Acceptance: sphere renders without visible seams at one fixed LOD; orbit camera with distance limits; runs at target FPS on desktop.

- [ ] **M1-04 - Terrain heights and biomes**
  Goal: noise-based terrain on the sphere.
  Acceptance: height function from seeded fractal noise (continents, mountains); sea level; basic biome coloring by height/latitude/moisture; same seed gives identical heights (test).

- [ ] **M1-05 - Touch controls**
  Goal: phone-quality rotation and zoom.
  Acceptance: one-finger drag rotates with inertia; pinch zooms; double-tap recenters; works with mouse as secondary; no page scroll or browser zoom interference.

- [ ] **M1-06 - Chunked quadtree LOD**
  Goal: detail where the camera is close, cheap elsewhere.
  Acceptance: per-face quadtree with distance-based splitting; no cracks between LOD levels (skirts acceptable); chunk cache with LRU disposal and no memory growth over a long camera session.

- [ ] **M1-07 - Worker-based chunk generation**
  Goal: no main-thread stalls.
  Acceptance: chunk heights/vertices generated in workers and transferred as typed arrays; main-thread frame time stays within budget while moving the camera quickly; generation queue prioritizes visible chunks.

- [ ] **M1-08 - Perf HUD and budget checks**
  Goal: make performance visible and enforced.
  Acceptance: toggleable HUD with FPS, triangles, draw calls, chunk counts, heap estimate; a CI smoke test for generation time; budgets documented with measured numbers.

- [ ] **M1-09 - Atmosphere and water (visual pass)**
  Goal: make the planet read as a world.
  Acceptance: water surface at sea level, simple atmosphere/horizon glow, lighting with a day/night direction (visual only); budgets still met.

- [ ] **M1-10 - Milestone review**
  Goal: measure and decide.
  Acceptance: real-device performance notes added to ARCHITECTURE.md; budgets adjusted with evidence; M2 tasks refined based on findings.

---

## Milestone 2: Fog of war and effigies (outline; refine after M1)
- Fog grid and terrain shader lookup
- Effigy placement command and reveal radius
- Simple faith resource and HUD
- First god power (e.g. raise/lower land)
- Save/load (IndexedDB, versioned)

## Milestone 3: Followers and settlements (outline)
- Follower entities with needs and simple behavior
- Settlements that build effigies
- Faith generation and belief model
- Basic weather system

## Milestone 4: Threats and disasters (outline)
- Volcano and terrain-affecting disasters
- Hostile settlements
- Power gating by faith
- Optional offline simulation setting

## Later layers (designed for, not scheduled)
- Rival gods
- Technology, logistics, and automation
- Space: rockets, other planets, asteroid mining, colonies

---

## Task template
```
- [ ] **Mx-yy - Title**
  Goal:
  Acceptance:
  Notes / dependencies:
```
