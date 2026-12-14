# Acceptance Criteria

Requirement IDs come from `MASTER_SPEC.md` §3 and decisions from `DECISIONS.md`. Tests and PRs cite these IDs. **Report test results honestly: never claim a test that wasn't run.**

## 1. Release gate (every release, spec §8)
- [ ] All critical tests pass.
- [ ] No unresolved data-loss or privacy blockers.
- [ ] Owner acceptance; physical-device results reported as owner-confirmed only.
- [ ] Known limitations documented.
- [ ] Backup and rollback tested.
- [ ] **Backup readiness (D31):**
  - safe operational resource limits enforced (archive, entry and decompressed size, entry count, ratio). Supported sizes (AUTH-8, F11): backup ≤ 100 MB for export and restore, V1 file ≤ 50 MB, checked before the file is read. **Done in M2b; verified on desktop Edge only.**
  - archive validation (A20);
  - every failure gives an actionable error message;
  - backup and restore of a **realistic dataset** verified on the owner's phone (owner-confirmed). **iPhone 15 / iOS 27.2.1 Safari, 2026-12-09: 15 of 15 M2b phone tests passed, owner-reported** (three years of synthetic records plus 50 photos; oversized files refused). Android not run. Phone memory not measured.

  Proposed definition of a realistic dataset, *[PROPOSED — confirm]*: three years of daily training, nutrition and recovery records; the owner's actual V1 backup size class; and up to 50 photos at the D30 limits. Larger archives must be refused safely with a clear message, never crash or half-apply.
  - Benchmarked on desktop as **Profiles A, B and C** (`app/e2e/profiles.spec.ts`; results in `HANDOFF.md`).
  - Phone procedure: `M2B_PHONE_TEST.md` (owner-reported results only; iPhone method AUTH-9).
  - Safe refusal of oversized files is tested in `app/e2e/m2b-safety.spec.ts`.
- [ ] Independent review of the actual diff (ChatGPT).
- [ ] Explicit merge/deploy approval.

## 2. Milestone report template (every V1.2 milestone)
Each report covers:
1. Requirement IDs covered.
2. Implemented vs deferred.
3. Files changed.
4. Tests (commands + results).
5. Screenshots (synthetic data).
6. Privacy and secret review of the full diff.
7. Limitations.
8. Migration and rollback considerations.
9. Next actions.

## 3. Requirement → release → acceptance tests

| Req | Release | Acceptance tests |
|---|---|---|
| T1 | V1.2 (M4) | Simulated morning, afternoon and evening states (A11). Active workout overrides the time window. Date change across midnight and timezone. Browsing creates no records. |
| T2 | V1.2 manual; Garmin V1.3 | Check-in shown on first daily open; dismiss and reopen. Missing/stale labels. No fabricated metric. |
| T3 | V1.2 | Module order and visibility persist and sync. A device override doesn't overwrite shared prefs. Rapid one-tap meal = one log. Weekly objectives derive from the program (A12) with no aggregate score. |
| TR1 | V1.2 | Guided ⇄ full switch keeps inputs. "Last time" prefill labelled and distinct from actuals (D4). Prescribed vs performed. Temporary substitution leaves the program version unchanged (A5). Warmups excluded from analytics. Prescription snapshot frozen. Phase-specific prescriptions resolve correctly (D1). Duration shown as an estimate (A13). |
| TR2 | V1.2 | Elapsed time from the clock (fake timers, background and reload simulation). Pause, extend, skip. |
| TR3 | V1.2 basic | History by exercise id. No invented PR. |
| Activities | V1.2 | Run, sport and mobility fields (D19). Garmin duplicate reconciliation in V1.3. |
| F1 | V1.2 | Undo. Nutrient snapshot (template edits leave past logs unchanged). Unknown ≠ 0. Legacy estimates labelled (D9). Offline logging. |
| F2–F4 | V1.4 | Scaling and unit conversion. Grocery subtraction never negative. Source and licence recorded. Baseline change needs approval. |
| R1 | V1.2 manual | Provenance and manual-override record. Stale data can't trigger a load increase. |
| R2 | V1.2 | recovery-v1 parity with V1.1 on a full fixture grid. Fired rules listed. Pain/illness gate overrides everything. Missing data labelled "No recovery data — standard prescription.", never favorable, no recovery-driven increase, manual check-in offered (D3, D21). recovery-v2 disabled. |
| R3 | V1.2 basic | Mobility completion persists and syncs. |
| R4, P2 | V1.3 | Sample counts. Gaps omitted. No causal wording. PRs recompute after edit or delete. |
| P1 | V1.2 basic | Rolling average excludes gaps. "Insufficient data" shown instead of a trend claim. **Photos (D29, D30):** optional upload with on-device compression, size limit and disclosure; chronological gallery; legacy originals preserved byte-exactly; local-only, **never uploaded** (cloud photo sync deferred; A7 applies if it is ever introduced); no photo reminders. Comparison and overlay controls deferred. |
| C1/C2 | V1.2 basic | Every decision has a rule version and evidence. A program edit creates a new version. Completed workouts are never rewritten. Reversal by a new version. |
| C3 | V1.2 (M6) | Schema-reviewed proposals (D10). Malformed, duplicate, stale, unknown-reference and wrong-unit proposals rejected. Exact diff. Approve, reject, defer. Transactional apply. Audit. No executable content rendered. App enforces minor/major (A2). |
| S1–S3 | V1.2 basic | Recurrence across DST. Monday week start (D16). Inclusive phase boundaries and gap warning. Completed sessions immutable. ICS valid, stable UID, no private details by default. |
| SE1–SE3 | V1.2 | Unit round-trip (entry value preserved). Settings sync with device overrides. Sign-out isolation (A4). ZIP export complete or explicitly incomplete (D14). Restore dry-run, transactional apply and undo kept on failure. Onboarding skip. |

## 4. Cross-cutting tests (V1.2)

**Local data layer (M2a; full list: `M2_PROPOSAL.md` §6, M2-01…M2-09, M2-25…M2-32):**
- Fault injection at each logical step leaves a logical dump identical to before.
- Cross-connection compare-and-set conflict.
- Profile isolation and no automatic binding (A15).
- Immutable, content-hashed program versions; idempotent re-import; renames preserve history (A16).
- Stale-preview rejection (A21).
- `update-required`, `blocked` and `versionchange` states (A23).
- Tombstones without resurrection (A24).
- AUTH-5 corrections (M2-33…M2-38):
  - real calendar dates;
  - cross-tab-atomic profile registry;
  - deleted programs need explicit restore;
  - preview integrity;
  - repository invariants;
  - controlled open errors.
- Unilateral targets and load conventions.

Equality is **logical** (records and blobs), never physical IndexedDB bytes.

**Data and migration (A6), M2b:** implemented in the M2b PR; results are listed in HANDOFF.
- Repeated import yields identical results.
- Conflicting legacy records are quarantined: inactive, never double-counted, no unique-key violation (A17).
- Original source bytes are preserved exactly (SHA-256 re-check, A18).
- Undo import keeps later-edited and referenced rows, leaves no orphans, and is resumable (A19).
- Malicious archive suite (A20): limits, traversal, duplicates, ratio, media type, manifest.
- Consistent export under concurrent writes; stale preview invalidated (A21).
- Undo restore preserves later records and has a redo point (A22).
- Invalid legacy records are rejected with reasons.
- Interrupted migration resumes.
- Quota errors.
- Duplicate photos de-duplicated by checksum.
- V1.0 and V1.1 JSON backups.
- ZIP restore, undo and interruption.
- **Rollback rehearsal after new V2 records exist** ("Export for V1" → V1 restore), M7.
- V1 storage logically identical (all keys and values) before and after every V2 operation.

**Sync (A3), M3:**
- Concurrent out-of-order commits never skipped by the change feed (two DB sessions, delayed commit).
- Duplicate `op_id` is a no-op.
- Out-of-order responses.
- Interrupted push and pull resume.
- Pagination stable under concurrent writes.
- Edit vs delete both ways.
- Tombstone propagation.
- Long-offline device past `purge_horizon` → full reconciliation without loss.
- Cursor loss → reconciliation.

**Security (A8), M3:**
- Two synthetic accounts plus anonymous access.
- Cross-owner select, insert, update and delete denied on every table.
- Direct table writes denied.
- Each RPC rejects foreign ownership and stale revisions.
- Storage read, write and delete on another prefix denied.
- Signed URLs expire.
- No service-role key in the bundle (build-artifact scan).

**Offline security (A4), M3/M7:**
- After sign-out the app can't open cached data without signing in.
- Erase is refused with unsynced data or local-only photos.
- Cache Storage contains no Supabase or signed URLs.

**Accessibility (spec §8), every UI milestone:**
- Keyboard navigation and visible focus.
- Screen-reader labels.
- WCAG AA contrast (automated token check).
- Reduced motion.
- Touch targets ≥ 44 px.
- Axe scan with no serious or critical violations.

**Layout:** 320, 390, 768, 1024 and 1440 px; no horizontal scroll; safe areas.

**Performance:** initial compressed JS ≤ 250 KB where feasible (measured in CI). No blocking large images. Immediate local feedback on logging.

**Browsers:**
- Desktop Edge (automated); Chrome where available.
- **The owner's phone (Safari/Chrome as applicable)** for installed PWA, offline, background timer and storage persistence: **manual, owner-confirmed**.

**V1 guard:** the Python suite (`tests/`) passes until V1 is retired. `index.html` is unchanged by V2 milestones.

## 5. V1.1 (released 2026-12-07)
- 38/38 tests passed at `9d0fd68`, re-run during preflight.
- 11,616-case plan equivalence with V1.0: 0 differences.
- Prescriptions and meals byte-identical to V1.0.
- Physical-phone acceptance: **all 11 tests passed, owner-reported** (D27, 2026-12-07). Not independently verified by Claude Code.

## 6. M1 (PR #3)
- Unit, end-to-end, accessibility and V1 regression results: `HANDOFF.md`.
- Manual review of the axe "incomplete" items, and accessibility limitations: `M1_ACCESSIBILITY_REVIEW.md`.
- No WCAG compliance claim is made from automated scans.

## M3a — database security and sync server (AUTH-11)

All run in a disposable Supabase stack inside GitHub Actions, with synthetic data only. **Status:** implemented in PR #8 with review corrections F13–F18, and follow-ups F14a, F13a/F18a, F18b, passing in CI (76 database tests; results in `M3_PROPOSAL.md` §11–§13 and HANDOFF). The boxes stay unticked until independent review and owner acceptance.

- [ ] Fresh migration succeeds; reset/replay succeeds; no schema drift; generated validation schemas match the client's zod schemas.
- [ ] Privileges and RLS:
  - RLS enabled and forced on every exposed table;
  - no direct writes for `anon` or `authenticated`;
  - `private` schema unreachable;
  - every RPC's execute grant is checked.
- [ ] Accounts: two authorized synthetic accounts, one authenticated but unauthorized account, and anonymous access, covering:
  - reads, writes and every RPC;
  - forged owner ids and cross-account references;
  - feed and manifest contents;
  - devices.
- [ ] Client/server validation parity on valid and adversarial fixtures, including program content, canonical JSON, hashes and UUID v5.
- [ ] Concurrent transactions (separate connections):
  - watermark and pagination convergence;
  - idempotency and replay;
  - dependency integrity;
  - stale-revision conflicts.
- [ ] Tombstones and explicit undelete; immutable program versions, prescription snapshots and append-only logs; audit history for completed training records.
- [ ] Unsupported protocol and schema versions refused before any mutation.
- [ ] Measured database size for Profile A with repeated edits, tombstones and bookkeeping.
- [ ] Security advisor or equivalent lint results reported.
- [ ] M1/M2 regression tests, the V1 suite, privacy and secret scans, dependency audit, CI, and the production V1.1 check.
- [ ] Review corrections (AUTH-12):
  - **F13** forward-compatibility tests with a synthetic schema 2;
  - **F14** claim, take-over, stale-claim and completion tests, including completion waiting for an in-flight upload;
  - **F15** revocation tests (direct reads and every RPC);
  - **F16** fingerprint and replay-contract tests;
  - **F17** dependency-order and pull-contract fixtures;
  - **F18** byte-budget pagination, oversized-record refusal, and large-program and Profile A download measurements.

  M3c client acceptance requirements are in `M3_PROPOSAL.md` §12.2.
- [ ] Follow-up corrections (AUTH-12): claim-bound uploads and content-verified completion (F14a); final merged-record validation and size check (F13a/F18a); metadata-first pull pages (F18b). Permanent tests: `server-tests/followup.test.ts`.

## M3b — authentication, authorization and account binding (AUTH-14)

**Merged `4078e0c` (AUTH-15).** Planned in `M3B_PLAN.md` §5. Synthetic accounts only; no upload. **Status:** implemented on `feat/v1.2-m3b-auth` (PR #10); every item below passed on `40a6ce3`, 2026-12-11. The independent review (2026-12-13) found F19–F22; they are corrected and the hosted and phone items are being repeated. **Not merged.** iPhone P1–P5 are deferred to M3d.

- [x] Automated B1–B24, including:
  - durable local lock: offline and failed SDK sign-out, stale session restoration, tabs, subsequent sign-in (A35);
  - authorization persistence and recheck classification (A36);
  - recovery isolation and failure links, URL cleaning, no secrets logged (A37).
- [x] Database S1 (A39: user deletion with cascades and tombstone protection) and S2 (A38: schema fingerprint).
- [x] Development project D1–D5:
  - transaction probe, ordered migrations, checksums and parity (A38);
  - Security Advisor findings reviewed individually;
  - revocation;
  - synthetic account deletion (A39);
  - hosted recovery cases.
- [x] iPhone Safari P1–P5, after PH-1/PH-2 (owner-reported), **on `40a6ce3`**.
- [x] CSP (build strict; dev only what Vite needs), no privileged credentials in `dist/`, regression, privacy and secret scans, dependency audit (0 vulnerabilities), CI, production V1.1 check (live `index.html` identical to `bca168e`).
- [x] F19–F22 (independent review): deterministic concurrency tests for identity, ordering, recovery isolation and session loss (`concurrency.test.ts`, 27), the session-loss watcher, and a two-tab browser test.
- [x] Repeated after F19–F22: hosted D2, D3, D5 (passed 2026-12-13, owner-reported).
- [ ] Repeated after F19–F22: iPhone P1–P5. **Deferred to M3d** (owner approval 2026-12-13, subject to independent review). Not repeated in M3b; the corrected build has not passed physical iPhone acceptance.

## M3c — synchronization engine (AUTH-15/AUTH-16/AUTH-17)

Planned in `M3C_PLAN.md` §15 (full list C1–C52, each with its stage). **Status:** plan approved (AUTH-17). **M3c-1 implemented on `feat/v1.2-m3c-sync`, awaiting independent review** (per-criterion results: `M3C1_REPORT.md` §2). M3c-2 and M3c-3 not authorized. Synthetic accounts and data only. Nothing is ticked before the stage that implements it.

- [ ] **M3c-1 (core engine):** C1–C9, C12–C18, C20, C21, C21b, C22–C24, C26, C29, C41–C44, plus AUTH-17 §3 (no rebase onto a newer revision). _Implemented and tested; ticked only after review approval. C14 and C17 are passed for their stage-1 parts only._
  - convergence by content, not counts (A46);
  - known vs applied revisions (A41);
  - conflict safety (A42);
  - authentication at every request and commit boundary (A45).
- [ ] **M3c-2 (initialization and reconciliation):** C10, C11, C25, C27, C28, C45–C47, C49, C50, plus the stage-2 parts of C14 and C17:
  - immutable approved snapshot (A40);
  - take-over and consent boundaries (A43);
  - restore/undo during sync (A44);
  - resource measurements (A46).
- [ ] **M3c-3 (interface and hosted):** C19, C30–C34, C48, C51; hosted C35–C40, C52:
  - global sign-out retry and "Upload now, then sign out" (A45);
  - backup format 2 diagnostics (A44, O-C7).
- [x] Free-tier limits re-verified against official Supabase pages before M3c-1 starts (A46): 2026-12-14, `M3C_PLAN.md` §14.
- [ ] Regression at every stage: all M1–M3b tests, the V1 suite, bundle budget, privacy and secret scans, dependency audit, CI, production V1.1 check.
- Not in M3c: iPhone P1–P5 and cross-device physical acceptance (M3d); the phone recovery-redirect issue is resolved before production.
