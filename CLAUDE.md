# CLAUDE.md

Working title: **Project Deity**. A phone-first, fully 3D, procedurally generated, rotatable-world god game (Black & White inspired). You are a god; followers build effigies that extend your reach through fog of war.

Read before any work, in order (the main conversation reads only what is said in brackets):
1. `docs/PILLARS.md` - what the game is and is not (skip it unless planning new features)
2. `docs/ARCHITECTURE.md` - how the code is structured, and the index of system pages (skip it: the subagents read it)
3. `docs/ROADMAP.md` - the task queue; your task comes from here ("Next up" and the text of your own tasks, found by search)

Then read only what the task touches:
- `docs/systems/<topic>.md` - the pages of the systems you change or call (index in ARCHITECTURE.md)
- `docs/DESIGN.md` - the sections that matter when planning a milestone or designing a new system (long-term direction, structural decisions, decisions made for the owner)
- `docs/roadmap/later.md` - open tasks after the current phase, when planning
- `docs/archive/` - the decisions log and finished tasks: search it, do not read it through

The core (this file and the three above) stays under 60 KB in total; `tests/docs.test.ts` checks that. New detail goes to a system page, history to the archive.

## Stack
- TypeScript (strict), Vite, Three.js
- Vitest for tests, ESLint + Prettier
- GitHub Actions: lint, typecheck, test, build on every PR; deploy to GitHub Pages on merge to `main`
- Target: mobile browser first (PWA). Desktop must also work.

## Commands
- `npm install`
- `npm run dev` - local dev server
- `npm run lint` / `npm run typecheck` / `npm test`
- `npm run test:changed` - quick loop while working: only the test files affected by changes against `origin/main` (run `git fetch` first). The full `npm test` still runs before every merge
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
docs/         Design docs (source of truth): core, systems/, roadmap/, archive/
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

## Keep the context small
The owner's rule (2026-12-27), for every conversation. What is printed once is paid for until the end.
- **The main conversation talks with the owner, plans, reviews reports and merges.** It does not read source files, profile, measure or debug: a subagent does, and reports in at most 30 lines: result, cause, numbers that decide something, `file:line`.
- **Never print a whole file over 150 lines.** Search for the name, then read those lines. Same for docs: the section, not the page.
- **Cut the output of commands** (`| tail -20`, `grep` for failures). Long results go to a file in the scratchpad; print the summary.
- **What is written in a plan or findings page is not worked out again.**
- **One topic per conversation.** When talking or investigating is done, write the plan into the docs, push, and give the owner a short prompt for a new conversation that builds it. Offer that yourself, before the owner has to ask.

## Workflow
- One task from `docs/ROADMAP.md` = one branch = one PR. Branch name: `task/<id>-<short-name>` (e.g. `task/m1-03-terrain-noise`).
- Stay in scope. If you find unrelated problems, note them in the PR description or add a task to the roadmap; do not fix them in the same PR.
- Every PR must: pass CI, include tests for new logic, update docs if behavior or interfaces changed, tick off its task in the ROADMAP, and have a short description (what, why, how to verify).
- Subagents: delegate one self-contained task per subagent with the task text, relevant doc sections, and acceptance criteria. The main conversation plans, reviews, and merges; it does not carry implementation detail.
- Context hygiene: docs are the memory. When a decision is made, write it into the docs (the page of the system it concerns, plus one line in `docs/archive/decisions.md`; see "Decisions log" in ARCHITECTURE.md) instead of relying on chat history.

## "Continue, go ahead with N PRs"
The owner starts a fresh conversation with this (N is usually 3, sometimes 6). It means: do the next N tasks of "Next up" in `docs/ROADMAP.md`, one PR each, through to merged and deployed, without waiting for the owner.
- Owner's standing approval (2026-12-22): make the design decisions the tasks need (record them in DESIGN.md or the decisions log), implement, open the PRs and merge each one yourself. It covers those N PRs only. Stop and ask about anything outside them, or if a problem cannot be fixed within the task.
- Keep the main conversation small: one subagent implements a task, a different one reviews it (code, tests, a real run of the app), and a confirmed bug is fixed before the merge. Read their reports, not their transcripts. Remove a subagent's worktree only when it will not be needed again.
- Merge when the review passes and CI is green, then check that `main` deployed. Work one PR after another, each from the updated `main`: stacked PRs conflict after squash merges.
- Update "Next up" in each PR. End with a short report: what merged, what the owner can see in the app, what needs a phone test, what is next.

## Definition of done
Acceptance criteria met, CI green, tests added, docs updated, perf budget respected, PR description written.
