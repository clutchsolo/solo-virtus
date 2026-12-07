# Changelog

## Unreleased

### V1.1 — stabilization (branch `fix/v1.1-stabilization`)
- Progress photos moved from localStorage to IndexedDB with automatic, idempotent migration (fixes all saving failing once photos fill the quota).
- Persistent storage-failure banner with export; unreadable saved data is never overwritten (raw download offered).
- Backup restore validates and normalizes all fields, rejects bad files without changes, keeps an undo copy, and merges photos.
- Browsing dates no longer creates empty records; empty records hidden from history.
- Fixed Workout tab crash when a set was logged before an earlier set.
- Training phases configurable in Settings (replaces hard-coded dates); no personal targets or milestone in code.
- Cleared date field falls back to today.
- Browser test suite: 12 baseline + 20 stabilization tests.
- Release preparation: prominent "Setup needed" reminder on Today/Workout when no training phases are set (with an explicit opt-out) and when calorie/protein targets or the bodyweight milestone are missing.
- Photo migration ids are now content-based, so an interrupted or repeated migration never duplicates photos; malformed legacy entries are left in place rather than dropped.
- Undo of a restore is now reversible (Undo ⇄ Redo): the version being replaced is always kept, so changes made after a restore cannot be lost by undoing.

### Docs — project foundation (branch `docs/project-foundation`)
- Added `AGENTS.md` (shared AI rules) and `docs/*` (spec, architecture, design, training, nutrition, coaching, schema, roadmap, changelog, handoff); `CLAUDE.md` defers to `AGENTS.md`; expanded `README.md`.
- Revised roadmap per ChatGPT architecture review: V1.1 stabilization, V1.2 permanent architecture with auth + sync, V1.3 performance, V1.4 nutrition, V2.0 AI.
- Detailed V1.2 plan: IndexedDB schema/migrations, Supabase schema, RLS, private storage, offline outbox, conflict resolution, stable ids, legacy migration, backup compatibility, Pages/PWA, testing, rollback.
- Privacy review: personal profile, targets, bodyweight milestone and phase dates removed from public docs.
- `.gitignore` blocks backups, `.env`, `private/`, tooling folders.

## Pre-history
- `index.html` prototype uploaded (commits `501134a`, `e3dfa81`).
