# Handoff

_Last updated: 2026-12-07 by Claude Code. M1 (foundation shell) implemented; its PR is open for review and **not merged**. M2 not started._

## Current state

| Item | State |
|---|---|
| Production | **V1.1** at https://clutchsolo.github.io/solo-virtus/ (`index.html`, merge `bca168e`). Unchanged by docs and M1: the live file still matches `bca168e`. |
| Docs | PR #2 merged as **`d730877`** (AUTH-2). Q1–Q4 are recorded as D21–D24 in `DECISIONS.md`. |
| **M1** | Branch `feat/v1.2-m1-foundation`, PR open for ChatGPT review and owner approval. **Do not merge without approval. Do not start M2.** |
| V1.1 owner phone smoke test | **Pending owner confirmation** |
| Supabase / Garmin | Not configured / no credentials |

## M1: what exists (`app/`)

**Stack:**
- Vite 8.3.8 + React 19.3.1 + TypeScript 6.0.3 (strict) + Tailwind 4.3.5
- lucide-react 1.77.0
- Self-hosted Fontsource fonts 5.3.0: Cinzel 500, Cormorant Garamond 600, Inter 400/500/600 (latin subsets)

No router library: a ~20-line hash router (`src/app/router.ts`).

**Design system:**
- Tokens from `DESIGN_SYSTEM.md` in `src/index.css` (`@theme`).
- One 1024 px breakpoint (D22).
- Safe-area insets; focus rings; reduced motion disables all transitions.
- Long words wrap (overflow-wrap).

**Components:**
- Primitives: `Card`, `Eyebrow`, `PageTitle`, `Unavailable` (`src/ui/primitives.tsx`).
- `DoubleFlowIcon` with the exact approved SVG.
- Navigation (`src/ui/layout/`):
  - mobile header with a "More" disclosure menu: Coach, Schedule, Settings. Focus moves to the first item; Escape closes and restores focus; an outside tap or focus moving away closes it.
  - 5 bottom tabs;
  - a desktop sidebar with all 8 pages;
  - a skip link;
  - focus moves to the page title on navigation.

**Pages:**
- Eight placeholder pages with clearly labelled "Not yet available" states and their target milestone.
- Today greets by local time window (A11), with **no name**.
- No artwork; the personalized mockup isn't used.

**Security:** the production build carries a strict CSP (`default-src 'self'`, `connect-src 'self'`), a no-referrer policy, and no third-party requests. Dev and preview servers bind to `127.0.0.1`.

**CI:** `.github/workflows/ci.yml`, PR-only (D23). It runs two jobs on ubuntu-24.04:
- **app:** lint, typecheck, unit tests, build, size, then Edge installed via Playwright for e2e + axe;
- **v1:** Python + Edge → the 38 V1 tests.

There is no deploy job.

## M1 test results (local, Windows ARM64, Edge)

| Check | Result |
|---|---|
| `npm run lint` (ESLint 10 + typescript-eslint + react-hooks + jsx-a11y strict) | Clean |
| `npm run typecheck` | Clean |
| `npm test` (Vitest) | **27/27**: greeting windows, token palette + WCAG contrast, Double Flow exact markup, no wheelchair icon, routes |
| `npx playwright test` | **30/30** (6 screenshot captures skipped by design). Covers: 320/390/768/1023/1024/1440 layouts; landscape 844×390, 667×375, 932×430; page zoom 200%/400%; text size 200%; content clear of the bottom nav; touch and keyboard reachability; header menu focus/Escape/outside; skip link; ≥44 px targets; reduced motion; unavailable states; greeting windows; Double Flow DOM; no third-party requests or console errors; CSP; fonts same-origin; axe |
| axe-core (wcag2a/aa, 2.1, 2.2 aa, best-practice) | 17 scans (8 pages × phone/desktop + menu open): **0 violations**, 520 passing rules, 9 "incomplete" items needing manual review. Automated checks don't establish full accessibility compliance. |
| `npm run size` | Initial JS **71.8 KB gzip** (budget 250 KB). CSS 4.4 KB gzip. HTML 0.4 KB. Fonts 108.2 KB woff2 (all five load on Today). Initial transfer ≈ 185 KB. |
| `npm audit` | 0 vulnerabilities |
| V1 suite | **38/38**; `index.html` and `tests/` unchanged |

Screenshots (synthetic clock, empty state): `docs/screenshots/m1/`.

## Dependency notes
- **TypeScript 6.0.3**, not 7.x: typescript-eslint 8.73 supports only TypeScript below 6.1.
- **ESLint 10.15.0** is used because ESLint 9 is end-of-life. `eslint-plugin-jsx-a11y` 6.10.2 declares support only up to ESLint 9, so `package.json` `overrides` lets it run on 10. Lint passes, but this is an **unofficial combination**. Revisit when jsx-a11y supports ESLint 10.
- `playwright-core` is pinned to 1.65.1 so `@axe-core/playwright` uses the same copy, which avoids a type conflict.
- **Licences:** MIT, ISC (lucide), Apache-2.0 (TypeScript, Playwright), OFL-1.1 (fonts; licence files ship in `app/public/licenses/`), MPL-2.0 (axe-core, dev/test only). All free.
- Versions were chosen as the newest stable release published at least 14 days before 2026-12-07, and are pinned exactly (`.npmrc` `save-exact`), with the lockfile committed.

## Tooling
- **Node v26.14.0 (LTS "Lithium") win32-arm64**, npm 11.21.3, at `C:\Program Files\nodejs`. A new terminal picks it up; older sessions may need the full path.
- Git 2.56.1, gh 2.106.1, Python 3.12.10.
- Docker and WSL not installed (D12 assessment unchanged; needed only from M3).
- **GitHub:** secret scanning and push protection are already **enabled** (free for public repos; verified via the API).

## Owner actions
1. V1.1 phone smoke test and setup (previous report), then export a backup.
2. **Recommended:** move `solo-virtus-specification/` and `solo-virtus-backups/` out of the repo folder, e.g. to `Documents\SOLO-Virtus\`. They are git-ignored, but anything inside the repo folder can still be exposed by a local web server (the V1 test server and `python -m http.server` serve the repo root) or by a future deploy step that copies the folder. `private/` is likewise served by those local servers; keep the Python server on 127.0.0.1.

## Next steps
1. ChatGPT reviews the M1 PR (diff, screenshots, CI results). The owner approves the merge.
2. **Before M2:**
   - ChatGPT reviews the private exercise-role mapping and phase-prescription matrix (A14). I prepare it privately once asked.
   - M2 authorization, covering:
     - the Dexie schema;
     - the V1 importer and fixtures;
     - the ZIP backup library choice (`fflate`) and schema validation library (`zod`/`valibot`) licence and size review.
