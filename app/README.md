# SOLO Virtus V2 app (V1.2 Connected Foundation)

**Status: M1 foundation shell.** Navigation, design system and placeholder pages only: no data, accounts, sync or offline support yet. Not deployed anywhere. Production is still V1.1 (`../index.html`).

## Requirements
Node.js LTS (≥ 22.12; developed on 26.x ARM64). Microsoft Edge (used by the end-to-end tests).

## Commands (run inside `app/`)

| Command | What it does |
|---|---|
| `npm ci` | Install the exact pinned dependencies from `package-lock.json` |
| `npm run dev` | Dev server at http://127.0.0.1:5173 (this computer only) |
| `npm run build` then `npm run preview` | Production build served at http://127.0.0.1:4173 |
| `npm run lint` / `npm run typecheck` | ESLint (incl. jsx-a11y) / TypeScript strict |
| `npm test` | Unit tests (Vitest) |
| `npm run test:e2e` | Layout, navigation, keyboard, zoom, network and axe tests (Playwright + Edge) |
| `npm run size` | Bundle budget: initial JS ≤ 250 KB gzip; also prints CSS and font sizes |

Review screenshots: `SCREENSHOT_DIR=../docs/screenshots/m1 npx playwright test screenshots` (fixed synthetic clock, empty state).

## Rules
- Never read or write V1 storage (`soloVirtus1`, IndexedDB `soloVirtus`) except through the M2 importer.
- No owner data, artwork or personalized mockups in this folder. Tests use synthetic data.
- Fonts are self-hosted (SIL OFL 1.1; licences in `public/licenses/`).
