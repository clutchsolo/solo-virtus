# Roadmap

Revised 2026-12-07 after ChatGPT's architecture review. Cross-device sync is a **core requirement** and lands in V1.2, not later. Avoid building features in the HTML prototype that V1.2 will immediately replace.

| Version | Theme | Status |
|---|---|---|
| V1.0 | HTML prototype (`index.html`) | Live |
| **V1.1** | Minimal stabilization of the prototype | **Implemented, awaiting owner test + approval** (branch `fix/v1.1-stabilization`) |
| V1.2 | Permanent architecture: React/TS/Vite/Tailwind, IndexedDB, Supabase auth + sync, migration, PWA | Planned — plan in `ARCHITECTURE.md` / `DATABASE_SCHEMA.md` |
| V1.3 | Performance intelligence | Awaiting ChatGPT specs |
| V1.4 | Nutrition intelligence | Awaiting ChatGPT specs |
| V2.0 | Authorized AI integration, advanced coaching | Requires owner approval + cost review |

## V1.1 — Minimal stabilization

Scope is limited to data safety and correctness. Prioritized:

1. **P0** Progress photos out of localStorage into IndexedDB (fixes quota failures that block all saving); migrate existing photos automatically, non-destructively.
2. **P0** Storage failures shown in a persistent banner with an export button; unsaved changes kept in the open tab; unreadable saved data is never overwritten.
3. **P0** Robust backup validation; non-destructive restore (undo copy kept, photos merged not deleted, failed restore changes nothing).
4. **P1** Viewing a date no longer creates empty history records; existing empty records hidden.
5. **P1** Crash fix: workout view crashed when an earlier day had a gap in logged sets.
6. **P1** Training phases configurable in Settings (replaces hard-coded dates).
7. **P1** Personal targets/goal removed from code; configurable settings instead.
8. **P2** Cleared date field falls back to today.

Explicitly **out of scope** (V1.2+): PWA, sync, charts, PRs, progression, meal library, recovery rule changes.

### V1.1 acceptance criteria

- [x] All baseline browser tests (`tests/test_baseline.py`) pass, unchanged from the original app.
- [x] All stabilization tests (`tests/test_stabilization.py`) pass.
- [x] Existing `soloVirtus1` data loads unchanged; legacy photos migrate to IndexedDB and are removed from localStorage only after a confirmed write.
- [x] With the owner's phases entered, `plan()` output for every date across the whole phase calendar (plus margins) is identical to V1.0 (one-off equivalence check, results in `HANDOFF.md`).
- [x] Exercise prescriptions unchanged.
- [ ] Owner tests on their phone with a copy of real data (exported backup, kept outside the repo) before merge to `main`.

## V1.2 — Permanent architecture

See `ARCHITECTURE.md` §3–§6 and `DATABASE_SCHEMA.md`. Acceptance (summary):

- Owner signs in on two devices; a record created offline on one appears on the other after reconnect, with no duplicates.
- V1.0/V1.1 localStorage data and backup files import with identical history.
- Photos stored privately (IndexedDB locally, private Supabase bucket in the cloud), visible only to the owner.
- RLS verified by automated tests using a second (non-owner) account.
- Installable PWA, usable offline, updates without stale-cache breakage.
- CI (lint, unit, e2e) green; deployed first to a preview path; V1 prototype retained at `/legacy/` for rollback.
- Supabase project created only after owner approval; free tier.

## V1.3 — Performance intelligence

Double progression, exercise-specific load increments, RIR targets, explainable/adjustable recovery engine (correlated metrics handled), muscle-up skill progression, reusable mobility routines, categorized PRs, bodyweight trend + weekly rate, running history. Specs from ChatGPT.

## V1.4 — Nutrition intelligence

Food database with ingredient quantities, meal library, portion scaling, nutrition history vs targets, weight-gain-rate feedback. Specs from ChatGPT.

## V2.0 — AI integration

Backend function holding API keys; owner approval and cost review required.
