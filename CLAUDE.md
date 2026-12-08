# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**Shared project rules live in `AGENTS.md` — read it first; it takes precedence over this file.**

@AGENTS.md

## Claude-specific notes

- Claude Code owns implementation, architecture, tests, database and deployment (see roles in `AGENTS.md`). Do not edit approved prescriptions in `docs/TRAINING_PROGRAM.md` / `docs/NUTRITION_PROGRAM.md` / `docs/COACHING_ENGINE.md` without owner approval.
- Start each session by reading `docs/HANDOFF.md`; end it by updating `docs/HANDOFF.md` and `docs/CHANGELOG.md`.
- V2 work happens only in `app/` (M1 shell; commands in `app/README.md`: `npm ci`, `npm run dev|build|lint|typecheck|test|test:e2e|size`, run inside `app/`; Node is installed in `C:/Program Files/nodejs`) and must never write V1 storage (`soloVirtus1`, IndexedDB `soloVirtus`). Dev servers bind to `127.0.0.1`.
- Before any push, scan the full diff. Private owner material lives **outside the repo** in `~/Documents/solo-virtus-private/` (specification, backups, artwork, training matrix, reconciliation records). Never copy it into the repo. The defensive `.gitignore` rules (`private/`, `solo-virtus-*`) stay. Never `git add -A` blindly.

## Running the current app

`index.html` is a single self-contained file (inline CSS + vanilla JS, no build, no dependencies). Open it in a browser, or serve the folder: `python -m http.server 8000` → http://localhost:8000. Production = whatever is on `main` (GitHub Pages).

Tests (Windows, from repo root; Node is not installed):

```
python -m venv .venv
.venv/Scripts/python -m pip install -r tests/requirements.txt
.venv/Scripts/python -m pytest tests -p no:playwright          # all
.venv/Scripts/python -m pytest tests -p no:playwright -k restore  # by name
```

To run the suite against another copy of the app (e.g. the original from `main`), set `APP_DIR` to the folder containing that `index.html`.

## Working in index.html

The file is written in a dense, minified style; keep edits in that style rather than reformatting it. Key mechanics (full detail in `docs/ARCHITECTURE.md`):

- Global `db` persisted to `localStorage['soloVirtus1']` via `save()`. Shape is documented in `docs/DATABASE_SCHEMA.md`; renaming keys breaks saved data and backup restore.
- `day()` returns the record for the date in `#date`; `update(fn)` = mutate day → `save()` → `render()`. `render()` rebuilds `#nav`/`#view` from the global `tab`.
- Inline `onclick`/`onchange` handlers call globals, so helpers must stay global. Reuse `$`, `esc` (escape all user text) and `today()`.
- Adding a tab means editing both the tab-name array in `render()` and adding an `if(tab==='X')h=...` block.
- `plan()` holds all programming logic; training phases come from `db.settings.phases` (private user settings — never hard-code dates or personal targets).
- Photos live in IndexedDB (`soloVirtus` → `photos`), not in `db`; backup export/restore merge them back into the V1 JSON shape. `restore()` must go through `clean()`.
- `day()` is read-only; use `day(1)` (via `update`/`setlog`) only when the user actually records something, so browsing doesn't create empty records.
- Logged sets are keyed by exercise **name**; renaming an exercise detaches its history.
