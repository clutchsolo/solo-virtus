# Architecture

Status labels: **[CURRENT]** = running in production; **[APPROVED]** = approved design (see `DECISIONS.md`); **[PROPOSED]** = design to be proven by the tests of the named milestone; **[UNVERIFIED]** = not yet confirmed.

Sections:
- §1 Current production app (V1.1)
- §2 Audit findings
- §3 Approved stack
- §4 V2 application structure
- §5 Synchronization (lossless)
- §6 Authentication, offline and sign-out security
- §7 Private photos
- §8 Backup and restore
- §9 PWA, hosting and deployment
- §10 Migration and rollback
- §11 Testing

Data model: `DATABASE_SCHEMA.md`.

## 1. Current production app: V1.1 `index.html` [CURRENT]

One file: inline CSS + vanilla JS, no dependencies or build. GitHub Pages serves `main` (repo root, "deploy from branch"). V1.1 was released 2026-12-07 (merge `bca168e`).

```
#date ──► day()        read-only: existing record or a throwaway blank
          day(1)       creates the record — only from user actions
user action ──► update(fn): fn(day(1)) → save() → render()
   localStorage['soloVirtus1']  records + settings (phases, targets, noPhases)
   IndexedDB 'soloVirtus' v1    photos; meta: pending / preRestore / restoreState / unreadableData
```

- `plan()` combines the weekday, per-day overrides, the first matching phase in `db.settings.phases`, and the recovery flags (recovery-v1).
- **Storage errors.** `save()` failures show a persistent banner with an export button. If stored data can't be parsed at startup, saving pauses so the unreadable data is never overwritten.
- **Photo loading.** `photosReady` is the IndexedDB load. Export, photo add/delete and restore all wait for it. If photo storage fails, export says so explicitly.
- **Restore and undo** use a two-step commit (`swapIn`/`promote`):
  1. Store the new undo state as `meta.pending`.
  2. Save the records.
  3. Promote `pending` to the active undo state.
  - An interrupted run is resolved on the next load by comparing a hash of the saved records.
- **Tests:** `tests/` (pytest + Playwright on installed Edge). 38 tests.

## 2. Audit findings (V1.0 → V1.1)

| # | Sev | Finding | Status |
|---|---|---|---|
| A1 | H | Photos in localStorage filled the quota; every later save failed | Fixed V1.1 |
| A2 | H | All data in one browser only | Mitigated (banner + export); solved by V1.2 sync |
| A3 | M | Phase dates hard-coded | Fixed V1.1 |
| A4 | M | Restore accepted malformed backups | Fixed V1.1 (`clean()`) |
| A5 | M | RHR, baseline and sleep score unused; correlated signals counted separately | Unchanged (approved rule) → recovery-v2, V1.3 |
| A6 | M | Viewing a date created empty records | Fixed V1.1 |
| A7 | L | Cleared date field → "undefined" | Fixed V1.1 |
| A8 | L | Sets keyed by exercise name | → V1.2 stable ids |
| A9 | L | Reduced-volume days hide logged sets beyond set 2 | → V1.2 |
| A10 | L | Targets accepted 0/empty | Fixed V1.1 |
| A11 | L | Not installable/offline | → V1.2 |
| A12 | L | Timer has no sound/vibration | → V1.2 (TR2, where supported) |
| A15 | M | Crash when a later set was logged before an earlier one | Fixed V1.1 |
| A16 | H | Unreadable stored data overwritten on next save | Fixed V1.1 |
| A17 | M | Personal values hard-coded in public source | Removed from source; still in early git history (owner accepted) |

## 3. Approved stack

| Piece | Choice |
|---|---|
| UI | React (current stable major, pinned) + TypeScript strict + Vite + Tailwind CSS |
| Routing | Hash routing (GitHub Pages has no rewrites) |
| Local data | IndexedDB via Dexie, account-specific database (§6) |
| Validation | One schema library (zod; valibot if bundle budget requires) shared by import, restore, coaching proposals and RPC payloads |
| Cloud | Supabase: Auth (email + password, D5), Postgres with RLS, private Storage. No server code in V1.2; Edge Functions only when a secret is needed (Garmin V1.3, AI V2.0) |
| Hosting | GitHub Pages; GitHub Actions deploy approved in principle (D17), final approval at M7 |
| PWA | `vite-plugin-pwa` (Workbox), prompt-to-update |
| Tests | Vitest (+ fake-indexeddb), Playwright (Node, installed Edge channel), Supabase local stack or free dev project for RLS/sync (D12) |
| Other libraries | `uuid` (v7 new records, v5 legacy import ids), `fflate` (ZIP), `lucide-react` + in-house `DoubleFlowIcon`, self-hosted fonts |

## 4. V2 application structure [APPROVED in principle; created from M1]

```
app/                          isolated V2 project; V1 index.html at repo root untouched
  src/
    domain/                   pure TypeScript, no React or I/O
      units/ program/ schedule/ coaching/ recovery/ nutrition/ progress/ backup/
    data/
      db.ts                   Dexie schema + versioned migrations
      repo/                   the only write path (ids, timestamps, revision, outbox in one transaction)
      sync/                   push, change-feed pull, reconciliation, conflict queue, photo upload queue
      legacy/                 V1 importer + import ledger
    auth/                     session, sign-out lock/erase
    pages/                    today train fuel recover progress coach schedule settings
    ui/                       tokens, components, icons, artwork slots
    pwa/                      service worker registration, update prompt
  supabase/                   SQL migrations, policies, RPCs, synthetic seed, tests
```

Rules:
- UI never touches IndexedDB or Supabase directly.
- Domain functions are pure and unit-tested.
- No owner data in source.
- Dev servers bind to `127.0.0.1`.

### 4.1 Local database lifecycle (M2a; A15, A23)
- **Profile registry:** a dedicated IndexedDB database `sv2-registry` (AUTH-5 F2; cross-tab atomic), with one database per profile, `sv2-p-<profileId>` (O-1).
  - Each profile has `boundUserId` (null until M3).
  - **No automatic binding (A15).**
- **Open states:**
  - `ready`;
  - `update-required` (database newer than the app; no read-only fallback is promised);
  - `blocked` (another tab holds an older connection during an upgrade);
  - `closed-by-other-tab` (on `versionchange`);
  - `error`.

  **An incompatible database is never reset, deleted or overwritten automatically.**
- **Upgrades** run in IndexedDB's version-change transaction. A failed or interrupted upgrade leaves the previous version intact.

## 5. Synchronization [APPROVED design, AUTH-11; to be proven by M3 tests] (A3)

> **Refined by AUTH-11 (A25–A34).** The binding version is `M3_PROPOSAL.md` §10. Where this section is less precise, §10 wins.

### 5.1 Goals
- No update is ever skipped. Duplicates are harmless.
- Conflicts are detected on the server, never decided by client clocks.
- Nothing is discarded silently.

### 5.2 Write path (push)
1. **Local write.** A user action runs one Dexie transaction that writes the record **and** an outbox entry `{op_id, table, id, op, payload, base_revision}`. `op_id` is a UUID and is the idempotency key.
2. **Push.** Outbox entries are sent in order, in batches, to the RPC `apply_changes(ops)`. All writes go through this RPC; there are no direct table writes (§5.8).
3. **Server processing, per op:**
   - If `processed_ops(owner_id, op_id)` exists, return the stored result. Duplicate requests are no-ops.
   - Otherwise, inside a savepoint, compare-and-set: apply only if the current `revision = base_revision`, or the row doesn't exist and `base_revision` is null.
   - On success, the trigger sets `revision = revision + 1`, `updated_at = now()` and `txid = pg_current_xact_id()`. The result `{op_id, status: applied, revision}` is stored in `processed_ops`.
   - On mismatch, return `{status: conflict, server_row}` and apply nothing.
4. **Client handling.**
   - Results are matched by `op_id`, so **out-of-order responses** don't matter.
   - The local `server_revision` only moves forward (`max(known, returned)`).
   - An outbox entry is removed only after an `applied` or `conflict` result has been recorded locally.
   - **Interrupted pushes** are simply retried with the same `op_id`s.
   - At most one in-flight op per record.
5. **Retry policy.** Network errors use exponential backoff up to 5 min. Validation errors move the entry to `outbox_failed`, shown in Settings → Sync.

### 5.3 Read path: transaction-watermark state feed (pull; A25)

Every synced row carries `txid xid8`: the ID of the transaction that last wrote it, set by a trigger.

- **Watermark.** The server computes `W = pg_snapshot_xmin(pg_current_snapshot())`. Every transaction with an ID below `W` has finished (committed or aborted), so its rows are visible now. Any transaction still in flight, or started later, has an ID ≥ `W`.
- **Pull.** `pull_changes(since, W, after_key, limit)` returns the owner's rows with `since ≤ txid < W`, ordered by the key `(txid, table, id)`, in pages.
  - `W` is fixed for the whole pull session, so pagination is stable.
  - The client stores `cursor = W` only after **all** pages have been applied, each page in one local transaction.
- **Why nothing is missed.** A transaction that hadn't committed when `W` was taken has an ID ≥ `W`, so the next pull (from `since = W`) returns its rows.
  - A row updated again during paging gets a new `txid` ≥ `W` and is fetched next time.
  - Applying rows is idempotent (by `revision`), so seeing a row twice is harmless.
  - Unlike a sequence number assigned *before* commit, a missing row can only arrive later, never be skipped.
- **Caveats** (covered by the M3 tests):
  - A long-running transaction anywhere on the database holds `W` back. That delays sync but never loses data. All app writes are short RPCs.
  - `xid8` is 64-bit, so there's no wraparound.
  - Requires PostgreSQL ≥ 13. Supabase runs newer versions **[UNVERIFIED for the owner project until M3]**.
- **Optional real-time.** Supabase Realtime may be added later only as a "something changed, pull now" hint. It is never the source of truth, because messages sent while a device is offline are not replayed.
- **Pull while unpushed (A30).** A pulled row that has a pending local outbox entry doesn't overwrite the local row, but it is **never skipped**: it's stored durably (deferred or conflict store, both versions) in the same transaction as the page, before the cursor moves. Applying remote rows creates no outbox entries.

### 5.4 Conflicts

| Case | Handling |
|---|---|
| Concurrent edit of the same row | Server rejects the stale write. The client stores both versions in `conflict_log` and shows a review item. Settings/preferences: decided by server revisions and per-field rules, never by client clocks; the other value is kept in the log. |
| Separate additions (sets, meal logs, activities, photos) | Separate rows, so they never conflict |
| **Edit vs delete** | Delete is a soft delete (`deleted_at`) with `base_revision`. Either order produces a conflict. For protected data (completed sessions, sets, photos) the default is to keep the data and ask; it is never silently resolved by deleting. |
| Completed sessions | Immutable except through an explicit owner edit (audited) |

### 5.5 Tombstones, long-offline devices and full reconciliation
- **Tombstones** (`deleted_at`) are kept **indefinitely during M3** (O3-7). The purge rules below apply only if purging is approved later.
- **Purging.** A tombstone is purged only after it is older than the retention period **and** every registered device's acknowledged cursor is past it. The server records `purge_horizon` per owner.
- **Long-offline device:**
  1. If its `cursor < purge_horizon`, or its cursor is lost or corrupt (**cursor recovery**), it runs **full reconciliation**.
  2. First it pushes its outbox as normal, so conflicts are surfaced.
  3. Then it pages through `list_manifest(table)`, which returns `(id, revision, deleted)` for every server row, and compares:
     - server newer → fetch the row;
     - local unsynced → push it;
     - local row was synced before but is missing on the server → a **"missing on server" review queue**, never a silent delete.
  4. Finally it sets `cursor = W` from the start of the manifest pass.
- Reconciliation is idempotent and can be interrupted and restarted.

### 5.6 Devices
`devices(id, owner_id, label, last_cursor, last_seen)`: used for tombstone purging and the Settings sync status.

### 5.7 Offline edits
Offline edits sit in the outbox indefinitely. The UI shows the unsynced count. Nothing expires client-side.

### 5.7a Local-to-sync compatibility (A24)
- **Every local write** (manual edits, imports, restores, undos) is a revisioned write with an outbox op. Deletes are tombstones.
- **So sync can't:**
  - resurrect a row deleted on another device;
  - silently drop a change;
  - transfer rows between accounts.
- **`profile_id` and `owner_id` inside backups are provenance only.** The server always sets `owner_id` from `auth.uid()`.

### 5.8 Privileges (A8)
- **Tables.** Direct `insert/update/delete` on synced tables is **revoked** from `anon` and `authenticated`. `authenticated` keeps `select`, under RLS owner policies.
- **RPCs.** `apply_changes`, `pull_changes` and `list_manifest` are `security definer` with `set search_path = ''`.
  - Each one checks `auth.uid()` against the owner table and **sets `owner_id` server-side**; it never takes it from the payload.
  - Execute permission is granted only to `authenticated` and revoked from `public`/`anon`.
- **Triggers** enforce `revision`/`txid`/`updated_at` even for privileged writes.
- **Tests** use two synthetic accounts. Every RPC and every table, read and write, is checked for cross-owner and anonymous denial.

## 6. Authentication, offline and sign-out security [PROPOSED] (D5, D6, A4)

- **Login.** Email + password, with a persistent session (supabase-js refresh token, `storageKey: 'sv2-auth'`). Account recovery is by password-reset email. Session lifetime, recovery flow and installed-PWA behavior on the owner's phone are verified before production (D5) **[UNVERIFIED]**.
- **Account-specific storage [REFINED by O-1/A15].**
  - Databases are per local profile (`sv2-p-<profileId>`).
  - At M3, a profile is bound to an account **only after explicit owner confirmation**. It's never bound automatically to whichever account signs in first, and existing local records are never uploaded without confirmation.
  - The app then opens only the profiles bound to the authenticated (stored) session.
  - A profile bound to another user id is never opened.
  - Profile isolation is **not encryption**.
- **Ordinary offline use.** A stored session exists, even if its access token has expired. The app opens that account's database and works normally; sync pauses with a banner until the token refreshes. Logging is never blocked.
- **After deliberate sign-out:**
  - The stored session is removed, so the app can't reopen any `sv2-*` database until the user signs in again. Signing in needs a network connection.
  - Two choices:
    - **Sign out:** the data stays on the device, locked to the account.
    - **Sign out and erase this device:** refused while unsynced outbox entries exist. If local-only photos exist, it requires an export or a typed confirmation.
  - Nothing is deleted silently.
- **Honest labelling:** "Data on this device is stored in the browser and is **not encrypted by SOLO Virtus**. Anyone with access to this device's browser profile could read it." Any later app lock (D6) is described as a convenience lock, not encryption.
- **Service worker** (also §9): it caches only the public, content-hashed build files.
  - Supabase API, auth and storage URLs (including signed photo URLs) are **network-only** and never stored in Cache Storage.
  - Photos are kept as Blobs in the account database only.
  - A test lists Cache Storage contents and fails if any Supabase URL is present.

## 7. Private photos [PROPOSED] (A7; scope reduced by D29–D32)
- **Status:** photos are a secondary, optional feature. **Cloud photo sync is deferred, not scheduled.** The sync and storage rules below apply only if it is ever reintroduced. Until then, photos are local-only and included in backups. Existing photo storage and historical photos are kept (D32).
- **Capture (D30).** New photos are re-encoded through a canvas (longest side ≤ 2048 px, JPEG ≈ 0.85; input ≤ 25 MB) with a clear disclosure that the full-resolution original is not kept. Re-encoding also removes EXIF and GPS data and fixes orientation. Stored locally with a SHA-256 checksum. Legacy V1 photos keep their original bytes (O-5).
- **`sync_mode = local` by default.** Upload happens only when the separate photo-sync setting is on **and** the photo is marked for sync. Both are explicit owner actions.
- **Storage.** Private bucket `progress-photos`, path `{owner_id}/{photo_id}.jpg`, owner-only storage policies, size and type limits. Display uses signed URLs with a short expiry (~5 min), fetched into a Blob.
- **Status shown everywhere:** the gallery, the sync status and the backup manifest all distinguish *local-only*, *queued*, *synced* and *failed*.

## 8. Backup and restore [PROPOSED] (D14)
- **Export** produces a `.zip` containing:
  - `manifest.json`: format `solo-virtus-backup`, schema version, app version, export time, per-table counts, photo list with sync mode, SHA-256 per file, and an `incomplete` flag with reasons;
  - `data/<table>.json`;
  - `photos/<id>.<ext>`.
- **Completeness (F12).** After the consistent read, every photo and V1 source is checked against its SHA-256. Unreadable or damaged items are omitted and listed in `manifest.omitted`. The archive is then marked incomplete (`…-INCOMPLETE.zip`) and the owner is told before saving. Damaged bytes are never exported as verified.
- **Consistent export (A21):** all stores, including photo blobs, are read in **one read-only transaction**, so concurrent writes in other tabs can't produce a mixed state.
- **Archive safety (A20):** checked before any write, with configurable limits and clear errors:
  - maximum archive size, decompressed size and entry count, and per-entry compression ratio;
  - duplicate, absolute, traversal or otherwise unsafe paths;
  - malformed manifest, unsupported format or schema version;
  - missing or unexpected entries, and checksum or size mismatch;
  - image signature (magic number) vs declared type — a signature check, not decoding;
  - invalid rows and references: strict per-table domain validation (F8, `DATABASE_SCHEMA.md` §8).

  **Reading (F11):** first a central-directory preflight with no decompression. It refuses ZIP64, encryption, unknown methods, multi-part archives, unsafe or duplicate paths, oversize declarations and ratio over 100:1. Then decompression in 16 KB input slices (≤ about 16.5 MB per allocation). Actual entry sizes must equal the declared ones, and local headers must match the directory.

  **Limits — three different things (F11):**

  | Kind | Value | Meaning |
  |---|---|---|
  | Format ceiling (`FORMAT_CEILING`) | 1 GB archive, 512 MB entry, 2 GB total, 20,000 entries, ratio 100:1 | Absolute backstop of the reader; never the supported size |
  | Supported operational limits (`SUPPORTED`) | backup ≤ 100 MB (export and restore), V1 file ≤ 50 MB, program/mapping file ≤ 5 MB | What the app accepts. Checked from the file size **before reading** and on export before building; refusal changes nothing |
  | Measured desktop performance | see `HANDOFF.md` (realistic Profiles A–C and the historical 13.5 MB / 391 MB runs) | This computer's Edge only |
  | Phones | **[UNVERIFIED]** | Owner phone test pending (`M2B_PHONE_TEST.md`) |

  Rationale: files are processed whole in memory, so the peak JS heap grows with both archive size and record count. Measured: Profile B, an 82 MB archive, peaked at about 550 MB during restore. A 100 MB limit keeps the expected peak under about 700 MB.
  - All realistic profiles fit, but the largest (B: three years plus 50 photos at about 600 KB) uses **82%** of the limit. Its photos are counted about twice: as stored photos and base64-encoded inside the preserved V1 source.
  - Lowering the limit would reject that realistic dataset; raising it would push phone memory further into unverified territory. It stays at 100 MB until the phone test reports otherwise.
- **Restore:**
  1. Validate.
  2. Preview (records the database change counter; if data changes before confirmation, the preview is invalid and must be redone, A21).
  3. Choose **Merge** (default) or **Replace** (typed confirmation).
  4. A pre-restore snapshot is stored or downloaded; otherwise the restore is refused.
  5. Apply in **one Dexie transaction**. On failure, nothing changes.
  - Merge conflicts are quarantined (A17).
  - **Deletion semantics (F7):** a record deleted here is never revived unless the owner explicitly opts in (previewed, revisioned undelete). Incoming tombstones are kept even without a local record. Immutable program versions and skill history are never removed. Nothing is deleted under a live dependent, and no live child goes under a deleted or quarantined parent. Replace from an incomplete backup deletes nothing.
  - Restored rows are revisioned writes with outbox ops (A24).
  - **Cross-profile backups** need explicit review and are re-owned by the current profile.
- **Undo restore (A22):**
  1. Preview the rows created or modified after the restore.
  2. Snapshot the current state (the redo point).
  3. Apply the pre-restore snapshot **without silently discarding later records**.
  - **Concurrency (F9, F10):** undo and import-resume check and change their ledger state inside their write transactions. A stale undo preview is refused. Every row is re-checked at execution time (revision, live dependents), and actual outcomes are recorded.

  Repeated restore/undo, quota failure and interruption are tested.
- **Legacy.** V1 JSON backups are accepted through the legacy importer (§10).
- Checksums detect corruption against the manifest only. **They don't prove authenticity, prevent deliberate modification, or encrypt.**

## 9. PWA, hosting and deployment [APPROVED in principle; final at M7] (D17)
- **Build.** Vite `base` for the GitHub Pages path; hash routing.
- **Service worker.** Precaches content-hashed assets; navigation falls back to the app shell. `registerType: 'prompt'`: "Update available" is shown, and is **deferred while a workout is active**. `navigator.storage.persist()` is requested on first run.
- **Deploy.** A GitHub Actions workflow builds V2 to a preview path (`/solo-virtus/app/`) while V1.1 stays at `/solo-virtus/`. Changing the Pages source from "branch" to "GitHub Actions" is a production change that needs approval at M7.
- **Cut-over** (only after parity, migration, security and owner acceptance): V2 moves to the root and V1 to `/solo-virtus/legacy/`. Both stay on the same origin, so the V2 importer can read V1 storage.
- **Environment.** Build-time public values (Supabase URL, anon key) are GitHub Actions variables, and `.env.example` holds placeholders. Service-role keys are never used in the client or CI.

## 10. Migration and rollback [PROPOSED] (A6)

- **Namespaces:**

  | | V1 | V2 |
  |---|---|---|
  | localStorage | `soloVirtus1` | keys prefixed `sv2:` |
  | IndexedDB | `soloVirtus` | `sv2-<user-id>` |
  | Auth storage | — | `sv2-auth` |

  V2 only **reads** V1 storage and never writes, renames or deletes it.
- **Import:**
  1. Inspect V1 storage, or a V1 JSON file.
  2. Validate (port of V1.1 `clean()`).
  3. Dry-run report.
  4. Confirm.
  5. Write with deterministic UUID v5 ids and an import-ledger entry, in chunks. Each chunk is one transaction.
  - **Exact source (A18):** the original file bytes are stored with their SHA-256. Re-hashing must match.
  - **Stale preview (A21):** if data changed since the dry run, confirmation is refused and a new preview is required.
  - **Repeating the import changes nothing.**
  - **Conflicts (A17):** an incoming record whose identity exists with different content is **quarantined**. It's inactive, excluded from statistics and unique keys, keeps both versions and their provenance, and waits for explicit resolution. Re-importing never duplicates a quarantined conflict.
  - **Undo (A19):** keeps rows edited after the import, or referenced by later records (with reasons). It tombstones the rest children first (no orphans), writes outbox ops, and is resumable and idempotent.
  - Details: `DATABASE_SCHEMA.md` §7.
- **Rollback before cut-over:** nothing to do. V1.1 is still production.
- **Rollback after cut-over:**
  1. Revert the deploy. V1.1 returns and reads its own **pre-cut-over** data, which was never modified.
  2. Records created in V2 after cut-over **stay in V2**: in the V2 account database on each device and in Supabase. They aren't lost, but **V1 can't see them; rolling back doesn't transfer them**.
  3. To use them in V1, the owner runs V2's **"Export for V1"**. It writes a V1-format JSON file that merges the V1 data with the post-cut-over records V1 can represent (sets by exercise name, foods, recovery, runs, bodyweight, photos). Fields V1 can't hold are listed in the export report.
  4. The owner then restores that file in V1, which keeps its own undo copy.
  5. V2 stays reachable (preview path or a redeploy) so the data can be exported again later.
  - This procedure is rehearsed in M7 before cut-over.

## 11. Testing
See `ACCEPTANCE_CRITERIA.md`.
- **Unit:** Vitest for domain modules, with fake-indexeddb for repositories and migrations.
- **End-to-end:** Playwright (Node) on the installed Edge channel at phone and desktop sizes.
- **Security and sync:** the Supabase local stack (or a free dev project, D12) for RLS, RPC privileges, the change feed under concurrent out-of-order commits, and two-account denial.
- **V1 guard:** the Python suite in `tests/` keeps guarding V1 until it is retired.
- **Data:** synthetic fixtures only.
