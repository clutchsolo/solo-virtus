# Changelog

## Unreleased

### Docs — project foundation (branch `docs/project-foundation`)
- Added `AGENTS.md` (shared AI rules) and `docs/*` (spec, architecture, design, training, nutrition, coaching, schema, roadmap, changelog, handoff); `CLAUDE.md` defers to `AGENTS.md`; expanded `README.md`.
- Revised roadmap per ChatGPT architecture review: V1.1 stabilization, V1.2 permanent architecture with auth + sync, V1.3 performance, V1.4 nutrition, V2.0 AI.
- Detailed V1.2 plan: IndexedDB schema/migrations, Supabase schema, RLS, private storage, offline outbox, conflict resolution, stable ids, legacy migration, backup compatibility, Pages/PWA, testing, rollback.
- Privacy review: personal profile, targets, bodyweight milestone and phase dates removed from public docs.
- `.gitignore` blocks backups, `.env`, `private/`, tooling folders.

## Pre-history
- `index.html` prototype uploaded (commits `501134a`, `e3dfa81`).
