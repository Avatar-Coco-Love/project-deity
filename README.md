# Project Deity

Working title. A phone-first, fully 3D, procedurally generated, rotatable-world god game. You are a god; followers build effigies that extend your reach through fog of war.

Built with TypeScript, Vite, and Three.js. See [`CLAUDE.md`](CLAUDE.md) and [`docs/`](docs/) for pillars, architecture (with one page per system), and the roadmap.

## Commands

Requires Node.js 22+.

| Command             | What it does                       |
| ------------------- | ---------------------------------- |
| `npm install`       | Install dependencies               |
| `npm run dev`       | Start the local dev server         |
| `npm run lint`      | ESLint + Prettier check            |
| `npm run format`    | Auto-format with Prettier          |
| `npm run typecheck` | TypeScript strict type check       |
| `npm test`          | Run unit tests (Vitest)            |
| `npm run build`     | Type check and build to `dist/`    |
| `npm run preview`   | Serve the production build locally |

## Controls

| Action            | Touch                            | Mouse                  |
| ----------------- | -------------------------------- | ---------------------- |
| Move the ground   | Drag one finger (flick to glide) | Drag                   |
| Zoom              | Pinch, or double tap and slide   | Wheel                  |
| Turn              | Twist two fingers                | Drag with right button |
| Tilt              | Slide two fingers up or down     | Drag with right button |
| Fly to a place    | Double tap                       | Double click           |
| Heights and north | Compass, bottom right            | Compass                |
| Follow a person   | Tap them, then Follow            | The same               |

## World seed

The planet is generated from a world seed. Add `?seed=<value>` to the URL to pick one (e.g. `?seed=42` or `?seed=atlantis`); without it the default seed is used. The same seed always gives the same planet.

## Deployment

Every merge to `main` builds and deploys to GitHub Pages via `.github/workflows/deploy.yml`. Pull requests run lint, typecheck, test, and build via `.github/workflows/ci.yml`.

The site is served at:

```
https://<owner>.github.io/<repo-name>/
```

For this repo: <https://avatar-coco-love.github.io/project-deity/>

The repo's **Settings -> Pages -> Source** must be set to **GitHub Actions**.
