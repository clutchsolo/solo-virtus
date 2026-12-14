# AGENTS.md — Shared instructions for AI assistants

These rules apply to every AI assistant working on SOLO Virtus (Claude Code, ChatGPT, others). Tool-specific files such as `CLAUDE.md` refer back here and must not contradict it.

## Project in one paragraph

SOLO Virtus is a personal hybrid-athlete app (training, nutrition, recovery, progress) for **one user**. Mobile-first, desktop secondary.

The production app is the standalone `index.html` (V1.1, released 2026-12-07), served by GitHub Pages at https://clutchsolo.github.io/solo-virtus/.

V1.2 "Connected Foundation" (React/TypeScript/IndexedDB/Supabase, isolated in `app/`) is planned in approved milestones M0–M7. **Each milestone needs individual owner authorization before implementation.**

Release plan, from `docs/ROADMAP.md`:
- V1.1 stabilization
- V1.2 Connected Foundation
- V1.3 performance and wearables
- V1.4 nutrition
- V1.5 connected coaching
- V2.0 optional AI

## Where things are documented

| Topic | File |
|---|---|
| Product contract (original, not edited) | `docs/MASTER_SPEC.md` |
| Approved decisions and amendments (wins over the spec where they differ) | `docs/DECISIONS.md` |
| Page requirements | `docs/PAGE_SPECIFICATIONS.md` |
| Code structure, sync, security, deployment | `docs/ARCHITECTURE.md` |
| Data model, migration, backup format | `docs/DATABASE_SCHEMA.md` |
| Workout program (public V1 baseline + V2 model) | `docs/TRAINING_PROGRAM.md` |
| Nutrition rules | `docs/NUTRITION_PROGRAM.md` |
| Recovery / coaching rules | `docs/COACHING_ENGINE.md` |
| Visual design | `docs/DESIGN_SYSTEM.md` |
| External services, verification status | `docs/INTEGRATIONS.md` |
| Requirement → release → tests | `docs/ACCEPTANCE_CRITERIA.md` |
| Releases and milestones | `docs/ROADMAP.md` |
| Current milestone proposal | `docs/M3C_PLAN.md` (M3c synchronization, proposal revised for AUTH-16 with A40–A46, awaiting re-review). M3b: `docs/M3B_PLAN.md` (merged `4078e0c`; review response `docs/M3B_REVIEW_F19_F22.md`). M3 design: `docs/M3_PROPOSAL.md` |
| M1 accessibility review (manual axe outcomes, limitations) | `docs/M1_ACCESSIBILITY_REVIEW.md` |
| What changed | `docs/CHANGELOG.md` |
| Current status for the next session | `docs/HANDOFF.md` |

Markers used throughout the docs: **[UNVERIFIED]** = stated or assumed but not confirmed; **[OPEN]** = decision still needed from the owner.

## Roles

- **Claude Code**: implementation, technical architecture, debugging, automated tests, database, deployment, code maintenance.
- **ChatGPT**: product requirements, training programming, nutrition strategy, recovery methodology, coaching algorithms, performance interpretation, independent technical review.
- **Owner (clutchsolo)**: final approval. Beginner coder — explain technical decisions in plain language.

## Hard rules

1. **Do not change fitness prescriptions** (exercises, sets, reps, rest, RIR, nutrition targets, recovery thresholds) without writing the proposed change in the relevant `docs/` file and getting owner approval. `docs/TRAINING_PROGRAM.md` records what is currently approved.
2. **The repo is public.** Never commit workout/recovery/nutrition records, progress photos, backup JSON files, database dumps, `.env` files, API secrets, Supabase service-role keys or auth details. Personal profile details, calorie/protein targets, bodyweight goals and personal schedule dates belong in private in-app settings (or the git-ignored `private/` folder), never in source code or public docs. Review the full diff for sensitive information before asking to push.
3. **Preserve working functionality.** The existing `index.html` stays live until its replacement passes the acceptance criteria in `docs/ROADMAP.md`. Existing users' `localStorage` data (key `soloVirtus1`) must keep working or be migrated, never silently dropped.
4. **No paid services** and no new external services without explicit owner approval. Target $0/month.
5. **Ask before destructive actions**: force pushes, history rewrites, deleting data/branches, changing the `localStorage` key, database drops.
6. **Branches**: substantial changes go on a feature branch. Small, understandable commits. Never push untested changes to `main` (main = production via GitHub Pages).
7. **Test before deploying.** Browser tests: `python -m pip install -r tests/requirements.txt` (in a venv), then `python -m pytest tests -p no:playwright`. They drive the installed Microsoft Edge (`BROWSER_CHANNEL=chrome` for Chrome). `tests/test_baseline.py` must keep passing. Record what was tested in `docs/HANDOFF.md`.
8. **No production Supabase configuration** until the owner approves it.
9. **Secrets**: any future AI API call goes through a backend (e.g. a serverless function); never ship secret keys to the browser. A Supabase *anon* key is public by design and is only safe with row-level security enabled on every table.
10. **Health framing**: recovery output is rule-based guidance, not a clinically validated measurement. Never escalate training load based on wearable metrics alone. Pain/illness is handled separately and always overrides.
11. **Private owner configuration stays outside the repo.** This includes the owner profile, the personalized program, meal templates, the hydration target and the personalized mockups. It lives in the owner's private directory **outside the repo folder** (git-ignore rules remain as a safety net), and reaches the app only through private import or settings. Tests use synthetic fixtures only.
12. **Traceability**: tests and PRs cite requirement IDs (`MASTER_SPEC.md`) and decision IDs (`DECISIONS.md`). New approvals are added to `DECISIONS.md`; never silently rewrite requirements.
13. **Verify before relying**: check external-service capabilities, limits and terms against official documentation, and label anything unconfirmed **[UNVERIFIED]**. Never fabricate wearable metrics or claim untested results (including physical-device tests the owner hasn't confirmed).

## End-of-session duty

Update `docs/HANDOFF.md` (progress, decisions, open issues, tests run, next steps) and add an entry to `docs/CHANGELOG.md`.
