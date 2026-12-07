# AGENTS.md — Shared instructions for AI assistants

These rules apply to every AI assistant working on SOLO Virtus (Claude Code, ChatGPT, others). Tool-specific files such as `CLAUDE.md` refer back here and must not contradict it.

## Project in one paragraph

SOLO Virtus is a personal hybrid-athlete app (training, nutrition, recovery, progress) for **one user**. The current production app is the standalone prototype `index.html`, served by GitHub Pages at https://clutchsolo.github.io/solo-virtus/. The permanent React/TypeScript/IndexedDB/Supabase architecture (V1.2) is approved; see `docs/ROADMAP.md` for the release plan (V1.1 stabilization → V1.2 architecture + sync → V1.3 performance → V1.4 nutrition → V2.0 AI).

## Where things are documented

| Topic | File |
|---|---|
| Requirements (source of truth) | `docs/MASTER_SPEC.md` |
| Code structure, current + target | `docs/ARCHITECTURE.md` |
| Data model, current + proposed | `docs/DATABASE_SCHEMA.md` |
| Workout prescriptions | `docs/TRAINING_PROGRAM.md` |
| Nutrition targets and meals | `docs/NUTRITION_PROGRAM.md` |
| Recovery / coaching rules | `docs/COACHING_ENGINE.md` |
| Visual design | `docs/DESIGN_SYSTEM.md` |
| Phases and acceptance criteria | `docs/ROADMAP.md` |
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

## End-of-session duty

Update `docs/HANDOFF.md` (progress, decisions, open issues, tests run, next steps) and add an entry to `docs/CHANGELOG.md`.
