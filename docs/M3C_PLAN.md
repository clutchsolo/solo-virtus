# M3c Plan — Synchronization engine (proposal for independent review)

_Status: **PROPOSAL, not approved.** Prepared under AUTH-15 (2026-12-13). M3b is merged (`4078e0c`).
- **Authorized:** this proposal only.
- **Not authorized:**
  - any M3c implementation before this proposal is explicitly approved;
  - the production `solo-virtus` project;
  - real owner data or V1 backup imports;
  - V1.2 deployment, Garmin, cloud photos, paid services.

Builds on:
- the approved M3 design (`M3_PROPOSAL.md` §4.4 and refinements A25–A34 in §10);
- the M3a server contract as corrected (`M3_PROPOSAL.md` §11–§13; where they differ, §13 wins, then §12);
- the M3b authentication layer with the F19–F22 invariants (`M3B_REVIEW_F19_F22.md` §4).

**Where this plan and `M3_PROPOSAL.md` §4.4 differ, this plan wins once approved.** Open decisions are marked **[OPEN]**; anything not yet confirmed is marked **[UNVERIFIED]**._

---

## 0. Summary

M3c makes a **bound** local profile exchange records with the signed-in account on the development project. Synthetic accounts and data only.

1. **Nothing uploads without a second, explicit approval.** Binding (M3b) uploads nothing. The first upload is a separate screen showing exactly what will be uploaded, to which account.
2. **Local writes stay local-first.** M2 already writes the record, its history, an outbox entry and the change counter in one transaction. Sync reads that outbox; it never blocks logging.
3. **Pushing:** pending changes are frozen into **immutable envelopes**, sent with idempotent op ids and acknowledged by op id. Changes made while a push is in flight stay pending.
4. **Pulling:** the lossless, server-signed **transaction-watermark** feed, applied page by page with **dependency-aware** deferral. The cursor is acknowledged only after every row is applied or durably deferred.
5. **Conflicts are never resolved silently** for training records. Both versions are kept and shown for review.
6. **Every sync request uses exactly one account and session** (the F19 pinned client), and every result is committed only if that account, session and generation are still current (F20). A stale response can never reach another account's profile.
7. **Sign-out, revocation and locks always win.** Sync stops, nothing pending is lost, and sign-out never waits for the network.

Expected size: about **9 % of the Free plan's 500 MB after three years** (measured, Profile A: 44.0 MB). About **16 MB of egress per new-device download**.

---

## 1. Scope

**In M3c:**
- local schema version 3 (additive);
- push engine; pull engine; conflict, deferred and failed stores;
- initial upload (approved, resumable, claim-bound);
- initial download into a new bound profile;
- manifest reconciliation;
- single-writer coordination across tabs;
- scheduling and backoff;
- the Sync status screen and minimal review screens (conflicts, failed changes);
- automated tests: unit tests, the engine against the real disposable Supabase in CI, and browser tests;
- hosted tests on the development project from the owner's desktop.

**Not in M3c:**
- **Cross-device physical acceptance:** M3d. This includes the **deferred iPhone P1–P5**.
- **Photos:** photo bytes and metadata stay on the device (O3-4).
- **Tombstone purging:** kept indefinitely (O3-7).
- **Background sync / service worker** (M7). Sync runs only while the app is open.
- Production configuration, real data, Garmin, any paid service.

---

## 2. Starting point

| Layer | What already exists | Used by M3c as |
|---|---|---|
| **M2 local data** (`app/src/data`) | Every write: the record (with local `revision`), its prior version in `record_revisions`, an `outbox` row `{seq, op_id, table, row_id, op: upsert \| delete, base_revision, revision, payload}` and the change counter, all in one transaction. Backups exclude `outbox` as device-specific. | The source of pending work. The outbox format is unchanged. |
| **M3a server** | 15 entity tables, RLS, the eight `sv_*` RPCs (protocol 1), idempotency kept indefinitely, watermark feed with signed tokens, claim-bound initialization with a content digest, size limits | The only way to read or write the server |
| **M3b authentication** | Registry v2 (binding, lock, authorization, `authEpoch`, recovery marker); the pinned client; guarded commits; the repository write guard; the session-loss watcher; cross-tab lock announcements | The gate for every sync request and commit |

---

## 3. Local schema version 3 (per profile database, additive)

These are new stores only. Entity stores, the outbox, backups and validation schemas are **unchanged**, so the backup format and restore are untouched.

| Store | Key | Holds |
|---|---|---|
| `sync_state` | `key` | One record per profile:<br>• binding check: `boundUserId`, `deviceId`;<br>• `cursor` (acknowledged watermark) and `pullSession` (current page token, `W`, pages applied);<br>• `init` (§6);<br>• `lastSuccessAt`, `lastError`, `pausedReason`;<br>• `syncGen`. |
| `server_meta` | `[table+row_id]` | `server_revision`: the last server revision this device knows for the row. Compare-and-set always uses this, never the local `revision`. |
| `sync_inflight` | `op_id` | **Immutable envelopes** sent or about to be sent (§4.2). |
| `sync_conflicts` | `id`, index `[table+row_id]` | Server-refused changes: local envelope, server row, reason, local row at the time, created time. |
| `sync_deferred` | `[table+row_id]` | Pulled rows not yet applied: the pulled version, reason (`pending_local`, `parent_missing`, `parent_deleted`, `has_live_children`), first seen. |
| `sync_failed` | `op_id` | Rejected envelopes (`invalid`, `not_allowed`, `immutable`, `too_large`, `schema_downgrade`, `op_id_reused`), with the reason. **Never dropped automatically.** |

**Rules:**
- **Upgrade:** a Dexie v3 upgrade with a fixture test from a v2 database containing synthetic data (A23). The test checks that nothing existing changes.
- **Backups:** the new stores are excluded from backups as device-specific, like `outbox` today, and listed in the backup's excluded-store list. **[OPEN] O-C7:** whether `sync_conflicts`/`sync_failed` should be exported for safety. Proposed: yes, as a separate, read-only "unsynced details" section of the backup, never restored automatically.

---

## 4. Pushing local changes

### 4.1 From outbox entries to server operations
The outbox records *what changed locally*. The server needs *which operation against which known server revision*. At freeze time, per row:

| Local situation | Server op | Base revision |
|---|---|---|
| Live row, no `server_meta` (never on the server) | `insert` | null |
| Live row, known on the server | `update`. The server merges the allowed fields, keeps immutable fields, unknown fields and the stored `schema_version` (§13 F13a) | `server_revision` |
| Tombstoned locally, known on the server | `delete` | `server_revision` |
| Tombstoned locally, never on the server | no op. Its outbox entries are settled locally, and nothing is uploaded for a record the server never had | — |
| Live again after a tombstone the server knows (the M2b "bring back") | `undelete` | `server_revision` |
| Conflict resolution "keep mine" (§7) | `update`, or `replace` where the whole record must win (never for immutable tables) | the server revision returned with the conflict |

`update` sends the full current record, so the server-side merge decides field by field. Which fields are allowed is checked by the server (`private.entity_tables`). **[UNVERIFIED]:** that every M2 write produces only allowed-field differences. A CI test will replay all M2 write paths (programs, sessions, sets, meals, check-ins, imports, restores) through `update` and require `applied`.

### 4.2 Freezing (A27)
- A push cycle selects rows that have outbox entries and **no in-flight envelope**. That gives at most one in-flight envelope per row.
- For each row, **one local transaction**:
  - reads the current record and the highest outbox `seq` for it;
  - writes the envelope to `sync_inflight`: `{op_id (new UUID), table, row_id, op, base_revision, payload (current record), payload_hash, local_revision, covers_seq, profile_id, user_id, created_gen}`.
- The envelope is **never edited**. Retries resend it exactly.
- `payload_hash` is SHA-256 of the canonical JSON (the same function as the server; parity already tested in M3a).
- **Coalescing:** several ordinary edits to a row become one envelope of the row's current state. A delete, an undelete or a replace is never merged with anything that would change its meaning.
- **Order:**
  - inserts and undeletes: parents before children;
  - deletes: children before parents;
  - within those, by `covers_seq`.
- **Batches:** at most 500 envelopes and 2 MiB per call, each record at most 1.5 MiB (server limits). A record that can't fit is moved to `sync_failed` as `too_large` before sending.

### 4.3 Results (matched by `op_id`)
Each response is committed in **one local transaction**, under the commit guard (§8.2).

| Result | Local effect |
|---|---|
| `applied` / `replayed` / `noop` | `server_meta.server_revision = max(known, returned)`. Delete the envelope. Delete the row's outbox entries with `seq ≤ covers_seq`; edits made meanwhile stay pending. |
| `conflict` (`stale`, `exists`, `deleted`, `not_found`, `not_deleted`, `duplicate_key`, `parent_*`, `has_live_children`) | Move to `sync_conflicts` with the returned server row. The row's outbox entries stay, and the row is **blocked from pushing** until it is resolved (§7). |
| `rejected` (other than `update_required`) | Move to `sync_failed` and keep the outbox entries. The row is blocked from pushing until the user retries or discards it explicitly. |
| `update_required` (per op or raised) | Stop syncing this profile ("needs an update"). The envelope stays in flight and nothing is discarded (A33). |
| Network error, 5xx, 429, timeout | Nothing changes. The envelope is resent later, byte-identical. A commit that already happened returns `replayed`. |

---

## 5. Pulling server changes

### 5.1 Session
1. `sv_pull_changes(since = cursor)` returns the first page and a signed token.
2. Each page is applied in **one local transaction**, which also stores the next page token in `sync_state.pullSession`.
3. On the final page, its ack token is stored, then `sv_ack_pull`; then `cursor = W` is stored locally.
4. **Interrupted before the ack:** the next session starts again from the acknowledged cursor. Re-applying rows is idempotent: a row is applied only if its revision is newer than `server_meta`.

### 5.2 Applying a pulled row (A30, F17)
The order is fixed:
1. **The row has local pending work** (outbox entries, in flight, conflict or failed): don't overwrite. Store it in `sync_deferred` as `pending_local`. The push settles it (applied → the next pull brings the merged row; conflict → review).
2. **A live child whose parent is missing or tombstoned locally:** defer (`parent_missing` / `parent_deleted`).
3. **A tombstone for a row that still has live local children:** defer (`has_live_children`).
4. **Otherwise apply it through the repository's remote-apply path.** That path writes the record and its prior version into `record_revisions` (reason `sync`), sets `server_meta`, increments the change counter (so open restore and import previews become stale), and writes **no outbox entry**, so there is no echo push.
   - A pulled tombstone becomes a local tombstone; history is kept.

**Deferred rows** are retried after every page and every session. The cursor may pass them only because they are durably stored. They never expire silently: rows still deferred after 3 sessions are listed in the status screen.

**`sv:record_too_large`:** stop the session, report the record by name, and don't acknowledge.

### 5.3 Manifest reconciliation
Run on demand, and automatically when the cursor is lost or rejected (`sv:invalid_cursor`):
- page through `sv_list_manifest` per table;
- rows missing locally are pulled through a full feed session from 0;
- rows known locally as synced (`server_meta` present) but missing on the server go to a **"missing on server" review list**, never deleted locally.

---

## 6. Initial upload and initial download (A32, F14, F14a)

### 6.1 Client states
`bound_not_uploaded` → `uploading` → `initialized`. Also `downloading`, `interrupted`, `in_progress_elsewhere`, `has_data`.

Each state is stored in `sync_state.init`, written before the step it describes.

### 6.2 First device: explicit upload approval
1. **The approval screen** shows:
   - the account (email);
   - the profile name;
   - the record count per kind;
   - "Records are copied to your SOLO Virtus account so your other devices can use them. Photos stay on this device. Nothing is encrypted by SOLO Virtus on the server; only your account can read it."

   The user confirms by typing the profile name, as for binding. **[OPEN] O-C5:** the wording, and whether the typed confirmation is needed a second time.
2. `sv_begin_initial_upload` → `claimed` or `resumed` (`init_id`, `generation`). Persist `init_id` and the **approved snapshot**: the list of `table/id/data_sha256` for every live record and tombstone at approval time, plus its count and digest. Persist them *before* the first upload call.
3. **Upload the snapshot's records** as of the snapshot, in dependency order:
   - deterministic op ids: UUID v5 of profile, table, row and local revision;
   - `p_init_id` on every call;
   - batches as in §4.2.

   Interrupted? `resumed` with the same `init_id`; deterministic ids make the resend idempotent.
4. `sv_complete_initial_upload(init_id, count, digest)`:
   - `initialized`: record `server_meta` for the snapshot rows, and remove pre-binding outbox entries **only** for rows whose uploaded `data_sha256` equals the snapshot. Edits made during the upload stay pending as ordinary sync;
   - `incomplete`: compare with the manifest, upload what's missing, pull what's extra (records accepted from an earlier claim), then retry completion. **Never** discard either side.
5. **Answers from the begin call:**
   - `in_progress_elsewhere`: show which device and since when. Taking over is an **explicit** action. It downloads what's already on the server first, then merges and completes with the union (§13.2 of the M3 proposal);
   - `has_data`: don't upload. Offer "Download this account's records into a new profile" (§6.3). Merging two histories goes only through a deliberate backup restore (M3 §4.4.6);
   - `stale_initialization`: stop uploading, keep everything, re-read `sv_account_status`, and continue as ordinary sync if the account is initialized.

### 6.3 New device: download into a new profile
1. Create a new local profile, bound to the account (the M3b binding rules; registry guarded commit).
2. Pull from `since = 0`. This is resumable, because the session token and pages applied are stored per page.
3. The profile is marked `initialized` only after the final page is applied and the pull acknowledged.
4. Until then it opens read-only, with a "Downloading N of about M" notice.

Profile A measured download: 22 pages, 16.0 MB, 6.2 s on the CI runner. Phone timing is measured in M3d.

---

## 7. Conflicts

| Case | Default | Choices |
|---|---|---|
| Same record edited on two devices (`stale`) | Keep both, ask | Keep the server's version · keep mine (re-sent against the new server revision) · edit |
| Same logical key created on two devices (`duplicate_key`, e.g. program key) | Keep both, ask | Keep one and tombstone the other explicitly · rename mine |
| Edit vs delete (`deleted`, `not_found`, `has_live_children`, `parent_*`) | **Keep and ask.** Protected records (completed sessions, sets, activities) are never removed by sync | Restore (explicit `undelete`) · accept the delete |
| Separate additions | No conflict | — |

- **No resolution uses client clocks** (A33/§10.11).
- **Identical content is resolved automatically:** a conflict whose server record equals the local record (same canonical JSON) is settled automatically, with `server_meta` updated.
- **[OPEN] O-C2:** whether `profile` and `preferences` should use per-field automatic rules in M3c. Proposed: **no**. Every conflict is reviewed in M3c; automatic rules come later, with data on how often conflicts happen.
- **Resolving is a local write through the repository,** with history. "Keep mine" creates a new envelope with the conflict's server revision as its base.

---

## 8. Authentication integration (AUTH-15 §4)

M3b's acceptance does **not** by itself prove sync safety. These rules extend the F19–F22 invariants (`M3B_REVIEW_F19_F22.md` §4). Each has its own tests (§15).

### 8.1 The sync context
A sync cycle starts only if, at that moment:
- the profile is bound;
- it is open (no lock, authorization recorded, no recovery marker);
- the stored session belongs to the bound account;
- the browser is online.

It then captures an immutable **sync context**:
`{ profileId, boundUserId, sessionId, epoch (authEpoch), syncGen, deviceId }`.

- **Exact identity on every request:** every RPC goes through a pinned client for exactly that session.
- **Refreshing the token:** when the access token is close to expiry, the shared client refreshes it. The context continues only if the stored session afterwards has the **same account and session id**; then it re-pins with the new token. Otherwise the cycle ends without committing anything.
- **Same account always:** the context's account must equal the profile's bound account. A binding never changes (M3b), so a response obtained with A's session can only ever be applied to a profile bound to A. **Applying another account's data to a local profile is excluded by construction**, not only by timing.

### 8.2 The commit guard
Every local commit of a sync result (push acknowledgements, conflicts, pulled pages, cursor, initialization state) runs in one transaction of the profile database. Immediately before it, the guard checks in the registry:
- the generation is unchanged;
- the stored session is still the context's (same account and session id);
- the profile is still bound to that account;
- the profile is not locked and not recovery-pending.

Inside the profile transaction, the guard checks that `sync_state.syncGen` still equals the context's. Every lock path raises it (§8.4).

If any check fails, **nothing is committed and the response is discarded.** This is safe, because:
- push results are recoverable: the envelope stays and is resent, and the server answers `replayed` with the stored result;
- pull pages are recoverable: the cursor isn't advanced and the session is repeated.

### 8.3 Generation changes while requests are in flight
| Event during a cycle | Effect |
|---|---|
| Sign-out, sign-in, reset link, cancel (generation raised) | In-flight responses are discarded at the commit guard. The cycle stops at its next step. |
| Lock announced (BroadcastChannel / storage event, M3b) | The cycle's `AbortController` is triggered; no further requests. |
| Token refreshed for the same session | Continue (§8.1). |
| Session lost (SDK `SIGNED_OUT`, `session_not_found`, refresh rejected) | M3b locks as `revoked`; the cycle stops. |
| `sv:not_authorized` from any sync RPC | Definitive: lock as `not_authorized` (A36); the cycle stops. |

### 8.4 Locks win over sync
- **Raising `syncGen`:** the repository's write guard already refuses user writes on a locked profile. **In addition**, every lock path (sign-out, revocation, session loss, recovery) raises `sync_state.syncGen` in each affected profile database right after the registry lock. A commit already past the registry check then fails its in-transaction check.
- **Residual timing gap, documented:** the registry, the stored session (localStorage) and the profile database are three stores that can't be committed together. Between the registry lock and the `syncGen` raise, one sync commit can still land.
  - It can only contain the **same account's** server data, for the profile bound to that account (§8.1).
  - It never opens the profile, and never uploads anything new: pushing needs another request, which checks the guard first.
  - The lock itself is never undone.

### 8.5 Unsynced changes and sign-out
- **Never touched by sign-out:** the outbox, envelopes in flight, conflicts and failed changes are in the profile database. Sign-out, revocation and recovery leave them alone (B11 extended).
- **The sign-out confirmation shows the real count** ("N changes on this device haven't been uploaded yet"), replacing M3b's generic sentence.
- **Sign-out never waits for the network** and is never blocked. **[OPEN] O-C3:** whether to also offer "Upload now, then sign out" when online. Proposed: yes, as a separate button. The normal sign-out stays one tap away.
- After signing back in as the same account, sync resumes from where it stopped. In-flight envelopes are resent and answered `replayed` if they had been applied.

### 8.6 Interrupted global sign-out
"Sign out everywhere" locks locally first (M3b). If the server call didn't complete (`not_confirmed`), the status screen says so and offers to retry. Until a retry succeeds, the other devices keep syncing until their tokens expire (≤ 1 h) or their next refresh fails. This is documented, not hidden (A31).

### 8.7 Definitive vs temporary
- **The M3b classifier is reused unchanged.**
- **Definitive:** `sv:not_authorized`, `session_not_found` and similar, a rejected refresh. These lock the profile (A36).
- **Temporary, stored data unchanged:** network errors, timeouts, 5xx, 429, a paused Free project, `PGRST301`/expired JWT (refresh, then retry once). The response is backoff with "server unavailable" or "offline".
- **Retry timing:** exponential from 5 s to 5 min with jitter, reset on success.

---

## 9. Coordination between tabs and processes
- **One writer at a time per profile:** sync runs while holding the Web Lock `sv2-sync-<profileId>` (exclusive; `ifAvailable` for automatic runs). Other tabs see results through IndexedDB and the existing lock announcements.
- **Safari:** Web Locks are in Safari since 15.4 **[UNVERIFIED on the owner's iPhone: confirm in M3d]**.
- **[OPEN] O-C4:** without Web Locks, proposed: sync is disabled in that browser with a clear message, rather than a weaker home-made lease.

## 10. When sync runs
- **Automatic runs:**
  - at startup (once the profile is open and online);
  - after local writes (debounced 5 s);
  - on reconnection;
  - every 5 min while the page is visible.
- **Manual:** "Sync now".
- **None in the background** (no service worker until M7).
- **[OPEN] O-C1:** the interval. 5 min means about 288 empty pulls per visible day, about 0.3 MB egress per day: negligible against 5 GB per month.

## 11. Offline behaviour
- Logging is never blocked. The outbox grows; the status shows "N changes waiting".
- An offline bound profile opens if its authorization was recorded (M3b A36). Sync is paused.
- Envelopes in flight when the connection drops are resent unchanged later.
- Offline reload needs the M7 service worker (unchanged limitation).

## 12. Sync status and errors (Settings → "Sync between devices")
This follows the design system, mobile-first, with 44 px targets and axe-checked, like M3b.

| State | Shown text (plain language) |
|---|---|
| Up to date | "Up to date · last synced 14:32" |
| Waiting | "N changes waiting to upload" |
| Syncing | "Syncing…" (with "Uploading 120 of 2,400" for the first upload) |
| Offline | "Offline — changes are kept and will upload later" |
| Server unavailable | "Can't reach the server right now; nothing is lost" (also covers a paused Free project) |
| Needs update | "This version needs an update before it can sync" |
| Locked / not allowed | The M3b messages; sync stopped |
| Needs attention | "N conflicts to review" · "N changes couldn't be uploaded" · "N downloaded records waiting for related records" |

- **No raw details:** server messages, tokens and record contents are never shown or logged. Each failed or conflicting item shows the record kind, its date or name, and the reason in words.
- **Debug export:** counts only, no contents.

## 13. Backups, restore, import and migration
- **Export:** unchanged and complete; backups never depend on sync (D14). Sync stores are excluded and listed (§3).
- **Restore (Merge or Replace) on a bound profile:**
  - its writes are ordinary revisioned writes, so they become outbox entries and sync;
  - **Replace** also deletes those records on the account's other devices. The preview says so in plain words and keeps the typed confirmation (M3 §4.4.9);
  - restore and undo are refused while an initial upload or download is running;
  - remote changes invalidate an open preview (the change counter).
- **A backup from another account:** imported as new data owned by the signed-in account. Its `owner_id`/`profile_id` are provenance only and never grant server access.
- **Restore into an unbound profile, then binding to an account that has data:** `has_data` → download into a new profile, no automatic merge (§6.2).
- **V1 legacy import:** works as before locally. Importing **real** V1 data into a bound profile on the development project stays unauthorized; tests use synthetic V1 fixtures only.
- **Local schema migration (v2 → v3):** additive, fixture-tested.
- **Server migrations:** additive, deployed before a client needs them; `update_required` otherwise (A33).

## 14. Performance and free-tier budgets
Facts were verified on 2026-12-09 (`M3_PROPOSAL.md` §3). They are **re-verified against the official pages before implementation starts**.

| Item | Budget / measured |
|---|---|
| Database (Free: 500 MB) | 44.0 MB for three years of Profile A (measured, M3a §13.3): about 9 %. Target: under 25 % after three years, including idempotency records |
| Egress (Free: 5 GB per month) | New-device download about 16 MB; steady state well under 10 MB per month (estimate: daily logging plus 5-min polling) |
| Push call | ≤ 500 ops and ≤ 2 MiB; ≤ 1.5 MiB per record (server-enforced) |
| Pull page | ≤ 1000 rows and ≤ 2 MiB (server-enforced) |
| Local transaction | One pull page per transaction. **[UNVERIFIED]** iPhone Safari time per page: measured in M3d (target < 1 s for a 1000-row page) |
| Client bundle | The sync engine is lazy-loaded with the account code. Initial JS stays under the 250 KB gzip budget (today 75.1 KB) |
| Free project pause (after 1 week inactive) | Shown as "server unavailable"; nothing lost; the owner restores it from the dashboard |

**Measured in CI with the real engine:** Profile A initial upload time, full download time, and a steady-state day of edits.

## 15. Acceptance criteria (proposed IDs C1–C40)

### 15.1 Automated: client unit tests (fake server, deterministic)
- **C1:** an envelope is immutable. Retries are byte-identical, and edits during flight stay pending.
- **C2:** an acknowledgement clears outbox entries only up to `covers_seq`.
- **C3:** at most one in-flight envelope per row; coalescing never changes delete, undelete or replace semantics.
- **C4:** each result kind (`applied`/`replayed`/`noop`/each conflict/each rejection/`update_required`) produces exactly its local effect (§4.3).
- **C5:** the op mapping in §4.1, including the local-only tombstone.
- **C6:** pulled rows with pending local work are deferred, never overwritten.
- **C7:** dependency deferral. Child before parent across transactions; across pages; tombstone with live local children; tombstone for an unknown parent.
- **C8:** remote apply writes history, sets `server_meta`, increments the change counter, and writes no outbox entry.
- **C9:** interruption between page and ack, and between ack and the local cursor write. Re-running converges.
- **C10:** initialization. Interruption at every boundary; `resumed`, `in_progress_elsewhere`, `has_data`, `incomplete`, `stale_initialization`.
- **C11:** pre-binding outbox entries are removed only after completion, and only for unchanged rows.
- **C12:** conflicts. Keep both; automatic only for identical content; each resolution writes history.

### 15.2 Automated: authentication integration (extends F19–F22)
- **C13:** every sync request carries the context's exact token (fake server decides by token).
- **C14:** a generation change during an in-flight push or pull: the response is discarded, nothing is committed, and the next run replays to the same state. Both completion orders.
- **C15:** another account signed in mid-cycle in another tab: nothing is committed to A's profile, and no request is made with B's token for A's profile.
- **C16:** a lock (sign-out, revocation, session loss, recovery) during a cycle aborts it. `syncGen` blocks a commit already past the registry check.
- **C17:** after sign-out and sign-in of the same account, the unsynced outbox, envelopes, conflicts and failures are all preserved. Resumes with `replayed`.
- **C18:** `sv:not_authorized` from a sync RPC locks; network, 5xx, 429 and paused change nothing; an expired JWT refreshes for the same session only.
- **C19:** an interrupted global sign-out: local lock, `not_confirmed` shown, retry offered.
- **C20:** recovery-pending blocks sync; a recovery session never syncs.
- **C21:** two tabs. Only the Web Lock holder syncs; the other sees the results; a lock in one tab stops sync in the other.

### 15.3 Automated: the real engine against disposable Supabase (CI database job)
The client engine runs in Node (fake-indexeddb) against the CI stack, with two allowed synthetic accounts, one unauthorized account and anonymous access.
- **C22:** two simulated devices on one account with randomized concurrent edits, deletes and undeletes converge to the server state, with no lost or resurrected records (≥ 25 seeded rounds).
- **C23:** account isolation. Device A of account 1 and device B of account 2 never see or affect each other's records; forged ids are refused.
- **C24:** lossless ordering under concurrent pushes during pulls (the M3a feed tests, through the client).
- **C25:** an interrupted initial upload resumes without duplicates; take-over by a second device keeps every record; completion digest matches.
- **C26:** deletion propagation and no resurrection, including protected records (keep and ask).
- **C27:** restore Replace on device 1 propagates as previewed to device 2.
- **C28:** Profile A full upload and download: time, pages, bytes and server storage measured and recorded.
- **C29:** a protocol mismatch (`update_required`) keeps all local data and pending work.

### 15.4 Browser tests (mock server, Edge; axe at 390 and 1440 px)
- **C30:** upload-approval screen: counts, account, typed confirmation; cancel uploads nothing.
- **C31:** Sync status states in §12.
- **C32:** conflict review and failed-change screens; plain text, no raw payloads, 44 px targets, axe clean.
- **C33:** the sign-out confirmation shows the real unsynced count; sign-out offline still locks at once.
- **C34:** logging is never blocked while syncing or offline.
- **Regression:** all M1–M3b tests, the V1 suite, bundle budget, privacy and secret scans.

### 15.5 Hosted (development project, owner's desktop, synthetic accounts)
- **C35:** first upload of a synthetic profile: approval, progress, completion; server row count equals local.
- **C36:** two browser profiles on one computer (two "devices"): edits flow both ways; a conflict appears and is resolved.
- **C37:** a delete on one is deleted on the other; protected-record edit vs delete is kept and asked.
- **C38:** revocation mid-sync (allow-list removal): sync stops and the profile locks; nothing lost; re-adding plus sign-in resumes.
- **C39:** sign-out with unsynced changes, then sign-in: everything uploads afterwards.
- **C40:** a paused or unreachable project shows "server unavailable"; nothing lost.

### 15.6 Physical (M3d, not M3c)
Repeat M3b P1–P5 on the M3b code as merged; particular attention to:
- P2, password recovery;
- P4, offline sign-out;
- P5, account isolation.

Plus the M3d cross-device list (`M3_PROPOSAL.md` M3d). The phone password-recovery redirect issue (local-network address refused) must be resolved before production authorization.

## 16. Implementation stages and pull requests (after approval)
1. **M3c-1, engine (no UI):** local schema v3, envelopes, push, pull, deferral, conflicts and failures stores, authentication context and guards, Web Lock. Unit tests C1–C21, CI engine tests C22–C29.
2. **M3c-2, initialization:** approved upload, resume, take-over, new-device download, manifest reconciliation.
3. **M3c-3, interface:** status, approval, review screens, the sign-out count; browser tests C30–C34; then hosted C35–C40.

Each stage is a PR for independent review. Implementation happens on one feature branch, `feat/v1.2-m3c-sync`; nothing merges without explicit authorization.

**Rollback:**
- sync can be switched off per profile (the profile stays bound and usable; the outbox grows);
- local data and backups are unaffected;
- server data can be wiped only on the development project, by recreating it (A39).

## 17. Owner decisions requested
| ID | Question | Proposed |
|---|---|---|
| O-C1 | Automatic sync interval while visible | 5 min, plus after writes and on reconnect |
| O-C2 | Automatic per-field rules for `profile`/`preferences` | Not in M3c; review all conflicts |
| O-C3 | "Upload now, then sign out" button | Yes, beside the normal sign-out |
| O-C4 | Browsers without Web Locks | Sync disabled there, with a message |
| O-C5 | Upload approval: typed profile name again | Yes |
| O-C6 | Deferred rows: when to surface them | After 3 sessions, in the status screen |
| O-C7 | Export conflicts and failed changes in backups | Yes, as a read-only section; never auto-restored |

## 18. Risks and limitations carried forward
- **All F19–F22 limitations stand** (`M3B_REVIEW_F19_F22.md` §5): offline revocation, access lock not encryption, the cross-storage gap, SDK save-before-return, the second tab during a reset, device registration not undone.
- **New in M3c:** the sync commit gap in §8.4, bounded to the same account's data on its own profile.
- **A long transaction anywhere in the database holds the watermark back:** this delays sync, never loses data **[UNVERIFIED on the hosted project; measured in C28]**.
- **Idempotency records are kept indefinitely:** about a third of server storage (measured).
- **iPhone:** physical acceptance of the M3b corrections is deferred to M3d; M3c adds nothing that is claimed for the phone.
- **The development project is a Free project:** it pauses after a week of inactivity; there are no automatic backups.
