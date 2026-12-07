# Architecture

Sections: §1 current prototype · §2 audit · §3 approved stack · §4 V1.2 application structure · §5 sync, offline and auth · §6 deployment, PWA, testing, rollback. Data model details are in `DATABASE_SCHEMA.md`.

## 1. Current: standalone prototype (`index.html`)

One file: inline CSS + vanilla JS, no dependencies or build. Deployed by GitHub Pages from `main`.

```
#date ──► day()        read-only: existing record or a throwaway blank (V1.1)
          day(1)       creates the record — only called from user actions
user action ──► update(fn): fn(day(1)) → save() → render()
                                       │            │
            localStorage['soloVirtus1'] (records + settings)    rebuilds #nav/#view for global `tab`
            IndexedDB 'soloVirtus' (photos, undo copy)  — V1.1
```

- `plan()` builds the session from weekday, per-day overrides, the first matching **training phase** in `db.settings.phases` (V1.1), and recovery flags.
- `save()` failures show a persistent `#warn` banner with an export button; if stored data couldn't be parsed at startup, saving is paused (`blocked`) so the unreadable data is never overwritten.
- Backup: export merges `db` + IndexedDB photos into the original JSON shape. Restore runs `clean()` (validate + normalize), keeps an undo copy in IndexedDB, merges photos.
- Tests: `tests/` (pytest + Playwright, drives installed Edge/Chrome).

## 2. Audit findings

Severity **H/M/L**. Status after V1.1 in the last column.

| # | Sev | Finding | V1.1 |
|---|---|---|---|
| A1 | H | Photos stored in localStorage (~5 MB quota); once full, every save fails. | Fixed — photos in IndexedDB |
| A2 | H | All data in one browser only; eviction / device loss = data loss without a backup. | Mitigated (banner + export); solved by V1.2 sync |
| A3 | M | Phase dates hard-coded. | Fixed — Settings |
| A4 | M | Restore accepted malformed/crafted backups (crash, unescaped values). | Fixed — `clean()` |
| A5 | M | RHR, baseline, sleep score collected but unused; readiness, HRV and sleep counted as independent flags although correlated. | Not changed (prescription) → V1.3 |
| A6 | M | Viewing a date created empty history records. | Fixed |
| A7 | L | Cleared date field → "undefined" headings. | Fixed |
| A8 | L | Sets keyed by exercise name (rename orphans history; gym/home variants share history). | → V1.2 stable IDs |
| A9 | L | Reduced-volume days hide logged sets beyond set 2. | → V1.2 |
| A10 | L | Targets accepted 0/empty. | Fixed |
| A11 | L | Not installable/offline. | → V1.2 |
| A12 | L | Timer has no sound/vibration. | → V1.3 |
| A15 | M | **Confirmed crash**: logging a later set before an earlier one stores `null` gaps; on reload, the next session's "Last logged" lookup throws and the Workout tab is blank. | Fixed |
| A16 | H | If stored JSON is unreadable, the app starts empty and the next save **overwrites** the original data. | Fixed — saving paused + raw download |
| A17 | M | Personal targets, milestone and phase dates hard-coded in public source. | Removed from current source; still in git history (see HANDOFF) |

## 3. Approved stack (2026-12-07)

| Piece | Choice |
|---|---|
| UI | React 18 + TypeScript (strict) + Vite + Tailwind CSS |
| Routing | Hash router (GitHub Pages has no server rewrites) |
| Local data | IndexedDB via Dexie |
| Cloud | Supabase free tier: Auth, Postgres with RLS, private Storage bucket |
| Hosting | GitHub Pages via GitHub Actions |
| PWA | `vite-plugin-pwa` (Workbox) |
| Tests | Vitest (unit/domain), Playwright (e2e), Supabase CLI local stack for RLS tests |
| Tooling prerequisite | Node.js LTS must be installed on the owner's PC (not present today) |

Free-tier caveat **[UNVERIFIED — check current Supabase terms before creating the project]**: inactive free projects are paused after about a week and have size limits. Local-first design means the app keeps working while paused; sync resumes when the project is restored.

## 4. V1.2 application structure

```
src/
  domain/       pure TS, no React/IO: plan engine, phase resolution, recovery rules, progression, nutrition math
  config/       default program definition as data (exercise catalogue, slots, rest, RIR) — no personal values
  data/
    db.ts       Dexie schema + versioned migrations
    repo/*.ts   typed repositories; every write goes through here (stamps ids, timestamps, outbox)
    sync/       outbox push, pull, conflict resolution, photo upload queue
    legacy/     importer for localStorage 'soloVirtus1' and V1 backup files
  auth/         Supabase client, session handling, owner gate
  features/     today, workout, nutrition, recovery, running, progress, settings
  ui/           design-system components (tokens from DESIGN_SYSTEM.md)
  pwa/          service worker registration, update prompt
```

Rules: UI never touches IndexedDB or Supabase directly; domain functions are pure and unit-tested; personal values exist only as user data.

## 5. Sync, offline and authentication

### Identity
- Every record has a client-generated **UUID v7** id (time-sortable) created at the moment of the user action. The same id is used locally and in Postgres → retries can never duplicate rows.
- Natural-key uniqueness where a record is "one per day": `unique(user_id, date)` on `recovery_checkins`, `bodyweights`, `workout_sessions(user_id, date, session_slot)`. Upserts use these keys so two devices creating the same day merge into one row.
- Set logs: `unique(session_id, exercise_id, set_no)`.

### Offline write queue (outbox)
1. Repository write = one Dexie transaction: update the record table **and** append `{op_id, table, record_id, op: upsert|delete, payload, base_version, created_at}` to `outbox`.
2. Sync worker runs on app start, on `online`, on visibility change and every 60 s while visible. It pushes outbox entries in order, in batches, via `upsert(..., { onConflict: 'id' })`.
3. On success, entry removed and the record's `server_version`/`synced_at` updated. On network failure: exponential backoff (max 5 min). On 4xx validation error: entry moved to `outbox_failed` and shown in Settings → Sync (never silently dropped).
4. Deletes are soft (`deleted_at`) so they propagate; hard purge after 30 days once synced everywhere.

### Pull
- Each table pulled with `updated_at > last_pulled_at[table]` (server timestamp set by trigger, not client clock), paged.
- Pulled rows applied unless the local row has a pending outbox entry (local unsynced change wins until pushed, then conflict rules apply).

### Conflict resolution
- Default: **last-writer-wins per row** using server `updated_at` plus a per-row `version` integer incremented by trigger. Push includes `base_version`; if server `version` > `base_version`, the server copy is newer → apply field-level merge:
  - Append-only collections (set logs, food entries, activities, photos) are separate rows, so concurrent additions never conflict.
  - Scalar edits to the same row: newer `updated_at` wins; the losing version is saved to `conflict_log` (viewable in Settings) — nothing is silently lost.
- Single user, so true conflicts are rare (two devices editing the same set offline).

### Authentication and owner-only access
- Supabase email magic link (or email + password) — free. **Sign-ups disabled** in the dashboard after the owner account exists.
- Additional gate: `owner` table holding the owner's `auth.uid()`; RLS policies also require `auth.uid()` to be the owner (defence if sign-ups are accidentally re-enabled).
- Only the publishable/anon key ships in the client (public by design). Service-role key never in the repo, client, or CI logs.
- Session stored by supabase-js in localStorage; sign-out clears local IndexedDB only on explicit "remove data from this device".

### Photos
- Locally: Blob in IndexedDB `photos` table. Cloud: private bucket `progress-photos`, path `{user_id}/{photo_id}.jpg`, uploaded from a queue (resumable on reconnect).
- Display via short-lived signed URLs (e.g. 1 h) or the local Blob if present. Never public URLs.

## 6. Deployment, PWA, testing, rollback

### GitHub Pages + Vite
- `vite.config.ts`: `base: '/solo-virtus/'`. Hash routing avoids 404s on refresh.
- Build-time env vars `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` stored as GitHub Actions variables (not secrets-in-repo). `.env.example` committed with placeholders only.
- Workflow: on PR → lint, typecheck, Vitest, Playwright; on `main` → same, then build and deploy with `actions/deploy-pages`.
- The prototype is copied to `dist/legacy/index.html` so it stays reachable at `/solo-virtus/legacy/` during and after cut-over. Its localStorage stays on the same origin, so the V1.2 importer can read it.

### PWA cache and offline
- Workbox precache of the built assets (content-hashed filenames); navigation fallback to `index.html`.
- `registerType: 'prompt'`: a new version shows "Update available — reload" rather than swapping assets mid-workout. Never auto-reload during an active workout session.
- Supabase API calls are **not** cached by the service worker — offline data comes from IndexedDB, not HTTP cache.
- Manifest: name, icons (192/512, maskable), `start_url: '/solo-virtus/'`, `display: standalone`, theme colors from the design system.
- On first run request `navigator.storage.persist()`.

### Testing
- Unit (Vitest): phase resolution, plan generation parity with V1.1 (golden snapshot generated from the prototype), recovery rules, migrations, importer, conflict merge.
- Integration: Dexie migrations from every prior schema version (fixtures).
- RLS (Supabase local via Docker/CLI): owner can CRUD own rows; a second user gets zero rows and cannot insert with a foreign `user_id`; storage objects under another user's prefix are inaccessible.
- E2E (Playwright): offline create → reconnect → appears on a second browser context; import of V1 backup; install/update prompt.
- No test touches the production Supabase project.

### Release and rollback
- Releases tagged (`v1.1.0`, `v1.2.0`…) on `main`; CHANGELOG updated per release.
- Rollback = redeploy the previous tag via the workflow's manual `workflow_dispatch` input. Database migrations are forward-only and additive within a release (new columns nullable) so the previous frontend still works; destructive migrations only in a later release after the old frontend is retired.
- Data rollback: Supabase free tier has no point-in-time recovery **[UNVERIFIED]** → the app keeps manual JSON export, and a scheduled export reminder.
