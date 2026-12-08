# Handoff

_Last updated: 2026-12-07 by Claude Code. M1 (foundation shell) implemented. ChatGPT gave **conditional approval** (REV-M1). The required large-text navigation correction is pushed to PR #3, which is **not merged**. M2 not started._

## Current state

| Item | State |
|---|---|
| Production | **V1.1** at https://clutchsolo.github.io/solo-virtus/ (`index.html`, merge `bca168e`). Unchanged by docs and M1: the live file still matches `bca168e`. |
| Docs | PR #2 merged as **`d730877`** (AUTH-2). Q1–Q4 are recorded as D21–D24 in `DECISIONS.md`. |
| **M1** | Branch `feat/v1.2-m1-foundation`, PR #3. The review correction (D25) is pushed and awaits final acceptance review and owner approval. **Do not merge, deploy or start M2 without authorization.** |
| V1.1 phone acceptance | **All 11 tests passed, owner-reported** (D27) |
| Production artwork | Four concepts approved, packaged locally in git-ignored `solo-virtus-artwork/`. **Not integrated** (D28). |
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
  - mobile header with a "More" disclosure menu: Coach, Schedule, Settings. Focus moves to the first item; Escape closes and restores focus; an outside tap or focus moving away closes it. The header is sticky only on viewports at least 512 px tall. The menu panel fits the screen and scrolls when short.
  - header and tab heights are measured into scroll padding, so keyboard focus isn't hidden under them.
  - 5 bottom tabs. At normal size they form one row; at large text sizes they wrap onto more rows instead of truncating (D25). The bar is sticky at the end of the page, so content is never hidden under it.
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
| `npx playwright test` | **44/44** (11 screenshot captures skipped by design). Includes **14 tests added for the review fix**: tab labels readable (rendered, not truncated or shrunk, inside the link, on screen, uncovered, not overlapping) at 100/150/200% text on 8 mobile viewports plus 400% zoom; unchanged normal look; wrapping at 200%; header and More menu at large text and short heights; scroll padding. They fail on the original navigation (13 failures) and pass on the fix. Also covers: 320/390/768/1023/1024/1440 layouts; landscape 844×390, 667×375, 932×430; page zoom 200%/400%; text size 200%; content clear of the bottom nav; touch and keyboard reachability; header menu focus/Escape/outside; skip link; ≥44 px targets; reduced motion; unavailable states; greeting windows; Double Flow DOM; no third-party requests or console errors; CSP; fonts same-origin; axe |
| axe-core (wcag2a/aa, 2.1, 2.2 aa, best-practice) | 18 scans (8 pages × phone/desktop, menu open, menu open at 200% text): **0 violations**, 570 passing rules, **1** "incomplete" item. The original 9 and the remaining 1 are all reviewed manually as passing in `M1_ACCESSIBILITY_REVIEW.md`. Automated checks don't establish full accessibility compliance. |
| `npm run size` | Initial JS **72.0 KB gzip** (budget 250 KB). CSS 4.4 KB gzip. HTML 0.4 KB. Fonts 108.2 KB woff2 (all five load on Today). Initial transfer ≈ 185 KB. |
| V1.1 production | Live `index.html` md5 matches `bca168e` |
| `npm audit` | 0 vulnerabilities |
| V1 suite | **38/38**; `index.html` and `tests/` unchanged |

Screenshots (synthetic clock, empty state): `docs/screenshots/m1/`, including the corrected navigation at 150% and 200% text (`*-text150.png`, `*-text200.png`).

## Dependency notes
- **TypeScript 6.0.3**, not 7.x: typescript-eslint 8.73 supports only TypeScript below 6.1.
- **ESLint override, accepted as technical debt (D26):**
  - **Affected package:** `eslint-plugin-jsx-a11y` 6.10.2, which declares peer `eslint` `^3 || … || ^9`.
  - **Project setup:** the project runs `eslint` 10.15.0, because ESLint 9 is end-of-life. The other lint packages officially support 10:
    - `@eslint/js` 10.0.1 (needs ^10);
    - `typescript-eslint` 8.73.0 (^8.57 / ^9 / ^10);
    - `eslint-plugin-react-hooks` 7.1.1 (up to ^10).
  - **Mechanism:** `"overrides": { "eslint-plugin-jsx-a11y": { "eslint": "$eslint" } }` in `app/package.json` makes npm accept the unsupported peer range. Lint runs clean locally and in CI.
  - **Remove the override when:**
    1. jsx-a11y publishes a release whose peer range includes ESLint 10, then upgrade it and delete the entry; or
    2. the plugin errors or silently stops reporting on ESLint 10. In that case pin ESLint 9 temporarily or replace the plugin, with owner approval.
  - Check at each milestone's dependency review.
- `playwright-core` is pinned to 1.65.1 so `@axe-core/playwright` uses the same copy, which avoids a type conflict.
- **Licences:** MIT, ISC (lucide), Apache-2.0 (TypeScript, Playwright), OFL-1.1 (fonts; licence files ship in `app/public/licenses/`), MPL-2.0 (axe-core, dev/test only). All free.
- Versions were chosen as the newest stable release published at least 14 days before 2026-12-07, and are pinned exactly (`.npmrc` `save-exact`), with the lockfile committed.

## Tooling
- **Node v26.14.0 (LTS "Lithium") win32-arm64**, npm 11.21.3, at `C:\Program Files\nodejs`. A new terminal picks it up; older sessions may need the full path.
- Git 2.56.1, gh 2.106.1, Python 3.12.10.
- Docker and WSL not installed (D12 assessment unchanged; needed only from M3).
- **GitHub:** secret scanning and push protection are already **enabled** (free for public repos; verified via the API).

## Owner actions
1. ~~V1.1 phone acceptance~~: done, all 11 tests passed (owner-reported). Keep exporting backups regularly.
2. **Recommended:** move `solo-virtus-specification/`, `solo-virtus-backups/`, `solo-virtus-artwork/` and `solo-virtus-training/` out of the repo folder, e.g. to `Documents\SOLO-Virtus\`. They are git-ignored, but anything inside the repo folder can still be exposed by a local web server (the V1 test server and `python -m http.server` serve the repo root) or by a future deploy step that copies the folder. `private/` is likewise served by those local servers; keep the Python server on 127.0.0.1.

## Next steps
1. ChatGPT runs the final acceptance review of the corrected PR #3 (D25, `M1_ACCESSIBILITY_REVIEW.md`, new screenshots). The owner authorizes the merge. **No merge, deploy or M2 before that.**
2. **Before M2:**
   - ChatGPT reviews the private exercise-role mapping and phase-prescription matrix (A14). I prepare it privately once asked.
   - M2 authorization, covering:
     - the Dexie schema;
     - the V1 importer and fixtures;
     - the ZIP backup library choice (`fflate`) and schema validation library (`zod`/`valibot`) licence and size review.
