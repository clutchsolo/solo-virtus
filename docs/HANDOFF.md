# Handoff

_Last updated: 2026-12-14 by Claude Code. **M1** `64011cd`. **M2a** `68f2ffb`. **M2b** `eb9b233`. **M3a** `42745ec` (AUTH-13). **M3b merged `4078e0c`** (PR #10 at reviewed head `59a2a7c`, AUTH-15; review corrections F19–F22). iPhone P1–P5 passed on `40a6ce3` only; the physical retest is **deferred to M3d**. **M3c plan approved and merged `4bd674c`** (PR #11, AUTH-17). **M3c-1 implemented** on `feat/v1.2-m3c-sync` (report `M3C1_REPORT.md`), **awaiting independent review; merging it and M3c-2 are not authorized.** Nothing of V1.2 is deployed._
## Current state

| Item | State |
|---|---|
| Production | **V1.1** at https://clutchsolo.github.io/solo-virtus/ (`index.html`, merge `bca168e`). Unchanged by docs and M1: the live file still matches `bca168e`. |
| Docs | PR #2 merged as **`d730877`** (AUTH-2). Q1–Q4 are recorded as D21–D24 in `DECISIONS.md`. |
| **M1** | **Done.** PR #3 merged at reviewed head `57d8e5a` → merge **`64011cd`**. The merge tree is identical to `57d8e5a`. CI passed on the reviewed head. |
| **M2a** | **Merged:** PR #5 at reviewed head `b4ab093` → `68f2ffb` (merge tree identical). V1.1 live file unchanged after the Pages build. |
| **M2b** | **Merged:** PR #6 at reviewed head `3bf1a2b` → `eb9b233` (merge tree identical, AUTH-10). Review corrections F7–F12 (AUTH-8). V1 import, backup/restore, parity, Data screen. See "M2b" and "AUTH-8 corrections" below. Phone procedure: `M2B_PHONE_TEST.md`; **iPhone: 15/15 passed, owner-reported (2026-12-09)**; Android not run. |
| Private program | **Current: `Documents\solo-virtus-private\solo-virtus-training\v1.2\`** (AUTH-5 T1–T6). `v1.1\` and the original matrix are kept unchanged. Validated with the M2a schema and resolver. |
| Private files | **Outside the repository** at `Documents\solo-virtus-private\` (moved by the owner; verified 2026-12-07). It holds `solo-virtus-specification/`, `solo-virtus-backups/`, `solo-virtus-artwork/`, `solo-virtus-training/`, `OWNER_PROFILE.md`, `V1.2_PROGRAM_APPROVAL.md` and `M2_TRAINING_MATRIX_RECONCILIATION.md`. The repo no longer has a `private/` or `solo-virtus-private/` folder; the defensive `.gitignore` rules stay. |
| V1.1 phone acceptance | **All 11 tests passed, owner-reported** (D27) |
| Production artwork | Four concepts approved, kept in the external private directory. **Not integrated** (D28). |
| GitHub Pages side effect | Pages serves `main`'s whole tree, so `/solo-virtus/app/` returns the **unbuilt** `app/index.html` (blank page, no working app, no private data). Source was already public on GitHub. Decision O-9 in `M2_PROPOSAL.md`. |
| **M3** | **M3a merged `42745ec` (AUTH-13).** **M3b merged `4078e0c`** (AUTH-14, AUTH-15): see "M3b merge verification" and "M3b progress" below. **M3c:** plan merged `4bd674c` (AUTH-17); **M3c-1 implemented, PR awaiting review** (see "M3c-1" below). Environment: Windows 11 Home ARM64, hypervisor present, **no WSL, Docker or Supabase CLI**. |
| Supabase / Garmin | **Development project `solo-virtus-dev` configured** (synthetic only, `M3B_HOSTED_LOG.md`); production project untouched / Garmin: none |

## M3c-1 (AUTH-17, 2026-12-14)
- **PR #11 merged** at the reviewed head `1e61039` → main **`4bd674c`** (parents `4078e0c`, `1e61039`; tree identical to the head). Preflight: 3/3 CI passed, 7 documentation files only, scans clean, `index.html` not in the diff. After the merge: CI on main passed (run 49210942552); Pages deployed; live `index.html` sha256 `03f20bce…` = `bca168e` (V1.1 unchanged).
- **Free tier re-verified** 2026-12-14 (`M3C_PLAN.md` §14): unchanged quotas; newly recorded: fixed 2 GB disk, read-only at 95 %.
- **M3c-1 built** on `feat/v1.2-m3c-sync`: schema v3, envelopes, push/pull, known/base/applied revisions, deferral, conflicts and resolution, sync context and `syncGen`, Web Locks, scheduling. Details: `M3C1_REPORT.md`, `M3C_PLAN.md` §20. **Not wired to the screens; sync stays disabled for every real profile** (no initialization path until M3c-2).
- **AUTH-17 §3 safeguard:** pending edits are sent against `base` (the revision they were made on), never against a newer `known`; regression tests mutation-checked.
- **Fixes found while testing:** photo records are skipped by sync (no server table, O3-4); the M3b concurrency tests wait longer for hold points (lock paths now raise `syncGen`); browser test B11 excludes `sync_state` from its fingerprint; real-server test fixtures use key-derived program ids (the in-memory server now enforces that rule too); the convergence comparison covers every synced table.
- **Tests:** locally (Windows) unit tests five consecutive full runs green; typecheck, lint, build, size (initial JS 75.1 KB gzip of 250), privacy check, `npm audit` (0 vulnerabilities) pass. **CI run 49217356070 on `b666e4c`, all 3 jobs passed:** unit 399 passed / 3 skipped; Playwright 74 passed / 17 skipped by design; real-server 93/93 (incl. C5, C22–C24, C26, C29); V1 suite 38 passed. Resource figures: `M3C1_REPORT.md` §3.
- **Next:** independent review of the M3c-1 PR. Do not merge it or start M3c-2 without explicit authorization. Carry to M3c-2: applied revisions after initialization describe the snapshot, never later local edits (AUTH-17).

## M3b merge verification (AUTH-15, 2026-12-14)
- **Preflight:**
  - PR #10 head `59a2a7c` = the reviewed head;
  - all 3 CI jobs passed (run 49206810961);
  - merge state clean;
  - the full diff (52 files) is free of emails, project addresses and key-shaped strings, and the privacy check passes;
  - no production configuration or real data;
  - V1.1's `index.html` is not in the diff.
- **Merged** `4078e0c` (merge commit; parents `2fde3df` and `59a2a7c`; **tree identical to `59a2a7c`**). The feature branch is kept (deleting a branch needs approval).
- **After the merge:**
  - the GitHub Pages deployment of `4078e0c` succeeded;
  - the live `index.html` is identical to `bca168e` (V1.1 unchanged; HTTP 200);
  - CI (which runs on pull requests and on demand) was started manually on `main` at `4078e0c`: **all 3 jobs passed** (run 49208356392).
- **iPhone:** P1–P5 passed on `40a6ce3`. The corrected build has **not** had physical acceptance; P1–P5 are repeated in M3d. The phone password-recovery redirect issue must be resolved before production.

**AUTH-16 (2026-12-14):**
- **Accepted:** the M3c architecture and the three stages.
- **Approved:** O-C1…O-C7.
- **Incorporated in `M3C_PLAN.md`** (reconciliation §19): A40–A46.
  - Acceptance criteria are now C1–C52, each assigned to stage M3c-1, M3c-2 or M3c-3. They are also listed in `ACCEPTANCE_CRITERIA.md`.

**Next:**
1. Independent re-review of the revised `M3C_PLAN.md` (PR #11).
2. **No merge of PR #11 and no M3c implementation until explicitly authorized.**
3. Before M3c-1 starts, re-verify the Supabase free-tier limits (A46).

## M3b progress (2026-12-11, branch `feat/v1.2-m3b-auth`, draft PR #10)

**Hosted development project `solo-virtus-dev` (us-east-1), synthetic accounts only.** Full record in `M3B_HOSTED_LOG.md`.
- Transaction probe; migrations 1–6 applied in order with pre-checks, checksums and success checks.
- Migration 5 pins the search path of three constant functions (Security Advisor 12 → 9 warnings; the 9 are reviewed and accepted).
- **A38 finding:** browser copy-paste turned U+00A0 in `private.is_trimmed` into a plain space on the hosted copy. Migration 6 redefines it with ASCII escapes; CI now requires ASCII migration code and compares `is_trimmed` with JavaScript `trim()` code point by code point.
- **Schema parity confirmed:** the final hosted fingerprint equals CI in every section except `relations`/`default_privileges`. That difference is accepted: the hosted `service_role` has fewer automatic rights.
- **[OPEN]** The production project `solo-virtus` exists in us-west-2 and is untouched (no production configuration until approved).

**App (`app/src/auth/`, `app/src/pages/account/`):**
- Registry v2 with a strict upgrade: binding, durable lock, persisted authorization, device id, recovery marker.
- A single access decision reads only the registry and the stored session (never configuration or flags).
- Flows:
  - sign-in (allow-list checked online before any unlock);
  - sign-out: lock first, then the SDK, then our own session removal whatever the SDK did;
  - sign out everywhere (refused offline);
  - authorization recheck on online startup and reconnection; only definitive answers lock;
  - typed-name binding with device registration and **no upload**;
  - isolated password recovery: URL stripped before render, marker before the exchange, the link's own PKCE flow id kept, the recovery session never opens a profile.
- `getRepo()` refuses a closed profile, every write transaction re-checks it, and lock changes in other tabs close the open profile.
- Screens:
  - `#/account/sign-in` and `#/account/recover`;
  - Settings → Account;
  - the locked-profile screen replaces the data tools while closed.
- CSP for dev and builds: `connect-src` is `'self'`, plus the one configured origin; dev adds only Vite's HMR socket. A default build has no project origin, because `.env.development.local` is read only in development mode.
- PH-1, PH-2 and PH-4 are done (phone helper; tests in `phoneTestHelper.test.ts`).

**Tests run (2026-12-11, local Windows/Edge):**
- lint, typecheck;
- **297 unit tests** (28 account-flow tests against a fake server, CSP and config, the write guard, registry v2);
- **73 browser tests**, including the **13 account tests** (B1–B24, B11 record digests, axe at 390 and 1440 px, 44 px targets) on a mock-configured build (`scripts/build-e2e.mjs`, `.invalid` origin, every request answered by the test);
- build, size (initial JS 74.5 KB gzip), privacy scan, key scan of both builds;
- CI database job: S1, S2, ASCII and trim parity.

**Owner-assisted tests (2026-12-11), all passed, owner-reported** (details in `M3B_HOSTED_LOG.md`):
- **D2:** sign-in end to end (C refused, A links, sign-out locks, B can't open, A unlocks, survives a browser restart).
- **D3:** allow-list revocation (server refuses at once, app locks on its next check, re-adding doesn't unlock).
- **D4:** Synthetic D deleted cleanly; deletion triggers intact.
- **D5:** recovery emails (a foreign-browser link is refused without disturbing that browser; valid reset; reused link refused).
- **iPhone P1–P5:** session persistence, recovery in Safari, offline open, offline sign-out lock, second account refused.
- Phone helper, certificate, firewall rules, test folder and temporary Supabase URL settings were all removed afterwards, and that was checked.
- **Fix found during D5 planning:** a failed reset link no longer signs out the current session.
- **P2 finding:** hosted GoTrue refuses a local-network IP return address **[UNVERIFIED cause]**; worked around with a temporary Site URL.

**Independent review F19–F22 (2026-12-13), corrected** (details, evidence and invariants in `M3B_REVIEW_F19_F22.md`):
- **27 deterministic tests** (`app/src/auth/concurrency.test.ts`) were written first. **19 failed on the reviewed code**; the other 8 confirmed what was already prevented.
- **Corrections:**
  - a session-pinned client for every check, registration, sign-out and password change;
  - operation generations (`authEpoch`) with guarded registry commits;
  - flows remove only their own session;
  - a recovery marker that records the reset's own session;
  - the session-loss watcher;
  - explicit `update_required`;
  - an interrupted sign-out is finished at startup.
- **Tests:** 327 unit, 74 browser (14 account, including a real two-tab test). Lint, typecheck, build, size (75.0 KB), privacy, audit 0 and key scans all pass.

**Next:**
1. ~~Repeat hosted D2, D3, D5~~ **passed again, 2026-12-13** (owner-reported; `M3B_HOSTED_LOG.md` §7b).
2. **iPhone P1–P5: deferred to M3d** (owner approval 2026-12-13, subject to independent review). They passed on `40a6ce3` and were not repeated after F19–F22; the corrected build has not passed physical iPhone acceptance. M3d must repeat all five, especially P2 (recovery), P4 (offline sign-out) and P5 (account isolation).
3. Then update the PR for the independent re-review. **No merge without explicit authorization**; M3c is not started and not authorized.
4. At the end of M3: pause or delete the development project.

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
- F7–F12 were provided with AUTH-8 and are corrected (next section). The photo parameters are confirmed (DECISIONS, AUTH-8).

## AUTH-8 corrections (F7–F12), 2026-12-08

| Finding | Reproduced first? | Correction | Permanent tests |
|---|---|---|---|
| F7 restore deletion semantics | Yes: Replace revived a deleted meal; an incoming tombstone was dropped | Never revive without an explicit, previewed, revisioned opt-in. Incoming tombstones kept. Immutable versions and history kept. No deletion under a live dependent; no live child under a deleted or quarantined parent. Undo uses the same rules | `backup.test.ts` "F7" (Merge, Replace, opt-in + undo, cross-profile tombstones, immutables/dependents, deleted parents); `m2b-safety.spec.ts` F7 (browser) |
| F8 domain validation | Yes: a checksum-valid backup with a missing data file and a malformed measurement was accepted | Strict per-table schemas plus semantic checks (`data/backupSchemas.ts`). Image check renamed to a signature check | 17 adversarial cases with recomputed checksums, plus program content with a consistent hash and id |
| F9 concurrent migration | Status race reproduced (an undone import was re-marked complete). Double-counting **not** reproduced with fake-indexeddb (592 vs 2,361 rows), but the code path was unsafe | Ledger checked and advanced in each write transaction. Transactional `undoing` state. Idempotent, resumable undo | Two-connection unit tests; browser: tab closed mid-import, then Continue × 2 and Continue vs Undo (8/8 stable over 4 repetitions) |
| F10 undo under concurrency | Yes: a parent was tombstoned under a child created during undo | Undo previews carry `changeCounter` (stale previews refused). Every row re-checked at execution. Actual outcome recorded. Same for undoing a restore | Stale preview, child from another connection, edit during undo, double undo-restore from two tabs |
| F11 resource safety | Yes: one 40 MB callback; a data-descriptor bomb passed the ratio check | Central-directory preflight plus 16 KB slices. Declared size must equal the actual size. ZIP64, encryption and unknown methods refused. Supported limits checked before reading and on export | `archive.test.ts` F11 (largest allocation ≤ 16.5 MB, descriptor bomb, under-declared size, unsupported features, header mismatch); export/import/restore limits; browser refusal of 101 MB / 51 MB files with data intact and heap growth < 40 MB |
| F12 incomplete backup | Yes: one missing source chunk aborted the export | Checksum-verified export; omitted items listed; `-INCOMPLETE` file name; explicit acceptance; Replace deletes nothing | Missing chunk, corrupt chunk and photo, incomplete Replace |

**Benchmark finding fixed during this round.** Profile B's first run failed:
- **What happened:** the second restore was refused because the safety-copy estimate was 111.6 MB, over the limit.
- **Cause:** the estimate counted every data file at its *uncompressed* JSON size, which would have rejected the realistic dataset.
- **Fix:** export now refuses early only when stored photos and sources alone exceed the limit (a lower bound). It then checks the **built** archive exactly, with the same central-directory preflight restore uses.
- **Result:** an export the app produces always passes restore's limits. A unit test covers large-but-compressible data, and the rerun passed.

**Supported limits (`domain/backup/limits.ts`):**
- backup ≤ 100 MB (export and restore);
- V1 file ≤ 50 MB;
- program or mapping file ≤ 5 MB;
- the 1 GB format ceiling is a backstop only.

The limits weren't lowered: the largest realistic profile uses 82% of the backup limit.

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

## M3a: server implementation (AUTH-11, PR #8)

**What exists:**
- `supabase/` with the disposable CI configuration and 4 migrations:
  - core schema, triggers, RLS;
  - validation;
  - generated client schemas;
  - protocol-1 RPCs.
- `app/server-tests/`: 53 database tests.
- A new CI job `database` that starts a throwaway Supabase stack (CLI 2.122.1) on the runner, then:
  - resets and replays every migration;
  - checks for schema drift;
  - lints;
  - runs the tests;
  - discards everything.

Details, contracts and measurements: `M3_PROPOSAL.md` §11.

**CI history on PR #8** (every failure was fixed, then rerun):

| Run | Head | Result | Cause and fix |
|---|---|---|---|
| 48375807862 | `7306b03` | DB job failed at start | `pg_catalog.extract(day from …)` isn't valid SQL → `date_part` |
| 48376677724 | `9e5b975` | DB tests failed; V2 job failed | Sign-in returned 422: `[auth.email] enable_signup=false` disables the whole email provider in CLI 2.122.1 → kept true (global sign-ups stay off). The V2 job failure was the intermittent Linux hang in the phone-helper certificate test. |
| 48377376989 | `de8a0a9` | DB: 4 of 6 files passed; V2 job failed | Feed tests timed out: a push locked the device row (`last_seen`), blocking later pushes of that device. The parity file loaded Dexie before fake-indexeddb. The phone helper didn't exit after serving the certificate. |
| 48381616576 | `1c7cf0d` | DB: feed and parity still failing; V2 job passed | Acknowledgements still waited on the device-row lock, so the update was removed from pushes. Parity found that zod counts code points, so the UTF-16 length rule was removed. |
| 48385919587 | `7e61619` | **All three jobs passed** | — |

**Measured (Profile A, synthetic):**
- 43.1 MB for three years of sync data, about 14.4 MB per year, roughly 9 % of the Free plan after three years;
- idempotency records are 14.4 MB of that.

**Lint:** 0 errors. Warnings are implicit text→jsonb casts in `return` statements, plus two IMMUTABLE labels corrected to STABLE after this run.

**Open items for review:**
1. The RPC owner (`postgres`) bypasses RLS on Supabase. The RPCs never rely on RLS and filter by owner explicitly, as A28 requires, and the tests check this.
2. Cross-batch deadlocks are possible in theory. Postgres aborts one call, which the client retries idempotently. Not yet observed in tests.
3. A long-running transaction anywhere in the database delays every device's pull. Measured as a delay, never a loss.
4. Supabase's hosted security advisor wasn't available (there is no hosted project). The local equivalents used are the CLI linter and the privilege tests.
5. The idempotency records' size is the measured cost of keeping them forever (A26). Any pruning needs a separate protocol and approval.

## M3a merge verification (AUTH-13, 2026-12-09)
- **Preflight:**
  - head `0cf7c67` (local = remote = reviewed);
  - CI run 48398360440 passed all three jobs;
  - changes only in `app/`, `docs/`, `supabase/`, `.github/workflows/ci.yml` and `.gitignore`;
  - `index.html` and `tests/` unchanged;
  - privacy and secret scans clean;
  - no hosted project URL or key anywhere.
- **Merged with `--match-head-commit`** → **`42745ec`**, parents `27e13cd` + `0cf7c67`. `git diff 0cf7c67 42745ec` is empty.
- **After the Pages build (success):**
  - the live `index.html` md5 `02a7ba4a…` equals `bca168e`;
  - `/app/dist/` returns 404;
  - `supabase/config.toml` is now publicly served by Pages (no secrets; also public on GitHub).
- **Accepted limitations L-1…L-9:** `DECISIONS.md` AUTH-13.

## M3a follow-up corrections F14a, F13a/F18a, F18b (AUTH-12)

**Reproduction:** run 48396596588 on `32fc99c`. 5/5 reproduction tests failed as expected; the 68 others passed.

**Corrections:** `2597e8e` (details in `M3_PROPOSAL.md` §13). CI run 48397370276 passed all three jobs:
- 76/76 database tests;
- unit 260;
- e2e 60;
- V1 suite passed;
- lint 0/0, no drift.

**Storage:** 44.0 MB for three years; upload 50 s (content hash on write).

## M3a review corrections F13–F18 (AUTH-12)

**Reproduction first:** temporary `server-tests/repro.test.ts`, CI run 48389631216 on `404f70e`. All 6 reproduction tests failed on the uncorrected server:
- **F13:** a protocol-1 replace over schema 2 was applied;
- **F14:** an account was initialized with 1 of 3 records;
- **F15:** a revoked account still read its rows;
- **F16:** an altered `local_revision` was accepted as a replay;
- **F17:** a child arrived before its parent;
- **F18:** a 6.0 MB response.

**Corrections:** commit `7b3357d` (details in `M3_PROPOSAL.md` §12). CI run 48392431766 passed all three jobs on the first try after the corrections:
- **68/68 database tests**, including 15 new in `review.test.ts`;
- unit 260;
- e2e 60 (+17 skipped by design);
- V1 suite passed;
- migrations replay cleanly, no schema drift;
- **lint 0 warnings, 0 errors**.

**Storage (unchanged baseline):** 43.6 MB for three years. Full Profile A download: 22 pages, largest 0.80 MB, 16.0 MB in 12.8 s.

## M2b iPhone acceptance (AUTH-9, 2026-12-09)

**Device:** iPhone 15, iOS 27.2.1, Safari. **Method:** `M2B_PHONE_TEST.md` (Personal Hotspot plus a single-use HTTPS certificate). **App:** built from PR head `4e719d1`; the same bundle hashes as the PR build. **Data:** synthetic fixtures only. Results are **owner-reported**: Claude Code saw the server's request log, not the screen. Timings are rough estimates by the owner.

| # | Test | Result | Observed |
|---|---|---|---|
| 1 | Navigation | Pass | No problems reported |
| 2 | Program import | Pass | Imported (confirmed by test 3) |
| 3 | Persistence | Pass | After a full Safari restart, re-import said "already imported… nothing will change". The storage line wasn't checked. |
| 4 | Migration | Pass | "Imported 594 records" |
| 5 | Duplicates | Pass | "Nothing to import" |
| 6 | Three years | **Pass on the second download** | `3-v1-three-years.json`: preview about 2 s, import about 8 s, 20,710 records, page responsive. `4-v1-three-years-50-photos.json`: the **first download reached the phone incomplete** (41,648,128 of 41,695,863 bytes, SHA-256 `9f228bc3…` vs `df2c2c53…`; checked with a temporary on-device file-check page). The app refused it with "not valid JSON (JSON Parse error: Unterminated string)" and changed nothing. A fresh download imported in 1–2 s (50 new records; the rest correctly recognised as duplicates). |
| 7 | Export | Pass | About 4 MB, saved instantly, no "incomplete" warning |
| 8 | Restore (Merge) | Pass | "Worked" (no counts recorded) |
| 9 | Deleted stay deleted | Pass | Undo: 594 removed, 0 kept. The Merge preview reported 594 deleted, which stay deleted. Re-import preview: "Nothing to import". |
| 10 | Restore into empty storage | Pass | 1–2 s, responsive |
| 11 | Undo restore | Pass | "Worked" |
| 12 | Not a backup | Pass | "Backup not restored, nothing was changed: the file is not a ZIP archive." |
| 13 | Oversized backup | Pass | Expected 100 MB refusal |
| 14 | Oversized V1 | Pass | Expected 50 MB refusal |
| 15 | Still accessible | Pass | Export 7.5 MB; no freeze or reload during tests 12–15 |
| Optional | Two tabs | **Not performed** | |

**Notes**
- The 4 MB backup vs about 10 MB on desktop Profile A is plausible: the desktop profile went through restore → undo → restore, which doubles the change history.
- **Truncated download:** the cut was at exactly 1,271 × 32 KiB. File 4 and file 5 were logged in the same second, so the next download probably started early. The server logged the whole response as sent. Cause (Safari/iOS download handling or the transfer) **not determined**. The procedure now downloads files one at a time and checks their sizes.

**Security and cleanup (verified):**
- only the iPhone connected to the hotspot, and the server log shows **0 refused or foreign clients**;
- the certificate fingerprint matched on the phone;
- the signing key never existed after creation;
- the certificate server delivered once and stopped, and port 8080's rule was removed straight after;
- after the test: the server stopped, no listener on 8080/8443, no "SV phone test" firewall rules;
- the broad Node.js rules are **disabled**, as approved;
- the test folder (app copy, fixtures, certificate, server key, diagnostic page) and the logs were deleted;
- the owner reported removing the test site's data, the downloaded files, the certificate profile and its trust, and restoring Safari's download location (iCloud Drive). The real V1.1 site data was not touched (only the test address was deleted).

**Not verified on the phone:** memory use, offline use, Android.

**Repository checks (AUTH-9 commits `a6d4c11`, `4c7a738`, `2aa0cc0`):**

| Check | Result |
|---|---|
| Unit (local) | 259 passed, 2 opt-in skipped (adds 5 helper safety tests) |
| Lint, types, build, size | Clean; initial JS unchanged; Data chunk 96.1 KB gzip, same file hash as the build tested on the phone |
| `npm audit` | 0 vulnerabilities |
| V1 suite | 38/38; `index.html` and `tests/` unchanged vs `main` |
| Privacy scan | 47 files, 0 matches; no certificates, keys or personal network names committed |
| CI run 48364553393 on `4c7a738` | **Failed:** the V2 job's one-time certificate delivery test hung on Linux. The server exited the instant the response was handed over, and the test client ignored response errors. V1 job passed. |
| CI run 48365184379 on `2aa0cc0` | **Both jobs passed** after the fix (graceful close, `Connection: close`, fail-fast test client). The fix wasn't reproduced on Linux locally; CI is the evidence. |

## M2b test results after AUTH-8 (local, 2026-12-08)

**Environment:** Windows 11 ARM64 laptop (Snapdragon X, 15.6 GB RAM), Microsoft Edge 158.0.4370.61, Node 26.14.0. Synthetic data only. **Not a phone measurement.**

| Check | Result |
|---|---|
| Unit (Vitest) | **254 passed**, 2 opt-in skipped (private program check; phone-fixture generator) |
| Private program v1.2 + aliases (opt-in check, private files read in place, not copied) | **Passed** |
| End-to-end (Edge) | **60 passed**, 0 failed; 17 skipped by design (13 screenshot captures, large benchmark, 3 profile benchmarks). Includes parity (25,200 cases, 0 differences), axe on all pages and the Data screen previews, and the 4 new `m2b-safety` browser tests |
| Reruns / failures during the round | (1) The first full e2e run after the UI changes had 5 failures: 4 `m2b.spec.ts` failures from a renamed file label (fixed by restoring the label) and 1 `data.spec.ts` failure ("preview, confirm, idempotent re-import") that **did not reproduce** on the immediate rerun or the final full run. Recorded as an unexplained single failure. (2) The new two-tab tests first failed on test-side issues (cross-page locator; a refusal message wording not in the pattern), then passed 8/8 over 4 repetitions. (3) Profile B's first run exposed the export-estimate defect described above |
| Lint / typecheck | Clean |
| Size | Initial JS **73.0 KB gzip** (budget 250 KB). The lazy Data chunk is 96.1 KB gzip (it was 65.9 KB at M2a; it grew with the backup schemas and archive reader) |
| `npm audit` | 0 vulnerabilities |
| V1 suite | **38/38**. `index.html` and `tests/` unchanged; the local file matches `bca168e` apart from CRLF checkout line endings |
| Production | Live `index.html` md5 `02a7ba4a…` = `bca168e` |
| Privacy / secrets | Deny-list (32 private terms) and secret-pattern scan of all 45 changed or new files: **0 hits**; no backup, `.env` or private paths |
| CI (PR #6) | Run 47992672077 on `9fdd97f`: V1 job **passed**; V2 job **failed** on one unit test (`legacyImport.test.ts`, "stopping after any chunk and resuming…") at Vitest's 5 s default. Locally it takes about 2.5 s, the same before and after AUTH-8 (measured on both versions), so it's not a regression; CI's runner is slower. Fixed in `b8d21f5` with an explicit 30 s timeout for that one test. Run 47993101993 on `b8d21f5`: **both jobs passed** |

### Backup benchmarks (complete history)

Timings are wall-clock from the UI. The heap is Chromium `performance.memory` sampled every 100–200 ms (approximate). "Longest task" is the longest main-thread block (PerformanceObserver `longtask`), i.e. how long the page was unresponsive at a time. Everything below was **measured** on the environment above, except where a cell says "not measured".

| Run | Date / code | Records | Photos | V1 source | ZIP | V1 validate | V1 import | Export | Restore validate | Restore apply | Total | Peak heap (import / export / restore) | Longest task (import / export / restore) | Integrity | Outcome |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Historical 1: 730 days + 20 × 0.5 MB | 2026-12-07, M2b before AUTH-8 | not measured | 20 | 13.5 MB | 24.7 MB | 2.2 s | 9.2 s | 1.1 s | 2.1 s | 9.4 s | not measured | ~120 MB (single peak across steps) | not measured | restore completed; logical equality not measured | Passed. Still within the new limits (V1 ≤ 50 MB, ZIP ≤ 100 MB) |
| Historical 2: 730 days + 200 × 1.5 MB | 2026-12-07, M2b before AUTH-8 | not measured | 200 | 391 MB | 686 MB | 5.2 s | 13.9 s | 8.5 s | 4.4 s | 15.2 s | not measured | ~2.6 GB (single peak) | not measured | restore completed; logical equality not measured | Passed on desktop after chunked storage (the first attempt failed on Chromium's ~127 MB value limit). **Now refused by design:** V1 > 50 MB and ZIP > 100 MB. Not rerun (review §4); safe refusal is shown by `m2b-safety.spec.ts` with 101 MB and 51 MB files |
| **Profile A** run 1: 3 years, no photos, bookkeeping cycle | 2026-12-08, AUTH-8 (before the export fix) | 21,302 live + 42,604 revisions, 3 ledgers, 1 source | 0 | 0.73 MB | 10.0 MB | 2.3 s | 11.0 s | 3.8 s | 1.4 s | 19.6 s | 104 s | 68 / 234 / 252 MB | 373 / 1,526 / 1,186 ms | logical, counts, photos, source SHA-256: **all equal** | Passed |
| **Profile A** run 2 | 2026-12-08, AUTH-8 final | same | 0 | 0.73 MB | 10.2 MB | 2.3 s | 18.5 s | 3.8 s | 1.4 s | 25.9 s | 133 s | 68 / 233 / 250 MB | 422 / 1,519 / 1,199 ms | **all equal** | Passed |
| **Profile B** run 1: A + 50 photos × 600 KB | 2026-12-08, AUTH-8 (before the export fix) | — | 50 | 41.7 MB | — | — | — | — | — | — | — | — | — | — | **Failed:** second restore refused (safety-copy estimate 111.6 MB); defect fixed |
| **Profile B** run 2 | 2026-12-08, AUTH-8 final | 21,352 live + 42,704 revisions, 3 ledgers, 1 source | 50 | 41.7 MB | **81.9 MB** (82% of the limit) | 2.4 s | 17.7 s | 4.5 s | 1.6 s | 29.2 s | 151 s | 147 / 371 / **549 MB** | 595 / 1,866 / 1,291 ms | **all equal** | Passed |
| **Profile C**: V1 file of the owner's size class | 2026-12-08, AUTH-8 final | 29 live + 58 revisions | 0 | 1.2 KB | 21 KB | 0.1 s | 0.1 s | 0.1 s | 0.2 s | 0.2 s | 3.8 s | 10 / 17 / 18 MB | 0 / 0 / 0 ms | **all equal** | Passed |

Notes:
- **Bookkeeping cycle (A–C):** import in browser profile 1 → export → restore into profile 2 → undo restore → restore again with "bring back deleted records". That gives every record two revisions → export (measured) → validate and restore into profile 3 (measured) → compare live business content, per-table counts, photo SHA-256 and the V1 source SHA-256 between profiles 2 and 3.
- **Profile C assumption:** the owner's real V1 backup is **119 bytes** (only the size was read, never the content). It's essentially empty, so C uses a minimal synthetic V1 file of the same size class (1.2 KB, one day). If the owner's real history is larger, Profile A is the better guide.
- **Profile B is a deliberate worst case.** The 50 photos are counted about twice: as stored photos and base64-encoded inside the preserved V1 source.
- **Variance:** the V1 import took 11.0 s in one run and 18.5 s in the other on the same data. Timings vary by run.
- **Responsiveness:** the page blocks for up to about 1.9 s at a time during export and about 1.3 s during restore (Profile B).
- **D31:** streaming stays conditional technical debt. These results don't justify it for realistic data; phone memory is **[UNVERIFIED]** until the owner runs `M2B_PHONE_TEST.md`.

### Earlier M2b results (before AUTH-8, 2026-12-07)
Unit 207 passed; e2e 56 passed; lint and types clean; V1 38/38.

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
- Docker, WSL and the Supabase CLI are not installed. Re-assessed read-only on 2026-12-09 (`M3_PROPOSAL.md` §2); the proposal avoids installing them.
- **GitHub:** secret scanning and push protection are already **enabled** (free for public repos; verified via the API).

## Owner actions
1. ~~V1.1 phone acceptance~~: done, all 11 tests passed (owner-reported). Keep exporting backups regularly.
2. ~~Move private folders out of the repo~~: **done by the owner** (now `Documents\solo-virtus-private\`). Previously recommended: move `solo-virtus-private\` out of the repo folder, e.g. to `Documents\SOLO-Virtus\`. They are git-ignored, but anything inside the repo folder can still be exposed by a local web server (the V1 test server and `python -m http.server` serve the repo root) or by a future deploy step that copies the folder. `private/` is likewise served by those local servers; keep the Python server on 127.0.0.1.
3. **After the iPhone test:** once your Wi-Fi is back, reconnect the computer to it and turn the iPhone's Personal Hotspot off. The two broad "Node.js JavaScript Runtime" firewall rules stay disabled (AUTH-9). To restore them: `Get-NetFirewallRule -DisplayName "Node.js JavaScript Runtime" | Enable-NetFirewallRule` (administrator).

## M2b merge verification (AUTH-10, 2026-12-09)
- **Preflight:**
  - PR #6 head `3bf1a2b` (local = remote = the reviewed head), mergeable/CLEAN;
  - CI run 48365898187 passed both jobs;
  - changes only in `app/` and `docs/` (47 files); `index.html` and `tests/` identical to `main`;
  - privacy and secret scans: 0 hits; no keys, certificates or backups tracked;
  - no phone-test leftovers (firewall rules, listeners, test folder, processes); the broad Node.js rules stay disabled.
- **Merged with `--match-head-commit`** → **`eb9b233`**, parents `68f2ffb` + `3bf1a2b`. `git diff 3bf1a2b eb9b233` is empty.
- **After the Pages build (success):**
  - the live `index.html` md5 `02a7ba4a…` equals `bca168e`, so V1.1 is unchanged;
  - `/app/` still serves only the unbuilt `app/index.html` (blank page, O-9), and `/app/dist/` returns 404, so no built V1.2 app is deployed.

## M1 merge verification (2026-12-07)
- **PR #3 before merge:** head `57d8e5a` (the reviewed revision), mergeable/CLEAN, both CI jobs passed.
- **Diff check:** no private data, credentials or personalized configuration.
- **Merged with `--match-head-commit`** → `64011cd`, parents `d730877` + `57d8e5a`.
- `git diff 57d8e5a 64011cd` is empty. `index.html` and `tests/` are identical to `bca168e`.
- **After the Pages build of `64011cd`:** the live `index.html` md5 `02a7ba4a…` equals `bca168e`, so V1.1 is unchanged.

## Open issues
- **Phone memory is unverified.** Profile B peaks at about 550 MB of JS heap on desktop. The iPhone handled the 42 MB V1 file and the restores without problems reported, but memory wasn't measured.
- **Unclear message for incomplete files:** a truncated V1 file is reported as "not valid JSON (JSON Parse error: Unterminated string)". The behaviour is correct (refused, nothing changed), but the wording doesn't say the file looks incomplete. Candidate wording fix; not authorized.
- **iPhone download truncation** (test 6, first try): cause not determined; the procedure now checks sizes.
- **Long main-thread blocks** of up to about 1.9 s during export and restore. Acceptable for now; it could move to a worker later (not authorized).
- **Copied import ledgers:** after a restore into another profile, the copied V1-import ledgers show an "Undo…" button that would undo nothing, because the restored rows belong to the restore. This is harmless, but it can confuse; the phone procedure orders its tests around it.
- **One unexplained `data.spec.ts` failure** in one full run; it didn't recur in three later runs (TD-3, monitored).
- **Accepted debt and phone-helper follow-ups:** TD-1…TD-10 and PH-1…PH-4 in `DECISIONS.md` (AUTH-10).

## PR #9 merge and development project setup (AUTH-14, 2026-12-10)
- **PR #9 merged** at reviewed head `b5b8aea` → **`2fde3df`** (parents `42745ec` + `b5b8aea`). `git diff b5b8aea 2fde3df` is empty; docs only (7 files).
  - CI run 48600082619 passed all three jobs.
  - Privacy deny-list: 0 hits. Secret-pattern hits were only prose about the scan.
  - **Merge path:** six API merge attempts (GraphQL and REST, pinned to the head) returned HTTP 500 from GitHub, and nothing changed. The owner then merged with the web button.
- **After the Pages build of `2fde3df`:** the live `index.html` md5 `02a7ba4a…` equals `bca168e`, and `/app/dist/` returns 404. V1.1 is unchanged; V1.2 is not deployed.
- **`solo-virtus-dev` created and configured by the owner**, step by step: us-east-1, probe, 4 migrations, permissions, Data API, auth, 5 accounts, allowlist, advisors, local env file. Record: `M3B_HOSTED_LOG.md`.
- **Owner decisions on the advisor findings:**
  - leaked-password protection is Pro-only: accepted for development;
  - the search-path warnings are fixed by migration `20261210100000_sv_search_path.sql` in M3b.
- **[OPEN] for production (after M3d):** the existing `solo-virtus` project is in us-west-2.

## M3b authorization (AUTH-14, 2026-12-10)
- **Review:** ChatGPT accepted the M3b plan. OB-1…OB-7 were decided, and refinements A35–A39 added to `M3B_PLAN.md` (§1.3, §1.8, §2.6–§2.8, §5).
- **Checks made while documenting:**
  - The four migrations contain no transaction control or transaction-incompatible statements, so each can run in one transaction.
  - Supabase's docs don't state the SQL Editor's transaction behaviour. Hence the probe and the explicit `begin;`/`commit;` wrapper.
  - Checksums of the committed migration files are recorded in §1.3.
  - **A39:** `b_no_delete` blocks cascaded deletes of synced records. The earlier plan's "rows cascade-delete" was wrong for accounts with synced records; corrected.
  - `app/.env.development.local` is git-ignored (`git check-ignore`). The dev server has no CSP today; §2.1 adds a dev-only one.

## Next steps
1. PR #9 preflight (docs only, privacy scan, CI), merge, verify V1.1 unchanged.
2. Guided setup of `solo-virtus-dev`, one step at a time (`M3B_PLAN.md` §1). Record results in `M3B_HOSTED_LOG.md`.
3. Hosted verification: migrations, parity, RLS, allowlist, auth settings, Security Advisor.
4. M3b implementation on a feature branch. PH-1/PH-2 before the iPhone run (P1–P5).
5. Importing the owner's real V1 backup still needs separate explicit authorization (not done).
