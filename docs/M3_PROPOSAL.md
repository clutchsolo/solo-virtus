# M3 Proposal — Authentication, database security and synchronization

_Status: **PROPOSED (AUTH-10 planning only, 2026-12-09).** No M3 application code, software installation, system change or external resource is authorized. Each stage below needs its own owner authorization after ChatGPT's independent review._

**IDs:** D5, D6, D12, D13, D14, D17, D29–D32, A3, A4, A7, A8, A15, A17, A19, A21–A24, O-1, O-5, AUTH-8 (F7, F9, F10). Builds on `ARCHITECTURE.md` §5–§6 and `DATABASE_SCHEMA.md` §2–§6, which already describe the proposed sync design. This document reconciles them with what M2 actually built, and turns them into stages with tests.

**Privacy.** Everything here is generic. All development, tests and phone checks use **synthetic accounts and synthetic data**. The owner's real data is never imported in M3. The existing owner Supabase project (`solo-virtus`) is not touched in M3 (D13).

---

## 0. Summary

| Stage | What it delivers | Runs against |
|---|---|---|
| **M3a** Development environment and database security | Versioned SQL migrations, the remote schema, RLS, revoked table writes, the sync RPCs, server-side validation, the commit-ordered change feed, two-account isolation tests | A throwaway Supabase stack **inside GitHub Actions** (no installation on this computer) |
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
| **A3** lossless, commit-ordered feed; no timestamp overlap | `xid8` transaction-ID watermark (§4.4.3). **No timestamps and no sequence numbers allocated before commit** are used for ordering |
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
| Idempotency records (`processed_ops`) | one per pushed op, pruned after 180 days ≈ **≤ 5 MB** | ≈ 1 % |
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
- **Constraints:** types, enums, `local_date` format, finite and non-negative physical values, required fields and string lengths mirror the zod schemas (`backupSchemas.ts`). Foreign keys are composite `(owner_id, id)`, so a row can only reference rows of the same owner. Unique keys follow `DATABASE_SCHEMA.md` §5.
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
1. **Batching:** the outbox is read in order. Several pending ops for the same row are **coalesced** into one push of the row's current state; its `op_id` is the newest op's id, so a retry sends the same id. At most one in-flight op per row.
2. **Per op on the server** (`apply_changes`, savepoint per op):
   - If `processed_ops(owner, op_id)` exists: return the stored result. If the same `op_id` arrives with a **different payload hash**, refuse it as a client bug.
   - Otherwise compare-and-set: apply only if `revision = base_server_revision`, or if the row is absent and the base is null.
   - Store the result.
3. **Results** are matched by `op_id`, so out-of-order responses don't matter. In one local transaction: `server_revision = max(known, returned)` and the outbox entries for that row up to the pushed one are removed. Edits made while the push was in flight stay in the outbox.
4. **Errors:** network errors retry with backoff (≤ 5 min). Validation errors move the op to a visible failed list. Nothing is dropped.

#### 4.4.3 Pull: commit-ordered change feed (A3)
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
| Same row edited on two devices | Server refuses the stale write → `conflict` with the server row. The client keeps both versions in `sync_conflicts` and shows a review item: keep server, keep mine (re-pushed against the new server revision), or edit. Settings/preferences: newer field wins, other value logged. |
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
  - password reset reaches the inbox.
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
