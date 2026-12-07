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

## Open clarifications (not yet decided)

| ID | Question | Needed by |
|---|---|---|
| Q1 | recovery-v1 treats a missing input as "no flag", so with no data V1 shows *Controlled training*. Under D3, V1.2 proposes to keep the v1 output for parity, label it **"No recovery data — standard prescription"**, and block any increase driven by recovery data. Does this satisfy "missing data is never favorable"? | M5 |
| Q2 | Breakpoint between the mobile bottom tabs and the desktop sidebar (proposed: sidebar from 1024 px). | M1 |
| Q3 | Add a GitHub Actions CI workflow for PRs in M1 (lint, typecheck, tests, build; no deploy). | M1 |
| Q4 | Turn on GitHub secret scanning and push protection for the repo (a repository setting). | M1 |
