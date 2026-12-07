# Handoff

_Last updated: 2026-12-07 by Claude Code (V1.1 release candidate)._

## Current progress

| Item | State |
|---|---|
| Docs (revised roadmap, V1.2 plan, privacy review) | Committed on `docs/project-foundation` |
| V1.1 stabilization | Implemented + tested on `fix/v1.1-stabilization` (branched from the docs branch) |
| Owner local acceptance | 9/9 checks passed with fictional data (no real records logged yet) |
| Push / PR | Authorized: branch pushed, PR to `main` opened for ChatGPT review. **Not merged, not deployed.** |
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
10. **Setup reminder**: Today and Workout show "Setup needed" when the selected date is outside every training phase (or none exist). Settings has an opt-out: "Don't warn about dates outside my training phases". Today also lists missing calorie/protein targets and milestone.
11. **Photo migration hardening**: ids derived from photo content (`legacy-<FNV hash>-<length>`), so re-running after an interruption, or with reordered data, overwrites instead of duplicating. If IndexedDB is unavailable, legacy photos stay in localStorage and remain visible.
12. **Restore undo is a swap**: Undo stores the current version before switching back, and the button becomes "Redo last restore", so nothing added after a restore is lost.
13. **Review fix: backup completeness.** `photosReady` holds the IndexedDB load. `backup()`, `addPhoto()`, `delPhoto()` and `restore()` await it. If photo storage failed, export asks for confirmation and says the backup will not include device photos. `idb()` rejects after 8 s or when the open is blocked.
14. **Review fix: two-step restore/undo commit** (`swapIn()` / `promote()`). (1) Write `meta.pending = {snapshot of current records, appliesTo: hash(new records JSON), state}`. (2) Save the new records to localStorage. (3) `promote()` moves pending into `preRestore`/`restoreState`. If step 2 fails, pending is deleted and nothing else changes. If the tab closes between steps, the next load runs `promote()`: it activates pending only if the saved records' hash matches `appliesTo`, and otherwise discards it.

## Owner actions after deploying V1.1 ⚠

- **Enter the training phases in Settings.** The app shows a "Setup needed" reminder for any date outside your phases. After your last phase ends, either add an open-ended "Full gym" phase (start date only, Full volume) or tick "Don't warn about dates outside my training phases". The values are in `private/OWNER_PROFILE.md` (git-ignored, on this PC only).
- Enter the bodyweight milestone in Settings → Targets. Calorie/protein targets already saved in the browser are kept. If they show "—", re-enter them.
- Export a fresh backup.

## Tests completed

- **Browser suite** (`tests/`, pytest + Playwright on installed Edge, 390×844 viewport): **38/38 pass** on the release candidate (re-run after the review fixes).
  - Baseline (12): workout logging, previous performance, Wednesday run, nutrition quick/custom/remove, recovery reduce + pain, running, bodyweight/history, timer, export, restore, coaching check-in. **12/12 also pass on the original app.**
  - Stabilization (20): the original 16 (14 of which fail on V1.0, confirming the bugs) plus 4 release-prep tests (setup reminder, interrupted migration without duplicates, legacy photos kept when IndexedDB is blocked, reversible undo) and 6 review regression tests: export while photos are still loading, export warning when photos are unavailable, date outside all phases, failed restore keeps records and undo state, failed undo keeps state, interrupted restore resolved on the next load. All 6 fail on the reviewed commit `29b5a9e`. The failed-undo test fails there only because that version showed no message (its data handling was already safe). The 6 pass on the fix in 3 consecutive runs.
- **Bug confirmations on the original app**: the gap-in-sets crash (`Cannot read properties of null (reading 'done')`). After 12 large photos, a meal logged next was lost on reload.
- **Plan equivalence** (re-run on the release candidate): with the owner's phases entered, `plan()` gave identical output on V1.0 and V1.1 for **11,616 cases** (121 dates from 2026-11-01 to 2027-03-01 × 96 scenarios: recovery states, equipment overrides, dumbbells, session overrides). The script is kept outside the repo because it contains private dates.
- Exercise tables and predefined meals are byte-identical to V1.0 (hash compared).
- A Settings screenshot at phone width was checked visually.
- **Not done**: testing on the owner's actual phone with real data, Safari/iOS, and a real storage quota on a phone.

## Unresolved issues / decisions

- **Git history** on GitHub still contains the old hard-coded targets, milestone and phase dates (commits `501134a`, `e3dfa81`). Removing them requires rewriting history with a force push, which is destructive. Recommendation: accept it, since they aren't highly sensitive. **[Owner decision]**
- The predefined meal names and values are still in the code. They move to user data in V1.2. **[Owner decision]**
- Recovery flags count correlated metrics (readiness, HRV, sleep) separately. Unchanged pending ChatGPT's V1.3 spec.
- Node.js is not installed on this PC. It's needed for V1.2.
- Supabase free-tier terms (pausing, limits) need checking before the project is created.
- Only the `fix/v1.1-stabilization` PR is needed: it contains the docs commit too.
- GitHub CLI was installed and authenticated (`gh`) on 2026-12-07; the PR was opened with it.

## Deployment (after final approval)

1. Merge the PR into `main` on GitHub ("Create a merge commit"). GitHub Pages redeploys `main` automatically, usually within a few minutes.
2. Open https://clutchsolo.github.io/solo-virtus/ on the phone and hard-refresh. Check that the "Setup needed" card appears.
3. Enter the phases and targets in Settings, then export a backup.

## Rollback

- On GitHub, open the merged PR and click **Revert**, then merge the revert PR. Pages redeploys the previous version.
- Data stays safe on rollback: V1.0 reads the same localStorage key and ignores the new `settings` field. Photos moved to IndexedDB would not show in V1.0, but they are not deleted and reappear when V1.1 returns. Export a backup before rolling back.

## Recommended next steps

1. ChatGPT reviews the PR; owner gives final approval; merge and deploy as above.
2. Next assignment: V1.2 scaffold (install Node LTS; Vite + React + TS + Tailwind project in a `app/` folder; Dexie schema; legacy importer with parity tests). Use the Supabase local stack only, with no production project yet.
