# Handoff

_Last updated: 2026-12-07 by Claude Code._

## Current progress

| Item | State |
|---|---|
| Docs (revised roadmap, V1.2 plan, privacy review) | Committed on `docs/project-foundation` |
| V1.1 stabilization | Implemented + tested on `fix/v1.1-stabilization` (branched from the docs branch) |
| Push / deploy | **Not done** — awaiting owner approval. Live site unchanged. |
| Supabase | Not configured (plan only) |

## V1.1 changes (`index.html`)

1. **Photos → IndexedDB** (`soloVirtus` DB, `photos` store). Existing photos in localStorage are copied automatically and removed from localStorage only after the copy succeeds; the copy uses deterministic ids, so repeating it never duplicates.
2. **Storage failures**: persistent red banner with "Export backup"; changes stay in the open tab; the browser warns before closing while the banner is visible.
3. **Unreadable saved data**: the app no longer starts empty and overwrites it. Saving pauses and a "Download raw data" button appears.
4. **Restore**: `clean()` validates and normalizes every field (numbers, dates, booleans, image data URLs only). A bad file changes nothing and explains why. A valid restore keeps an undo copy ("Undo last restore") and merges photos instead of deleting them. Invalid date keys are skipped and the count is shown before you confirm.
5. **No empty records**: `day()` is read-only and `day(1)` creates. Old empty records are hidden from history (not deleted).
6. **Crash fix**: gaps in logged sets (`null`) no longer break the Workout tab.
7. **Configurable training phases**: Settings → Training phases (name, start, end, equipment, volume). Replaces the hard-coded dates.
8. **Privacy**: no calorie/protein defaults, the bodyweight milestone is now a setting, and no phase dates remain in the code.
9. A cleared date field falls back to today; history links escape their date keys.

## Owner actions after deploying V1.1 ⚠

- **Enter the training phases in Settings right away.** Until then every date uses the full gym program, including the current reduced-volume week. The values are in `private/OWNER_PROFILE.md` (git-ignored, on this PC only).
- Enter the bodyweight milestone in Settings → Targets. Calorie/protein targets already saved in the browser are kept. If they show "—", re-enter them.
- Export a fresh backup.

## Tests completed

- **Browser suite** (`tests/`, pytest + Playwright on installed Edge, 390×844 viewport): **28/28 pass** on V1.1.
  - Baseline (12): workout logging, previous performance, Wednesday run, nutrition quick/custom/remove, recovery reduce + pain, running, bodyweight/history, timer, export, restore, coaching check-in. **12/12 also pass on the original app.**
  - Stabilization (16): **14 fail on the original app and pass on V1.1**, which confirms the bugs and the fixes. The other 2 (photo delete, export→restore round trip with photos) pass on both.
- **Bug confirmations on the original app**: the gap-in-sets crash (`Cannot read properties of null (reading 'done')`). After 12 large photos, a meal logged next was lost on reload.
- **Plan equivalence**: with the owner's phases entered, `plan()` gave identical output on V1.0 and V1.1 for **11,616 cases** (121 dates from 2026-11-01 to 2027-03-01 × 96 scenarios: recovery states, equipment overrides, dumbbells, session overrides). The script is kept outside the repo because it contains private dates.
- Exercise tables and predefined meals are byte-identical to V1.0 (hash compared).
- A Settings screenshot at phone width was checked visually.
- **Not done**: testing on the owner's actual phone with real data, Safari/iOS, and a real storage quota on a phone.

## Unresolved issues / decisions

- **Git history** on GitHub still contains the old hard-coded targets, milestone and phase dates (commits `501134a`, `e3dfa81`). Removing them requires rewriting history with a force push, which is destructive. Recommendation: accept it, since they aren't highly sensitive. **[Owner decision]**
- The predefined meal names and values are still in the code. They move to user data in V1.2. **[Owner decision]**
- Recovery flags count correlated metrics (readiness, HRV, sleep) separately. Unchanged pending ChatGPT's V1.3 spec.
- Node.js is not installed on this PC. It's needed for V1.2.
- Supabase free-tier terms (pausing, limits) need checking before the project is created.
- Merge order: `docs/project-foundation` → `main`, then `fix/v1.1-stabilization` → `main` (or merge the app branch alone, since it contains both).

## Recommended next steps

1. Owner: review the diff (`git log main..fix/v1.1-stabilization`, `git diff main fix/v1.1-stabilization`).
2. Owner: test V1.1 locally with real data. Run `python -m http.server 8000` and open http://localhost:8000. This is a different web address from the live site, so its storage starts empty. Restore your exported backup there, check it, and then enter the phases.
3. On approval: push both branches, merge to `main`, wait for GitHub Pages to deploy, enter phases on the phone, and export a backup.
4. Next assignment: V1.2 scaffold (install Node LTS; Vite + React + TS + Tailwind project in a `app/` folder; Dexie schema; legacy importer with parity tests). Use the Supabase local stack only, with no production project yet.
