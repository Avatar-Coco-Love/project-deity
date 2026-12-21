# CLAUDE.md

Working title: **Project Deity**. A phone-first, fully 3D, procedurally generated, rotatable-world god game (Black & White inspired). You are a god; followers build effigies that extend your reach through fog of war.

Read these before any work, in order:
1. `docs/PILLARS.md` - what the game is and is not
2. `docs/ARCHITECTURE.md` - how the code is structured
3. `docs/ROADMAP.md` - the task queue; your task comes from here

When planning a milestone or designing a new system, also read `docs/DESIGN.md` (long-term direction, structural decisions, open questions).

## Stack
- TypeScript (strict), Vite, Three.js
- Vitest for tests, ESLint + Prettier
- GitHub Actions: lint, typecheck, test, build on every PR; deploy to GitHub Pages on merge to `main`
- Target: mobile browser first (PWA). Desktop must also work.

## Commands
- `npm install`
- `npm run dev` - local dev server
- `npm run lint` / `npm run typecheck` / `npm test`
- `npm run build` - production build

## Repo layout
```
src/
  sim/        Pure simulation. NO three.js, NO DOM. Unit-testable headless.
  world/      Planet generation, chunks, terrain data
  render/     Three.js rendering, camera, input
  ui/         HUD and menus
  workers/    Web worker entry points
  shared/     Types, math, seeded RNG, constants
docs/         Design docs (source of truth)
tests/        Mirrors src/
```

## Hard rules
1. **Sim/render separation.** Nothing in `src/sim` or `src/world` may import from `three`, `render`, or `ui`. Data flows sim -> render, never back.
2. **Determinism.** All randomness uses the seeded RNG in `shared/`. Never call `Math.random()` in sim or world code.
3. **Performance budgets** in `docs/ARCHITECTURE.md` are requirements, not goals. Do not merge changes that break them.
4. **No heavy work on the main thread.** Terrain generation and similar run in workers.
5. **Small modules, explicit interfaces.** Cross-module calls go through the interfaces documented in ARCHITECTURE.md. If you need a new one, update the doc in the same PR.
6. **Mobile first.** Touch input is primary; mouse/keyboard are secondary.
7. **No new dependencies without a reason** stated in the PR description.

## Workflow
- One task from `docs/ROADMAP.md` = one branch = one PR. Branch name: `task/<id>-<short-name>` (e.g. `task/m1-03-terrain-noise`).
- Stay in scope. If you find unrelated problems, note them in the PR description or add a task to the roadmap; do not fix them in the same PR.
- Every PR must: pass CI, include tests for new logic, update docs if behavior or interfaces changed, tick off its task in the ROADMAP, and have a short description (what, why, how to verify).
- Subagents: delegate one self-contained task per subagent with the task text, relevant doc sections, and acceptance criteria. The main conversation plans, reviews, and merges; it does not carry implementation detail.
- Context hygiene: docs are the memory. When a decision is made, write it into the docs (see "Decisions log" in ARCHITECTURE.md) instead of relying on chat history.

## Definition of done
Acceptance criteria met, CI green, tests added, docs updated, perf budget respected, PR description written.
