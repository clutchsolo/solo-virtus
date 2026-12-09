# Page Specifications

Expands `MASTER_SPEC.md` §3 for V2, applying `DECISIONS.md`.

- Requirement IDs (T1, TR2, …) are those of the spec.
- Release column: **V1.2** = basic version in V1.2. Later releases are noted.
- Every page has empty, loading, offline and error states.
- Unfinished features show a clear "not yet available" state and are **never presented as working**.

## Global
- **Navigation (D2):** mobile bottom tabs Today, Train, Fuel, Recover, Progress; header menu with Coach, Schedule, Settings. Desktop: eight-page sidebar.
- **Dates:** a date navigator wherever a page is date-based. Past dates show actuals; future dates show plans. **Browsing never creates records.** The week runs Monday–Sunday (D16).
- **Onboarding (SE3):** one-time and skippable. Missing phases or goals are flagged visibly, never silently defaulted. The Pantheon artwork appears here when available.
- **Release notes:** brief, for meaningful changes only.
- **Sync status:** the last sync time, the unsynced count and errors are reachable from the header and from Settings.

## Today (T1–T3) — V1.2 (Garmin metrics V1.3)
- **Greeting:**
  - The salutation depends on the time window (A11): morning < 12:00 ≤ afternoon < 17:00 ≤ evening, in local time. The boundaries may become configurable.
  - The owner's name comes from the private profile; the source has no default name.
  - The Colosseum artwork is integrated into the greeting.
- **Next-action card:** an active workout ("Resume") or an urgent action always comes first. Otherwise:
  - morning: check-in, training, breakfast;
  - afternoon: remaining meals, activity;
  - evening: nutrition, recovery, tomorrow's plan.
- **Session summary:** session name, phase, number of exercises, **estimated duration** (A13, labelled "≈"), recovery status and RIR.
- **Check-in (T2):** offered once a day on first open; it can be dismissed and reopened later.
  - Fields: energy, soreness, pain, illness, demanding sports, optional stress.
  - Supported metrics are shown with their timestamp and a missing or stale indicator. Nothing is fabricated.
- **Modules (T3):** configurable order and visibility: next action, recovery, daily nutrition, bodyweight trend, **weekly objectives** (A12, derived from the program and goals, no aggregate score), coaching insights, hydration, recent PRs (PRs in V1.3).
  - Module settings are shared, with device overrides.
  - Remaining and completed items are listed; completed items move to the completed section without shifting the layout.
- **One-tap meals:** idempotent under rapid taps. Undo is available.

## Train (TR1–TR3) — V1.2 (progression rationale, demos and PRs V1.3)
- **Plan:**
  - The view shows the date, phase, equipment profile, prescriptions (sets, reps, rest, RIR), estimated duration, substitutions and session modifications.
  - Prescriptions come from the private program: phase-specific (D1), role-tagged (D15), with a snapshot frozen when the session starts (A5).
- **Execute:**
  - Guided and full-session modes share one session; switching mode keeps the inputs, and the last mode used is remembered.
  - **Load prefill = "Last time"** (D4). It is clearly labelled and visually distinct from actual entries, and it is not a recommendation.
  - RIR is entered for each working set. Warmups are optional and logged separately, excluded from analytics.
  - Exercises and sets can be added, removed and reordered mid-session, and earlier sets can be edited. Prescribed vs performed is shown.
  - **Temporary changes never alter the program**; permanent edits create a new program version.
- **Rest timer (TR2):**
  - Starts automatically when a set is completed. Duration is per exercise, with pause, extend and skip.
  - Elapsed time = now − `started_at`, so it survives backgrounding, screen lock and reload.
  - Sound or vibration only where the device supports it; background alerts are not promised.
- **Resume:** an offline reload resumes the exact session. Duplicate-set prevention.
- **Complete, edit, delete:** each needs explicit confirmation and is recorded in an audit trail.
- **Exercise profile (TR3):** history per exercise id. Technique notes and demo slot (demo content is subject to licensing). Alternatives.
- **Review:** a balanced summary with no invented PRs.
- **Unified activities (D19):** runs, sports and mobility are logged here with activity-specific fields. Garmin duplicate reconciliation comes in V1.3.

## Fuel (F1–F4) — V1.2 basic; recipes, planner, grocery and food search in V1.4
- **Targets:** calories and protein are primary. Carbs, fat, fiber and micros are expandable where data exists. Remaining totals are shown.
- **Logging:** one-tap private meal templates, undo, custom foods and snacks, manual entry.
  - **Unknown nutrients are shown as unknown, never 0.** V1 entries are labelled "legacy estimate" (D9).
  - Meal logs snapshot their nutrients, so editing ingredients never changes past logs.
- **Hydration:** quick log toward a configurable target. It is an adjustable recommendation, not a rigid requirement (A10). **No supplement tracking.**
- **V1.4:** recipes (images, ingredients, preparation, servings, scaling, substitutions); meal planner; grocery aggregation with pantry subtraction (never negative); food database and barcode (D11); suggestions for demanding days. Baseline target changes need approval (F4).

## Recover (R1–R4) — V1.2 manual; Garmin and recovery-v2 in V1.3
- **Metrics (R1):** manual entry with source, timestamp and stale/missing indicators. Garmin sync arrives in V1.3 (D18); manual entry stays the permanent fallback.
- **Recommendation (R2):** recovery-v1 with an expandable rationale that lists which rules fired (D3).
  - With no data, the label is "No recovery data — standard prescription." It never implies favorable readiness, allows the planned workout without recovery-driven increases, and offers a manual check-in (D21).
  - **Pain/illness gate** overrides everything and advises stopping and seeking appropriate assessment for concerning symptoms.
- **Mobility (R3):** baseline scheduled routines with checklists and completion logging. Adaptive suggestions come in V1.3.
- **Insights (R4):** V1.3, with sample counts, aligned dates and no causal claims.

## Progress (P1–P2) — V1.2 basic; other dimensions in V1.3
- **V1.2:**
  - Bodyweight with a rolling average (gaps omitted).
  - Strength history: max completed load, reps at load, comparable volume, RIR.
  - Endurance basics from activities: distance, duration, pace.
  - **Photos (secondary, optional; D29):**
    - **Kept:** optional upload; a chronological gallery; existing V1 photos preserved; included in backup and restore.
    - **Upload handling (D30):** new photos are compressed and size-limited on the device, with a clear disclosure. **Local-only.**
    - **No recurring photo reminders.**
    - **Deferred:** side-by-side comparison, adjustable overlay, framing guide, cloud photo sync.
    - No attractiveness or body-fat inference.
  - Clear empty states. **No trend claim when there are too few samples.**
- **V1.3:** estimated 1RM (labelled), power, mobility ROM, skill pathways, meaningful PRs with the laurel, weekly and monthly reviews. Edits recompute derived values.

## Coach (C1–C3) — V1.2 basic; automatic minor adjustments in V1.3; builder in V1.5
- **V1.2:**
  - Current strategy, goals and pending decisions.
  - **Decision log:** every entry has a rule version, evidence and rationale; reversal works through a new version.
  - Program management: view versions, edit (creates a new version), compare.
- **Check-in export (C3):** the owner chooses which data to include, with a **privacy preview** before copying or saving.
- **Proposal import (A2):** validate against a versioned schema, then show an exact diff, then approve, reject or defer, then apply in one transaction with an audit record.
  - Malformed, duplicate, stale, unknown-reference and wrong-unit proposals are rejected.
  - **The schema needs ChatGPT review before M6 (D10).**
- Marcus Aurelius artwork when available.

## Schedule (S1–S3) — V1.2 basic; drag/drop and missed-workout suggestions in V1.3
- **Views:** weekly (default), daily and monthly. Categories: fitness, meal prep, recovery, reviews, optional personal commitments.
- **Phases editor:** inclusive boundaries; **gaps are warned about**; equipment profiles by date with temporary daily overrides.
- **Moving sessions:** tap-to-move on mobile, drag on desktop (V1.3). Changes preview their conflicts, and major changes need approval. **Completed sessions are immutable.**
- **Calendar export (S3):** `.ics` export only — no external calendar sync and no calendar permissions. Each event has a stable UID, and **no private details are included by default**.

## Settings (SE1–SE3) — V1.2
- **Sections:** profile, dashboard, appearance (artwork intensity, density, motion), notifications, goals, training, nutrition, recovery, schedule, integrations, privacy & data, advanced (expandable), version and release notes.
- **Units:** imperial by default, configurable per metric.
- **Account (D5):** email + password, persistent login, sign-out and "sign out and erase this device" (`ARCHITECTURE.md` §6). The not-encrypted notice is shown. The app lock is deferred (D6).
- **Data:**
  - Sync status and manual retry.
  - ~~Photo-sync toggle~~: deferred with cloud photo sync (D29). If it is ever reintroduced, it stays separate from data sync and off by default (A7).
  - ZIP export (complete, or explicitly incomplete) and restore with preview and undo; V1 JSON import; "Export for V1" (after cut-over).
  - Backup reminders.
  - Explicit confirmation for destructive actions.
