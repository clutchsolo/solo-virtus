# Decision Register

Traceable record of approved decisions and amendments to the product contract.

- **`MASTER_SPEC.md` (v1.0, 2026-12-07) is the original product contract and is not edited.** Where a decision below refines or overrides it, the decision wins and cites the spec section.
- Each entry gives: ID · decision · affected docs. Status is **Approved** unless marked otherwise.
- Private values (dates, targets, personalized prescriptions, meal plans) are never recorded here. Entries say "private owner configuration" instead.
- New decisions get the next free ID. Superseded entries are kept and marked **Superseded by …**.

Source: **AUTH-1** = "Final Reconciliation Approval and Development Authorization" (owner + ChatGPT, 2026-12-07). It approved D1–D20 from the reconciliation plan and the amendments A1–A14.

## Decisions D1–D20 (AUTH-1 §3)

| ID | Decision | Affects |
|---|---|---|
| D1 | V1.1 stays unchanged for the progressive phase; the owner performs the prescribed accessory set counts by hand. **V1.2 must support individual phase-specific exercise prescriptions.** | TRAINING_PROGRAM, DATABASE_SCHEMA |
| D2 | Mobile: five primary tabs (Today, Train, Fuel, Recover, Progress). **Coach, Schedule and Settings sit in the mobile header menu** and must be easy to find. Desktop: eight-page sidebar. | DESIGN_SYSTEM, PAGE_SPECIFICATIONS |
| D3 | Keep the **recovery-v1** rules at first, as a versioned, explainable domain module. recovery-v2 stays disabled until validated and approved (V1.3). Correlated wearable measurements aren't independent evidence without justification. Pain/illness gates take precedence. **Missing or stale data is never treated as favorable recovery.** | COACHING_ENGINE |
| D4 | V1.2 prefills the last performed load, labelled **"Last time"**. It is never presented as a progression recommendation. Double progression arrives in V1.3. | PAGE_SPECIFICATIONS, COACHING_ENGINE |
| D5 | **Email + password** authentication with a persistent private owner login. Session handling, account recovery and installed-PWA behavior must be verified before production. | ARCHITECTURE |
| D6 | The optional extra app lock is deferred until after V1.2. A PIN, account-specific database or UI lock is never described as encryption. | ARCHITECTURE |
| D7 | The personalized owner program is **imported privately** and never embedded in public source. The existing public V1 baseline program docs may remain. Development and tests use synthetic fixtures. | TRAINING_PROGRAM, AGENTS |
| D8 | The owner's personalized training prescriptions are **adopted for V1.2** and held in private owner configuration. V1.1 behavior is preserved until the new program model is implemented and tested. | TRAINING_PROGRAM |
| D9 | Meal templates become editable private user data. Prototype calorie/protein totals aren't authoritative: meals are recalculated from ingredient quantities, preparation state, labels or verified food data. V1 meal logs are kept as **legacy estimates**. Unknown nutrients stay unknown, not zero. | NUTRITION_PROGRAM |
| D10 | Versioned, structured JSON coaching proposals (requirements in A2). **ChatGPT must review the final schema before M6.** | COACHING_ENGINE |
| D11 | Food data candidates: USDA FoodData Central for search and Open Food Facts for barcodes. Manual entry is the permanent fallback. Terms, attribution, licensing, limits and cost must be verified before integration (V1.4). | INTEGRATIONS |
| D12 | Prefer local Supabase with Docker if this Windows environment supports it. Assess first, and **never install Docker automatically**. Fallback: a separate free development cloud project with synthetic data only. | INTEGRATIONS, HANDOFF |
| D13 | Configure the **existing** owner Supabase project (`solo-virtus`) only after the M3 security and sync acceptance tests pass **and** the owner approves. No duplicate production project. Re-verify free-tier limits first. | ROADMAP, ARCHITECTURE |
| D14 | Portable **ZIP backups** with a versioned manifest, structured data files, photo files and SHA-256 checksums. Legacy V1 JSON imports remain supported. Checksums detect corruption; they are not encryption. | ARCHITECTURE, DATABASE_SCHEMA |
| D15 | Eight editable **exercise roles**: Primary, Secondary, Accessory, Power, Skill, Core, Carry, Mobility. Roles describe purpose. **Individual prescriptions** set sets, reps, intensity, rest and phase adjustments; role-based set caps alone aren't relied on. | TRAINING_PROGRAM, DATABASE_SCHEMA |
| D16 | Calendar week runs **Monday–Sunday**. | PAGE_SPECIFICATIONS |
| D17 | Approved in principle: an isolated V2 app, GitHub Actions deployment and a preview path. **Final deployment architecture is approved at M7.** V1.1 stays in production until V2 migration, parity, security and owner acceptance are complete. | ARCHITECTURE, ROADMAP |
| D18 | Verify the official Garmin Personal API capabilities early; implementation is in V1.3. The owner sees a Personal API Key option in their Garmin account, but that doesn't establish endpoints, metrics, limits or cost. **No credentials until a secure server-side integration exists and the owner approves.** Manual entry is the permanent fallback. | INTEGRATIONS |
| D19 | **Unified activity model**: running, sports and mobility live in the training and schedule experience. Running analytics appear in Progress → Endurance. | PAGE_SPECIFICATIONS, DATABASE_SCHEMA |
| D20 | The personalized Today mockup stays private and is never committed. Public design references must remove personal identifiers and use synthetic data. Production artwork needs verified usage rights. | DESIGN_SYSTEM |

## Amendments A1–A14 (AUTH-1 §2, §5–§9)

| ID | Amendment | Spec § refined | Affects |
|---|---|---|---|
| A1 | **V1.1 released** 2026-12-07. PR #1 was merged as `bca168e` after preflight: 38/38 tests, the 11,616-case equivalence check, and a privacy review. | §7 | ROADMAP, CHANGELOG |
| A2 | **Coaching import envelope** fields: schema version, proposal id, source, created timestamp, effective date, summary, base program/entity version, supported operation type, stable target ids, expected previous values, proposed values, units, reasoning, optional evidence refs.<br>Required behavior: strict validation; reject unsupported operations, invalid values and unknown refs; never apply the same proposal twice; detect stale versions and conflicts; show an exact preview; approve, reject or defer; apply in one transaction; preserve completed history; keep an audit trail; reverse through new versions.<br>Data only: no executable content, and a proposal can't override app permission rules. **The app** classifies minor vs major. Major program, frequency, nutrition-target and goal changes need owner approval. | §3 C3, §4 | COACHING_ENGINE |
| A3 | **Lossless synchronization.** A timestamp-overlap pull isn't sufficient; use a demonstrably lossless, commit-ordered change feed. Keep atomic compare-and-set writes, server revision checks and idempotency keys. Never silently discard conflicting data.<br>The design must document: concurrency, offline edits, duplicates, out-of-order responses, interruption, pagination, edit-vs-delete, tombstones, long-offline devices, cursor recovery and full reconciliation. | §5 Sync | ARCHITECTURE §5 |
| A4 | **Offline security.** Local storage is account-specific. Ordinary offline access is distinct from access after a deliberate sign-out: after sign-out the app can't reopen cached records without authenticating. Unsynced records and local-only photos are never silently deleted. The app states that browser storage isn't encrypted by the app. Service-worker caches never keep private authenticated responses or signed photo URLs. | §3 SE2, §5 | ARCHITECTURE §6 |
| A5 | **Program versioning.** Roles are separate from prescriptions, and prescriptions can be phase-specific. Historical prescription snapshots are immutable. Temporary substitutions never alter future programs; permanent edits create new versions. Completed records stay intact unless the owner explicitly edits them. | §3 TR1, C2, §5 | TRAINING_PROGRAM, DATABASE_SCHEMA |
| A6 | **Migration and rollback.** V1 and V2 use separate storage namespaces, and V2 never modifies V1 storage destructively.<br>Required tests: repeated imports, conflicts, invalid records, interruption, quota errors, duplicate photos, legacy backups, restore/undo, and rollback after new V2 records exist.<br>Rollback must explain how records created after cut-over are kept and recovered. Rolling back the app does **not** transfer V2 records into V1. | §5 Legacy | ARCHITECTURE §10, ACCEPTANCE_CRITERIA |
| A7 | **Private photos.** Sync is **off by default**, and photos upload only with explicit permission. EXIF and location data are stripped first. Storage is private, with owner-only policies and short-lived access. Local-only photos are never uploaded by accident, and backup and sync status show which photos are synced and which are local-only. | §3 P1, SE2 | ARCHITECTURE §7 |
| A8 | **Production security.** RLS on all applicable tables, plus private storage policies.<br>Tests use at least two synthetic accounts and cover unauthorized reads, writes, deletes and photo access.<br>RPC permissions are reviewed so no client-callable operation bypasses ownership or revision checks.<br>Service-role keys and Garmin credentials never appear in client code, GitHub, logs or build artifacts. | §5 | ARCHITECTURE, DATABASE_SCHEMA |
| A9 | **Visual identity confirmed:**<br>• the spec tokens;<br>• Cinzel, Cormorant Garamond and Inter (licences verified, self-hosted);<br>• the Double Flow icon;<br>• artwork direction (Today Colosseum, Progress laurel, Coach Marcus Aurelius, Welcome Pantheon), with no large banners.<br>Final artwork is supplied or approved separately. | §2 | DESIGN_SYSTEM |
| A10 | **Owner preferences:**<br>• the starting hydration target is a private, adjustable recommendation, not a rigid requirement;<br>• Monday week start;<br>• adjustable artwork, density and motion;<br>• shared dashboard prefs with device overrides;<br>• imperial units by default, configurable per metric;<br>• a private owner account;<br>• photo sync separate from data sync;<br>• cloud sync plus manual complete backups and periodic reminders;<br>• standard settings with expandable advanced sections;<br>• brief release notes;<br>• a skippable one-time onboarding;<br>• calendar export only;<br>• no supplement tracking;<br>• free-first. | §3, §2 | PAGE_SPECIFICATIONS, NUTRITION_PROGRAM |
| A11 | **Today time windows** (provisional): morning before 12:00, afternoon 12:00–17:00, evening after 17:00, in local time and configurable if needed. An active workout or urgent next action takes priority. | §3 T1 | PAGE_SPECIFICATIONS |
| A12 | **Weekly objectives** (provisional) come from the approved program and current goals, e.g. scheduled strength sessions, aerobic sessions, mobility completion, consistent nutrition. No arbitrary overall performance score. | §3 T3 | PAGE_SPECIFICATIONS |
| A13 | **Workout duration estimate** (provisional) = warm-up + Σ(working sets × expected set time) + prescribed rests + transitions. It is labelled an estimate and rounded, to avoid false precision. | §3 TR1 | TRAINING_PROGRAM |
| A14 | **Not yet approved; review before the milestone that needs them:** minor-adjustment numeric bounds; equivalent-substitution mappings; muscle-up criteria; PR eligibility and calculation; explosiveness and mobility assessment protocols; recovery-v2 fixtures; the final coaching proposal schema; the private exercise-role mapping and phase-prescription matrix (before M2). None of these may be invented as owner prescriptions. | §4 | COACHING_ENGINE, ROADMAP |

## Decisions D21–D24 (AUTH-2, resolving Q1–Q4)

Source: **AUTH-2** = "PR #2 Review and M1 Implementation" (owner + ChatGPT, 2026-12-07). It approved the docs merge (PR #2, merge `d730877`) and authorized M1 only. The revised synchronization design (`ARCHITECTURE.md` §5) is **provisionally approved**, subject to the M3 tests for concurrency, snapshot boundaries, pagination and cursor recovery.

| ID | Decision | Affects |
|---|---|---|
| D21 (Q1) | When recovery data is unavailable, show **"No recovery data — standard prescription."** Never imply optimal recovery or favorable readiness. The planned workout is allowed, with **no recovery-driven increases**, and a manual check-in is offered. | COACHING_ENGINE, PAGE_SPECIFICATIONS (M5) |
| D22 (Q2) | Breakpoint **1024 CSS px**. Below it: mobile bottom navigation + header menu. At 1024 and above: desktop sidebar. Tested just above and below the breakpoint, and in landscape. | DESIGN_SYSTEM, M1 |
| D23 (Q3) | **PR-only GitHub Actions CI**: lint, typecheck, unit tests, build, bundle size, accessibility, end-to-end, and the V1 regression suite. **No V1.2 deployment.** Runs on GitHub-hosted runners with their own browser and Python (no reliance on the owner's PC). | `.github/workflows/ci.yml` |
| D24 (Q4) | Secret scanning and push protection, only if available at no cost. **Verified 2026-12-07:** both are already enabled on this public repository (free for public repos). No paid GitHub features. | AGENTS |

## Review findings (REV-M1, independent ChatGPT review of PR #3, 2026-12-07)

M1 received **conditional approval**, pending the accessibility correction below and final acceptance review. PR #3 stays unmerged until further authorization.

| ID | Decision | Affects |
|---|---|---|
| D25 | **Navigation at large text sizes:** bottom-tab labels stay readable (no truncation, no reduced font size), all five destinations stay visible, targets stay at least 44×44, content is never hidden under the tabs, and narrow and landscape layouts stay usable. This uses an adaptive layout (tabs wrap onto more rows); the normal-size look is unchanged. The header and More menu must not clip at large text or short heights. Regression tests verify label visibility directly. Every axe "incomplete" item gets a documented manual outcome, and WCAG compliance is never claimed from automated scans alone. | M1, DESIGN_SYSTEM, `M1_ACCESSIBILITY_REVIEW.md` |
| D26 | **ESLint override accepted as technical debt (provisional):**<br>• `eslint-plugin-jsx-a11y` 6.10.2 declares peer `eslint` ^3–^9; the project runs ESLint 10.15.0 through the npm `overrides` entry in `app/package.json`.<br>• Remove the override when jsx-a11y publishes a release that declares ESLint 10 support, or if the plugin breaks on ESLint 10.<br>• No unnecessary dependency overhaul. | `app/package.json`, HANDOFF |
| D27 | **V1.1 physical-device acceptance:** the owner reports that all **11** V1.1 phone acceptance tests passed. This is recorded as **owner-reported** (not independently verified). | ACCEPTANCE_CRITERIA, ROADMAP |
| D28 | **Production artwork:** all four artwork concepts are approved and packaged separately, held locally outside version control (`solo-virtus-artwork/`, git-ignored). They are **not integrated in M1**; integration needs its own authorization and records each asset's provenance and usage rights (D20, A9). | DESIGN_SYSTEM |

## AUTH-3: M1 final approval and M2 planning (owner + ChatGPT, 2026-12-07)

- **M1 approved and merged** at reviewed revision `57d8e5a` (merge `64011cd`), after preflight checks. No V1.2 deployment.
- The **private training matrix** (A14) has been owner-approved. The owner's approvals:
  - individual reduced-phase prescriptions;
  - full-program compounds generally at 2 RIR, and accessories at 1–2 RIR;
  - power exercises governed by movement quality;
  - optional home dumbbell additions, based on recovery and time;
  - integrated muscle-up skill development;
  - five editable mobility routines;
  - flexible hybrid endurance conditioning.
- The matrix stays private. Its JSON is a structured reference, not a production schema. Discrepancies are reported, never silently changed: R1–R13 in the private reconciliation and `M2_PROPOSAL.md` §2.5.
- **M2 planning is authorized. M2 implementation is not.** Proposal decisions O-1…O-10 are pending.

## AUTH-4: M2 reconciliation and M2a authorization (owner + ChatGPT, 2026-12-07)

**What AUTH-4 approves:**
- PR #4 planning (revised);
- O-1…O-10;
- R1–R13;
- conservative legacy exercise mappings;
- amendments A15–A24;
- **implementation of M2a only**.

**Still not authorized:** M2b, deployment, Supabase, Garmin and later milestones. Full text of the decisions: `M2_PROPOSAL.md` §1–§7.

**Decisions O-1…O-10** (with safeguards):

| ID | Decision |
|---|---|
| O-1 | Profile registry and `sv2-p-<profileId>` databases; binding only per A15 |
| O-2 | Minimal Data screen. M2a has the program-import interface only. |
| O-3 | dexie 4.4.7, zod 4.6.7, uuid 14.0.3, fake-indexeddb 6.2.8 (dev) approved in principle; verify before installing. fflate 0.8.3 deferred to M2b. No Dexie Cloud. |
| O-4 | Restore: Merge by default; Replace with typed confirmation (A17, A19–A24) |
| O-5 | Original legacy photo bytes kept locally; sync off by default; EXIF/location stripped on upload copies only |
| O-6 | Only V1 Sports/Walk 0 miles → unknown distance, with source value and provenance kept |
| O-7 | `solo-virtus-program` v1; the owner's file is generated privately; public fixtures synthetic |
| O-8 | Training reconciliation R1–R13 (below) |
| O-9 | Current GitHub Pages behavior temporarily accepted; no serving changes before M7; the unbuilt `app/` path isn't a supported app |
| O-10 | Two independently reviewed PRs, M2a then M2b |

**Amendments A15–A24:**

| ID | Amendment | Where |
|---|---|---|
| A15 | **Explicit account binding:** a local profile is never bound automatically. Binding and upload need explicit owner confirmation (M3). Cross-account binding, access and upload are prevented. Profile isolation is not encryption. | ARCHITECTURE §6 |
| A16 | **Immutable program versions:** stable exercise identities are separate from version content. Changed content creates a new version; identical content is idempotent. Canonical content hash, effective dates. Renames don't alter history or snapshots. | DATABASE_SCHEMA §3, M2_PROPOSAL §1.5 |
| A17 | **Migration conflict integrity:** conflicting incoming records are quarantined (inactive, never double-counted, no unique-key violations), with both versions and their provenance kept. Conflict identity is deterministic. | ARCHITECTURE §10, DATABASE_SCHEMA §7 |
| A18 | **Exact source preservation:** the original legacy bytes are stored. Any reconstruction must reproduce the original SHA-256, and preservation is never claimed without verification. | ARCHITECTURE §10 |
| A19 | **Safe import undo:** accounts for later edits, references and dependents. No orphans. Retained rows are explained. Outbox-aware, resumable, idempotent. | ARCHITECTURE §10 |
| A20 | **Backup security:** size, decompressed-size, entry-count, compression-ratio, path, duplicate, manifest, version, entry, media-type and reference checks before any write. SHA-256 ≠ authenticity or encryption. | ARCHITECTURE §8 |
| A21 | **Consistent snapshots:** export in one read transaction. Import and restore previews are invalidated when data changes before confirmation. | ARCHITECTURE §8, §10 |
| A22 | **Non-destructive restore undo:** preview the affected rows; snapshot the current state (redo point); never silently discard later records. | ARCHITECTURE §8 |
| A23 | **Database version compatibility:** no read-only promise for newer databases. Explicit update-required, blocked and versionchange states. Never reset automatically. | ARCHITECTURE §4.1 |
| A24 | **Sync compatibility:** imports, restores and undos are revisioned writes with outbox ops and tombstones, so there is no resurrection or cross-account transfer. A backup's profile/owner id is provenance, not authorization. The commit-ordered change feed (A3) is retained. | ARCHITECTURE §5 |

**Training reconciliation (generic summary; values are private):**
- **R1 rests:** exercise-specific rests from the verified V1.1 program restored for seven exercises.
- **R2 effort:**
  - RIR per phase only for primary, secondary and accessory roles;
  - quality-based effort for power and skill; controlled effort for core; posture/grip quality for carry; controlled range for mobility;
  - per-prescription overrides supported.
- **R3 laterality:** explicit per-side targets. One unilateral set covers both sides.
- **R4 substitutes:** a substitute keeps the slot's sets and uses its own target, rest and effort, or needs owner input. Not PR-equivalent.
- **R5 substitution catalogue:** expanded, with practical (not equivalent) alternatives.
- **R6 roles:** roles belong to prescriptions.
- **R7 equipment:** catalogue and profiles. Supports aren't assumed. A per-hand dumbbell limit is an editable attribute.
- **R8 skill pathway:** manual advancement only. Optional skill sets replace an equal number of a named prescription's sets.
- **R9 mobility:** a weekday mobility schedule.
- **R10 conditioning:** per-phase run eligibility and typed sessions.
- **R11 load conventions:** generic rules in `M2_PROPOSAL.md` §1.6.
- **R12–R13:** approved dates and set counts retained.

**Legacy aliases:**
- conservative mapping;
- bodyweight legacy names that may correspond to loaded variants stay distinct and are linked as related;
- context must agree;
- ambiguous names stay legacy-only.

## AUTH-5: M2a review corrections (owner + ChatGPT, 2026-12-07)

- **Architecture:** ChatGPT approved the M2a architectural direction. **The merge is withheld** pending corrections F1–F6 and verification.
- **Training:** the owner approved the six training judgement calls T1–T6. Values are private; generic summary:
  - unconfirmed training spaces stay unconfirmed;
  - implement and load types only when unambiguous, otherwise pending;
  - the V1.1 session names are kept;
  - optional skill work is placed before the prescription it replaces and never adds volume;
  - an optional easy run has an explicit RPE range and is eligible only in the approved phases;
  - lowercase phase keys.
- **Private configuration:** a new private configuration version was generated; earlier versions are kept.
- **Not authorized:** M2b, the PR #5 merge, and changes to the protected V1 test suite.

| ID | Review finding | Resolution |
|---|---|---|
| F1 | Effective dates were checked for format only | One real-calendar-date validator (`domain/dates.ts`) used by the program schema, effective dates, phase and version resolution, and session creation |
| F2 | Default-profile creation could race across tabs | **[REFINES O-1]** The profile registry moved from `localStorage['sv2:profiles']` to a dedicated IndexedDB database `sv2-registry`. Its read-write transactions are serialized across tabs, so "create the default if none" is atomic. A real-browser test showed localStorage is unsafe for this even under a Web Lock. Strict entry validation; never reset; a legacy registry is copied once; unlisted databases are reported, never deleted. |
| F3 | A changed version could be added under a deleted program | Deleted programs are refused, for new and identical versions, until the owner explicitly restores them (a revisioned restore; history kept). Sessions and skill stages are refused for deleted programs. |
| F4 | Confirm trusted preview data | Previews are deep-frozen and registered per session and profile. Confirm re-validates, re-hashes and re-derives ids outside the transaction. Deleted identities are read from the database at confirm time. Cross-profile and forged previews are refused. |
| F5 | Generic repository writes could bypass invariants | Public API limited to `get`, `list`, `update` (allow-listed fields) and `remove` (allowed tables). Low-level steps live on `repo.internal`, ESLint-restricted to `src/data`. Keys, relationships, immutable versions, snapshots, append-only history and provenance are protected. Parent references are checked in the transaction. A repository must match its profile database. Session planning and skill-stage recording run in one transaction. |
| F6 | Schema metadata read was outside error handling | Missing, malformed or unreadable metadata → a controlled `error` result. Every failure path closes the connection. Never reset or overwrite. |

## AUTH-6: M2a final approval and M2b authorization (owner + ChatGPT, 2026-12-07)

- **F1–F6** are accepted as resolved; ChatGPT re-reviewed the PR #5 head `de2b08f`.
- **V1 test fix authorized:**
  - **Scope:** a one-line synchronization correction in `tests/test_stabilization.py::test_restore_normalizes_types_and_skips_invalid_dates`. The wait predicate becomes null-safe: `((JSON.parse(localStorage.getItem(KEY))||{}).days||{})[MON]`.
  - **Root cause:** on a fresh profile the V1 key doesn't exist until the asynchronous restore saves; the old predicate threw on `null` and Playwright failed instead of retrying.
  - **What stays the same:** all assertions are unchanged; there are no sleeps or retries; `index.html` is unchanged.
  - **Rule:** this is the only authorized change to the protected V1 suite.
- **Merge of PR #5** is authorized after the final gates.
- **Private training configuration v1.2** is accepted. The 18 pending fields are intentionally deferred and must not be invented.
- **M2b implementation** is authorized on `feat/v1.2-m2b-migration-backup`, under M2_PROPOSAL, AUTH-4 and A15–A24.
- **Not authorized:** M2b merge, M3, Supabase, auth or sync, importing the owner's real V1 backup, deployment.

## AUTH-7: Owner scope amendment — progress photography and backup optimization (owner, 2026-12-07)

The owner clarified that progress photography will rarely, if ever, be used.

| ID | Decision | Affects |
|---|---|---|
| D29 | **Photos are a secondary, optional feature.** <br>**Kept:** basic optional photo upload, a chronological gallery, preservation of existing (V1) photos, and photos in backup and restore. Photo tracking stays secondary within the Progress screen.<br>**Deferred** (not scheduled): side-by-side comparison, adjustable overlays, the framing guide, and **cloud photo synchronization** (private bucket, upload queue, photo-sync toggle).<br>**Removed:** recurring photo reminders (no monthly photo prompt). | PAGE_SPECIFICATIONS, ROADMAP, ARCHITECTURE §7 |
| D30 | **Newly uploaded photos are compressed and size-limited on the device, with clear disclosure.** Existing and legacy photos keep their original bytes (O-5). Defaults (confirmed in AUTH-8): input files ≤ 25 MB, only JPEG/PNG/WebP/HEIC-decodable images; re-encoded to JPEG (quality ≈ 0.85), longest side ≤ 2048 px (which also removes EXIF and location data); a typical stored size of ≈ 0.3–1 MB. The disclosure before saving says: "Photos are resized and compressed on this device; the full-resolution original is not kept." | ARCHITECTURE §7, ACCEPTANCE_CRITERIA |
| D31 | **No mandatory bounded-memory streaming backup architecture for M7.** Streaming export and restore stays **conditional technical debt**, to be reconsidered only if real usage or realistic benchmarks justify it. **Required before release instead:** safe operational resource limits, archive validation (A20), actionable error messages, and reliable backup and restore of **realistic datasets** on the owner's phone (owner-confirmed). | ROADMAP M7, ACCEPTANCE_CRITERIA |
| D32 | **Not changed:** existing photo storage infrastructure and historical photo data are kept (nothing removed or discarded). All data-integrity, privacy, security and migration criteria stand. A7 and A8 still apply in full **if** cloud photo sync is ever reintroduced. | All |

**Review findings F7–F12 (PR #6) remain applicable; F11 is revised to prioritise safe resource limits over supporting unusually large archives on mobile devices.** F7–F12 are recorded and corrected under AUTH-8 below.

## AUTH-8: M2b review corrections F7–F12 (owner + ChatGPT, 2026-12-07)

Authorizes a correction round on PR #6 only: no merge, no M3. D29–D32 above are unchanged.

**Photo scope confirmed (§2).** The D30 parameters are confirmed and are no longer *[PROPOSED]*:
- photos are minor and optional;
- manual upload, a basic chronological gallery, historical preservation, backup and restore;
- new-photo input ≤ 25 MB, saved as JPEG with the longest side ≤ 2048 px (about 0.3–1 MB is only an estimate);
- the disclosure says the full-resolution original isn't kept;
- historical photos keep their original bytes, and metadata is removed from newly processed images;
- comparisons, overlays, framing guides and cloud photo sync are deferred, and reminders are removed;
- no infrastructure is removed and no data is discarded;
- **this does not authorize the Progress screen**;
- streaming backup is conditional technical debt, not an M7 item (D31).

| ID | Finding | Correction (implemented on PR #6) |
|---|---|---|
| F7 | Restore could silently bring back records deleted here (Replace) and dropped incoming tombstones | A record deleted here is **never** revived by a restore, in Merge or Replace, unless the owner ticks "bring back records I deleted", which is previewed, counted and revisioned (`undelete`). Incoming tombstones are inserted even when no local record exists (a delete op is queued for sync). Immutable program versions and append-only skill history are never rewritten or deleted (`keep-immutable`). Nothing is deleted while a live record depends on it (`keep-has-dependents`, re-checked at write time). No live child is attached to a deleted or quarantined parent (`parent-deleted`, `parent-conflict`). Undoing a restore follows the same rules. Provenance (`restored_from`) is not authority. |
| F8 | Checksum-valid backups with invalid domain content were accepted | Strict per-table schemas (`data/backupSchemas.ts`). Every backup is checked for: ids and deterministic program/exercise/version identities; real dates and UTC timestamps; schema version; closed enums; finite numbers (no invented training ranges); typed measurement objects; program content validated with the approved program schema and canonical form; references and unique keys; photo and source metadata vs bytes; ledger, conflict and revision-history integrity; manifest counts, required files, duplicate photo and source ids; and consistency of the incomplete flag. Nothing is normalized. The image check is described as a **signature check** (file magic number), not decoding. |
| F9 | Ledger state was read outside the write transactions | Each import step checks the ledger state (`applying`, expected cursor) and advances it **in the same transaction** as its rows. Completion and undo are transactional state changes (`undoing` blocks any resume). Two tabs can't apply a step twice, and a completed or undone import never restarts. Counters are exact; undo is idempotent and resumable after a crash. |
| F10 | Undo could tombstone a parent under a child created after planning | Undo previews carry the data state (`changeCounter`); a stale preview is refused. Every row is re-checked when it is about to be tombstoned (revision and live dependents), so edits made during undo are kept and no parent is deleted under a live child. The actual outcome is recorded and shown. The same applies to undoing a restore. |
| F11 | Limits didn't bound real memory use; no operational size limits | The reader preflights the ZIP central directory (no decompression) and refuses ZIP64, encryption, unknown methods, unsafe or duplicate paths, oversize declarations and ratio over 100:1. It then decompresses in 16 KB input slices (≤ about 16.5 MB per allocation), requiring actual sizes to equal declared sizes. **Supported operational limits** (`domain/backup/limits.ts`): backup ≤ 100 MB (export **and** restore, so every exported backup can be restored), V1 file ≤ 50 MB, program or mapping file ≤ 5 MB. They are checked from the file size **before reading**, and on export before the archive is built. The 1 GB format ceiling remains only a backstop. Rationale and measurements: `HANDOFF.md`. |
| F12 | A missing source chunk aborted export; damaged files could be exported as verified | Export checks every photo and source against its checksum after the consistent read. Unreadable or damaged items are **omitted and listed** (`manifest.omitted`), the backup is marked incomplete (file name `…-INCOMPLETE.zip`) and the owner is told before saving. Restoring an incomplete backup needs explicit acceptance, and **Replace from an incomplete backup deletes nothing** (`keep-incomplete-backup`). |

## AUTH-9: iPhone physical acceptance method (owner + ChatGPT, 2026-12-09)

ChatGPT reviewed the AUTH-8 corrections and approved physical-phone acceptance. The owner approved the iPhone method in `M2B_PHONE_TEST.md`:
- the computer joins the iPhone's Personal Hotspot temporarily;
- two narrow temporary firewall rules (Node.js, Wi-Fi adapter, computer address, iPhone address; port 8080 only for the certificate handover and closed straight after, port 8443 for HTTPS);
- the two pre-existing broad "Node.js JavaScript Runtime" inbound rules (any port, any address, Public profile) are **disabled and stay disabled**;
- a single-use test certificate authority (7 days, one IP, signing key deleted at creation; fingerprint verified on the phone) is installed and trusted temporarily;
- Safari downloads go to On My iPhone during the test.

The owner ran administrator commands and iPhone settings personally. No public internet exposure, no private data, no paid service. The owner also approved committing the reusable helper (`app/scripts/phone-test.mjs`) and the sanitized instructions to PR #6. Merge and M3 still need explicit authorization.

## AUTH-10: M2b final acceptance, merge, and M3 planning (owner + ChatGPT, 2026-12-09)

ChatGPT independently reviewed the updated PR #6, including the phone-test helper and its documentation. **The owner accepts the AUTH-9 iPhone results (15/15, owner-reported).**

**M2b merged:**
- PR #6 merged at reviewed head `3bf1a2b` → merge **`eb9b233`**, after preflight;
- the merge tree is identical to `3bf1a2b`;
- V1.1 and its tests are unchanged;
- the live V1.1 file still matches `bca168e`;
- no built V1.2 app is published.

**Accepted limitations and technical debt** (recorded, no new M2b correction round):

| ID | Item | When |
|---|---|---|
| TD-1 | Clearer message for truncated or incomplete files | Before M7 |
| TD-2 | Remove or disable the ineffective "Undo…" control on copied import history | Before M7 |
| TD-3 | Monitor the unexplained intermittent `data.spec.ts` failure | Ongoing |
| TD-4 | Keep the Safari download truncation evidence (HANDOFF, AUTH-9) | Kept |
| TD-5 | Keep the realistic backup limits (100 MB backup, 50 MB V1 file, 5 MB small files) | Kept |
| TD-6 | Streaming backup stays conditional technical debt (D31) | Unchanged |
| TD-7 | Android physical acceptance not performed | Open |
| TD-8 | Phone memory use not measured | Open |
| TD-9 | Physical-phone timings are approximate (owner estimates) | Noted |
| TD-10 | Offline PWA behaviour not implemented or accepted | M7 |

**Phone-test helper: required before its next use** (not merge blockers):

| ID | Item |
|---|---|
| PH-1 | Certificate-generation failure paths must remove temporary signing keys |
| PH-2 | Outside-repository folder validation must resist symbolic links and junctions |
| PH-3 | Correct the outdated doc statement that Safari hasn't been tested (done in the M3 planning PR) |
| PH-4 | Describe key removal as ordinary file deletion, not guaranteed cryptographic destruction (docs corrected in the M3 planning PR; the helper's printed message changed in M3b) |

**M3 planning authorized:** planning documents and read-only environment checks only (`M3_PROPOSAL.md`). Not authorized:
- M3 application code;
- installing software or changing system settings;
- production Supabase;
- creating external resources;
- importing real data;
- Garmin;
- deployment;
- paid services.

## AUTH-11: M3 architecture approval and M3a authorization (owner + ChatGPT, 2026-12-09)

ChatGPT independently reviewed `M3_PROPOSAL.md` at PR #7 head `9b602f4`. The architecture and the four-stage sequence are accepted with the refinements below. M2b is accepted as complete at `eb9b233`.

**Owner decisions approved:**
- **O3-1:** disposable Supabase in GitHub Actions for database tests.
- **O3-2:** a free development project at M3b, **created by the owner then, not now**.
- **O3-3:** single-owner production, public sign-ups disabled, synthetic development accounts.
- **O3-4:** photos device-only.
- **O3-5:** local and global sign-out, clearly explained.
- **O3-6:** server audit history for completed training records.
- **O3-7:** tombstones kept indefinitely in M3.
- **O3-8:** server validation mirrors the client schemas, proven by parity tests.
- **O3-9:** no local Docker/WSL.
- **O3-10:** production configuration needs separate authorization after M3d.

**Amendments A25–A34** (full text: `M3_PROPOSAL.md` §10):

| ID | Amendment |
|---|---|
| A25 | Lossless **watermark-based state** sync (not a literal event log); server-protected watermark and page boundaries; stable keys; convergence proven by tests; history kept separately where needed |
| A26 | Idempotency records kept indefinitely in M3; atomic check-and-apply; replay tests including after the retention period |
| A27 | Immutable in-flight mutation envelopes; acknowledgements remove only what they cover; deletes, undeletes and immutable-history ops never merged in ways that change meaning |
| A28 | Isolation tests with two authorized accounts, an unauthorized authenticated account and anonymous access; privileged functions check ownership explicitly |
| A29 | Transaction-safe dependency integrity (locking, constraints), tested with overlapping transactions |
| A30 | Pulled rows are never skipped: applied or stored durably before the cursor advances; no echo mutations |
| A31 | Distinct authentication and sign-out states; feature flags never unlock signed-out profiles; honest limits of global sign-out; no data erased on auth failure |
| A32 | Durable initialization states with server-side coordination; no simultaneous independent initialization |
| A33 | Versioned sync protocol; unsupported versions refused before mutation; old clients can't overwrite fields they don't understand |
| A34 | Fail-closed privacy and secret scans before commit/push and in CI; SHA-pinned actions; minimal permissions; no production secrets |

**Clarifications:**
- No client-clock conflict wins.
- Program structure is validated on the server, not just hashes.
- Client and server must agree on canonical JSON, Unicode, UUIDs, dates and numbers.
- M2b backup safeguards are kept.
- Storage is measured with Profile A.

**Process correction (A34):** the AUTH-10 privacy scan ran after the push. It found only false positives (documentation links and a prose keyword), but the workflow was wrong. Scans now run before commit and push and stop on findings.

**Authorized:** finishing these planning documents; merging PR #7 after privacy checks and both CI jobs pass; **implementing M3a only** (disposable CI databases, synthetic data).

**Not authorized:**
- merging M3a;
- M3b–M3d;
- creating or connecting any Supabase project;
- installing Docker or WSL;
- system or network changes;
- real data;
- credentials;
- Garmin;
- photo sync;
- deployment;
- paid services.

## AUTH-12: M3a review findings F13–F18 (owner + ChatGPT, 2026-12-09)

ChatGPT reviewed PR #8 at `5960e8d`. The M3a architecture is accepted; merge is withheld pending F13–F18:
- **F13** record schema versions as a client capability;
- **F14** initial-upload take-over and completion;
- **F15** the same authorization for direct reads and RPCs;
- **F16** envelope fingerprint including the acknowledgement boundary;
- **F17** dependency-aware pull contract;
- **F18** bounded responses.

**Also required:**
- verify invariants on supported write paths, and distinguish API guarantees from database-administrator capabilities;
- explain or fix the lint warnings;
- confirm SHA-pinned actions, fail-closed privacy checks and no production project or credentials;
- keep PH-1 and PH-2;
- keep free-first and device-only photos.

**Storage:** the measured three-year synthetic dataset is the planning baseline; tombstones and processed-operation identities stay permanent; no pruning, no paid storage.

**Resolution:** `M3_PROPOSAL.md` §12. Merging PR #8 and starting M3b still need explicit owner authorization.

## AUTH-13: M3a final acceptance and merge; M3b preparation (owner + ChatGPT, 2026-12-09)

ChatGPT inspected PR #8 at `0cf7c67` and accepted F14a, F13a, F18a, F18b, the F15 verification, 76/76 database tests, clean lint and the three green CI jobs. No further M3a round.

**Merged:** PR #8 at `0cf7c67` → **`42745ec`** (parents `27e13cd` + `0cf7c67`; tree identical). After the Pages build, live V1.1 still matches `bca168e`, and no V1.2 build is published (`/app/dist/` is 404). Pages serves the repository tree, so `supabase/` migrations and the CI-only config are publicly readable there: they contain no secrets.

**Accepted limitations:**

| ID | Limitation |
|---|---|
| L-1 | Server memory not independently profiled; the metadata-first pull bounds the selected record payloads, not all PostgreSQL process memory |
| L-2 | Three-year synthetic upload takes about 50 s in CI; three-year storage is about 44 MB |
| L-3 | Hosted and physical-device performance unmeasured |
| L-4 | Long-running transactions can delay the watermark (never lose data) |
| L-5 | Cross-batch deadlocks need safe client retries |
| L-6 | Cross-transaction dependency order needs durable client reconciliation (M3c) |
| L-7 | The privileged database operator is trusted |
| L-8 | Hosted Security Advisor checks pending (M3b development project) |
| L-9 | PH-1 and PH-2 mandatory before the phone helper is reused |

Tombstones and processed-operation identities stay permanent. No pruning, streaming infrastructure or paid services.

**M3b:** planning authorized (`M3B_PLAN.md`). Not yet authorized:
- creating or configuring the development project;
- hosted migrations;
- M3b code;
- M3c/M3d;
- production;
- real data;
- installs;
- deployment.

## AUTH-14: M3b review, owner decisions OB-1…OB-7 and authorization (owner + ChatGPT, 2026-12-10)

ChatGPT reviewed `M3B_PLAN.md` from PR #9. The M3b architecture, development environment, authentication approach, account-binding design and scope are accepted.

**Owner decisions:**

| ID | Decision |
|---|---|
| OB-1 | M3b and the separate `solo-virtus-dev` project: **approved**, subject to A35–A39 |
| OB-2 | Region **East US (North Virginia)** |
| OB-3 | Migrations through the **SQL Editor**; no software installed |
| OB-4 | Owner's email address for password-recovery tests |
| OB-5 | `@supabase/supabase-js` 2.119.2, pinned and lazy-loaded, after version, licence and security verification |
| OB-6 | PH-1 and PH-2 completed before any physical-device test |
| OB-7 | The owner enters the URL and publishable key into the git-ignored local env file; no credentials in chat |

**Amendments A35–A39** (full text: `M3B_PLAN.md` §1.3, §1.8, §2.6–§2.8):

| ID | Amendment |
|---|---|
| A35 | **Durable local sign-out:** an app-owned lock, written before and independent of the SDK sign-out. Records preserved. A stale session, token refresh, restart or flag change never unlocks; only a deliberate, authorized sign-in as the bound user does. Coordinated across tabs. Local lock reported separately from server revocation. |
| A36 | **Authorization ≠ authentication:** authorization persisted per bound profile and rechecked on online startup, sign-in and reconnection. Unauthorized accounts never bind or unlock. A definitive rejection or revocation locks; temporary network failures don't. Offline-revocation and browser-lock limits documented. |
| A37 | **Password recovery isolation:** a recovery session never grants normal access. The new password is set, then a normal sign-in and authorization check follow. Expired, reused, verifier-missing and wrong-browser links are handled safely. Parameters are stripped from the URL and never logged. Verified on iPhone Safari. |
| A38 | **Hosted migration integrity:** SQL Editor kept. A transaction probe first, then each file wrapped in one transaction, in a fixed order with checksums, pre-checks and success checks. Stop on failure, no blind reruns. An applied-migration log is kept, hosted/CI schema-fingerprint parity proven, and a CLI history-reconciliation path documented. |
| A39 | **Synthetic account clean-up:** verified that `b_no_delete` blocks cascaded deletes of synced records. Accounts without synced records delete cleanly. Deletion protection is not weakened; the development reset is to recreate the project. |

**Finding while documenting A39:** the AUTH-13 plan said deleting a user cascade-deletes their rows. That's true only for accounts without synced records: the tombstone-only trigger refuses the cascade, and the whole deletion fails. §1.8 is corrected.

**Also required:**
- a CSP permitting only the needed development connections (including Vite's);
- the env file confirmed ignored before creation (verified 2026-12-10);
- no privileged credentials in frontend code;
- no credentials requested through chat;
- each hosted Security Advisor finding reviewed individually;
- PH-1/PH-2 mandatory;
- all regression and privacy requirements kept.

**Sequence:**
1. Update PR #9.
2. Preflight.
3. Merge (docs only).
4. Verify V1.1.
5. Guided project setup.
6. Hosted verification.
7. M3b on a feature branch.
8. Automated, hosted and physical tests.
9. M3b PR for review.

**Not authorized:**
- anything beyond M3b;
- production Supabase;
- real data or V1 imports;
- automatic upload;
- M3c/M3d;
- Garmin;
- cloud photos;
- paid services;
- software installation;
- V1.2 deployment.

### M3b implementation record (2026-12-10/11, branch `feat/v1.2-m3b-auth`; recorded by Claude Code; no new approvals)
- **PH-1, PH-2 and PH-4 done** before the phone helper was reused (OB-6, L-9). Each has tests that failed on the old helper.
- **Owner decisions during the run:**
  - leaked-password protection is Pro-only, so it's accepted for development;
  - the three search-path warnings were fixed in M3b (migration 5);
  - the hosted `service_role` privilege difference was accepted (stricter than CI);
  - the Site URL was temporarily set to the phone address for P2 (restored afterwards).
- **A38 finding:** copy-paste altered one character of `private.is_trimmed` on the hosted copy. Fixed by migration 6, with a new rule: migration code is ASCII-only, checked in CI.
- **Hosted GoTrue refuses a local-network IP return address** even when allow-listed **[UNVERIFIED cause]**. This matters for future phone tests of email links.
- Results: `M3B_HOSTED_LOG.md` (D1–D5, P1–P5) and `HANDOFF.md`.

### M3b independent review F19–F22 (ChatGPT, 2026-12-13; recorded by Claude Code; no new approvals)
- **Outcome:** the M3b architecture was accepted. Merge approval was withheld pending:
  - **F19:** identity consistency;
  - **F20:** concurrent operations;
  - **F21:** recovery isolation;
  - **F22:** definitive session loss and `update_required`.
- **Response:** `M3B_REVIEW_F19_F22.md` covers reproduction (19 of 27 new tests failed on `40a6ce3`), corrections, invariants and limitations.
- **Repeated on the corrected code:** hosted D2, D3 and D5 passed (owner-reported, 2026-12-13). D4 is not affected.
- **Owner decision (2026-12-13):** the full physical iPhone retest is **deferred to M3d**, subject to the independent review of the corrected implementation.
  - P1–P5 passed on `40a6ce3` and were not repeated after F19–F22.
  - The corrected build is not described as having passed physical iPhone acceptance.
  - M3d must include all five checks, with particular attention to password recovery (P2), offline sign-out (P4) and account isolation (P5); recorded in `M3_PROPOSAL.md` M3d acceptance.
- **Required next:** independent re-review and explicit owner authorization. No merge, no M3c.

## AUTH-15: M3b merge authorization and M3c planning (owner + ChatGPT, 2026-12-13)

ChatGPT independently reviewed the corrected authentication service, the pinned Supabase client and the F19–F22 report at `59a2a7c`. **F19–F22 are accepted for M3b, with the documented limitations** (`M3B_REVIEW_F19_F22.md` §5).

1. **Merge:** PR #10 authorized at the exact reviewed head, after a final preflight:
   - all three CI jobs passing;
   - no unreviewed changes;
   - clean privacy and credential scans;
   - no production configuration or real personal data;
   - V1.1 unchanged.

   **Done:** merged as `4078e0c` (merge tree identical to `59a2a7c`); verification in `HANDOFF.md`.
2. **Physical acceptance:** the full iPhone retest is **formally deferred to M3d**.
   - P1–P5 passed on `40a6ce3`. The corrected build has **not** received physical acceptance; the two must stay distinguished.
   - P1–P5 are repeated in M3d.
   - The phone password-recovery redirect issue (local-network return address refused) must be **resolved before production authorization**.
3. **M3c:** prepare a detailed synchronization implementation proposal for independent review (`M3C_PLAN.md`). It must cover:
   - initial upload authorization;
   - outbox and immutable envelopes; idempotent retries;
   - revision-based conflicts;
   - watermark downloads and pagination; dependency-aware application;
   - tombstones; interrupted and resumable sync;
   - account and device identity; protocol and schema compatibility;
   - offline behaviour; status and errors;
   - backup, restore and migration;
   - performance and free-tier budgets;
   - automated, hosted and physical acceptance.
4. **Authentication integration:** all F19–F22 invariants and limitations are carried forward. The proposal must address:
   - exact account and session identity per sync request;
   - generation changes while requests are in flight;
   - stale responses never applied to another account's profile;
   - unsynced changes preserved through sign-out;
   - locks enforced during active sync;
   - interrupted global sign-out;
   - the residual cross-storage gaps;
   - definitive withdrawal vs temporary failure.

   M3b acceptance alone does not prove sync safety.

**Not authorized:**
- M3c implementation before its proposal is explicitly approved;
- production Supabase;
- real owner data;
- V1.2 deployment;
- Garmin;
- paid services.

## AUTH-16: M3c proposal review, owner decisions O-C1…O-C7, refinements A40–A46 (owner + ChatGPT, 2026-12-14)

ChatGPT reviewed `M3C_PLAN.md` at PR #11 (`ba48b8c`). **The M3c architecture and three-stage approach are accepted**, subject to the decisions and refinements below.

**Owner decisions (all approved):**

| ID | Decision |
|---|---|
| O-C1 | Automatic sync every 5 min while visible, after local changes (5 s debounce), on startup and reconnection; manual sync available |
| O-C2 | No automatic per-field conflict resolution in M3c; identical-content reconciliation permitted |
| O-C3 | Optional "Upload now, then sign out"; normal sign-out stays immediate and available |
| O-C4 | Sync disabled where reliable Web Locks coordination is unavailable; local functionality kept |
| O-C5 | Typed profile-name confirmation for the initial upload |
| O-C6 | Unresolved deferred records shown after three completed rounds; persisted immediately, never silently expired |
| O-C7 | Conflicts and failed changes in backup exports as versioned, read-only diagnostics; never restored or replayed automatically |

**Refinements** (addressed in `M3C_PLAN.md`; reconciliation in its §19):

| ID | Refinement |
|---|---|
| A40 | Immutable approved initial-upload snapshot: exact payloads (or immutable revision references), a consistent approval-time snapshot and outbox boundary, stale preview refreshed and re-confirmed, post-approval edits stay pending |
| A41 | Separate known (compare-and-set) and locally applied server revisions; acknowledgements never make a pull skip server-merged content; deferred rows kept until applied, superseded or resolved |
| A42 | Conflict resolution safety: original envelope, server version and later edits kept; fresh preview with expected local/server revisions, invalidated on change; protected records, ordinary tombstones and edit-vs-delete distinguished |
| A43 | Initialization take-over and approval boundaries: claim-bound; no silent overwrite and no unapproved records; server records, union and conflicts shown; count and canonical digest validated; `stale_initialization` never bypasses consent |
| A44 | Backup, restore and sync coordination: defined transaction and coordination boundaries; no partial restore uploaded; remote apply invalidates previews; Replace/undo describe cross-device effects; versioned, validated diagnostics section; sync state, credentials, envelopes and diagnostics never restored |
| A45 | Authentication and sign-out: F19–F22 carried forward; the context is checked before every request and commit; the lock → `syncGen` gap is tested and documented; global sign-out corrected (if revocation fails, other devices may keep syncing beyond the access-token lifetime); a safe retry; "Upload now, then sign out" with cancel and timeout |
| A46 | End-to-end convergence by content (not counts) with the listed fault cases; request and response bytes, local growth, database storage and durations measured; free-tier limits re-verified before implementation |

**Sequencing:** M3c-1 (core engine), M3c-2 (initialization and reconciliation), M3c-3 (interface and hosted acceptance).
- Each stage gets its own PR and independent review.
- Acceptance tests are assigned to stages; no stage claims later features.

**Not authorized:**
- merging PR #11 or any M3c implementation before the revised proposal is reviewed and explicitly authorized;
- production;
- real data, Garmin, cloud photos;
- V1.2 deployment;
- paid services.

Physical iPhone acceptance stays deferred to M3d.

## AUTH-17: M3c planning approved; M3c-1 authorized (owner + ChatGPT, 2026-12-14)

ChatGPT reviewed the revised `M3C_PLAN.md` at `1e61039`. **Accepted:** A40–A46, O-C1–O-C7 and the three-stage sequence.

- **Merge of PR #11** authorized at the reviewed head, subject to green CI, no unreviewed changes, documentation-only scope, clean scans and V1.1 unchanged. **Merged as `4bd674c` (2026-12-14):**
  - tree identical to `1e61039`;
  - CI on main green (run 49210942552);
  - live `index.html` unchanged (sha256 `03f20bce…`).
- **M3c-1 authorized** (and only M3c-1):
  - local schema v3, immutable envelopes, push and pull;
  - known vs applied revisions, dependency-aware deferral, conflict and failure storage and resolution logic;
  - authentication context and commit guards, durable `syncGen` and lock recovery, Web Locks;
  - scheduling and backoff, and all stage-1 acceptance criteria.
  - Sync stays **disabled** for profiles without completed initialization or explicit upload consent; synthetic fixtures only.
- **Implementation safeguards (§3):**
  - A newer server revision learned while local edits are pending must never rebase them. Each edit keeps the server revision and baseline it was made on.
  - A genuine concurrent edit preserves both versions.
  - `known_revision` never decreases.
  - Deterministic regression tests are required.
  - Carried to M3c-2: applied revisions after initialization describe the **snapshot** content; later local edits stay pending.
- **Reporting:** every stage-1 criterion is reported individually, partial ones included. C1–C52 are not claimed complete before their stages pass.
- **Cost and security:**
  - Free-tier limits re-verified before implementation (2026-12-14, `M3C_PLAN.md` §14);
  - every authentication, privacy, isolation and data-preservation requirement retained;
  - no paid services.
- **Review gate:** the M3c-1 implementation PR awaits independent review and explicit authorization before merging or starting M3c-2.
- **Not authorized:**
  - M3c-2 or M3c-3;
  - production Supabase changes;
  - real owner data;
  - V1.2 deployment, Garmin, cloud photos.
- **Still in force:** the V1.1 app stays live; physical iPhone acceptance stays deferred to M3d.

**How §3 is implemented:** `M3C_PLAN.md` §20.1. A per-record `base` (the server revision the local copy is based on) is the only compare-and-set base, and `known` is a never-decreasing record of what was heard.

## Open clarifications

| ID | Question | Status |
|---|---|---|
| Q1 | Missing recovery data labelling | Resolved → D21 |
| Q2 | Navigation breakpoint | Resolved → D22 |
| Q3 | PR CI workflow | Resolved → D23 |
| Q4 | Secret scanning / push protection | Resolved → D24 |
