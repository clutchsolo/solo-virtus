# Changelog

## Unreleased

### M3c plan merged; M3c-1 synchronization engine (AUTH-17, 2026-12-14)
- **PR #11 merged** as `4bd674c` (tree identical to the reviewed head `1e61039`); V1.1 unchanged.
- **M3c-1 (not merged, awaiting review):** local schema v3 (seven sync stores, additive); immutable envelopes; push and pull; known/base/applied revisions (AUTH-17: pending edits are never rebased onto a newer server revision); dependency-aware deferral; conflict and failure storage with resolution logic; sync context, `syncGen` and lock-path raises; Web Locks; scheduling and backoff. Not wired to the screens; sync disabled for every real profile.
- Backups: the manifest's `schema_version` is 3; the sync stores are excluded.
- Free-tier limits re-verified (fixed 2 GB disk, read-only at 95 %).
- Report: `M3C1_REPORT.md`.

### M3c proposal revised (AUTH-16, 2026-12-14)
- **Owner decisions O-C1…O-C7 approved.**
- **`M3C_PLAN.md` revised with A40–A46:**
  - immutable approved snapshot (exact payload copies, outbox boundary, stale preview re-confirmed);
  - known vs applied server revisions;
  - conflict resolution with expected revisions;
  - take-over review and consent boundaries;
  - transaction and lock boundaries for restore, undo and sync; backup format 2 diagnostics;
  - context checks at every request and commit; the corrected global sign-out limitation and a safe retry;
  - convergence by content and resource measurements.
- **Acceptance:** C1–C52, staged.

### M3b merged; M3c proposal (AUTH-15, 2026-12-13/14)
- **M3b merged:** PR #10 at reviewed head `59a2a7c` → `4078e0c`, with an identical tree. V1.1 is unchanged.
- **iPhone P1–P5:** passed on `40a6ce3`; the physical retest of the corrected build is deferred to M3d.
- **`M3C_PLAN.md` (new):** the synchronization proposal for independent review. It covers:
  - approved initial upload;
  - immutable envelopes; idempotent retries; conflicts;
  - the watermark pull with dependency deferral;
  - tombstones; resumable sync;
  - the sync context and commit guards that carry the F19–F22 invariants into sync;
  - offline behaviour, status, backups, budgets;
  - acceptance C1–C40; owner decisions O-C1…O-C7.

### M3b review corrections F19–F22 (independent review, 2026-12-13)
- **Identity:** every authorization check, device registration, sign-out and password change now uses a client pinned to one exact session, never whatever session is stored when the request is sent.
- **Ordering:** every deliberate operation raises an operation generation shared by all tabs. Unlocking, linking, recording "allowed" and confirming a reset commit only if nothing newer started and the same session is still stored, re-checked in the same registry transaction.
- **Sessions:** a flow removes only its own session; an older sign-out or a failed sign-in no longer removes a newer session.
- **Recovery:** the reset marker records which reset and which session; a new password is set only with that session; interrupted or replaced resets fail closed.
- **Session loss:** a session the sign-in library drops by itself (a refresh rejected for good) locks that account's profiles; `update_required` is explicit and never locks or unlocks.
- **Startup:** a sign-out interrupted by closing the browser is finished.
- **Tests:** 27 concurrency tests (19 reproduced the findings before the fix), a watcher test and a two-tab browser test.
- **Owner tests:** hosted D2, D3, D5 repeated and passed. iPhone P1–P5 passed on `40a6ce3` only; they are deferred to M3d (owner approval) and were not repeated on the corrected build.

### M3b implementation (in progress, branch `feat/v1.2-m3b-auth`, AUTH-14)
- **Hosted development project** set up and verified: migrations 1–6, permissions, configuration, Security Advisor review, and schema parity with CI (`M3B_HOSTED_LOG.md`).
- **Migration 5** pins the search path on the three constant functions.
- **Migration 6** makes `private.is_trimmed` ASCII-only, after a copy-paste altered U+00A0 on the hosted copy (A38 finding).
- **CI guards:** ASCII-only migration code; trim parity with JavaScript; fingerprints ignore CRLF; S1 deletion tests.
- **Authentication:**
  - registry v2;
  - durable local lock (A35), persisted and rechecked authorization (A36), isolated password recovery (A37);
  - explicit typed-name binding with no upload;
  - write guard; cross-tab lock.
- **Screens:** sign-in, password reset, Settings → Account, locked profile.
- **Security policy:** CSP for dev and builds.
- **Phone helper:** PH-1, PH-2, PH-4.
- **Tests:** 298 unit, 73 browser (13 account tests on a mock-configured build).
- **Owner-assisted:** hosted tests D2–D5 and iPhone P1–P5 passed (owner-reported). A failed reset link no longer clears the current session. A hosted finding: GoTrue refuses local-network IP return addresses.

### M3b authorized with refinements A35–A39 (AUTH-14)
- OB-1…OB-7 decided: East US, SQL Editor, the owner's email for recovery tests, supabase-js 2.119.2 after verification, PH-1/PH-2 first, local env file entered by the owner.
- **`M3B_PLAN.md` updated:**
  - durable local lock (A35);
  - persisted and rechecked authorization (A36);
  - isolated password recovery (A37);
  - transactional hosted migrations with probe, checksums, checks, log, schema-fingerprint parity and CLI reconciliation (A38);
  - synthetic account deletion and reset (A39);
  - dev/build CSP;
  - tests B16–B24, S1–S2, D4–D5.
- **Correction:** deleting a user with synced records is refused by the tombstone-only trigger. The reset for that case is recreating the development project.

### M3a merged; M3b plan (AUTH-13)
- **PR #8 merged** at reviewed head `0cf7c67` → `42745ec`. V1.1 is unchanged, and nothing is deployed.
- Accepted limitations L-1…L-9 recorded in DECISIONS.
- **New `docs/M3B_PLAN.md`** (proposed):
  - owner steps for a free `solo-virtus-dev` project (no secrets in chat);
  - authentication with `@supabase/supabase-js` 2.119.2, lazy-loaded;
  - explicit binding with locks that feature flags can't open;
  - interface, M3c handoff, acceptance tests B1–B15/D1–D3/P1–P5, owner decisions OB-1…OB-7.

### V1.2 M3a — follow-up corrections (AUTH-12, PR #8)
- **F14a:** initialization uploads are bound to the current claim (`p_init_id`); records carry a canonical content hash; completion verifies `table/id/content`; lost acknowledgements are answered only for the completing claim.
- **F13a/F18a:** final merged records are size-checked and validated on update and delete.
- **F18b:** pull pages are chosen from stored size metadata before any full record is read.
- 76 database tests.

### V1.2 M3a — review corrections F13–F18 (AUTH-12, PR #8)
- **F13:** record schema versions are a per-protocol client capability; no replace, restore or downgrade of newer records by older clients; update and delete merge, and merged updates are validated; `update_required` keeps the op id free.
- **F14:** initialization claims have an `init_id` and generation; take-over is explicit; stale claims can't upload or complete; completion requires the exact declared snapshot (count + digest) and waits for in-flight uploads.
- **F15:** read policies also require the allowlist (`sv_auth.is_allowed()`); revocation stops direct reads and every RPC.
- **F16:** the envelope fingerprint includes `local_revision` (which must equal `payload.revision`).
- **F17:** within a transaction, live rows come parents-first and tombstones children-first; contract fixtures; M3c client contract documented.
- **F18:** 1.5 MiB record limit, 2 MiB page byte budget, actionable `record_too_large`; large-program and full-download measurements.
- Lint: 0 warnings (explicit casts). 68 database tests.

### V1.2 M3a — database security and sync server (AUTH-11, PR #8, under review)
- **Supabase migrations:**
  - owner-scoped tables with generated key/parent columns;
  - triggers for revision/txid, no hard deletes, immutability, lock-based dependency integrity and audit history;
  - forced RLS with select-only API access;
  - private bookkeeping.
- **Validation:** structure from JSON Schemas generated from the client zod schemas (drift-tested), plus SQL for dates, trimmed names, program rules, canonical JSON, SHA-256 and UUID v5.
- **Protocol-1 RPCs:** device registration, account status, initial-upload coordination, idempotent apply with immutable envelopes, the watermark pull with HMAC-signed tokens, acknowledgement, manifest.
- **CI:** a new `database` job on a disposable Supabase stack runs 53 tests:
  - privileges and isolation (two allowed accounts, one unauthorized account, anonymous);
  - mutation semantics;
  - overlapping-transaction concurrency;
  - watermark convergence;
  - client/server parity;
  - Profile A storage: 43 MB for 3 years.
- **CI hardening (A34):** all actions pinned by SHA; `persist-credentials: false`; `.gitignore` tracks only `supabase/migrations/*.sql` (dumps stay ignored).
- **Phone-test helper:** the one-time certificate server now always exits on its own (it intermittently hung in Linux CI).

### M3 design approved with A25–A34; M3a authorized (AUTH-11)
- `M3_PROPOSAL.md` §10 adds the binding refinements:
  - watermark state feed with server-signed boundaries;
  - indefinite idempotency records;
  - immutable envelopes;
  - two-authorized-account isolation;
  - lock-based dependency integrity;
  - durable pulled conflicts;
  - authentication states;
  - initialization coordination;
  - protocol versioning;
  - fail-closed scans.
- Contradictions in ARCHITECTURE and DATABASE_SCHEMA resolved: no client-clock conflict wins; tombstones and idempotency records kept indefinitely in M3; owner-scoped primary keys; unique keys equal to the client's.
- **`npm run privacy` now also scans tracked files for secret patterns** and fails closed. It runs before commit and push, and in CI.

### M2b merged; M3 planning (AUTH-10)
- **PR #6 merged** at reviewed head `3bf1a2b` → `eb9b233`. V1.1 is unchanged (the live file matches `bca168e`), and no V1.2 build is deployed.
- **Accepted debt TD-1…TD-10** and phone-helper follow-ups PH-1…PH-4 recorded in DECISIONS.
- **New `docs/M3_PROPOSAL.md`** (proposed, not authorized):
  - stages M3a–M3d;
  - read-only environment assessment;
  - free-tier facts re-verified;
  - schema, RLS, RPC, xid8 change-feed and sync design reconciled with M2;
  - test plan and owner decisions O3-1…O3-10.
- `M2B_PHONE_TEST.md`: Safari use recorded; key removal described as ordinary deletion.

### V1.2 M2b — iPhone physical acceptance (AUTH-9, PR #6)
- **iPhone 15 / iOS 27.2.1 Safari: 15 of 15 M2b phone tests passed, owner-reported** (2026-12-09), with synthetic data only. The first download of the 42 MB fixture arrived truncated on the phone and was correctly refused; a fresh download passed.
- **New:** `app/scripts/phone-test.mjs`, an isolated HTTPS test server (one IP, one client, GET only, auto-stop) plus a single-use, IP-limited certificate authority whose signing key is deleted at creation. Safety tests in `src/test/phoneTestHelper.test.ts`.
- **`M2B_PHONE_TEST.md`:** iPhone method via Personal Hotspot, narrow firewall rules, size checks after download, cleanup verification, limitations.
- **Local security:** two broad pre-existing Node.js inbound firewall rules were found and disabled (owner-approved).

### V1.2 M2b — review corrections F7–F12 (AUTH-8, PR #6)
- **F7 deletion semantics:**
  - records deleted here are never revived by a restore unless the owner explicitly opts in (previewed, revisioned);
  - incoming tombstones are kept;
  - immutable versions and history are never removed;
  - nothing is deleted under a live dependent, and no live child goes under a deleted or quarantined parent.
- **F8 full domain validation:** strict per-table schemas; deterministic ids; program schema; references, unique keys, counts; photo, source and bookkeeping integrity. Adversarial tests with recomputed checksums.
- **F9 concurrency:** ledger state is checked and advanced inside each write transaction. Two tabs can't double-apply, and completed or undone imports never restart. Undo is idempotent and resumable.
- **F10 dependency-safe undo:** stale undo previews are refused; every row is re-checked at execution time; actual outcomes are recorded. The same applies to undoing a restore.
- **F11 resource safety:**
  - a ZIP central-directory preflight plus 16 KB-slice decompression;
  - actual sizes must equal the declared ones;
  - ZIP64 and encryption are refused;
  - supported limits are checked before reading: backup ≤ 100 MB (export and restore), V1 file ≤ 50 MB, program or mapping file ≤ 5 MB.
- **F12 incomplete backups:** damaged or unreadable photos and sources are omitted, listed and flagged (`…-INCOMPLETE.zip`). Restoring one needs explicit acceptance, and Replace from it deletes nothing.
- **Photo scope (§2)** confirmed in DECISIONS (AUTH-8); D30 parameters are no longer proposals.
- **New:** realistic-profile benchmark A/B/C (`e2e/profiles.spec.ts`), browser safety tests (`e2e/m2b-safety.spec.ts`), the phone test procedure (`docs/M2B_PHONE_TEST.md`), and the synthetic phone-fixture generator.

### Docs — AUTH-7 scope amendment (photos and backups)
- D29–D32:
  - photos become a secondary, optional feature (basic upload with on-device compression and disclosure, a gallery, preservation, backup);
  - comparison, overlays, cloud photo sync and photo reminders are deferred or removed;
  - streaming backup becomes conditional technical debt, not an M7 requirement;
  - realistic-dataset backup reliability and safe resource limits are required before release;
  - no integrity, privacy, security or migration criterion is weakened.

### V1.2 M2b — V1 migration, backup and restore (branch `feat/v1.2-m2b-migration-backup`, PR pending review)
- **Schema v2:** additive stores for workouts, sets, activities, meals, check-ins, metrics, bodyweights, photos, profile, preferences, and the import/restore bookkeeping. Tested upgrade from M2a.
- **V1 backup import:** no coercion; exact source bytes; resumable; idempotent; conflict quarantine; dependency-aware undo; conservative private aliases.
- **ZIP backups:** fflate 0.8.3; SHA-256 manifest; original photos; "not encrypted" notice. Restore with A20 safety limits, Merge/Replace, safety copy and non-destructive undo.
- **V1 plan() and recovery-v1 parity:** 25,200 cases, 0 differences.
- **Settings → Data screen** completed (lazy-loaded).
- **Tests:** 207 unit, 56 end-to-end, plus an opt-in large-backup benchmark (before AUTH-8; now 254 unit and 60 end-to-end).

### V1 test synchronization fix (AUTH-6)
- `test_restore_normalizes_types_and_skips_invalid_dates`: a null-safe wait predicate (the only authorized change to the V1 suite). Production `index.html` is unchanged.

### V1.2 M2a — review corrections (AUTH-5, PR #5)
- **F1:** real calendar-date validation at every date boundary (`domain/dates.ts`). It also fixed a schema crash on impossible phase end dates.
- **F2:** the profile registry is now IndexedDB `sv2-registry` (atomic across tabs), with strict validation, a one-time legacy copy, and unlisted databases reported. A two-tab browser test had reproduced an orphaned database with the localStorage registry.
- **F3:** deleted programs need explicit restore. Sessions and skill stages are refused for deleted programs.
- **F4:** frozen, registered previews; re-validation, re-hash and id checks on confirm; cross-profile and forged previews refused.
- **F5:** the public repository API is allow-listed; `repo.internal` is lint-restricted to `src/data`; parent checks; profile/database match; single-transaction session planning.
- **F6:** controlled open errors for missing, malformed or unreadable schema metadata, with connections closed.
- **Investigation:** root cause of the V1 CI flake found (test synchronization). A one-line fix is proposed, not applied.
- **Private configuration** v1.2 (T1–T6), generated and validated outside the repo.

### V1.2 M2a — local data layer and program model (branch `feat/v1.2-m2-data-layer`, PR pending review)
- **Dependencies** (exact pins, verified signatures, 0 vulnerabilities): dexie 4.4.7, zod 4.6.7, uuid 14.0.3, and fake-indexeddb 6.2.8 (dev).
- **Local database:**
  - profile registry and `sv2-p-<profileId>` databases (no automatic binding, A15);
  - schema v1 with explicit `update-required`, `blocked` and `versionchange` handling (A23);
  - repository with atomic writes, revision compare-and-set, history, tombstones and an outbox that isn't sent (A24);
  - canonical units and R11 load conventions.
- **Program model:**
  - `solo-virtus-program` v1 zod contract with referential and phase checks;
  - immutable content-hashed versions, stable exercise identities and effective dates (A16);
  - preview → confirm with stale-preview detection (A21);
  - resolver (phases, effort by role, optional work, equipment, substitutions, skill replacement, conditioning, mobility) and frozen snapshots.
- **Settings → Data → Import program**, lazy-loaded (initial JS 73.0 KB gzip).
- **Tests:** 103 unit (including 61 invalid program variants, 9,000 randomized resolver cases and fault injection at every write step) and 5 new end-to-end tests (import flow, stale preview across tabs, V1 storage untouched, keyboard, axe).
- **CI:** privacy gate (no private paths, no fixtures in the build), `npm audit`, registry signatures.

### Docs — AUTH-4: M2 planning finalized, M2a authorized
- Recorded AUTH-4 in `DECISIONS.md`: O-1…O-10 approved with safeguards; amendments **A15–A24**; generic training reconciliation outcomes R1–R13; conservative legacy alias rules.
- `M2_PROPOSAL.md` revised:
  - M2a/M2b split; explicit account binding;
  - immutable content-hashed program versions with stable exercise identities;
  - the database update-required state;
  - quarantine of migration conflicts; exact source bytes; dependency-aware undo;
  - archive safety limits; consistent snapshots; non-destructive restore undo; sync compatibility;
  - fflate deferred to M2b;
  - acceptance criteria M2-01…M2-32 with logical (not physical) equality.
- `ARCHITECTURE.md`, `DATABASE_SCHEMA.md`, `ACCEPTANCE_CRITERIA.md`, `ROADMAP.md`, `HANDOFF.md`, `AGENTS.md` and `CLAUDE.md` updated. Private files now live outside the repository.

### Docs — M2 planning (AUTH-3; implementation not authorized)
- **M1 merged:** PR #3 at reviewed `57d8e5a` → `64011cd`. V1.1 production verified unchanged.
- Added `M2_PROPOSAL.md`, covering:
  - the local data architecture (Dexie, profile-scoped database, stable ids, canonical units, atomic repository writes, revisions and provenance, outbox for M3);
  - the typed private program-file contract and matrix → model mapping;
  - the non-destructive V1 importer with ledger, resume and undo;
  - the ZIP backup format with SHA-256 manifest and transactional restore;
  - the dependency evaluation;
  - 30 measurable acceptance criteria;
  - the M2a/M2b split and decisions O-1…O-10.
- Private training-matrix reconciliation written to the git-ignored `private/` folder. Public docs cite only R1–R13.
- `.gitignore`: the `solo-virtus-private/` folder.

### V1.2 M1 — foundation shell (PR #3, merged `64011cd`)
- New isolated `app/`: Vite + React + strict TypeScript + Tailwind, pinned dependencies and lockfile.
- Approved Roman design tokens and typography, with self-hosted OFL fonts and licence files.
- Shared primitives and the standardized Double Flow icon.
- Navigation: mobile bottom tabs + header "More" menu (Coach, Schedule, Settings), desktop eight-page sidebar at ≥1024 px (D22). Skip link, focus management, reduced motion, safe areas.
- Eight placeholder pages with clearly labelled unavailable states. Local-time greeting with no personal identifiers.
- Strict CSP in the production build; dev/preview servers bound to 127.0.0.1. No deployment.
- Tests: 27 unit tests and 30 end-to-end tests (layout, zoom, keyboard, touch, menu, network, axe). Bundle budget script (initial JS 71.8 KB gzip).
- PR-only GitHub Actions CI covering the V2 checks and the V1 regression suite (D23). No deploy job.
- Decisions D21–D24 (Q1–Q4) recorded. Review screenshots in `docs/screenshots/m1/`.
- **Review correction (REV-M1, D25–D28):**
  - The bottom tabs no longer truncate labels. At large text sizes they wrap onto more rows (the normal-size look is unchanged), and the bar's real height is reserved after the content.
  - The header is sticky only on tall viewports. The More menu fits the screen and scrolls when short.
  - Header and tab heights are used as scroll padding, so focus isn't hidden under them.
  - 14 new end-to-end tests check label visibility directly, plus the header and menu at large text and short heights.
  - axe "incomplete" items are recorded and reviewed manually (`M1_ACCESSIBILITY_REVIEW.md`).
  - The ESLint override is documented as technical debt.
  - V1.1 phone acceptance recorded as owner-reported.
  - Approved artwork kept out of the repo and not integrated.

### Docs — V1.2 Connected Foundation (PR #2, merged `d730877`)

- `MASTER_SPEC.md` is now the approved product contract, verbatim and not edited.
- Added `DECISIONS.md`: register of D1–D20, amendments A1–A14 and open clarifications.
- Added `PAGE_SPECIFICATIONS.md`, `INTEGRATIONS.md` (verification status of external services), `ACCEPTANCE_CRITERIA.md` and `M1_PROPOSAL.md`.
- Rewrote `ARCHITECTURE.md`:
  - lossless commit-ordered sync (`xid8` change feed + watermark), compare-and-set RPC writes, idempotency, full reconciliation;
  - account-specific offline storage and sign-out security;
  - private photo opt-in, ZIP backups;
  - migration namespaces and rollback after cut-over.
- Rewrote `DATABASE_SCHEMA.md`, `DESIGN_SYSTEM.md`, `ROADMAP.md`, `COACHING_ENGINE.md` and `NUTRITION_PROGRAM.md`.
- Updated `TRAINING_PROGRAM.md` (V2 program model; the personalized program stays private), `AGENTS.md`, `CLAUDE.md`, `README.md` and `.gitignore`.
- `V1.2_RECONCILIATION_PLAN.md` kept as a superseded review record, with private details removed.

## V1.1 — stabilization (released 2026-12-07, merge `bca168e`)
- Progress photos moved from localStorage to IndexedDB with automatic, idempotent migration (fixes all saving failing once photos fill the quota).
- Persistent storage-failure banner with export; unreadable saved data is never overwritten (raw download offered).
- Backup restore validates and normalizes all fields, rejects bad files without changes, keeps an undo copy, and merges photos.
- Browsing dates no longer creates empty records; empty records hidden from history.
- Fixed Workout tab crash when a set was logged before an earlier set.
- Training phases configurable in Settings (replaces hard-coded dates); no personal targets or milestone in code.
- Cleared date field falls back to today.
- Browser test suite: 12 baseline + 26 stabilization tests.
- Release preparation: prominent "Setup needed" reminder on Today/Workout when no training phases are set (with an explicit opt-out) and when calorie/protein targets or the bodyweight milestone are missing.
- Photo migration ids are now content-based, so an interrupted or repeated migration never duplicates photos; malformed legacy entries are left in place rather than dropped.
- Undo of a restore is now reversible (Undo ⇄ Redo): the version being replaced is always kept, so changes made after a restore cannot be lost by undoing.
- Independent review fixes (ChatGPT, PR #1):
  - Export waits for photos to finish loading, and asks for confirmation when photo storage can't be read and the backup would be incomplete. Adding, deleting and restoring photos also wait for loading. Opening photo storage times out (8 s) instead of hanging.
  - The setup reminder now warns when the *selected date* is outside every configured phase (opt-out renamed accordingly). Prescription logic unchanged.
  - Restore and undo use a two-step commit: the new undo copy is written as `pending` and promoted only after the replacement records are saved. On failure the pending copy is discarded, and the previous records and undo/redo state are untouched. An interrupted operation is resolved on the next load by comparing a hash of the saved records.

### Docs — project foundation (branch `docs/project-foundation`)
- Added `AGENTS.md` (shared AI rules) and `docs/*` (spec, architecture, design, training, nutrition, coaching, schema, roadmap, changelog, handoff); `CLAUDE.md` defers to `AGENTS.md`; expanded `README.md`.
- Revised roadmap per ChatGPT architecture review: V1.1 stabilization, V1.2 permanent architecture with auth + sync, V1.3 performance, V1.4 nutrition, V2.0 AI.
- Detailed V1.2 plan: IndexedDB schema/migrations, Supabase schema, RLS, private storage, offline outbox, conflict resolution, stable ids, legacy migration, backup compatibility, Pages/PWA, testing, rollback.
- Privacy review: personal profile, targets, bodyweight milestone and phase dates removed from public docs.
- `.gitignore` blocks backups, `.env`, `private/`, tooling folders.

## Pre-history
- `index.html` prototype uploaded (commits `501134a`, `e3dfa81`).
