# M3c Plan — Synchronization engine (revised proposal, for independent re-review)

_Status: **APPROVED (AUTH-17, 2026-12-14). M3c-1 implemented** on `feat/v1.2-m3c-sync` (§20), awaiting independent review; **M3c-2 and M3c-3 not authorized.**
- **History:**
  - prepared under AUTH-15 (2026-12-13);
  - reviewed under **AUTH-16**: the architecture and three-stage approach are accepted, owner decisions O-C1…O-C7 are approved, and refinements **A40–A46** are required;
  - this revision incorporates them (reconciliation in §19). M3b is merged (`4078e0c`).
- **Authorized:** this proposal only.
- **Not authorized:**
  - M3c implementation before the revised proposal is reviewed and explicitly approved;
  - the production `solo-virtus` project;
  - real owner data or V1 backup imports;
  - V1.2 deployment, Garmin, cloud photos, paid services.
- **Physical iPhone acceptance** stays deferred to M3d.

**Builds on:**
- the approved M3 design (`M3_PROPOSAL.md` §4.4, A25–A34 in §10);
- the M3a server contract as corrected (`M3_PROPOSAL.md` §11–§13; §13 wins, then §12);
- the M3b authentication layer and the F19–F22 invariants (`M3B_REVIEW_F19_F22.md` §4).

**Where this plan and `M3_PROPOSAL.md` §4.4 differ, this plan wins once approved.** Open items are marked **[OPEN]**, unconfirmed facts **[UNVERIFIED]**._

---

## 0. Summary

M3c makes a **bound** local profile exchange records with its account on the development project. Synthetic accounts and data only.

1. **Nothing uploads without a second, explicit approval** of an **immutable snapshot** of exact record contents (A40). Edits made after approval stay pending as ordinary changes.
2. **Local-first.** M2 writes each record, its history, an outbox entry and the change counter in one transaction. Sync reads the outbox and never blocks logging.
3. **Pushing:** pending changes are frozen into **immutable envelopes**, sent with idempotent op ids and settled by op id.
4. **Pulling:** the lossless, server-signed **watermark** feed. It is applied page by page, with **dependency-aware** deferral, and acknowledged only after every row is applied or durably deferred.
5. **Two server revisions per record** (A41):
   - the one *known* (for compare-and-set);
   - the one whose content is *applied locally*.

   An acknowledgement never makes a later pull skip content the server merged.
6. **Conflicts are never resolved silently.** Resolution uses a fresh preview with expected revisions on both sides. Later local edits are never discarded (A42).
7. **Every request and every local commit is checked against the sync context:** exact account, session, generation and profile (A45, F19–F22). A stale response can never reach another account's or profile's data.
8. **Locks, sign-out and revocation always win.** Nothing pending is lost, and sign-out is always immediate.
9. **Convergence is proven by contents, not counts** (A46). Randomized multi-device rounds compare:
   - canonical contents and server revisions;
   - tombstones, conflicts and pending work.

   Bytes, storage and time are measured.

---

## 1. Scope

**In M3c (three stages, §16):**
- local schema version 3;
- push, pull, deferral;
- conflict, failure and snapshot stores;
- approved initial upload, take-over, new-device download, manifest reconciliation;
- tab coordination and scheduling;
- the Sync status, approval and review screens;
- backup diagnostics (format 2);
- automated tests and hosted desktop acceptance.

**Not in M3c:**
- cross-device **physical** acceptance and the deferred **iPhone P1–P5** (M3d);
- photos (O3-4);
- tombstone purging (O3-7);
- background sync and service worker (M7);
- production, real data, Garmin, paid services.

---

## 2. Starting point

| Layer | What exists | Role in M3c |
|---|---|---|
| **M2 local data** | Every write: the record (local `revision`), its prior version in `record_revisions`, an `outbox` row `{seq, op_id, table, row_id, op: upsert\|delete, base_revision, revision, payload}` and the change counter, in **one transaction**. Restore, undo and imports are each **one transaction** (all or nothing). Backups: format `solo-virtus-backup` v1, strict manifest, excluded stores listed. | Pending work; the outbox format is unchanged |
| **M3a server** | 15 tables, RLS, eight `sv_*` RPCs (protocol 1), idempotency kept indefinitely, signed watermark feed, claim-bound initialization with a content digest, size limits | Only way to read or write the server |
| **M3b authentication** | Registry v2 (binding, lock, authorization, `authEpoch`, recovery marker), pinned client, guarded commits, write guard, session-loss watcher, cross-tab announcements | Gate for every request and commit |

---

## 3. Local schema version 3 (per profile database, additive)

These are new stores only. Entity stores, the outbox and the entity validation schemas are **unchanged**.

| Store | Key | Holds |
|---|---|---|
| `sync_state` | `key` | One record per profile:<br>• `boundUserId`, `deviceId`;<br>• `cursor` (acknowledged watermark) and `pullSession` (page token, `W`, pages applied);<br>• `init` (§6);<br>• `syncGen` (§8.4), `roundsCompleted`;<br>• `lastSuccessAt`, `lastError`, `pausedReason`. |
| `server_meta` | `[table+row_id]` | **A41, refined by AUTH-17 §3** (§20.1), four values per record:<br>• `known`: highest server revision this device has heard of. Never decreases. **Never** used as a compare-and-set base;<br>• `base`: the server revision the local copy (before pending edits) is based on. **Pending edits are sent against it**;<br>• `applied`: latest server revision whose **canonical content is applied locally**;<br>• `applied_sha256`: hash of that content.<br>Also `base_deleted` and `server_profile_id` (§20.2). |
| `sync_inflight` | `op_id` | Immutable envelopes (§4.2) |
| `sync_snapshot` | `[init_id+table+row_id]` | **A40:** the approved initial-upload snapshot, as **exact canonical payload copies**. Write-once. Kept until completion succeeds, plus the post-completion check. |
| `sync_conflicts` | `id`, index `[table+row_id]` | **A42:** the original envelope, the returned server version and revision, the local record at the time, the reason and `status` (`open`, `resolved`, `superseded`). Rows are never deleted automatically. |
| `sync_deferred` | `[table+row_id]` | A pulled version not yet applied: its revision, content, reason, `first_seen_round`. Removed only when applied, safely superseded (§5.2) or explicitly resolved (A41, O-C6). |
| `sync_failed` | `op_id` | Rejected envelopes and their reasons. Never dropped automatically. |

- **Upgrade:** a Dexie v3 upgrade, fixture-tested from a v2 database with synthetic data (A23). Nothing existing changes.
- **Backups:** the new stores are device-specific and **excluded**. Only conflicts and failures are exported, as diagnostics (§13.3, O-C7).

---

## 4. Pushing local changes

### 4.1 From outbox entries to server operations
Decided at freeze time, per record:

| Local situation | Server op | Base |
|---|---|---|
| Live, no `server_meta` (never on the server) | `insert` | null |
| Live, known on the server | `update` with the full current record. The server merges allowed fields; immutable and unknown fields and the stored `schema_version` survive (M3a §13, F13a) | `base` (AUTH-17) |
| Tombstoned locally, known on the server | `delete` | `base` (AUTH-17) |
| Tombstoned locally, never on the server | no op. The outbox entries are settled locally | — |
| Live after a tombstone the server knows | `undelete` | `base` (AUTH-17) |
| Conflict "keep mine" (§7) | `update`, or `replace` where the whole record must win (never for immutable tables) | the conflict's server revision, re-checked (§7.2) |

**[UNVERIFIED]:** that every M2 write path changes only allowed fields. CI test C5 replays all M2 write paths through `update` and requires `applied`. A path that fails gets a documented `replace` mapping instead, approved in review.

### 4.2 Freezing (A27, A44)
- **One cycle freezes in one local transaction**, which reads:
  - the current records;
  - the outbox up to a boundary `seq` B, the highest at that moment;
  - the in-flight set.

  Because restore, undo and imports each commit in one transaction, the freeze sees either **all** or **none** of any one of them. **A locally incomplete restore can never be frozen or uploaded** (A44).
- **Each envelope:** `{op_id (new UUID), table, row_id, op, base_revision, payload, payload_hash, local_revision, covers_seq (≤ B), profile_id, user_id, sync_gen}`. Envelopes are **immutable**; retries are byte-identical.
- **One per record:** at most one in-flight envelope per record. Records that have an open conflict or failure are **not** frozen (§7).
- **Coalescing:** several ordinary edits become one envelope of the current state. Delete, undelete and replace are never merged into anything that changes their meaning.
- **Order:**
  - inserts and undeletes: parents first;
  - deletes: children first;
  - then by `covers_seq`.

  Envelopes from one restore or undo (same provenance reference) are sent in consecutive calls.
- **Batches:** ≤ 500 ops and ≤ 2 MiB per call; ≤ 1.5 MiB per record. Oversized records go to `sync_failed` as `too_large`.

### 4.3 Settling results (A41)
Each response is settled in **one local transaction**, under the commit guard (§8.2).

| Result | Local effect |
|---|---|
| `applied`, `replayed`, `noop` | • `known = max(known, returned)`; `base = returned` (this device's own write is the new base).<br>• Delete the envelope and the record's outbox entries with `seq ≤ covers_seq`; **later entries stay pending**.<br>• `applied_revision` changes **only if** the returned revision's content is certainly what this device holds: `insert`/`replace`/`undelete` applied, whose stored content is exactly the payload, and no later local edit exists. Then `applied_revision = returned`, `applied_sha256 = payload_hash`.<br>• For `update`/`delete` the server **merges**, so the merged content isn't known locally: `applied_revision` stays. The next pull returns that revision, and §5.2 compares and applies it. |
| `conflict` | `sync_conflicts` with the original envelope, the server version and revision. Outbox entries stay; the record is blocked from freezing until resolved. |
| `rejected` (not `update_required`) | `sync_failed`; outbox entries stay; blocked until the user retries or discards explicitly. |
| `update_required` | Stop this profile's sync ("needs an update"). Envelopes stay, nothing discarded (A33). |
| Network error, 5xx, 429, timeout, **lost response after a server commit** | No local change. The same envelope is resent; the server answers `replayed` with the stored result. |

---

## 5. Pulling server changes

### 5.1 Session
1. `sv_pull_changes(since = cursor)` → first page plus a signed token.
2. Each page: **one local transaction** that applies or defers every row and stores the next token in `pullSession`.
3. Final page:
   - store the ack token;
   - check the context (§8.2);
   - `sv_ack_pull`;
   - check the context again;
   - store `cursor = W`.
4. **Interrupted:** repeat from the acknowledged cursor (allowed: `since` ≤ the device's acknowledged cursor). Re-application is idempotent (§5.2).
5. **A token refused** (`sv:invalid_token`, `sv:invalid_cursor`): discard the session; never acknowledge. Restart from the acknowledged cursor; if that's refused, run manifest reconciliation (§5.3).

### 5.2 Applying a pulled row (A30, A41, F17)
For a pulled row with revision R and content C:
1. **R ≤ `applied_revision`:** already applied. Raise `known` to at least R; nothing else. **R < `base`** (older than this device's own acknowledged write): superseded; a newer version will be delivered.
2. **The record has pending local work** (outbox entries after the last settle, in flight, open conflict or failure):
   - don't overwrite; raise `known` to R, but **leave `base` unchanged**: the pending edit is still sent against the version it was made on, so a concurrent server edit comes back as a conflict holding both versions (AUTH-17 §3);
   - store `(R, C)` in `sync_deferred` as `pending_local`, replacing an older deferred version for that record;
   - when the pending work settles, re-evaluate: R is applied if it is still the newest server version and no newer local edit exists.

   **Example (server-side merge):** device pushes `update` → `applied` revision 7. The pull returns revision 7 with a merged field. `applied_revision` is still 6 (§4.3), so revision 7 is **not skipped**. It is applied, or deferred if the user edited again meanwhile.
3. **A live child whose parent is missing or tombstoned locally:** defer as `parent_missing` or `parent_deleted`.
4. **A tombstone for a record that still has live local children:** defer as `has_live_children`.
5. **Otherwise, apply it** through the repository's remote-apply path:
   - write the record and its prior version to `record_revisions` (reason `sync`);
   - set `applied = base = R`, `known = max(known, R)` and `applied_sha256`;
   - raise the change counter (stale previews are refused, §13.2);
   - **no outbox entry**.

   **Identical content** (canonical C equals the local record): only the revisions are recorded.

**Deferred rows** are retried after every page and every session. A deferred row leaves `sync_deferred` only when:
- it is applied;
- it is **safely superseded**: a newer pulled version replaces it in the store, or it is settled by an acknowledged push whose content is later applied by the pull;
- it is **explicitly resolved** by the user.

Persisted immediately; never silently expired. Shown after 3 completed rounds (O-C6).

**`sv:record_too_large`:** stop; report the record by name; don't acknowledge.

### 5.3 Manifest reconciliation
- **When:** on demand, or when the cursor is refused.
- **How:** page `sv_list_manifest` per table; pull missing records with a session from 0.
- **Synced records missing on the server** (`server_meta` present, server absent) go to a **"missing on server"** review list; they are never deleted locally.

---

## 6. Initialization: approved upload, take-over and download (A32, F14, F14a, A40, A43)

### 6.1 States
`bound_not_uploaded` → `approved` → `uploading` → `initialized`. Also `downloading`, `interrupted`, `in_progress_elsewhere`, `has_data`, `takeover_review`, `blocked_needs_choice`.

Each state is written before the step it starts.

### 6.2 The approved snapshot (A40)
1. **Preview:** the screen shows:
   - the account (email) and the profile;
   - per-kind record counts (live and deleted);
   - the explanation text (O-C5, the typed profile name).

   It is built from one local read transaction, which records the change counter K and the outbox boundary B.
2. **Confirmation** runs one local write transaction that:
   - **re-checks the change counter = K**. If anything changed, the preview is stale: refresh it and **ask again**;
   - copies the exact canonical payload of every live record and tombstone into `sync_snapshot`, with its hash;
   - records `{init_id: pending, approved_at, count, digest, boundary B}`.
3. **Edits after approval** are ordinary outbox entries with `seq > B`. They are **not** part of the snapshot and are pushed only after completion, as ordinary sync. Pre-approval entries (`seq ≤ B`) are covered by the snapshot.

### 6.3 Upload
1. `sv_begin_initial_upload` → `claimed` or `resumed`. Store `init_id` and `generation` **before** any upload call.
2. **Upload the snapshot copies:** exactly the approved payloads, never the current records.
   - Deterministic op ids: UUID v5 of profile, `init_id`, table, row and payload hash.
   - `p_init_id` on every call; dependency order; batches as in §4.2.
3. **Interruption** (closing the browser, lost responses, restart) resumes with the same claim (`resumed`) and the same snapshot. Resent ops are `replayed`. **Edits, deletes and undeletes made meanwhile stay pending (`seq > B`)** and never alter the snapshot (A40 tests).
4. **`sv_complete_initial_upload(init_id, count, digest)`**, both computed from the snapshot:
   - **`initialized`:**
     - for each snapshot record, `known`, `base` and `applied` = its server revision and `applied_sha256` = the hash of the **snapshot** payload (what the server stored). If the current local record differs from the snapshot (edited after approval), it is **not** marked as synchronized: its later outbox entries (`seq > B`) stay pending and are sent against that `base` (AUTH-17 §3, carried to M3c-2);
     - outbox entries with `seq ≤ B` are settled;
     - entries with `seq > B` stay and are pushed as ordinary sync;
     - the snapshot is deleted only after a post-completion check (manifest count and digest equal).
   - **`incomplete`:** compare with the manifest. Upload snapshot records still missing; pull records the server has beyond the snapshot. They come from an earlier, abandoned claim or another device, and go to **take-over review** (§6.4), never merged silently. Then retry.

### 6.4 Take-over and existing server records (A43)
Used when `begin` says `in_progress_elsewhere`, or `incomplete` shows server records outside this snapshot.
1. **Never automatic.** The user chooses "Take over".
2. **Download first.** The server's existing records are pulled into a **staging area** (`sync_deferred` with reason `takeover`), not into the profile.
3. **The take-over review screen** shows:
   - server-only records (will be added locally);
   - this device's snapshot records (will be uploaded);
   - the **proposed union** count;
   - **conflicts:** the same record with different contents, or the same unique key. Each conflict is resolved in the screen (§7). Nothing is overwritten silently.
4. **The union is confirmed with the typed profile name.** Only records in the approved snapshot, plus explicitly resolved conflict choices, are uploaded. **No record outside the approved snapshot is ever uploaded.** A new local record created after approval waits as ordinary sync.
5. `sv_begin_initial_upload(take_over = true)` → new `init_id`. Upload the remainder, then complete with the **union's** count and canonical digest. Both histories are kept: server-only records are applied locally with history, and the device's own records keep theirs.

### 6.5 `stale_initialization`, `has_data` and consent (A43)
- **`stale_initialization`:** stop uploading; keep the snapshot, the outbox and everything pending; re-read `sv_account_status`. Then:
  - **still initializing under another claim:** back to §6.4;
  - **initialized by another device:** this profile's pre-approval records **were never consented for that account's existing data set**. The profile goes to `blocked_needs_choice`, and its pending changes are kept, not pushed. Choices:
    - (a) **download this account's records into a new profile**, keeping this one as it is;
    - (b) **merge**: a new take-over-style review of exactly which local records would be uploaded and which conflict, with a typed confirmation, then ordinary sync.
  - **Ordinary sync never starts for a profile without its own completed or explicitly re-approved initialization.**
- **`has_data`** at the first `begin`: the same choices as above. Default: download into a new profile.

### 6.6 New device: download into a new profile
1. Create a new local profile bound to the account (M3b guarded commit).
2. Pull from `since = 0`, resumable by page.
3. The profile is `initialized` only after the final page is applied and acknowledged. Until then it opens read-only, with progress.

Measured on the CI runner (Profile A): 22 pages, 16.0 MB, 6.2 s.

---

## 7. Conflicts (A42)

### 7.1 What is kept
For every conflict:
- the **original envelope**;
- the **returned server version and revision**;
- the **local record at conflict time**.

**Later local edits** to the record stay as ordinary outbox entries; resolution never removes them silently. If another pull brings a newer server version, it is added to the conflict, and the conflict is marked as having changed.

### 7.2 Resolving with a fresh preview
1. **The preview** shows the current local record (expected local revision L) and the newest known server version (expected server revision S).
2. **On confirmation, one local transaction** re-checks L and S (and the context, §8.2). If either changed, the preview is **invalidated**, refreshed, and the user confirms again.
3. **Choices:**
   - **Keep the server version:** applies S locally with history. If local edits were made **after** the conflict, the user is told they will be replaced and must confirm. They stay in `record_revisions`; they are never deleted.
   - **Keep mine:** a new envelope from the current local record (including later edits) with base S. If the server moved past S meanwhile, that is a new conflict, never a force.
   - **Edit:** the user's edited record goes as "keep mine".
   - **Accept delete:** tombstones locally. Refused while live children exist (they are listed).
   - **Restore** (against a remote delete): an `undelete` against S.
4. **Identical content:** if the canonical local record equals the server version, the conflict is closed automatically (O-C2 allows this) with the revisions recorded.

### 7.3 Three kinds of delete situation
| Situation | Handling |
|---|---|
| **Ordinary remote tombstone** (the server deleted a record; no local pending change; no live local children) | Applied as a local tombstone with history (§5.2). Not a conflict. |
| **Edit vs delete** (local pending edit, server tombstone; or local delete against a server edit) | Always a conflict, shown with both versions. Choices: restore, accept delete, keep the edit as a new record (where allowed). |
| **Protected training records** (completed sessions, session exercises, sets, activities) | Any remote delete of a protected record that **has local history after its completion** is held as a conflict rather than applied, even without a pending edit. Accepting it is explicit. Local deletes of protected records are pushed only after the existing M2 typed confirmation. |

O-C2: no automatic per-field resolution in M3c.

---

## 8. Authentication integration (AUTH-15 §4, A45)

M3b acceptance does **not** by itself prove sync safety. These rules extend F19–F22; each has its own tests (§15.2).

### 8.1 The sync context
A cycle starts only if:
- the profile is bound and open (no lock, authorization recorded, no recovery marker);
- the stored session belongs to the bound account;
- the browser is online;
- initialization allows it (§6.5).

It then captures an immutable context: `{ profileId, boundUserId, sessionId, epoch, syncGen, deviceId }`.
- **Every request** goes through a pinned client for exactly that session.
- **Token refresh** (when the token is near expiry): the shared client refreshes; the context continues only if the stored session afterwards has the **same account and session id**, then it re-pins.
- A binding never changes, so a response obtained with A's session can be applied **only** to a profile bound to A. **Applying another account's data, or applying to another profile, is excluded by construction:** the context names one profile database, and commits open only that database.

### 8.2 Checked before every request and every commit
**Before each request:** the context check:
- generation unchanged;
- stored session = the context's;
- profile bound to that account;
- not locked;
- not recovery-pending;
- the cycle not aborted.

**Every local commit** is one profile-database transaction, preceded by the context check and containing an in-transaction check of `sync_state.syncGen`. This covers:
- push settles, pulled pages, cursor and ack token;
- **cursor acknowledgement** (§5.1);
- **initialization** steps: approval, claim, completion, snapshot clean-up;
- take-over;
- **conflict resolution** (§7.2).

If any check fails, nothing is committed and the response is discarded. This is safe:
- envelopes are resent and answered `replayed`;
- pages are repeated;
- the cursor isn't advanced.

### 8.3 Changes while a request is in flight
| Event | Effect |
|---|---|
| Sign-out, sign-in, reset link, cancel (generation raised) | Responses discarded at the next check; the cycle stops |
| Lock announced (BroadcastChannel / storage event) | `AbortController` fires; no further requests |
| Token refreshed for the same session | Continue (§8.1) |
| Session lost (SDK `SIGNED_OUT`, `session_not_found`, refresh rejected) | M3b locks as `revoked`; the cycle stops |
| `sv:not_authorized` from any sync RPC | Definitive: lock `not_authorized` (A36) |

### 8.4 Locks win; the residual gap (A45)
- **Every lock path raises `syncGen`** (sign-out, revocation, session loss, recovery). It raises it in each affected profile database right **after** the registry lock, so a commit already past its registry check fails its in-transaction check.
- **The residual gap, described accurately.** The registry (IndexedDB), the stored session (localStorage) and the profile database (a separate IndexedDB database) can't be committed together. Between the registry lock and the `syncGen` raise, **one** commit of an already-running cycle can still land. It can only:
  - contain server data of the **same account**, for **its own** bound profile;
  - or settle that account's own envelopes.

  It can't open the profile, it can't upload anything new (the next request checks first), and the lock is never undone.
- **Browser closed between the registry lock and the `syncGen` raise:** no cycle survives a restart (in-flight requests die with the page). After a restart, sync starts only through §8.1, which reads the registry lock first. The missing raise is harmless and is also repaired at startup: `syncGen` is raised for every locked profile before anything else (tested, C21b).

### 8.5 Unsynced changes and sign-out (O-C3)
- **Never touched by sign-out or locks:** the outbox, envelopes in flight, the snapshot, conflicts, failures and deferred rows.
- **The sign-out confirmation shows the real count** of changes not yet uploaded.
- **Normal sign-out is always immediate**, one tap, online or offline. It never waits for sync.
- **Optional "Upload now, then sign out"** (online only):
  - it runs one sync cycle with a **60-second timeout** and a **Cancel** button;
  - "Sign out now" stays enabled the whole time;
  - on success it signs out;
  - on failure, timeout or cancel it reports the result and offers "Sign out now". It never signs out without that tap, and never blocks it.
  - If a lock arrives meanwhile (another tab), the cycle aborts as in §8.3.

### 8.6 Global sign-out: confirmed vs unsuccessful (A45)
- **Confirmed** (`serverSignOut: confirmed`): the server revoked every session of the account. Other devices stop at their next refresh or check. Already-issued access tokens stay valid until they expire (≤ 1 h).
- **Not confirmed** (`not_confirmed`; server unreachable or error): **other devices keep valid refresh tokens and can continue to sync indefinitely**, not just for an hour, until a revocation succeeds. The status screen and the sign-out result say so plainly.
- **Retry (safe by construction):**
  - The local session was already removed, so no old token is kept or reused.
  - The retry is "Sign in to finish signing out everywhere". The user signs in, and the sign-in must be **the account recorded in the lock** (`boundUserId`), checked by the M3b guarded sign-in. A different account is refused before any server call.
  - The retry then performs a global sign-out with that new session, which revokes every session of **that** account only.
  - It **cannot revoke a different account's session**: the token used is the one just issued for the recorded account, through a pinned client.

### 8.7 Definitive vs temporary
- **The M3b classifier is reused.**
- **Definitive** (locks): `sv:not_authorized`, `session_not_found` and similar, a rejected refresh.
- **Temporary** (no state change): network, timeout, 5xx, 429, a paused Free project, an expired JWT (refresh for the same session, retry once). Backoff is 5 s → 5 min with jitter, reset on success.

---

## 9. Coordination between tabs and operations (A44)
**Web Locks:**
- `sv2-sync-<profileId>`: exclusive, held by the sync cycle.
- `sv2-profile-op-<profileId>`: exclusive, held by **long multi-step operations**: restore and undo (preview to completion), legacy import, conflict resolution, initialization approval, take-over confirmation.

**Where Web Locks aren't available, sync is disabled** with a message; local use is unaffected (O-C4). Safari support (since 15.4) is **[UNVERIFIED on the owner's iPhone: M3d]**.

| Operation | Transaction boundary | Coordination |
|---|---|---|
| Ordinary local write | One transaction: record + history + outbox + counter (M2) | Never waits for sync |
| Restore / undo / import | One transaction (M2); preview checked against the change counter | Holds the profile-op lock; **refused while initialization is `approved`/`uploading`/`takeover_review`**; may run while ordinary sync runs. Sync then sees all or none of it (§4.2) |
| Freeze | One transaction per cycle (records + outbox ≤ B + in-flight) | Sync lock |
| Push settle | One transaction per response | Sync lock + context checks |
| Remote apply (pull page) | One transaction per page; raises the change counter | Sync lock; open restore, undo and import previews become stale and are refused on confirm |
| Conflict resolution | One transaction with expected L/S re-check | Profile-op lock; the sync cycle skips the record while its conflict is open |
| Initialization approval / completion | One transaction each (§6) | Both locks |

---

## 10. When sync runs (O-C1)
- **Automatic:**
  - on startup (profile open, online);
  - after local changes (**5-second debounce**);
  - on reconnection;
  - **every 5 minutes while visible**.
- **Manual:** "Sync now" is always available.
- **No background sync** (M7).

## 11. Offline behaviour
- Logging is never blocked; "N changes waiting".
- A bound profile with recorded authorization opens offline (A36); sync is paused.
- In-flight envelopes are resent unchanged later.
- Offline reload still needs the M7 service worker.

## 12. Sync status and errors (Settings → "Sync between devices")
Design system, mobile-first, 44 px targets, axe-checked.

| State | Text (plain language) |
|---|---|
| Up to date | "Up to date · last synced 14:32" |
| Waiting | "N changes waiting to upload" |
| Syncing | "Syncing…" / "Uploading 120 of 2,400" |
| Offline | "Offline — changes are kept and will upload later" |
| Server unavailable | "Can't reach the server right now; nothing is lost" (also a paused project) |
| Needs update | "This version needs an update before it can sync" |
| Locked / not allowed | M3b messages; sync stopped |
| Sign-out everywhere not confirmed | "Other devices may still be signed in and syncing until this is finished" + "Sign in to finish" |
| Needs a choice | Initialization choices (§6.5) |
| Needs attention | "N conflicts to review" · "N changes couldn't be uploaded" · "N downloaded records waiting for related records" (after 3 rounds, O-C6) |

- Server messages, tokens and record contents are never shown or logged. Each item shows its record kind, date or name, and the reason in words.
- A debug export holds counts only.

## 13. Backups, restore, undo, import and migration (A44, O-C7)

### 13.1 Unchanged guarantees
- Export stays complete and independent of sync (D14).
- Restore, undo and import stay single-transaction, preview-checked operations.

### 13.2 Effects on other devices, described before confirming
- **Merge restore:** "Records from the backup are added or updated here and **on your other devices**."
- **Replace restore:** "Records not in the backup are deleted here **and on your other devices**." The preview lists the count of **protected training records** (completed sessions, sets, activities) that would be deleted, by kind. Typed confirmation, as in M2b.
- **Undo restore:** "Undoing also changes **your other devices**." It lists the protected records it would delete or revert.
- **Remote changes invalidate open previews:** remote apply raises the change counter, so a stale preview is refused on confirm.
- **Initialization:** restore, undo and import are refused while initialization is in progress (§9).

### 13.3 Diagnostics section in backups (O-C7)
- **Backup format version 2.** The manifest is strict and the current reader accepts only `format_version` 1, so the section needs a version bump.
  - Version-2 readers accept 1 and 2; version 1 backups are unchanged and still restore.
  - Builds before M3c can't read version 2. That matters only inside unreleased V1.2 builds.
  - The V1.1 app's own backups are unaffected.
- **Content:** `diagnostics/sync.json`, listed in `files` with its SHA-256, and a manifest key `diagnostics: { sync_version: 1, conflicts, failed }`.
  - Each item: table, row id, reason, created time, the original envelope payload, the server version where one exists.
  - Validated with a strict zod schema on parse.
- **Size:** within the existing archive limits (20,000 entries, the maximum backup size). The section is capped at 5,000 items and 20 MB. Beyond that, export says so and lists the remainder as omitted, like photos.
- **Read-only:** shown in the restore preview as "diagnostic information, not restored". **Never restored or replayed automatically.**
- **Never restored from any backup:**
  - `sync_state`, `server_meta`, `sync_inflight`, `sync_snapshot`, `sync_deferred`;
  - credentials and sessions;
  - the outbox.

### 13.4 Import and migration
- **A backup from another account:** imported as new data owned by the signed-in account; provenance never grants access.
- **Restore into an unbound profile, then binding to an account with data:** `has_data` → choices in §6.5.
- **V1 legacy import:** unchanged locally. Real V1 data on the development project stays unauthorized; synthetic fixtures only.
- **Migrations:**
  - local v2 → v3: additive, fixture-tested;
  - server: additive and deployed first; `update_required` otherwise (A33).

## 14. Performance and free-tier budgets (A46)
**Free-tier limits are re-verified against the official Supabase pages immediately before each stage starts**, and recorded with the date. No paid service is authorized.

**Re-verified 2026-12-14, before M3c-1** (supabase.com/pricing; docs: billing-on-supabase, manage-your-usage/egress, manage-your-usage/database-size):
- database size 500 MB per project; egress 5 GB uncached + 5 GB cached per month; 50,000 monthly active users; 2 active free projects; paused after 1 week of inactivity; no automatic backups; unlimited API requests;
- **also relevant:** the Free disk is a **fixed 2 GB** (no autoscaling): at **95 % it becomes read-only**, and a full disk stops the database until an upgrade. Exceeding the database-size quota can place the organization under a fair-use restriction (requests answered `402`); exceeding egress triggers a notice and a grace period. Neither is billed on Free, but either can stop sync, so budgets stay far below them (44 MB measured for three years, ≈ 9 % of the quota, ≈ 2 % of the disk);
- request, response and row size limits are not stated on these pages (the server's own limits apply: §4.2, §5.1).

| Item | Budget / basis |
|---|---|
| Database (Free: 500 MB) | 44.0 MB for three years of Profile A (measured, M3a): ≈ 9 %. Target < 25 % after three years |
| Egress (Free: 5 GB per month) | New-device download ≈ 16 MB. Steady state: target < 10 MB per month (≈ 288 empty polls per visible day ≈ 0.3 MB) |
| Push call | ≤ 500 ops, ≤ 2 MiB; record ≤ 1.5 MiB |
| Pull page | ≤ 1000 rows, ≤ 2 MiB |
| Local storage growth | The snapshot (copy of Profile A, ≈ 16 MB, deleted after completion), envelopes, `server_meta` (≈ 21,000 small entries): measured |
| Local transaction | One page per transaction. **[UNVERIFIED]** iPhone time per page: M3d (target < 1 s) |
| Client bundle | The sync engine is lazy-loaded; initial JS stays < 250 KB gzip (today 75.1 KB) |

**Measured and recorded in M3c (C28, C49):**
- request and response bytes per call and per scenario;
- local IndexedDB growth;
- server storage;
- durations: initial upload, full download, steady-state day.

## 15. Acceptance criteria and their stages (A46)
Each criterion names the stage whose PR must pass it. **No stage claims acceptance for features of a later stage.** C10, C11, C25 and the initialization tests can't pass before **M3c-2**.

### 15.1 Unit tests (fake server, deterministic)
| ID | Test | Stage |
|---|---|---|
| C1 | Envelopes immutable; retries byte-identical; edits during flight stay pending | 1 |
| C2 | Settle clears outbox only up to `covers_seq` | 1 |
| C3 | ≤ 1 in-flight envelope per record; coalescing preserves delete/undelete/replace meaning | 1 |
| C4 | Each result kind has exactly its effect (§4.3), including a lost response after commit → `replayed` | 1 |
| C5 | Op mapping §4.1, including the local-only tombstone; all M2 write paths through `update` | 1 |
| C6 | Pulled rows with pending local work are deferred, never overwritten | 1 |
| C7 | Dependency deferral across transactions, pages **and sessions**; tombstone with live children; unknown parent | 1 |
| C8 | Remote apply writes history, sets both revisions, raises the counter, writes no outbox entry | 1 |
| C9 | Interruption between page and ack, ack and cursor; refused or expired tokens; repeated interruption and restart converge | 1 |
| C41 | **A41:** push `update` → `applied` revision R; a pull of R with a server-merged field is applied (not skipped); the same with a newer local edit pending → deferred, then applied or superseded correctly | 1 |
| C42 | **A41:** `replayed`/`noop` settle without losing newer local edits | 1 |
| C12 | Conflicts keep both versions; automatic closure only for identical content | 1 |
| C43 | **A42:** resolution with a stale preview (local or server changed) is refused and re-asked; each choice keeps later local edits or asks first; nothing lost from history | 1 |
| C44 | **A42:** ordinary remote tombstone vs edit-vs-delete vs protected-record delete handled as in §7.3 | 1 |
| C10 | Initialization: interruption at every boundary; `resumed`, `in_progress_elsewhere`, `has_data`, `incomplete`, `stale_initialization` | 2 |
| C11 | Pre-approval outbox entries settled only at completion; post-approval entries stay pending | 2 |
| C45 | **A40:** approval with a stale preview refreshes and re-asks; the snapshot holds exact payloads; edits, deletes, undeletes and restarts after approval never change what is uploaded | 2 |
| C46 | **A43:** take-over review shows server-only, snapshot, union and conflicts; nothing outside the snapshot is uploaded; final count and digest match the union; both histories kept | 2 |
| C47 | **A43:** `stale_initialization` → initialized elsewhere → `blocked_needs_choice`; ordinary sync never uploads unapproved records | 2 |

### 15.2 Authentication integration (F19–F22 extended, A45)
| ID | Test | Stage |
|---|---|---|
| C13 | Every request carries the context's exact token | 1 |
| C14 | Generation change at **every** request and commit boundary (push, settle, page, ack, cursor, resolution; initialization in stage 2): response discarded, nothing committed, the next run replays to the same state; both completion orders | 1 (+2) |
| C15 | Another account signed in mid-cycle in another tab: nothing committed to A's profile; no request for A's profile with B's token; no commit to any other profile | 1 |
| C16 | A lock during a cycle aborts it; `syncGen` blocks a commit already past the registry check | 1 |
| C21b | Interruption **between the registry lock and the `syncGen` raise**, including browser closure: no commit after restart; startup repair raises `syncGen` | 1 |
| C17 | After sign-out and sign-in of the same account, outbox, envelopes, snapshot, conflicts, failures and deferred rows are preserved; resume answers `replayed` | 1 (+2) |
| C18 | `sv:not_authorized` locks; network, 5xx, 429 and paused change nothing; expired JWT refreshes the same session only | 1 |
| C19 | Global sign-out not confirmed: shown as such; the retry requires a sign-in as the recorded account, refuses others before any server call, revokes only that account | 3 |
| C48 | "Upload now, then sign out": cancel, 60-second timeout, failure; "Sign out now" always available and immediate | 3 |
| C20 | Recovery-pending blocks sync; a recovery session never syncs | 1 |
| C21 | Two tabs: only the Web Lock holder syncs; a lock in one stops the other; no Web Locks → sync disabled, local use intact | 1 |

### 15.3 The real engine against disposable Supabase (CI database job)
The client engine runs in Node (fake-indexeddb) against the CI stack. Accounts: two allowed, one unauthorized, anonymous.

| ID | Test | Stage |
|---|---|---|
| C22 | **Convergence by content (A46):** ≥ 25 seeded rounds, two simulated devices. Random edits, deletes, undeletes and concurrent local edits during pushes. Lost responses after commit. Repeated interruptions and restarts. Deferred records across pages and sessions. Refused or expired tokens. Conflict resolution against newer server revisions. Authentication changes at random boundaries. After each round, compare **per record**: canonical content, server revision, tombstone state, plus each device's open conflicts and pending ops against the expected set. **Counts alone never pass.** | 1 |
| C23 | Account isolation: two accounts never see or affect each other; forged ids refused | 1 |
| C24 | Lossless ordering under concurrent pushes during pulls | 1 |
| C26 | Deletion propagation, no resurrection, protected-record handling | 1 |
| C29 | `update_required` keeps all data and pending work | 1 |
| C25 | Interrupted initial upload with edits, deletes and undeletes meanwhile; resume; digest equals the snapshot | 2 |
| C50 | Take-over with conflicting records on both sides: review, union, digest, both histories | 2 |
| C27 | Restore Replace / Merge / undo on device 1 **while sync is active** propagates exactly as previewed to device 2; a partially failed restore uploads nothing | 2 |
| C28 | Profile A: upload, download and a steady-state day. Request and response bytes, local storage growth, server storage, durations recorded | 2 |
| C49 | Resource report: per-scenario bytes and durations from C22–C28 compared with §14 budgets | 2 |

### 15.4 Browser tests (mock server, Edge, axe at 390 and 1440 px)
| ID | Test | Stage |
|---|---|---|
| C30 | Upload approval: counts, account, typed name, stale-preview refresh; cancel uploads nothing | 3 |
| C31 | Status states §12 | 3 |
| C32 | Conflict review (fresh preview, expected revisions), failed changes, deferred records, take-over review; plain text, 44 px, axe clean | 3 |
| C33 | Sign-out shows the real unsynced count; offline sign-out locks at once | 3 |
| C34 | Logging never blocked while syncing or offline | 3 |
| C51 | Backup format 2: the diagnostics section is exported, validated and shown read-only; never restored; v1 backups still restore; size cap enforced | 3 |
| — | Regression: all M1–M3b tests, the V1 suite, budget, privacy and secret scans | every stage |

### 15.5 Hosted (development project, owner's desktop, synthetic accounts): stage 3
- **C35:** first upload; approval; completion; server contents equal the snapshot (digest).
- **C36:** two browser profiles on one computer: edits both ways; conflict resolved.
- **C37:** delete propagation; protected edit vs delete kept and asked.
- **C38:** revocation mid-sync: stops and locks; nothing lost; resumes after re-adding and sign-in.
- **C39:** sign-out with unsynced changes, then sign-in: everything uploads.
- **C40:** a paused or unreachable project: "server unavailable"; nothing lost.
- **C52:** global sign-out with the server unreachable: "not confirmed" shown; the retry by signing in as the same account confirms it.

### 15.6 Physical (M3d, not M3c)
- Repeat M3b **P1–P5** on the merged M3b code; particular attention to:
  - P2, recovery;
  - P4, offline sign-out;
  - P5, account isolation.
- Plus the M3d cross-device list.
- **The phone password-recovery redirect issue must be resolved before production authorization.**

## 16. Stages and pull requests (after approval)
| Stage | Content | Must pass |
|---|---|---|
| **M3c-1: core engine** (no UI beyond a developer status line) | Local schema v3; envelopes; push; pull; A41 revisions; deferral; conflicts/failures stores and resolution logic; context and guards; `syncGen`; Web Locks; scheduling | C1–C9, C12–C18, C20, C21, C21b, C22–C24, C26, C29, C41–C44 |
| **M3c-2: initialization and reconciliation** | Approved snapshot; upload; resume; take-over; `has_data`/`stale_initialization` choices; new-device download; manifest reconciliation; restore/undo coordination | C10, C11, C25, C27, C28, C45–C47, C49, C50, plus the stage-2 parts of C14 and C17 |
| **M3c-3: interface and hosted acceptance** | Status, approval, review and take-over screens; sign-out count and "Upload now, then sign out"; global sign-out retry; backup format 2 | C19, C30–C34, C48, C51, then hosted C35–C40, C52 |

- **Branch and review:** one feature branch, `feat/v1.2-m3c-sync`, with **a separate PR and independent review per stage**. Nothing merges without explicit authorization.
- **Rollback:** sync can be switched off per profile (it stays bound and usable; the outbox grows). Local data and backups are unaffected. The development server data can only be reset by recreating the project (A39).

## 17. Owner decisions (AUTH-16: all approved)
| ID | Decision |
|---|---|
| O-C1 | Automatic sync every 5 min while visible, after local changes (5 s debounce), on startup and reconnection; manual sync available |
| O-C2 | No automatic per-field conflict resolution in M3c; identical-content reconciliation permitted |
| O-C3 | Optional "Upload now, then sign out"; normal sign-out stays immediate and available |
| O-C4 | Sync disabled where reliable Web Locks coordination is unavailable; local functionality kept |
| O-C5 | Typed profile-name confirmation for the initial upload |
| O-C6 | Unresolved deferred records shown after three completed rounds; persisted immediately, never silently expired |
| O-C7 | Conflicts and failed changes included in backups as versioned, read-only diagnostics; never restored or replayed automatically |

## 18. Risks and limitations carried forward
- **All F19–F22 limitations** (`M3B_REVIEW_F19_F22.md` §5).
- **The sync commit gap (§8.4)**, bounded to the same account's data on its own profile.
- **Global sign-out not confirmed:** other devices can keep syncing indefinitely until a retry succeeds (§8.6).
- **Partial visibility of a restore on other devices.** A restore larger than one push call (500 ops / 2 MiB) is applied on the server in several transactions. Another device pulling in between can briefly see part of it; it converges on the next pull. Locally, a restore is all-or-nothing, and a failed one is never uploaded.
- **A long database transaction holds the watermark back.** That delays sync but never loses data **[UNVERIFIED on the hosted project; measured in C28]**.
- **Idempotency records are kept indefinitely:** about a third of server storage.
- **iPhone:** the corrected M3b build has no physical acceptance yet (M3d); M3c claims nothing for the phone.
- **The development project is on the Free plan:** pauses after a week of inactivity; no automatic backups.

## 19. AUTH-16 reconciliation
| Refinement | Where | How it is addressed |
|---|---|---|
| **A40** immutable approved snapshot | §6.2–§6.3, §3 `sync_snapshot`, C45, C25 | Exact canonical payload copies are stored at confirmation, in one transaction that re-checks the preview's change counter (stale → refresh and re-confirm). An outbox boundary B splits approved from later work. The upload sends only snapshot copies; edits, deletes, undeletes and restarts after approval stay pending and are tested |
| **A41** known vs applied revisions | §3 `server_meta`, §4.3, §5.2, C41–C42 | *(Refined by AUTH-17, §20.1: the compare-and-set base is `base`, not `known`.)* `known_revision` for compare-and-set; `applied_revision` + `applied_sha256` for content. `update`/`delete` acknowledgements never advance `applied_revision`, so the pull applies server-merged content. Deferred rows leave only when applied, superseded or resolved |
| **A42** conflict resolution safety | §7, C43–C44 | Original envelope, server version and later edits kept. Resolution uses a preview with expected local and server revisions, re-checked in the commit (changed → re-confirm). No choice silently discards later edits. Ordinary tombstones, edit-vs-delete and protected-record deletes are distinguished |
| **A43** take-over and approval boundaries | §6.4–§6.5, C46–C47, C50 | Interrupted uploads stay claim-bound. Take-over downloads into staging and shows server-only, snapshot, union and conflicts, with a typed confirmation. Only snapshot records and explicit choices are uploaded; count and canonical digest are verified. `stale_initialization` never falls through to ordinary sync without consent (`blocked_needs_choice`) |
| **A44** backup/restore/sync coordination | §4.2, §9, §13, C27, C51 | A transaction and lock table for every operation. A single-transaction restore plus a single-transaction freeze means no partial restore is uploaded. Remote apply invalidates previews. Replace and undo describe cross-device effects, including protected records. Diagnostics in backup format 2 (versioned, validated, capped, read-only). Sync state, credentials, envelopes and diagnostics are never restored |
| **A45** authentication and sign-out | §8, C13–C21b, C48, C52 | The context is checked before every request and commit (ack, completion, resolution included). Lock → `syncGen` gap and browser closure covered, with startup repair. The gap is documented accurately. **Global sign-out corrected:** not confirmed → other devices may sync indefinitely. Safe retry by signing in as the recorded account. "Upload now, then sign out" has cancel and a timeout, and never blocks sign-out |
| **A46** convergence and resources | §14, C22, C28, C49, §15 stage table | Per-record content, revision, tombstone, conflict and pending-op comparison over randomized rounds covering every listed fault. Bytes, storage, growth and durations are measured. Free-tier limits are re-verified before implementation |
| Sequencing (§3 of AUTH-16) | §15 (stage column), §16 | Every criterion names its stage. Initialization tests sit in M3c-2. No stage claims later features. Separate PR and review per stage |

## 20. Implementation notes (M3c-1, AUTH-17)

### 20.1 Revision semantics (AUTH-17 §3)
AUTH-17 sharpened A41: **learning about a newer server revision must never rebase pending local edits onto it.** Implemented with a fourth value, `base`:
- a pending edit is always sent against `base`, the server revision whose content the edit was made on;
- `known` only records what the device has heard of (never decreases, including when an older deferred row is processed later) and is never a compare-and-set base;
- a newer remote revision pulled while an edit is pending is deferred and raises `known` only, so the push meets the newer revision as a `stale` **conflict that keeps both versions**, instead of overwriting the remote edit;
- `base` advances only when this device's own write is acknowledged (the server applied it exactly on top of `base`) or when server content is applied locally.

Regression tests: `engine.test.ts` ("AUTH-17 …" and C41). Each fails if the safeguard is removed (mutation-checked: using `known` as the base, advancing `applied` on merged acknowledgements, and letting `known` decrease each make a test fail).

**Carried to M3c-2 (initialization):** after completion, `applied`/`applied_sha256` describe the approved **snapshot** content, never the current local record. Later local edits stay pending and are never represented as synchronized (§6.3).

### 20.2 Other decisions made while implementing (for review)
- **`profile_id` is provenance, not content.** Each device's profile has its own id. The server keeps the value a record was first written with; the engine sends that value back (`server_profile_id`) and stores its own locally. Content hashes and comparisons exclude `profile_id`, `revision` (a local counter) and `owner_id`.
- **One envelope covers one run of entries:** consecutive edits, or one delete. Envelope payloads are the outbox snapshots, so a rename followed by a delete is sent as an `update` and then a `delete`, never merged into one.
- **Replace intent.** Whole-record overwrites (restore Replace, restore undo) now mark their outbox entry `intent: 'replace'`. That is an additive optional field; nothing else in the outbox changed. Sync then sends `replace`, because an `update` may only change the table's editable fields.
- **Protected deletes:** a remote tombstone of a session, session exercise, set or activity is applied as an ordinary delete only if it deleted **exactly this device's version** (equal content apart from `deleted_at`/`updated_at`). Otherwise it is held as a `protected_delete` conflict.
- **Hashing inside transactions** uses a synchronous SHA-256 (`domain/sha256sync.ts`, checked against `crypto.subtle`), because awaiting `crypto.subtle` inside an IndexedDB transaction lets it commit early.
- **Schema v3** adds the seven stores of §3 (`sync_snapshot` is created now for M3c-2 and stays empty). Backups list them under exclusions and never export them; the manifest's `schema_version` is now 3. Builds before M3c-1 are unreleased and would refuse a schema-3 backup; V1.1 is unaffected.
- **Every restricting path raises `syncGen`:** sign-out and lock, revocation, a new deliberate operation (`beginOperation`) and the start of a password reset, after the registry write. Startup raises it again for locked profiles (§8.4, C21b).
- **"Sync now" retries a profile paused for `update_required`.** Automatic cycles skip it.
- **Not wired to the screens in M3c-1.** No production code path marks a profile initialized (that is M3c-2), so sync stays disabled for every real profile (AUTH-17 §2). The engine runs only in tests.

