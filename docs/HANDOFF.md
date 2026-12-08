# Handoff

_Last updated: 2026-12-07 by Claude Code. **M1** `64011cd`. **M2 planning** `a51977a`. **M2a merged** (PR #5 → `68f2ffb`, AUTH-6). **M2b implemented**: the PR on `feat/v1.2-m2b-migration-backup` is open for ChatGPT review. **Do not merge it, or start M3, without authorization.** The V1.2 app is not deployed._

## Current state

| Item | State |
|---|---|
| Production | **V1.1** at https://clutchsolo.github.io/solo-virtus/ (`index.html`, merge `bca168e`). Unchanged by docs and M1: the live file still matches `bca168e`. |
| Docs | PR #2 merged as **`d730877`** (AUTH-2). Q1–Q4 are recorded as D21–D24 in `DECISIONS.md`. |
| **M1** | **Done.** PR #3 merged at reviewed head `57d8e5a` → merge **`64011cd`**. The merge tree is identical to `57d8e5a`. CI passed on the reviewed head. |
| **M2a** | **Merged:** PR #5 at reviewed head `b4ab093` → `68f2ffb` (merge tree identical). V1.1 live file unchanged after the Pages build. |
| **M2b** | **Implemented, PR open (not merged).** V1 import, backup/restore, parity, Data screen. See "M2b" below. |
| Private program | **Current: `Documents\solo-virtus-private\solo-virtus-training\v1.2\`** (AUTH-5 T1–T6). `v1.1\` and the original matrix are kept unchanged. Validated with the M2a schema and resolver. |
| Private files | **Outside the repository** at `Documents\solo-virtus-private\` (moved by the owner; verified 2026-12-07). It holds `solo-virtus-specification/`, `solo-virtus-backups/`, `solo-virtus-artwork/`, `solo-virtus-training/`, `OWNER_PROFILE.md`, `V1.2_PROGRAM_APPROVAL.md` and `M2_TRAINING_MATRIX_RECONCILIATION.md`. The repo no longer has a `private/` or `solo-virtus-private/` folder; the defensive `.gitignore` rules stay. |
| V1.1 phone acceptance | **All 11 tests passed, owner-reported** (D27) |
| Production artwork | Four concepts approved, kept in the external private directory. **Not integrated** (D28). |
| GitHub Pages side effect | Pages serves `main`'s whole tree, so `/solo-virtus/app/` returns the **unbuilt** `app/index.html` (blank page, no working app, no private data). Source was already public on GitHub. Decision O-9 in `M2_PROPOSAL.md`. |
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

## Scope amendment AUTH-7 (2026-12-07)
- **Photos** are secondary and optional: basic upload with compression and disclosure, a gallery, preservation, backup and restore. Comparison, overlays, cloud photo sync and photo reminders are dropped or deferred (D29–D30).
- **Backups:** no mandatory streaming architecture; realistic-dataset reliability and safe limits are required before release (D31). Nothing is weakened (D32).
- **Pending:** ChatGPT's PR #6 findings F7–F12 apply, with F11 revised. **Their texts haven't been provided to Claude Code yet**, so no F7–F12 correction has been made.

## M2b: what exists

- **Schema v2:** additive. Adds the entity stores `session_exercises`, `sets`, `activities`, `mobility_completions`, `meal_logs`, `checkins`, `recovery_metrics`, `bodyweights`, `photo_meta`, `profile`, `preferences`, and the local stores `photo_blobs`, `legacy_sources`, `import_ledger`, `import_conflicts`, `restore_snapshots`, `blob_chunks`.
  - Tested by upgrading a populated M2a database.
  - Large sources and safety copies are stored in 16 MB parts: the benchmark found Chromium's ~127 MB per-value IndexedDB limit with a 410 MB V1 file.
- **V1 import** (`data/legacyImport.ts`, `domain/legacy/`):
  1. Strict parse with no coercion (missing ≠ 0), and item-level rejects with reasons.
  2. Dry-run preview; confirmation stores the **exact source bytes** (SHA-256 re-check) and a ledger.
  3. Chunked transactions with resume.
  - Repeated imports are idempotent (`legacy_hash`); conflicts are quarantined (A17); tombstones are never resurrected.
  - Undo is dependency-aware (A19).
  - Records missing from a newer source are reported, not deleted.
  - Private alias file optional (Pull-ups and Dips "related" only; Leg curl needs verified gym + template).
- **Backup/restore** (`data/backup.ts`, `domain/backup/archive.ts`):
  - **Export:** ZIP with manifest, SHA-256, original photo bytes, exact V1 sources, README "not encrypted", incomplete flag, documented exclusions. One read transaction.
  - **Safety:** streamed safe reading (size, entries, total, ratio, paths, duplicates, truncation), then manifest, checksum, image, record and reference validation before any write.
  - **Restore:** Merge (default) / Replace (typed "REPLACE"); cross-profile acceptance; pre-restore safety copy or refusal; one transaction.
  - **Undo:** keeps later changes and records, and stores a redo copy.
- **Parity:** an exact TS port of V1 `plan()` and recovery-v1 equals production `index.html` on **25,200** synthetic cases. Five deliberate mutations were detected.
- **Settings → Data** (lazy chunk): program import, V1 import (preview, progress, resume, undo, quarantine count), backup export, restore (modes, review, typed confirmation, safety copy, undo, redo copy download), storage status.
- **Private (outside repo):** `solo-virtus-training/v1.2/legacy-aliases.v1.json` (48 aliases, 47 V1 names), validated against the v1.2 program. Program v1.2 is unchanged and still validates.

## M2b test results (local, Windows ARM64, Edge)
- **Unit:** 207 passed (+1 opt-in private check).
- **End-to-end:** 56 passed (M1 shell 44, data 6, parity 2, M2b 4); 13 screenshot captures and the benchmark skipped by default.
- **Unchanged:** lint/types clean; V1 38/38.
- **Large-backup benchmark** (opt-in, `e2e/bench.spec.ts`). Environment: this Windows 11 ARM64 laptop (Snapdragon X, 15.6 GB RAM), Edge 158, synthetic data. **Not a phone measurement.** The JS heap is Chromium `performance.memory`, sampled every 200 ms (approximate).

  | Synthetic V1 backup | V1 file | Preview | Import | Export | Archive | Restore (preview + apply) | Peak JS heap |
  |---|---|---|---|---|---|---|---|
  | 730 days + 20 photos × 0.5 MB | 13.5 MB | 2.2 s | 9.2 s | 1.1 s | 24.7 MB | 2.1 s + 9.4 s | ~120 MB |
  | 730 days + 200 photos × 1.5 MB (300 MB photo target) | 391 MB | 5.2 s | 13.9 s | 8.5 s | 686 MB | 4.4 s + 15.2 s | **~2.6 GB** |

  - The first 300 MB run **failed**: Chromium refuses single IndexedDB values above ~127 MB. That led to the chunked storage, after which the run passed.
  - The archive (686 MB) holds both the photos and the exact 391 MB V1 source.
  - A ~2.6 GB heap is very likely beyond what a phone browser allows, so backups this large are **not expected to work on a phone**.
  - **AUTH-7 / D31:** streaming export and restore is **conditional technical debt**, not an M7 requirement. Instead, release requires safe resource limits, archive validation, actionable errors, and reliable backup and restore of realistic datasets (photos are rare: D29). F11 (PR #6 review) prioritises safe limits over very large mobile archives.

## M2a: what exists (`app/src/domain`, `app/src/data`)

- **Dependencies:** dexie 4.4.7, zod 4.6.7 (jitless, for the CSP), uuid 14.0.3, fake-indexeddb 6.2.8 (dev). fflate is deferred to M2b.
- **Database:** profile registry `sv2:profiles` → `sv2-p-<profileId>`. Schema v1 stores:
  - `meta`, `outbox`, `record_revisions`;
  - `programs`, `exercises`, `program_versions`;
  - `skill_stage_log`, `sessions`.

  Open states: `ready`, `update-required`, `blocked`, `error`, plus a `versionchange` callback. Nothing is ever reset automatically.
- **Repository:** one transaction per write (row + revision history + outbox op + change counter), compare-and-set, tombstones, immutable program versions and session snapshots, quota errors become `StorageFullError`.
- **Program model:** the `solo-virtus-program` v1 zod contract (strict, cross-referenced); content-hashed immutable versions; stable exercise ids; effective dates; preview → confirm with stale-preview detection.
- **Resolver:** phases, sessions, role effort, optional work, equipment, substitutions, skill replacement, conditioning, mobility; deep-frozen snapshots.
- **UI:** Settings → Data → Import program (lazy chunk).

## M2a test results (local, Windows ARM64, Edge)
See the M2a PR description for the full list.
- **Unit:** 103 passed + 1 opt-in private check, skipped by default.
- **End-to-end:** 49 passed; 13 screenshot captures skipped by design.
- **Unchanged:** lint and typecheck clean, V1 38/38.
- **Size:** initial JS 73.0 KB gzip, lazy import chunk 65.9 KB.
- **Audits:** `npm audit` 0, all registry signatures verified, privacy gate passed.

**V1 CI flake investigation (AUTH-5 §2):**
- **Test:** `tests/test_stabilization.py::test_restore_normalizes_types_and_skips_invalid_dates`.
- **Failure:** `Page.wait_for_function: TypeError: Cannot read properties of null (reading 'days')`.
- **Root cause (test synchronization, not app behavior):**
  1. On a fresh profile, `localStorage['soloVirtus1']` doesn't exist until the asynchronous restore saves.
  2. The predicate `JSON.parse(localStorage.getItem(KEY)).days` throws on `null`.
  3. Playwright fails on a thrown predicate instead of retrying.
- **Reproduced deterministically** with the unchanged fixtures and helpers (scratch harness, restore delayed 400 ms): the unchanged predicate fails with the identical error. The proposed predicate passes with all assertions kept. 30/30 local runs of the unchanged test pass (the race only shows on slower CI runners).
- **Fix applied (AUTH-6, one line, authorized).** Verified by running the real, updated test under restore delays of 0, 400 and 1500 ms (all pass), and the full V1 suite 38/38. The applied predicate:
  `page.wait_for_function(f"((JSON.parse(localStorage.getItem('{KEY}'))||{{}}).days||{{}})['{MON}']")`.

**Earlier note (superseded by the investigation above):** `tests/test_stabilization.py::test_restore_normalizes_types_and_skips_invalid_dates` can fail on a slow runner. Its `wait_for_function` does `JSON.parse(localStorage.getItem(KEY)).days`, which throws when the item is still null, and Playwright fails on that error instead of retrying. It failed once on the first M2a CI run and passed on the rerun; `index.html` and `tests/` are unchanged. A fix (`(JSON.parse(...)||{}).days`) means editing a V1 test, so it needs owner approval.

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
2. ~~Move private folders out of the repo~~: **done by the owner** (now `Documents\solo-virtus-private\`). Previously recommended: move `solo-virtus-private\` out of the repo folder, e.g. to `Documents\SOLO-Virtus\`. They are git-ignored, but anything inside the repo folder can still be exposed by a local web server (the V1 test server and `python -m http.server` serve the repo root) or by a future deploy step that copies the folder. `private/` is likewise served by those local servers; keep the Python server on 127.0.0.1.

## M1 merge verification (2026-12-07)
- **PR #3 before merge:** head `57d8e5a` (the reviewed revision), mergeable/CLEAN, both CI jobs passed.
- **Diff check:** no private data, credentials or personalized configuration.
- **Merged with `--match-head-commit`** → `64011cd`, parents `d730877` + `57d8e5a`.
- `git diff 57d8e5a 64011cd` is empty. `index.html` and `tests/` are identical to `bca168e`.
- **After the Pages build of `64011cd`:** the live `index.html` md5 `02a7ba4a…` equals `bca168e`, so V1.1 is unchanged.

## Next steps
1. ChatGPT reviews the M2b PR.
2. The owner authorizes the merge.
3. M3 (auth, Supabase, sync) only after separate authorization.
4. Importing the owner's real V1 backup needs separate explicit authorization (not done).
2. **Before M2:**
   - ChatGPT reviews the private exercise-role mapping and phase-prescription matrix (A14). I prepare it privately once asked.
   - M2 authorization, covering:
     - the Dexie schema;
     - the V1 importer and fixtures;
     - the ZIP backup library choice (`fflate`) and schema validation library (`zod`/`valibot`) licence and size review.
