# M3 Proposal — Authentication, database security and synchronization

_Status: **APPROVED with refinements A25–A34 (AUTH-11, 2026-12-09).** Owner decisions O3-1…O3-10 approved. **Only M3a** (server side, disposable CI databases) is authorized; M3b–M3d each need their own authorization. **M3a is implemented in PR #8 (§11), with review corrections F13–F18 (§12) and follow-up corrections F14a, F13a/F18a, F18b (§13); awaiting review, not merged.** Where this document and older text in `ARCHITECTURE.md` §5–§6 or `DATABASE_SCHEMA.md` §5–§6 differ, **§10 (refinements) wins**, then the rest of this document._

**IDs:** D5, D6, D12, D13, D14, D17, D29–D32, A3, A4, A7, A8, A15, A17, A19, A21–A24, O-1, O-5, AUTH-8 (F7, F9, F10). Builds on `ARCHITECTURE.md` §5–§6 and `DATABASE_SCHEMA.md` §2–§6, which already describe the proposed sync design. This document reconciles them with what M2 actually built, and turns them into stages with tests.

**Privacy.** Everything here is generic. All development, tests and phone checks use **synthetic accounts and synthetic data**. The owner's real data is never imported in M3. The existing owner Supabase project (`solo-virtus`) is not touched in M3 (D13).

---

## 0. Summary

| Stage | What it delivers | Runs against |
|---|---|---|
| **M3a** Development environment and database security | Versioned SQL migrations, the remote schema, RLS, revoked table writes, the sync RPCs, server-side validation, the watermark-based change feed (A25), two-authorized-account isolation tests (A28) | A throwaway Supabase stack **inside GitHub Actions** (no installation on this computer) |
| **M3b** Authentication and explicit account binding | Email/password sign-in, session persistence and expiry, password recovery, explicit binding of a local profile to an account, sign-out and "sign out and erase" with unsynced-data protection | CI stack + a **separate free development project** (synthetic) |
| **M3c** Synchronization engine | Push (outbox → `apply_changes`), pull (change feed), conflicts, tombstones, initial upload and download, recovery after interruption, multi-tab coordination, a minimal Sync status screen | CI stack + development project |
| **M3d** Cross-device integration and physical acceptance | Two real devices (this computer + the iPhone) on the development project with synthetic accounts; release checklist for production configuration | Development project |
| Gate (not part of M3 scope) | Configure the existing `solo-virtus` project (D13) | Only after M3d passes **and** separate owner approval |

The design keeps everything M2 guarantees: local-first logging, atomic local writes, record history, tombstones, the F7 rule that deleted records are never revived without an explicit choice, and backups that stay valid.

---

## 1. Reconciliation with approved decisions

| Decision | How M3 honours it |
|---|---|
| **D5** email + password, persistent login | Supabase Auth email/password; persistent session; recovery by password-reset email; verified on the owner's phone in M3d before production |
| **D6** no app lock yet; isolation ≠ encryption | No PIN/lock. Wording says browser data is **not encrypted by SOLO Virtus** (ARCHITECTURE §6) |
| **D12** prefer local Supabase if this PC supports it; never install Docker automatically | Assessed read-only (§2). Docker/WSL aren't installed, so the plan uses a throwaway stack **in CI** plus a free development project, and keeps local Docker as an optional, separately approved path |
| **D13** existing project only after tests and approval; re-verify free tier | Out of M3 scope. Free-tier facts re-verified on 2026-12-09 (§3) and re-checked again before the D13 gate |
| **A3** lossless feed; no timestamp overlap | A **transaction-watermark-based state feed** (`xid8`; §4.4.3 and A25 in §10). It converges each device to the current server state; it is **not** a log of every intermediate event. **No timestamps and no sequence numbers allocated before commit** are used |
| **A4** offline use vs deliberate sign-out | Expired-but-stored session keeps working offline; after deliberate sign-out the bound profiles stay locked until the same account signs in again (§4.2) |
| **A7 / D29–D32** photos | Photo sync stays **deferred**. Photo bytes and photo metadata stay on the device in M3 (decision O3-4); backups still include them |
| **A8** RLS, two-account tests, no privileged keys in the client | Every table has RLS; table writes are revoked; RPCs check ownership; secret keys never in the browser, repo, logs or build; isolation tests with two synthetic accounts (§5, §7) |
| **A15 / O-1** explicit binding; profile isolation | Binding is a separate confirmed step per profile; a profile bound to account U is never opened, uploaded or merged under account V (§4.2) |
| **A17 / A19 / A21–A24** | Imports, restores and undos remain revisioned writes with outbox ops and tombstones; backup owner/profile ids are provenance only; the server sets `owner_id` from `auth.uid()` |
| **AUTH-8 F7** deletion semantics | Server refuses to revive a tombstone except through an explicit `undelete` op; refuses deletes with live dependents; never attaches children to deleted parents (§4.4.5) |
| **AUTH-8 F9 / F10** concurrency, stale previews | Same patterns on the server: state checked inside the writing transaction; idempotency keys; stale-base writes become conflicts |
| **A5 / A16** immutable program versions and snapshots | `program_versions` are insert-only on the server; session `prescription_snapshot` can't change after creation (§4.3.4) |

---

## 2. Development environment assessment (read-only, 2026-12-09)

Checked with read-only commands only; nothing was installed or changed.

| Item | Found |
|---|---|
| Hardware | Snapdragon X (ARM64), 10 cores, 15.6 GB RAM (about 4 GB free at the time), 754 GB free disk |
| Windows | Windows 11 **Home**, build 26300 |
| Virtualization | A hypervisor is running (`HypervisorPresent = True`, virtualization-based security active, `HvHost` running). Windows reports "virtualization firmware: False" when a hypervisor already owns it, so hardware virtualization is in use. |
| WSL | **Not installed** (`wsl --status`: "The Windows Subsystem for Linux is not installed") |
| Docker / Podman / Rancher | **Not installed** |
| Supabase CLI, `psql` | **Not installed** |
| Node.js | 26.14.0 ARM64 (installed in M0) |

**What local Supabase would need** (official docs, checked 2026-12-09):
- The Supabase CLI's local stack needs a **Docker-compatible container runtime**. On Windows that means Docker Desktop (recommended), Rancher Desktop or Podman, with **at least 7 GB of RAM** for the stack. ([Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started), [workflow](https://supabase.com/docs/guides/local-development/cli-workflows))
- **Docker Desktop on Windows ARM64 is "Early Access"**, uses only the WSL 2 backend, and needs WSL ≥ 2.1.5. The docs list Pro/Enterprise/Education editions for the Arm build; whether **Windows 11 Home on ARM64** is supported is **[UNVERIFIED]**. ([Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/))
- Supabase's container images for ARM64 **[UNVERIFIED]** on this machine.

**Options:**

| Option | Needs | Assessment |
|---|---|---|
| **A. Throwaway Supabase in GitHub Actions** (recommended for automated tests) | A CI workflow using `supabase/setup-cli` + `supabase start`/`db start`; Ubuntu runners already have Docker | **Nothing installed here, no account, no secrets** (the local stack's keys are fixed development defaults). Free for public repositories on standard runners ([GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)). Drawback: a slower edit-test loop (push → CI). Pin the action by commit SHA. |
| **B. Separate free development project** (recommended for interactive and phone testing) | Owner creates a free Supabase project with synthetic data only | Needed for M3b–M3d because a phone can't reach the CI stack. Uses the second free-project slot: the owner already has `solo-virtus` (§3). |
| C. Local Docker on this PC | Enable WSL 2, install Docker Desktop ARM64 (Early Access), give it ≥ 7 GB of 15.6 GB RAM | Possible but the riskiest: a system change, an early-access product, and an edition question. Only with separate approval, and only if A + B prove too slow. |

**Recommendation:** A for the SQL/RLS/sync test suite (every PR), B for interactive work and devices from M3b on. C is not needed.

---

## 3. Cost and free-tier facts (verified 2026-12-09 against official pages)

| Limit (Free plan) | Value | Source |
|---|---|---|
| Projects | 2 free projects in total; paused projects don't count | [Billing](https://supabase.com/docs/guides/platform/billing-on-supabase) |
| Database size | 500 MB per project | [Pricing](https://supabase.com/pricing) |
| Egress | 5 GB (+ 5 GB cached) per month, never billed on Free | [Egress](https://supabase.com/docs/guides/platform/manage-your-usage/egress) |
| Monthly active users | 50,000 | [Pricing](https://supabase.com/pricing) |
| Inactivity | Free projects are **paused after 1 week of inactivity** (data kept; restore from the dashboard) | [Pricing](https://supabase.com/pricing), [Billing](https://supabase.com/docs/guides/platform/billing-on-supabase) |
| Backups | **No automatic backups** on Free; Supabase recommends regular `db dump` exports | [Free plan backups](https://supabase.com/kb/faqs/platform/free-plan-backups) |
| Built-in email | **2 emails per hour**, sent **only to the organisation's team members' addresses**; custom SMTP lifts this | [Auth SMTP](https://supabase.com/docs/guides/auth/auth-smtp), [Rate limits](https://supabase.com/docs/guides/auth/rate-limits) |
| Sessions | Access token default 1 h; refresh tokens single-use, rotated, 10 s reuse window | [Sessions](https://supabase.com/docs/guides/auth/sessions) |
| API keys | Publishable key for browsers (RLS applies); secret keys bypass RLS and must stay server-side; legacy anon/service_role keys being phased out | [API keys](https://supabase.com/docs/guides/getting-started/api-keys) |

**What this means for SOLO Virtus:**
- **Email:** the owner is the only user and a team member, so password-reset mail works on the built-in service, within 2 per hour. No custom SMTP (and no new external service) is needed. **[UNVERIFIED until M3b]**: the reset flow end-to-end.
- **Pausing:** the production project will pause if the app isn't used for a week. Because SOLO Virtus is local-first, logging keeps working; sync shows "server unavailable" until the owner un-pauses it in the dashboard. The development project will pause between work sessions, which is fine.
- **Backups:** the app's own ZIP backups (M2b) stay the primary backup; server data is a sync copy, not the only copy.

**Usage estimate** (from the desktop Profile A benchmark: about 21,300 records for 3 years, so about 7,100 records per year):

| Item | Estimate | Share of Free limit |
|---|---|---|
| Database rows after uploading 3 years of history | about 21,000 rows; at ≈ 1 KB per row including indexes ≈ **20–30 MB** | ≈ 5 % of 500 MB |
| Growth per year | ≈ 7,000 rows ≈ **7–10 MB** | ≈ 2 % per year |
| Idempotency records (`processed_ops`) | one per pushed op, **kept indefinitely in M3 (A26)**; measured in M3a | small; see M3a measurements |
| Download of full history to a new device | ≈ **10–25 MB** of JSON, once per device | ≈ 0.5 % of monthly egress |
| Daily sync | a few KB to a few hundred KB | negligible |
| Photos | **0**: photo sync deferred | — |
| Monthly active users | 1 (+ 2 synthetic test accounts on the development project) | negligible |

Row-size figures are estimates **[UNVERIFIED]**; M3a measures real sizes on the CI stack with the Profile A fixture. **Cost: $0/month.** No paid add-on is needed.

---

## 4. Proposed architecture

### 4.1 What M2 built that M3 relies on
- One IndexedDB database per local profile (`sv2-p-<id>`), registered in `sv2-registry` with `boundUserId: null, bindingState: 'unbound'` and **no binding function yet**.
- Every write goes through the repository in one transaction: the record, a `record_revisions` entry, an `outbox` entry `{op_id, table, row_id, op, base_revision, revision, payload}` and the change counter.
- Local `revision` is a **local** counter; there is no server revision yet. Tombstones use `deleted_at`.
- Local-only stores: `photo_blobs`, `blob_chunks`, `legacy_sources`, `import_ledger`, `import_conflicts`, `restore_snapshots`, `record_revisions`, `meta`, `outbox`.

### 4.2 Authentication and explicit binding (M3b)

**Accounts**
- Email + password through Supabase Auth, using the **publishable key** only.
- **Sign-ups disabled** once the account exists. The development project's two synthetic test accounts are created in the dashboard with "auto-confirm" (no email needed).
- An `owner` row lists the single allowed user id. RPCs refuse any other signed-in user (defence in depth even with sign-ups off).

**Sessions**
- supabase-js with `persistSession: true`, `autoRefreshToken: true`, `storageKey: 'sv2-auth'`. Default 1-hour access tokens and rotating refresh tokens.
- **Offline:** a stored session with an expired access token still opens the bound profile, and logging works. Sync pauses with a banner until a refresh succeeds (A4).
- **Revoked or expired refresh token** (for example, a password change on another device): the app keeps the local data, stops syncing and asks the user to sign in again. Nothing is deleted.
- **Multiple tabs:** one supabase-js client per tab. Refresh races are a known risk: M3b includes a two-tab refresh test **[UNVERIFIED behaviour across tabs; to be tested]**.

**Password recovery**
- A password-reset email is sent to the owner's address. The redirect URL is allowlisted in the project. The 2-per-hour built-in limit is shown as a clear message, not a silent failure.

**Binding a local profile (A15)**
- Registry states: `unbound → binding(userId) → bound(userId)`, plus a resumable `binding` step. Binding only happens after an explicit, typed confirmation that shows:
  - the account email;
  - the profile name;
  - record counts;
  - that photos stay on this device;
  - that existing records will be uploaded.
- **Rules:**
  1. Never bound automatically on sign-in.
  2. A profile bound to user U is **never** opened, uploaded or merged while V is signed in.
  3. Binding is one-way. To move data to another account, the owner exports a backup and restores it into a new profile (the existing tested path).
  4. **If the account already has data on the server** and the local profile also has data, the default is to **download the account into a new local profile**. Merging the two is done deliberately by restoring a backup with Merge into the bound profile, which reuses the tested M2b restore rules and produces ordinary synced writes.
- **Unbound profiles keep working** without an account, exactly as in M2.

**Sign-out (A4)**
- **Sign out:** removes the stored session. Bound profiles become locked: the app can't open them until the same account signs in again, which needs a network connection. The data stays on the device.
- **Sign out and erase this device:** refused while unsynced outbox entries exist. If local-only photos exist, it requires a backup export or a typed confirmation first. It deletes only that account's bound profile databases, never unbound profiles and never V1 storage.
- "Sign out everywhere" (global sign-out) is offered separately and explained.

### 4.3 Remote schema and database security (M3a)

#### 4.3.1 Layout
- **`public` schema** (exposed through the Data API): one table per synced entity from `DATABASE_SCHEMA.md` §3a, **except** photo metadata in M3 (O3-4). Covered: `programs`, `exercises`, `program_versions`, `skill_stage_log`, `sessions`, `session_exercises`, `sets`, `activities`, `mobility_completions`, `meal_logs`, `checkins`, `recovery_metrics`, `bodyweights`, `profile`, `preferences`.
- **`private` schema** (not exposed): `owner`, `processed_ops`, `devices`, `sync_state`, `row_history` (O3-6), helper functions. Not reachable through the Data API at all.
- **Columns:**
  - common columns (`DATABASE_SCHEMA.md` §2): `owner_id`, `revision`, `txid xid8`, `updated_at`, `deleted_at`, `schema_version`, `source`, `source_ref`;
  - typed columns for keys, foreign keys, dates and unique constraints;
  - `jsonb` only for nested values such as `{text, value, unit}`.

#### 4.3.2 Versioned migrations
- `supabase/migrations/<timestamp>_<name>.sql`, forward-only, reviewed like code.
- **Never edit an applied migration.** A rollback is a new forward migration.
- **CI:** applies all migrations to a fresh database on every PR, runs the database tests and checks that nothing is left unmigrated (`db diff` empty).
- **Applying to the development project:** done by the owner with the CLI (the owner signs in to the CLI themselves; no token is shared with Claude Code) or pasted in the SQL editor. **Production:** only at the D13 gate.

#### 4.3.3 RLS, grants and function permissions (A8)
- **Defaults:**
  - `alter default privileges` revokes everything from `anon`/`authenticated` on new tables and functions;
  - each grant below is explicit.
- **Every table in `public`:** RLS **enabled and forced**. One `select` policy: `owner_id = auth.uid()` and the user is in `private.owner`. No insert/update/delete grants to `anon` or `authenticated`.
- **Writes** happen only through RPCs:
  - `apply_changes(device_id, ops)`, `pull_changes(since, watermark, after_key, limit)`, `list_manifest(table, after_id, limit)`, `register_device(label)`;
  - all are `security definer` with `set search_path = ''`, check `auth.uid()` against `private.owner`, and set `owner_id` server-side;
  - execute is granted to `authenticated` only and revoked from `public`/`anon`.
- **Limits:** request size (for example ≤ 500 ops and ≤ 2 MB per call) and payload size per row, enforced in the RPC.
- **Storage:** no buckets in M3.
- **Checks:** the Supabase security advisor/linter runs clean in CI **[tool availability to confirm in M3a]**.

#### 4.3.4 Server-side validation (no prescriptions encoded)
- **Constraints:** types, enums, `local_date` format, finite and non-negative physical values, required fields and string lengths mirror the zod schemas (`backupSchemas.ts`). Keys are owner-scoped `(owner_id, id)`, so a reference only resolves among the caller's own rows. Parent checks are lock-based triggers rather than plain foreign keys, because tombstones may legitimately point at a parent the server never had, as they can on the client (§10.5). Unique keys follow `DATABASE_SCHEMA.md` §5.
- **Program versions:**
  - stored as the exact canonical text;
  - the server checks `sha256(content) = content_sha256` and that the id matches the deterministic id;
  - insert-only: a trigger refuses updates and deletes.
- **Sessions:** `prescription_snapshot` can't change after insert (trigger).
- **Parity test** (prevents drift between client and server rules): every zod-valid fixture is accepted by `apply_changes`, and every adversarial fixture from the M2b F8 tests is refused.

#### 4.3.5 Triggers
- On every write: `revision = old.revision + 1`, `updated_at = now()`, `txid = pg_current_xact_id()`.
- These run even for privileged writes, so the change feed can't be bypassed.

### 4.4 Synchronization (M3c)

#### 4.4.1 Local changes needed
- **New local fields:** `server_revision` (last revision confirmed by the server) and `synced_at`.
- **New local stores:** `sync_state` (cursor, device id, upload progress) and `sync_conflicts` (review queue).
- Each is an additive Dexie version with an upgrade fixture test (A23).
- The local `revision` stays as the local history counter. **Compare-and-set against the server always uses `server_revision`.**

#### 4.4.2 Push (atomic local writes, idempotent mutations)
1. **Batching:** the outbox is read in order. Several pending **ordinary edits** of the same row may be coalesced into one push of the row's current state. Deletes, undeletes, replacements and immutable-history ops are never merged in a way that changes their meaning (A27). **Once selected for sending, the op is frozen as an immutable envelope** (A27, §10): op id, table, row id, op type, base server revision, canonical payload, payload hash and the local revision it covers. Retries resend exactly that envelope; later edits stay separate pending work. At most one in-flight op per row.
2. **Per op on the server** (`apply_changes`, savepoint per op):
   - If `processed_ops(owner, op_id)` exists: return the stored result. If the same `op_id` arrives with a **different payload hash**, refuse it as a client bug.
   - Otherwise compare-and-set: apply only if `revision = base_server_revision`, or if the row is absent and the base is null.
   - Store the result.
3. **Results** are matched by `op_id`, so out-of-order responses don't matter. In one local transaction: `server_revision = max(known, returned)` and the outbox entries for that row up to the pushed one are removed. Edits made while the push was in flight stay in the outbox.
4. **Errors:** network errors retry with backoff (≤ 5 min). Validation errors move the op to a visible failed list. Nothing is dropped.

#### 4.4.3 Pull: transaction-watermark state feed (A3, A25)
- Every row carries `txid xid8`. The pull session takes a watermark `W = pg_snapshot_xmin(pg_current_snapshot())`. Every transaction with an id below `W` has finished.
- It returns rows with `since ≤ txid < W` ordered by `(txid, table, id)`, in pages. `W` is fixed for the session; `cursor = W` is stored **only after all pages are applied**, each page in one local transaction.
- **Why it's lossless:** a transaction still running when `W` is taken has an id ≥ `W`, so it's included by the next pull. This is the approved design in `ARCHITECTURE.md` §5.3.
- **Rejected alternatives:**
  - timestamp overlap windows;
  - sequence numbers allocated before commit.

  Both can skip a row committed out of order.
- **Known effect:** a long transaction anywhere in the database holds `W` back. That **delays** sync but never loses data. M3a measures whether Supabase's own background jobs hold `W` noticeably on the development project **[UNVERIFIED]**.
- **Pulled rows** never overwrite a row with pending local changes; the push settles it first (applied or conflict).
- **Pulled tombstones** become local tombstones through the repository (history kept).

#### 4.4.4 Conflicts and revisions
| Case | Handling |
|---|---|
| Same row edited on two devices | Server refuses the stale write → `conflict` with the server row. The client keeps both versions in `sync_conflicts` and shows a review item: keep server, keep mine (re-pushed against the new server revision), or edit. Settings/preferences: decided by server revisions and per-field rules, **never by client clocks**; the other value is logged. Protected training records keep both versions until resolved. |
| Same unique key created on two devices offline (e.g. two check-ins for one date) | Server unique violation → `duplicate-key` conflict, shown for review; never auto-deleted |
| Edit vs delete | Delete is a tombstone with a base revision, so either order conflicts. For protected data (completed sessions, sets, activities) the default is **keep and ask** |
| Separate additions | Separate rows; no conflict |

#### 4.4.5 Tombstones and no resurrection (F7 on the server)
- An upsert on a tombstoned row is **refused**. Only an explicit `undelete` op can revive it; that's what M2b's opt-in "bring back records I deleted" produces.
- A delete is refused while live children exist, and an insert under a deleted parent is refused. Both come back as conflicts with reasons.
- **Tombstones are kept indefinitely in M3** (the volume is tiny), so no device can fall behind a purge horizon. Purging stays designed (`ARCHITECTURE.md` §5.5) but unimplemented (O3-7).
- **Full reconciliation** (`list_manifest`) is still implemented for lost or corrupt cursors. A row that was synced before but is missing on the server goes to a "missing on server" review queue, never a silent delete.

#### 4.4.6 Initial synchronization
| Situation | Behaviour |
|---|---|
| First device, server empty | After binding, an **explicit "Upload N records" approval**. The upload sends the current state of every live row and tombstone, in dependency order, with deterministic op ids (UUID v5 of profile + table + row + local revision), so an interrupted upload resumes without duplicates. Pre-binding outbox entries are superseded once the upload completes. |
| New device, server has data | Create a new local profile bound to the account, then page through the full feed from `since = 0`. Resumable. |
| Both have data | Default: download into a new profile (§4.2). Merging is via a deliberate backup restore. |

#### 4.4.7 Multi-tab and concurrent devices
- Only one tab per profile syncs at a time, coordinated with the Web Locks API **[support in the owner's Safari to be confirmed in M3d]**. The other tabs see results through IndexedDB.
- Concurrent devices are handled by compare-and-set, idempotency and the feed (§4.4.2–4.4.4).

#### 4.4.8 Offline
- The outbox holds edits indefinitely, the UI shows the unsynced count, and logging is never blocked.
- No service worker in M3 (that's M7), so "offline" here means the app is open or reloaded from cache. **No offline-install claim.**

#### 4.4.9 Backup and restore compatibility
- Export, restore, import and undo keep working on bound profiles. Their writes are ordinary revisioned writes, so they sync. Backups stay complete local copies (D14).
- **Restore Replace on a bound profile** also deletes those records on the user's other devices. The preview must say so in plain words and require the typed confirmation.
- Backup `owner_id`/`profile_id` remain provenance only. A backup from another account is imported as new data owned by the signed-in account; it never grants server access.

#### 4.4.10 Immutable history and actual training records
- `program_versions` are insert-only.
- Session prescription snapshots never change.
- Completed sessions, sets and activities change only through an explicit owner edit, which the server records in `private.row_history` (O3-6).
- Local `record_revisions` continue as before.

---

## 5. Security and privacy considerations

| Risk | Control |
|---|---|
| Cross-account access | RLS on every table, no table writes, RPC ownership checks, composite owner foreign keys, `private` schema not exposed, `owner` allowlist; two-account tests for every table and RPC (read, write, delete, pull, manifest) |
| Privileged key leak | Only the publishable key and project URL are in the browser build (public by design). Secret keys are never used by the app; tests on the CI stack use its fixed local keys; development-project test credentials live in an untracked file **outside the repo**; a CI check fails the build if a secret-key or JWT pattern appears in `dist/` or the repo |
| Session theft through script injection | The strict CSP stays (`script-src 'self'`). `connect-src` gains only the one Supabase URL |
| Stale or replayed requests | Idempotency keys, compare-and-set, payload-hash check on reused op ids |
| Data loss through sync | Nothing is deleted by sync without a tombstone; conflicts are kept; "missing on server" is reviewed; backups unchanged |
| Accidental upload | Binding and the first upload are separate explicit approvals; photos never upload |
| Real data in development | Only synthetic fixtures; the development project holds no owner data; real-data import stays unauthorized |
| Device data at rest | Labelled as not encrypted by SOLO Virtus; sign-out locks, "erase" deletes only after unsynced-data checks |
| Free project pause | Local-first keeps logging; sync shows a clear "server unavailable" state |
| Logging | RPCs and the client never log row payloads or tokens |

---

## 6. Stages: scope, dependencies, security, acceptance, rollback, decisions

### M3a — Development environment and database security
- **Depends on:** this proposal approved; O3-1 (CI stack).
- **Scope:**
  - `supabase/` folder with config and migrations;
  - all tables, triggers, constraints, RLS, grants and RPCs, including the full `apply_changes`/`pull_changes`/`list_manifest` server logic;
  - a CI job that starts the throwaway stack and runs database tests (pgTAP and/or Vitest with supabase-js using two synthetic users);
  - a secret-pattern scan of the build and repo;
  - row-size measurement with the Profile A fixture.

  No app UI changes.
- **Security:** everything in §4.3, plus default-deny privileges and a linter run.
- **Acceptance:**
  - migrations apply from empty and are idempotent in CI;
  - every table and RPC denies anonymous and cross-account access (reads, writes, deletes, pull, manifest);
  - direct table writes fail for both roles;
  - the server validation parity test passes;
  - commit-ordering tests pass: two connections where the transaction with the lower xid commits later; a long transaction holding the watermark; a row updated during paging;
  - idempotency: a duplicate `op_id` gives the same result, and a reused `op_id` with a different payload is refused;
  - stale-base writes become conflicts;
  - an undelete without the explicit op is refused;
  - deleting with live dependents is refused;
  - program versions can't be updated.
- **Rollback:** nothing deployed. Revert the PR; the CI stack is thrown away after each run.
- **Owner decisions:** O3-1, O3-6, O3-8.

### M3b — Authentication and explicit binding
- **Depends on:** M3a merged; O3-2 (development project created **by the owner**); O3-3.
- **Scope:**
  - `@supabase/supabase-js` (version verified before install, licence and size checked);
  - sign-in, password reset, sign-out, "sign out and erase", "sign out everywhere";
  - registry binding states and the lock after sign-out;
  - the binding flow with typed confirmation;
  - settings showing the account and binding state.

  No data upload yet: binding only records the account.
- **Security:** the publishable key only; the session in `sv2-auth`; CSP `connect-src` limited to the project URL; no automatic binding; cross-account open refused.
- **Acceptance:**
  - sign-in/out, persisted session across reloads;
  - expired access token offline still opens the profile and allows logging;
  - a revoked refresh token stops sync and keeps data;
  - after sign-out the bound profile can't be opened;
  - an account V can't open U's profile;
  - unbound profiles keep working;
  - erase is refused while unsynced ops exist;
  - password reset works within the documented rate limit;
  - two-tab refresh test;
  - V1 storage untouched;
  - all M1/M2 tests still pass.
- **Rollback:** feature-flagged sign-in. With it off, the app behaves exactly like M2. Bound registry entries keep their metadata and aren't deleted.
- **Owner decisions:** O3-2, O3-3, O3-5.

### M3c — Synchronization engine
- **Depends on:** M3b merged.
- **Scope:**
  - local schema additions (`server_revision`, `sync_state`, `sync_conflicts`) with upgrade tests;
  - push with coalescing, pull with watermark and paging;
  - conflict queue and minimal review UI;
  - initial upload (approved, resumable) and initial download;
  - manifest reconciliation;
  - multi-tab lock;
  - a Sync status screen (last sync, unsynced count, conflicts, failed ops, server unavailable).
- **Security:** everything through RPCs; no secret keys; no photo data; payload limits.
- **Acceptance** (automated, against the CI stack; see §7 for the full list): concurrent writes, interrupted sync, stale clients, duplicate mutations, account isolation, offline logging, sign-out, deletion propagation, restore behaviour, no resurrection, lossless ordering under concurrency, initial upload resume, Profile A upload size and time measured.
- **Rollback:** sync can be switched off per profile; local data and backups are unaffected. Server data can be wiped only on the development project.
- **Owner decisions:** O3-4, O3-7.

### M3d — Cross-device integration and physical acceptance
- **Depends on:** M3c merged; the development project; a phone-test method (the AUTH-9 helper after its listed improvements, or a new approval).
- **Scope:**
  - two-device test plan (this computer in Edge + the iPhone in Safari) with synthetic accounts and data;
  - a documented production-readiness checklist for the D13 gate (re-verified free-tier limits, sign-ups off, redirect URLs, keys, linter clean, backups exported first).
- **Acceptance** (owner-reported on the phone):
  - sign-in persists on the phone;
  - offline logging on the phone syncs later;
  - edits on both devices merge or show conflicts;
  - a delete on one device stays deleted on the other;
  - restore on one device propagates as previewed;
  - sign-out locks the data;
  - password reset reaches the inbox;
  - **M3b P1–P5 repeated on the M3b code as merged** (deferred from M3b after the F19–F22 corrections, owner approval 2026-12-13). All five, with particular attention to:
    - P2, password recovery in Safari;
    - P4, offline sign-out;
    - P5, account isolation.
- **Rollback:** sign out and erase the test profiles; delete the development project if wanted.
- **Owner decisions:** whether to proceed to the D13 gate.

---

## 7. Test plan (all stages, synthetic data only)

| Area | Tests |
|---|---|
| **Concurrent writes** | Two clients edit the same row → exactly one applies, the other conflicts; both versions kept. Two clients add different rows → both apply. Same unique key from two devices → duplicate-key conflict. |
| **Commit ordering** | Lower xid commits after a higher one → the next pull returns it. Long transaction holds the watermark → delay, no loss. Row updated during a paged pull → fetched next time. Thousands of randomized interleavings in CI. |
| **Interrupted sync** | Network cut after the server applied but before the client stored the result → retry returns the stored result (no double apply). Tab closed mid-pull → cursor unchanged, next pull repeats safely. Interrupted initial upload resumes without duplicates. |
| **Stale clients** | A device offline for a long time pushes old edits → conflicts, no overwrite. Lost or corrupt cursor → manifest reconciliation. Client with an older local schema → `update-required` (A23). |
| **Duplicate mutations** | Same op sent twice, concurrently and sequentially → one application. Same op id with a different payload → refused. |
| **Account isolation** | For every table and RPC: anonymous and other-account read, write, delete, pull and manifest are denied. Direct table writes denied. Profile bound to U can't be opened under V. Backup from account U restored under V stays V's data only. |
| **Offline logging** | With the network off: logging, edits and deletes work; the outbox grows; everything syncs on reconnect; an expired access token doesn't block logging. |
| **Sign-out** | Sign-out locks bound profiles; sign-in with the same account unlocks; another account can't; erase refused with unsynced ops; unbound profiles unaffected. |
| **Deletion propagation** | A delete on device 1 tombstones on device 2. Edit vs delete conflicts. No resurrection by a stale upsert. Undelete only by the explicit op. Delete with live children refused. |
| **Restore behaviour** | Merge restore syncs as ordinary writes. Replace restore propagates deletions after the explicit warning. Undo restore propagates. A restore preview is stale after a sync changes data (A21). |
| **Immutability** | Program versions can't be updated or deleted; snapshots can't change; completed records change only through audited edits. |
| **Regression** | All M1/M2 unit and browser tests; the V1 suite; bundle budget; privacy and secret scans. |

---

## 8. Remaining decisions for the owner

| ID | Decision | Recommendation |
|---|---|---|
| O3-1 | Use a throwaway Supabase stack inside GitHub Actions for database tests (adds the `supabase/setup-cli` action, pinned) | **Yes** |
| O3-2 | Create a **separate free development project** (synthetic data only), done by the owner in the Supabase dashboard; uses the second free-project slot | Yes, at the start of M3b |
| O3-3 | Account model: one owner account, sign-ups disabled, two synthetic test accounts only on the development project | Yes |
| O3-4 | Keep photo metadata and photo bytes **device-only** in M3 (photo sync stays deferred, D29) | Yes |
| O3-5 | Offer "sign out everywhere" in addition to local sign-out | Yes |
| O3-6 | Server-side audit history only for completed training records (`private.row_history`) | Yes (small volume) |
| O3-7 | Keep tombstones indefinitely in M3; implement purging later only if needed | Yes |
| O3-8 | Server validation mirrors the zod schemas, plus a parity test, rather than a second independent rule set | Yes |
| O3-9 | Local Docker/WSL on this computer | **Not needed**; revisit only if the CI loop proves too slow (separate approval) |
| O3-10 | Production project (D13) | Not in M3. Separate approval after M3d. |

## 9. Not in M3
Garmin, photo sync, the service worker and installed-PWA behaviour (M7), real owner data import, production Supabase configuration, deployment, paid services, an app lock (D6), and push notifications.

## 10. AUTH-11 refinements (A25–A34) and the M3a server contract

These refinements are binding. They supersede any earlier wording above or in `ARCHITECTURE.md`/`DATABASE_SCHEMA.md`.

### 10.1 Watermark-based state synchronization (A25)
- **What it is:** a *state* feed. Each pull returns the **current** version of every row changed since the device's last acknowledged watermark. A row changed three times between pulls is returned once, in its latest state. Intermediate versions are not part of the feed. Where history matters, it's kept separately and immutably: the client's `record_revisions`, and the server's `private.row_history` for completed training records (O3-6).
- **Watermark:** `W = pg_snapshot_xmin(pg_current_snapshot())`. Every transaction id below `W` has finished. A pull session returns rows with `since ≤ txid < W`.
- **Why nothing is missed:**
  - a transaction still running, or one that has **not yet acquired a transaction id**, will get an id ≥ `W`;
  - a row rewritten during the session gets a new `txid` ≥ `W`;
  - either way, the next session (from `since = W`) returns it. Rows written together in one transaction share a `txid`.
- **Server-issued, protected boundaries:**
  - The first page is accepted only if `since` is `0` or ≤ the device's **acknowledged** cursor, which the server stores per device.
  - `W` and the page position are carried in an HMAC-signed page token (server-held secret), so a client can't invent a future watermark or skip a page boundary.
  - The final page returns a signed acknowledgement token. `ack_pull` advances the device cursor only to that `W`, and never beyond the current watermark.
  - Arbitrary future cursors are refused.
- **Stable pagination key:** `(txid, table, id)`.
- **Full reconciliation** after cursor loss: pull from `0`, or page the manifest.
- **Tests (M3a, two or more real connections):**
  - a lower xid commits after a higher one;
  - a long transaction holds `W`;
  - a transaction without an xid at `W` time writes later;
  - several rows in one transaction;
  - a row or tombstone updated between pages;
  - concurrent push during a pull;
  - an interrupted session (no ack) is repeated safely;
  - forged or future tokens are refused;
  - randomized convergence: the final client state equals the server state.

### 10.2 Idempotency (A26)
- `private.processed_ops(owner_id, op_id)` is **kept indefinitely in M3**. Pruning needs a separate, approved protocol after measured costs.
- Each op first inserts its op id and server-computed payload hash, then applies, then stores the result, **all in one transaction**. A concurrent duplicate waits on the unique key and then returns the stored result.
- A reused op id with a different payload hash is refused.
- **Tests:**
  - concurrent duplicate;
  - retry after commit without acknowledgement;
  - different hash;
  - replay after delete and explicit undelete;
  - replay of an interrupted initial upload (deterministic ids).

### 10.3 Immutable mutation envelopes (A27)
- **Envelope:** `{op_id, table, row_id, op, base_revision, payload, payload_hash, local_revision}`.
- **Op types:** `insert`, `update` (allowed fields only), `delete` (tombstone), `undelete` (explicit restore), `replace` (whole-row replacement for restore/conflict resolution; never for immutable tables).
- **Payload hash:** the client's hash must equal the server's SHA-256 of the canonical envelope, which catches serialization drift.
- **Client behaviour (M3c):**
  - an acknowledgement removes only the outbox entries covered by that envelope (`local_revision` boundary);
  - edits made while it is in flight stay pending.

### 10.4 Account isolation (A28)
- **Production** stays single-owner. Tests use **two authorized synthetic accounts with separate data**, plus a **third authenticated but unauthorized** account, plus **anonymous** access.
- **Covered:**
  - direct table reads and writes;
  - every exposed RPC and function grant;
  - forged owner ids;
  - references to another account's ids;
  - conflict responses, manifest and feed contents;
  - device registration and ownership.
- **Ownership is part of every key.** Primary keys are `(owner_id, id)`, so deterministic ids can't collide across accounts and a reference can only resolve inside the caller's own data.
- **Privileged functions:**
  - `security definer` functions are owned by the migration role, use `search_path = ''` and fully qualified names, and check the caller explicitly;
  - they never rely on RLS (their owner bypasses RLS, which the tests report);
  - RLS is enabled and forced on every exposed table.

### 10.5 Concurrent dependency integrity (A29)
- **Enforced by triggers** that run on every write path:
  - a live child locks its parent (`FOR SHARE`) and requires it to be live;
  - tombstoning a parent locks it (`FOR NO KEY UPDATE`) and requires no live children.
- **Why this is race-free:** the two locks conflict, so overlapping transactions serialize. Under READ COMMITTED, the later one re-reads the committed state and refuses.
- **Lock order:** parent before child within an op; ops in the client's causal order. A deadlock aborts one transaction, which retries idempotently.
- **Unique logical keys** are database unique constraints.
- **Program versions** can never be deleted, so a session's version reference can't dangle.
- **Tests:** overlapping transactions on separate connections, for every pairing listed in A29.

### 10.6 Durable handling of pulled conflicts (A30, client, M3c)
- Before the cursor advances, every pulled row must be applied, **or** stored durably in `sync_deferred`/`sync_conflicts` with both versions (tombstones included), in the same local transaction as the page.
- Applying remote rows writes history but **no outbox entry**, so there are no echo pushes.
- **Tests:** interruption between page and cursor; pending edits; server deletes; resolution.

### 10.7 Authentication states (A31, client, M3b)
| State | Behaviour |
|---|---|
| Offline with a stored session | Bound profile opens; logging works; sync paused |
| Expired access token | Same; sync resumes after refresh |
| Revoked refresh token | Sync stops; data kept; sign-in requested |
| Deliberate local sign-out | Bound profiles locked until the same account signs in |
| Global sign-out | Other devices lose sync on their next refresh. **It can't immediately cut off a disconnected device**, and already-issued access tokens stay valid until they expire (≤ 1 h) |
| Account switching | Profiles bound to the other account stay locked; never opened, uploaded or merged |
| Sync disabled | Bound profile stays usable locally; outbox grows |
| Auth feature flag off | **Signed-out bound profiles stay locked.** The flag never unlocks them; only unbound profiles are usable |

Locking is not encryption, and it doesn't protect against anyone with full access to the browser's storage. Auth failures never erase data. Password recovery is verified with Safari's actual flow before production.

### 10.8 Account initialization (A32)
- **Server state** `private.account_init`, per account: `empty → initializing(device, started_at) → initialized`.
  - `begin_initial_upload` atomically claims `empty`. A second device gets `in_progress_elsewhere`, or `has_data` if the account is already initialized.
  - `complete_initial_upload` finishes it.
  - A claim that has stalled can be taken over only explicitly.
- **Client states (M3c):** bound-not-uploaded, uploading, downloading, interrupted, initialized, initialization-conflict.
- **Pre-binding outbox entries** are removed only after the server confirms the matching rows. Edits made during the upload stay pending.
- **Tests:** interruption at each boundary; two devices initializing at once.

### 10.9 Protocol and schema compatibility (A33)
- **Every RPC** takes `p_protocol`.
  - The server keeps `min_supported` and `current` (protocol **1**) and refuses anything outside that range with `update_required`, **before** any mutation.
  - Rows must carry a supported `schema_version` (currently `{1}`).
- **`update` ops** only touch allowed fields, so unknown fields stored by a newer client are kept. **`replace`** is refused when the stored row has a newer `schema_version` than the client supports.
- **Ordering:** server migrations are additive and deployed **before** a client that needs them. The minimum client version is raised only by a migration.
- **Outdated clients** are told `update_required`. Their local data and pending ops are kept, never discarded.

### 10.10 Fail-closed privacy and CI (A34)
- **Locally:** `npm run privacy` (path, fixture, deny-list **and secret-pattern** scan) runs **before** every commit and push, chained so that a finding stops the operation.
- **In CI:** the same scan runs independently.
- **Secret patterns** are precise, not broad:
  - JWTs;
  - `sb_secret_` keys;
  - Supabase project URLs (`<ref>.supabase.co`, not `supabase.com` documentation links);
  - private keys;
  - cloud and GitHub tokens.

  There is no blanket suppression. Any exclusion must be narrow and documented in the script.
- **Workflows:**
  - every action pinned by commit SHA;
  - `contents: read` only;
  - no production secrets;
  - `pull_request` (not `pull_request_target`);
  - the disposable Supabase stack's local keys exist only inside the job and are never committed, logged or published;
  - no service is exposed publicly.

### 10.11 Other clarifications
- **Conflict resolution** never uses client wall clocks alone (revisions or per-field rules).
- **Server validation:**
  - **Row structure:** checked against JSON Schemas **generated from the client's zod schemas** (`pg_jsonschema`; single source of truth, with a drift test).
  - **Rules JSON Schema can't express** (real dates and timestamps; table update rules; snapshot/version match) are written in SQL.
  - **Program content:** structure from the generated schema, plus an SQL port of the program cross-reference rules. The server **recomputes** the canonical JSON, SHA-256 and UUID v5 itself.
  - **Parity tests** compare the client and server verdicts and canonical outputs on valid and adversarial fixtures (Unicode, escapes, numbers, dates, ids).
- **Backup and restore:** all M2b safeguards are kept. Replace on a bound profile explains that deletions reach other devices. Provenance never grants account authority. Remote changes invalidate an open restore preview (the change counter moves).
- **Storage:** measured in M3a with the three-year Profile A fixture, including:
  - tables, indexes and tombstones;
  - idempotency records, audit history and sync bookkeeping;
  - repeated edits.

## 11. M3a as implemented (PR #8, for review; corrected by §12)

### 11.1 Files
| Path | What it is |
|---|---|
| `supabase/config.toml` | Configuration of the **disposable CI stack only** (generated from the CLI v2.122.1 template; unused services off; public sign-ups off) |
| `supabase/migrations/20261209100000_sv_core.sql` | Schemas, private bookkeeping, the 15 entity tables, triggers, RLS, grants |
| `supabase/migrations/20261209100100_sv_validation.sql` | Canonical JSON, SHA-256, UUID v5, dates/timestamps, trimmed names, program cross-reference rules, `validate_row` |
| `supabase/migrations/20261209100200_sv_generated_schemas.sql` | **Generated** JSON Schemas from the client zod schemas (drift-tested in the unit suite) |
| `supabase/migrations/20261209100300_sv_rpc.sql` | Protocol-1 RPCs and their private helpers |
| `app/server-tests/*` | 53 database tests (privileges, apply, concurrency, feed, parity, storage), run only by the CI `database` job |
| `.github/workflows/ci.yml` | New `database` job; every action pinned by SHA; `persist-credentials: false` |

### 11.2 Schema
- **15 entity tables** in `public`, the client's synced stores minus `photo_meta` (O3-4). Each has:
  - primary key `(owner_id, id)`;
  - `revision` and `txid xid8`, both set by a trigger;
  - `server_updated_at`;
  - `data jsonb` (the full client row);
  - **generated** columns: `deleted`, keys, parent ids.
- **Unique keys:** exactly the client's.
  - `programs (owner_id, key)`;
  - `exercises (owner_id, program_id, key)`;
  - `program_versions (owner_id, program_id, content_sha256)`.
- **Private tables:**
  - `protocol`, `server_secret`, `allowed_accounts`, `devices`;
  - `processed_ops` (kept indefinitely), `account_init`, `row_history`;
  - `row_schemas`, `program_schemas`;
  - `entity_tables` (update/remove rules, immutable fields, audit flag), `entity_parents`.
- **Triggers, which run on every write path including the owner role's:**

  | Trigger | Effect |
  |---|---|
  | stamp | Revision +1, `txid`, server time; identity never changes |
  | no hard delete | Rows are only ever tombstoned |
  | immutable fields | `program_versions` and `skill_stage_log` can't change at all; keys, parent links and prescription snapshots can't change |
  | child | A live child locks its parent `FOR SHARE` and needs it to be live |
  | parent | A parent can't be tombstoned while it has live children |
  | history | Previous version of sessions, session exercises, sets and activities goes to `row_history` |

### 11.3 Privilege and RLS matrix (CI-verified)
| Object | `anon` | `authenticated` (any) | Allowed account | RPC owner (`postgres`) |
|---|---|---|---|---|
| Entity tables: select | no | own rows only (RLS enabled **and forced**) | own rows | all (bypasses RLS: **yes**, reported by the test) |
| Entity tables: insert/update/delete/truncate | no | no | no (only through RPCs) | yes, but triggers always apply |
| `private` schema | no usage | no usage | no usage | owner |
| `sv_*` RPCs | no execute | execute, then `sv:not_authorized` unless allowed | yes | — |
| `private.*` functions | no | no | no | owner |

The RPCs are `SECURITY DEFINER` with `search_path = ''`, fully qualified names and explicit `auth.uid()` + `allowed_accounts` checks; every query filters by `owner_id`.

### 11.4 RPC contracts (protocol 1)
| RPC | Arguments | Returns / errors |
|---|---|---|
| `sv_register_device` | `p_protocol, p_device_id, p_label` | `{device_id, acked_cursor}`; upsert, scoped to the account |
| `sv_account_status` | `p_protocol` | `{state: empty \| initializing \| initialized, initializing_device, started_at, protocol{min_supported, current, schema_versions}}` |
| `sv_begin_initial_upload` | `p_protocol, p_device_id, p_take_over` | `claimed` (plus `taken_over`) \| `in_progress_elsewhere` \| `has_data` |
| `sv_complete_initial_upload` | `p_protocol, p_device_id` | `initialized`, or `sv:not_initializing` |
| `sv_apply_changes` | `p_protocol, p_device_id, p_ops` (1–500 envelopes, ≤ 2 MB) | `{results: [{op_id, table, row_id, local_revision, status: applied\|conflict\|rejected, reason, message, revision, replayed, noop, server_row}]}`. `sv:not_initialized` unless the account is initialized or this device is initializing it |
| `sv_pull_changes` | `p_protocol, p_device_id, p_since \| p_page_token, p_limit ≤ 1000` | `{rows: [{table, id, txid, revision, deleted, data}], watermark, next_page_token \| ack_token}` |
| `sv_ack_pull` | `p_protocol, p_device_id, p_ack_token` | `{acked_cursor}`; moves forward only |
| `sv_list_manifest` | `p_protocol, p_table, p_after, p_limit ≤ 5000` | `{rows: [{id, revision, deleted}], next_after}` |

- **Conflict reasons:** `stale`, `exists`, `deleted`, `not_found`, `not_deleted`, `duplicate_key`, `parent_missing`, `parent_deleted`, `has_live_children`.
- **Rejection reasons:** `invalid`, `not_allowed`, `immutable`, `payload_hash_mismatch`, `op_id_reused`, `update_required`.
- **Errors** (raised; nothing is applied): `sv:not_authenticated`, `sv:not_authorized`, `sv:update_required`, `sv:unknown_device`, `sv:invalid_request`, `sv:payload_too_large`, `sv:invalid_cursor`, `sv:invalid_token`, `sv:not_initialized`, `sv:not_initializing`.

### 11.5 Watermark algorithm and why it is correct
1. **First page:**
   - `since` must be `0` or ≤ the device's acknowledged cursor;
   - `W = pg_snapshot_xmin(pg_current_snapshot())`;
   - rows with `since ≤ txid < W` are returned in `(txid, table, id)` order, `p_limit` per page.
2. **Each later page** carries `{owner, device, since, W, last (txid, table, id)}` in a token signed with HMAC-SHA-256, using a secret that never leaves the database. The final page returns a signed acknowledgement token for `W`.
3. **Acknowledgement:** `sv_ack_pull` sets the device cursor to `max(cursor, W)`.

**Why no change is missed.** Every transaction with an id below `W` had finished when `W` was taken, so its rows are visible to every later page. The only rows that change after `W` is taken are written by transactions that either:
- were still running at that moment (id ≥ `W`), or
- had no xid yet, so they get an id ≥ the next xid, which is ≥ `W`.

Their `txid` is therefore ≥ `W`, so they drop out of this session and are returned by the next one (from `since = W`). This holds for new rows, updates and tombstones alike. Applying a row is idempotent (by revision), so seeing it twice is harmless.

**Tests that prove it, on separate connections:**
- a lower xid commits after a higher one;
- a transaction with no xid writes after `W` was taken;
- a long transaction holds `W` back;
- several rows from one transaction are split across pages;
- rows and tombstones change between pages;
- concurrent pushes happen during a pull;
- an interrupted session is repeated;
- forged, foreign and future tokens and cursors are refused;
- 25 rounds of randomized interleaving converge exactly to the server state.

### 11.6 Concurrency, dependency integrity and idempotency
- **Dependency integrity:** a live child takes `FOR SHARE` on its parent; a parent tombstone holds its row lock. The two conflict, so overlapping transactions serialize, and the later one re-reads the committed state (READ COMMITTED) and refuses.
- **Lock order:** parent before child within an op. A cross-batch deadlock is detected by Postgres and aborts one call, which the client retries idempotently.
- **Tests:** six pairings on separate connections, with a check that the second transaction really waited, plus a final scan finding **no** live child under a deleted or missing parent.
- **Idempotency:** each op first inserts `(owner, op_id, server-computed payload hash)` into `processed_ops`, then applies, then stores the result, all in the call's transaction.
  - A concurrent duplicate waits on the key and returns the stored result.
  - A rolled-back first attempt leaves the duplicate free to apply.
  - Records are kept indefinitely (A26). A replay aged 400 days still returns the original result.

### 11.7 Protocol compatibility
- The protocol is checked before anything else: versions 0, 2 and null are refused, and the tests confirm nothing was written.
- Record `schema_version`s outside `{1}` are refused.
- **Updates merge only the allowed fields,** so fields written by a newer client survive (tested). A whole-row replace over a newer stored version is refused with `update_required`.

### 11.8 Validation parity
- **Every real client row is accepted:** 30 synthetic days produced by the real client import, across all 15 tables.
- **37 adversarial rows** and **29 program-content mutations** get the same verdict from client and server. The program cases recompute their hash and ids, so the structural and cross-reference rules decide.
- **Canonical JSON and SHA-256** are identical for Unicode keys (including astral vs BMP ordering), escapes and numbers (`1e-7`, `5e-324`, `1e21`, `0.30000000000000004`, `-0`). UUID v5 and calendar dates are identical too.
- **Finding:** zod 4 measures string length in **Unicode code points**, exactly like JSON Schema `maxLength`, so no extra length rule is needed. A first version wrongly counted UTF-16 units; the parity test caught it.
- **Documented boundary:** Postgres `jsonb` can't hold the NUL character or unpaired surrogates, so such a request fails as a whole. Valid app data never contains them.

### 11.9 Storage measurement (Profile A, CI, synthetic)
| Item | Measured |
|---|---|
| Uploaded rows | 21,314, plus 3,250 representative changes (1,500 meal renames, 1,000 set toggles, 500 set deletions, 250 restorations) |
| Entity tables (heap + TOAST + indexes) | **26.6 MB** (sets 12.8, session exercises 5.4, meals 3.6, recovery metrics 1.9, check-ins 1.0, other < 1 each) |
| `processed_ops` (24,564 records, kept indefinitely) | **14.4 MB** |
| `row_history` (1,750 versions) | 1.9 MB |
| Devices, initialization | 0.1 MB |
| **Total for sync** | **43.1 MB** for three years, about **14.4 MB per year** |
| Whole test database | 55.1 MB, including Supabase's own schemas |
| Upload time on the CI runner | 43 s (500 ops per call) |

Against the Free plan's 500 MB, that's about **9 %** after three years. Idempotency records are a third of the total, which is the measured cost of keeping them indefinitely (A26).

### 11.10 Deviations from the plan, and why
- **References are enforced by lock-based triggers, not foreign keys.** Tombstones may point at a parent the server never had, as on the client (F7).
- **No unique key per date** for check-ins or bodyweights. The client doesn't enforce one, so the server must not either.
- **`sv_apply_changes` doesn't touch the device row.** Its row lock made a device's pushes and acknowledgements wait for each other; the feed tests found this. `last_seen` is updated by register and acknowledge.
- **The UTF-16 length rule was removed** (see 11.8).
- **`canonical_json` and `program_issue` are declared STABLE**, as the database linter requires.

## 12. Review corrections F13–F18 (AUTH-12, PR #8)

ChatGPT's review of PR #8 at `5960e8d` raised F13–F18. Each finding was **reproduced first** by a temporary test file run against the uncorrected server: CI run 48389631216 on head `404f70e`, where all 6 tests failed as expected. Then each was corrected, and permanent tests replace the reproductions (`server-tests/review.test.ts`, 15 tests). **Where this section differs from §11, this section wins.**

| Finding | Reproduced (uncorrected server) | Correction |
|---|---|---|
| **F13** client-specific schema compatibility | A protocol-1 `replace` over a synthetic schema-2 record was **applied** (downgrade, field loss) | `private.protocol_versions` lists the record schema versions each protocol understands. Whole-record `replace`/`undelete` of a stored version outside the client's set is `update_required`; a lower payload version than the stored one is `schema_downgrade`; inserts are limited to the client's versions. `update` and `delete` **merge** into the stored record (its version and unknown fields survive), and the merged update is validated against its own schema. An `update_required` refusal releases the op-id claim, so the pending change can be sent again after the device updates |
| **F14** initial upload take-over and completion | Completing after uploading 1 of 3 snapshot records marked the account **initialized** | Each claim gets a new `init_id` and `generation`. The same device re-claiming gets `resumed`; another device needs an explicit take-over. A stale claim can neither upload (`not_initialized`) nor complete (`stale_initialization`). **Completion** needs the current `init_id` and a declared snapshot (record count + SHA-256 of sorted `table/id` lines) that equals the server's rows exactly, otherwise `incomplete` with the server's count and digest. It takes the account lock `FOR UPDATE`, which waits for in-flight uploads (they hold it `FOR SHARE`). It is idempotent after success |
| **F15** consistent authorization | A revoked account could still **read its rows** directly | Every read policy is `owner_id = auth.uid() and sv_auth.is_allowed()`. `sv_auth.is_allowed()` is a `SECURITY DEFINER` function in its own schema (not served by the Data API) that answers only for the caller. The allowlist table stays unreachable |
| **F16** envelope integrity | Reusing an op id with a different `local_revision` was **accepted as a replay** | The fingerprint covers `table, row_id, op, base_revision, payload, local_revision`. `local_revision` must be a positive integer equal to `payload.revision`. A reused op id with any changed field is `op_id_reused`. Replays return the stored result; **only `replayed` (added) and `server_row` (the current state, for conflicts) may differ** |
| **F17** dependency-aware pull | A parent and child written in one transaction arrived **child first** (table-name order) | The page key is `(txid, rank, id)`. Within one transaction, live records come **parents first** (rank = dependency order) and tombstones **children first** (rank = 100 − order). Across transactions the order stays the lossless transaction order, so a child can still precede its parent's newer version; the client contract below handles that |
| **F18** bounded responses | One pull response was **6.0 MB** (twenty 300 KB records) | Record limit 1.5 MiB (checked on write as `too_large`; on read a larger record raises `sv:record_too_large: <table>/<id>`, never skipped, and the cursor can't pass it). Page budget 2 MiB of record JSON, always at least one record. Request limit 2 MiB. Pagination stays deterministic because the next token starts after the last record actually returned |

### 12.1 Contract changes (protocol 1)
- `sv_begin_initial_upload(p_protocol, p_device_id, p_take_over)` returns:
  - `claimed {init_id, generation, taken_over, existing_rows}`;
  - `resumed {init_id, generation, existing_rows}`;
  - `in_progress_elsewhere {device_id, started_at, existing_rows}`;
  - `has_data`.
- `sv_complete_initial_upload(p_protocol, p_device_id, p_init_id, p_row_count, p_digest)` returns `initialized {row_count}` or `incomplete {server_row_count, server_digest}`. Error: `sv:stale_initialization`.
- `sv_account_status` adds `init_id`, `generation`, `row_count`, `digest`, and the client's `schema_versions`.
- `sv_pull_changes` adds `page_bytes`. Error: `sv:record_too_large`.
- **New result reasons:** `too_large`, `schema_downgrade`. `update_required` is now also returned per operation, and is never stored as final.

### 12.2 Client responsibilities for M3c (not implemented in M3a)
- **Initialization (F14):**
  1. Keep a durable `init_id` and the snapshot list.
  2. Upload with deterministic op ids.
  3. Complete with the snapshot's count and digest. On `incomplete`, compare with the manifest, upload what's missing, download what's extra (records accepted from an earlier claim), merge, and retry.
  4. Keep pre-binding outbox entries until the server confirms the matching records.
- **Recovery when the initializing device is permanently gone:** another device takes over explicitly (`p_take_over = true`), receives the existing record count, downloads them (pulling is allowed while initializing), merges them with its own snapshot, uploads the difference and completes with the union. Records the lost device had uploaded are never discarded.
- **Pull (F17, A30):**
  - Apply each page in one local transaction together with a `sync_deferred` store.
  - A record whose parent is missing or deleted locally, or a pulled tombstone whose local record still has live children, is kept durably in that store with both versions, never dropped or forced.
  - Deferred records are retried after every page and every session. The cursor may advance past them only because they're durably kept.
  - An interrupted pull keeps its deferred records and repeats the session.
  - Applying a pulled record creates history but no outbox entry.
  - **Acceptance tests (M3c):** child before parent across transactions; a dependency split across pages; parent and child in one transaction; parent and child tombstones; a tombstone for a parent the client never had; a parent deleted on the server while the client has a pending child edit; interruption between page and acknowledgement.
- **Responses (F18):** handle `record_too_large` as a stop (report it; don't acknowledge). Send at most 2 MiB per push and 1.5 MiB per record.

### 12.3 Guarantees: API users vs the database administrator
- **Ordinary API users** (the publishable key with any signed-in or anonymous session) can only:
  - read their own rows, while allowed;
  - call the eight RPCs.

  Every write goes through validation, ownership, idempotency and the triggers.
- **The database owner role** (`postgres`, used by migrations and the RPCs) bypasses RLS and could write rows directly. Even then, the triggers still enforce:
  - revision/txid stamping;
  - no hard deletes;
  - immutability;
  - dependency integrity;
  - audit history.

  Row **validation**, idempotency and the initialization rules apply only on the RPC path. A direct write by the owner can store a record the RPCs would refuse; the oversized-record test does exactly that to prove the pull reports it.
- **A Supabase superuser** can disable triggers. Protecting against the hosting operator is out of scope (it's a trust assumption, as for any hosted database).

### 12.4 Lint
- **Before:** the 9 warnings were 5 implicit conversions of string constants in `RETURN` statements and declarations (`'[]'` and `'{...}'` to `jsonb`, `'{}'` to `text[]`) and 4 in `program_issue`'s declarations. All were well-defined conversions with no behavioural effect.
- **After:** all were made explicit (`::jsonb`, `::text[]`). Lint now reports **0 warnings and 0 errors**.

### 12.5 Measurements after the corrections (CI run 48392431766)
| Item | Result |
|---|---|
| Large valid program (realistic program + 1,500 extra exercises and prescriptions) | 0.87 MB; accepted and transferable |
| Program near the schema maxima (2,000 exercises, 5,000 prescriptions) | 2.27 MB; refused cleanly (`payload_too_large`) |
| Twenty 300 KB records | 4 pages; largest response 1.8 MB; every record exactly once |
| Profile A full download by a new device | 21,314 records in 22 pages; largest page 0.80 MB; 16.0 MB total; 12.8 s |
| Profile A storage (with the same representative edits, all indexes, tombstones, idempotency records, audit history and bookkeeping) | **43.6 MB** for three years (≈ 14.5 MB per year): entities 27.0 MB, `processed_ops` 14.5 MB, `row_history` 2.0 MB |

The earlier 43.1 MB measurement already included the representative edits, all indexes and the bookkeeping. The +0.5 MB comes from the larger fingerprint input and run-to-run variation, not from anything previously left out.

## 13. AUTH-12 follow-up corrections (F14a, F13a/F18a, F18b)

ChatGPT's follow-up review of `0b53dad` accepted F13–F18 in substance and raised three remaining discrepancies.

**Reproduced first:** a temporary test file against the uncorrected server, CI run 48396596588 on `32fc99c`. All 5 failed as expected; the other 68 database tests passed:
- an upload naming no claim was accepted;
- completion with the right identity but other contents initialized the account;
- a superseded claim's completion retry was answered `initialized`;
- an oversized merged update was applied;
- a schema-violating merged delete was applied.

**Corrected** in `2597e8e`; CI run 48397370276 passed all three jobs with **76/76 database tests**. **Where this section differs from §11–§12, it wins.**

| Finding | Correction |
|---|---|
| **F14a** claim binding and content-verified completion | `sv_apply_changes(p_protocol, p_device_id, p_ops, p_init_id)`. While the account is initializing, only the current claim's device naming the current `init_id` may upload. Otherwise the result is `sv:not_initialized` (no claim named) or `sv:stale_initialization` (a superseded claim, including the same device after it claimed again). After initialization, uploads naming a claim are stale and ordinary sync names none. `processed_ops` records the claim of each op. Every record stores `data_sha256` (SHA-256 of its canonical JSON, set by the stamp trigger on every write path), and the completion digest covers `table/id/data_sha256`, so the same identity with other contents, a rejected mutation or a missing upload keeps the account initializing (`incomplete`). A lost completion acknowledgement is answered `initialized` only for the claim recorded in `completed_init_id`; any other claim gets `sv:stale_initialization` |
| **F13a / F18a** final-record checks | `update` and `delete` build the merged record, then check it against the 1.5 MiB limit (`too_large`) and validate it in its own schema version (`invalid`) before writing. `insert`, tombstone inserts, `replace` and `undelete` already write exactly the validated, size-checked payload. Every rejection happens before the write, so stored data is unchanged (tested) |
| **F18b** bounded intermediate memory | Each record stores `data_bytes`, generated from its JSON. A pull page is chosen from metadata only (table, id, txid, rank, `data_bytes`: at most limit + 1 small entries). Then **only the chosen rows' full records** are read. A row rewritten in between now has a txid ≥ `W` (every transaction below `W` had finished), so it's left out and delivered by the next session. Pagination keys, watermark and dependency order are unchanged; an oversized record is still reported by name, never skipped |

### 13.1 Guarantees (by construction and tested) vs estimates
- **Guaranteed:**
  - every page carries **at most 2 MiB of record JSON**, because a record is at most 1.5 MiB so the first always fits;
  - full records are materialized only for the chosen page;
  - the candidate list holds at most `limit + 1` metadata entries;
  - large `jsonb` values stay in TOAST and are not read by the metadata query, since it reads only `data_bytes` and key columns;
  - no record is skipped.
- **Measured** (CI): twelve 600 KB records arrive in 4 pages of 1.81, 1.80, 1.80 and 1.80 MB, each exactly once. Profile A downloads in 22 pages (largest 0.80 MB, 16.0 MB total).
- **Estimated, not measured:** server memory per call. No memory profiler was run on the CI database.

### 13.2 Client responsibilities for M3c (updated)
- **Before uploading:**
  - persist the approved snapshot (records and their content hashes) and the claim's `init_id`;
  - send every initialization upload with that `init_id`.
- **On `stale_initialization`:** stop uploading, keep local data and pending ops, and re-read `sv_account_status`. If the account is initialized, switch to download/merge (ordinary sync).
- **Completion:** declare `table/id/content-hash` for exactly what the account should hold after reconciliation. On `incomplete`, compare with the manifest and the pulled contents; upload, download or resolve the difference; then retry.
- Keep pre-binding outbox entries until completion succeeds.

### 13.3 Updated measurements (CI run 48397370276)
| Item | Result |
|---|---|
| Profile A storage (same edits, all indexes and bookkeeping, plus the new `data_sha256` and `data_bytes` columns) | **44.0 MB** for three years (≈ 14.7 MB per year): entities 29.5 MB, `processed_ops` 12.4 MB, `row_history` 2.0 MB |
| Profile A upload on the CI runner | 50 s (it was 24 s; the difference is the per-record content hash computed on write) |
| Profile A full download | 22 pages, largest 0.80 MB, 16.0 MB, 6.2 s |

The storage limits are unchanged.

### 13.4 F15 re-verified
The privilege tests check that:
- every read policy is `owner_id = auth.uid() and sv_auth.is_allowed()`;
- `sv_auth` is usable only by `authenticated` and contains only `is_allowed()` (`SECURITY DEFINER`);
- `private` is unreachable.

The revocation test covers direct reads and all eight RPCs. All pass.
