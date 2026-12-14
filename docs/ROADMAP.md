# Roadmap

Approved release plan (`MASTER_SPEC.md` §7, `DECISIONS.md` AUTH-1). Release allocation: basic functionality in V1.2, advanced depth later. Unfinished features use feature flags or a clear "not available" state.

| Version | Theme | Status |
|---|---|---|
| V1.0 | HTML prototype | Superseded |
| **V1.1** | Stabilization of the prototype | **Released 2026-12-07** (merge `bca168e`); all 11 phone acceptance tests passed (owner-reported, D27) |
| **V1.2** | Connected Foundation | **Planning approved**; milestones need individual authorization |
| V1.3 | Performance and wearable intelligence | Garmin (verified), recovery-v2, progression, PRs, assessments, skill pathways, reviews, analytics |
| V1.4 | Nutrition intelligence | Validated recipes and food search, scaling, planner, pantry, grocery, hydration enhancements, adaptive suggestions |
| V1.5 | Connected coaching | Advanced builder and rules, version comparisons, secure direct integration if feasible |
| V2.0 | Potential native AI | Only with explicit cost approval; backend-only keys |

## V1.1 — Stabilization (released)
Photos moved to IndexedDB; storage-failure banner; unreadable data never overwritten; validated, non-destructive restore with a two-step undo commit; no phantom records; crash fix; configurable phases with an uncovered-date warning; export completeness. Details are in `CHANGELOG.md` and `HANDOFF.md`.

## V1.2 — Connected Foundation: milestones M0–M7

**Each milestone needs individual approval before implementation.** Each one:
- is delivered as its own PR from a branch off `main`;
- names its requirement IDs and acceptance tests (`ACCEPTANCE_CRITERIA.md`);
- reports limitations, a privacy review and rollback considerations.

V1.1 remains production until V2 parity, migration, security and owner acceptance are complete (D17).

| # | Milestone | Scope | Exit criteria |
|---|---|---|---|
| M0 | Prerequisites and stabilization | ✅ V1.1 released; docs merged (PR #2, `d730877`); Node LTS 26.14.0 ARM64 installed; Docker/WSL2 assessed (D12); M1 authorized (AUTH-2) | Done |
| M1 | Foundation shell and design system | `app/` scaffold, tokens, fonts, icons incl. Double Flow, eight-page responsive shell, navigation (D2, D22), PR CI (D23) | **Done**: PR #3 merged `64011cd` (AUTH-3). Not deployed. |
| M2a | Data layer and program model | Dexie, profile registry, schema/compatibility states, repositories, compare-and-set, history, tombstones, outbox (not sent), units and loads, immutable program versions, program import with preview, resolver and snapshots, minimal import screen | **Done:** PR #5 merged `68f2ffb` (AUTH-6). `M2_PROPOSAL.md` M2-01…09, 25…32 |
| M2b | Migration, backup, parity | V1 importer (quarantine, exact source, safe undo), ZIP backup/restore (A20–A22), V1 plan and recovery-v1 parity, full Data screen | **Done:** PR #6 merged `eb9b233` (AUTH-10). Corrections F7–F12 (AUTH-8). iPhone acceptance 15/15, owner-reported (AUTH-9). M2-10…24 |
| M3 | Authentication, RLS and synchronization | Supabase local (or free dev project), SQL, RLS, RPCs, change feed, conflicts, sign-out security | **Approved design** `M3_PROPOSAL.md` with A25–A34 (AUTH-11). **M3a done: PR #8 merged `42745ec` (AUTH-13).** **M3b merged `4078e0c`** (AUTH-14, AUTH-15; review corrections F19–F22; iPhone P1–P5 passed on `40a6ce3`, physical retest deferred to M3d). **M3c proposal** `M3C_PLAN.md` revised for AUTH-16 (O-C1…O-C7 approved, A40–A46), awaiting re-review; M3c–M3d implementation not authorized. **Before production:** resolve the phone password-recovery redirect issue. A3/A4/A8 tests. Then, with owner approval only, configure the existing `solo-virtus` project (D13) |
| M4 | Train and Today | TR1–TR3, T1–T3 | §3 rows T*, TR* |
| M5 | Fuel and Recover | F1 basics, hydration, R1–R3 basics, recovery-v1 explanations | §3 rows F1, R* (Q1 resolved) |
| M6 | Progress, Coach, Schedule, Settings | P1 basics, basic optional photos (upload with compression, gallery; D29/D30), C1–C3 (schema reviewed, D10), S1–S3 with ICS, SE1–SE3 | §3 rows P1, C*, S*, SE* |
| M7 | PWA, artwork, release QA, deployment preparation | Service worker and update prompt, artwork (if supplied), owner-phone QA including backup and restore of a realistic dataset (D31), performance, rollback rehearsal, deploy workflow to the preview path | Release gate; deployment architecture approved (D17). **No mandatory streaming-backup architecture** (D31). |

## Later releases
**Deferred, not scheduled (D29, D31):**
- photo comparison and overlays;
- cloud photo synchronization (A7/A8 apply if ever reintroduced);
- streaming, bounded-memory backup export and restore. This is reconsidered only if real usage or realistic benchmarks justify it.

See the table above. Detailed specs come from ChatGPT before each release: A14 items, recovery-v2 fixtures, PR rules, food-data terms, and Garmin verification.
