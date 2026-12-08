# SOLO Virtus V2 app (V1.2 Connected Foundation)

**Status: M2a (local data layer and program model), PR under review.** It builds on the M1 shell and adds:
- a local IndexedDB database per profile;
- the typed program model and program-file import (Settings → Data).

Still no accounts, sync, V1 import, backups or offline support. Not deployed anywhere. Production is still V1.1 (`../index.html`).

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
| `npm run size` | Bundle budget: initial JS ≤ 250 KB gzip; also prints lazy chunks, CSS and font sizes |
| `npm run privacy` | No private paths tracked; no test fixtures in `dist/`. Locally, set `SV_PRIVATE_DENYLIST=<file outside the repo>` to also scan tracked files for private terms. |

Review screenshots: `SCREENSHOT_DIR=../docs/screenshots/m1 npx playwright test screenshots` (fixed synthetic clock, empty or synthetic state).

**Validating a private program file** (kept outside the repo; nothing is copied in):

```
SV_PROGRAM_FILE=<path>/solo-virtus-program.v1.json SV_PROGRAM_REPORT=<path>/report.json npx vitest run privateProgram
```

## Code layout (M2a)

| Folder | What it holds |
|---|---|
| `src/domain/` | Pure functions: units and loads (`units.ts`), canonical JSON and SHA-256, program schema (`program/schema.ts`), resolver and snapshots (`program/resolve.ts`) |
| `src/data/` | Dexie database and open states (`db.ts`), profile registry (IndexedDB `sv2-registry`), the repository (the only write path; low-level steps on `repo.internal`, lint-restricted to `src/data`), program import, sessions |
| `src/pages/settings/ProgramImport.tsx` | The lazy-loaded import screen |
| `src/test/` | Synthetic fixtures (tests only; never bundled) |

## Rules
- Never read or write V1 storage (`soloVirtus1`, IndexedDB `soloVirtus`); M2b's importer will only *read* V1 data.
- **All database writes go through `Repository`:** one transaction per logical write (row + history + outbox + change counter), compare-and-set on `revision`, tombstones instead of deletes.
- **Never delete or reset a database the app can't open** (`update-required`, `blocked`).
- No owner data, artwork or personalized mockups in this folder. Tests use synthetic data.
- Fonts are self-hosted (SIL OFL 1.1; licences in `public/licenses/`).
