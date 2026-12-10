# M3b Plan — Authentication, authorization and explicit account binding

_Status: **AUTHORIZED with refinements A35–A39 (AUTH-14, 2026-12-10).** Planned under AUTH-13.
- **Authorized:**
  - the owner creates and configures the separate `solo-virtus-dev` project (§1);
  - hosted migrations through the SQL Editor (§1.3, A38);
  - M3b implementation on an isolated feature branch;
  - automated, hosted-synthetic and physical-device acceptance tests;
  - a PR for independent review.
- **Not authorized:**
  - the production `solo-virtus` project;
  - real owner data or V1 backup imports;
  - any automatic or manual upload of local data;
  - M3c/M3d;
  - Garmin;
  - cloud photos;
  - paid services;
  - software installation;
  - V1.2 deployment.
- **Builds on:** `M3_PROPOSAL.md` (§4.2, §10.7 A31, §10.8 A32, §12–§13) and the merged M3a server (`42745ec`).
- **Data:** synthetic data only._

**IDs:** D5, D6, D13, A4, A15, A28, A31, A32, A34, A35–A39, O3-2, O3-3, O3-5, OB-1…OB-7, AUTH-11…AUTH-14.

---

## 0. Summary

| Part | What M3b delivers | Not in M3b |
|---|---|---|
| Development project | A separate free `solo-virtus-dev` Supabase project, created **by the owner**, with the M3a migrations, sign-ups off, synthetic accounts, allowlist, development redirect URLs, Security Advisor results | The existing `solo-virtus` production project (D13, O3-10) |
| Authentication | Email/password sign-in, isolated password recovery (A37), session restore and refresh, expired/revoked sessions, local and global sign-out | Registration, social login, MFA, account management |
| Authorization | Locally persisted authorization per bound profile, rechecked online (A36) | Changing the allowlist from the app |
| Account binding | An explicit, confirmed binding of one local profile to the signed-in account; a **durable local lock** after sign-out (A35); account switching; offline access for previously authorized profiles | **Any upload of local fitness data** (that's M3c, with its own approval) |
| Interface | Sign-in, password recovery, account status in Settings, binding confirmation, signed-out/offline states, sign-out confirmation, unsynchronized-data warnings | New pages beyond these |

---

## 1. Development project: owner setup instructions

These are the steps **you** carry out in the Supabase dashboard, one at a time, with Claude Code checking each result before the next. They create nothing in the repository, and you never paste a password, secret key, service-role key or access token into a chat.

### 1.1 What is public and what is privileged
| Item | Public? | Where it goes |
|---|---|---|
| Project URL `https://<ref>.supabase.co` | Public by design (it's in every browser request) | `app/.env.development.local` on your computer. It's git-ignored by `.env.*`, verified with `git check-ignore` on 2026-12-10 before you create it. The privacy check also blocks project URLs in tracked files. |
| **Publishable key** `sb_publishable_…` | Public by design; it only reaches what RLS allows | Same local file |
| Database password | **Secret** | Your password manager only |
| **Secret key** `sb_secret_…` / legacy `service_role` | **Secret; bypasses RLS** | Never used by the app; never copied anywhere |
| Personal access token (CLI) | **Secret** | Not used (OB-3: SQL Editor) |

### 1.2 Create the project
1. Sign in at supabase.com, choose your **Free** organisation, then **New project**.
   - Name: **`solo-virtus-dev`**.
   - Database password: generate one and store it in your password manager.
   - **Region: East US (North Virginia)** (OB-2). A project's region can't be changed later ([docs](https://supabase.com/docs/guides/troubleshooting/change-project-region-eWJo5Z)).
   - If offered, **untick "Automatically expose new tables"**. The migrations grant access explicitly; this is the new default ([changelog](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically)).
2. **Free plan:** this is your second free project; `solo-virtus` is the first, and paused projects don't count. The development project pauses after a week without use, which is fine (`M3_PROPOSAL.md` §3, verified 2026-12-09).

### 1.3 Apply the M3a migrations (SQL Editor, no software installed; A38)

**Source:** the files at the merged commit `42745ec022c6007eaaac92a3f1b5589790862154`. They're unchanged since `0cf7c67`. Open each one as raw text from GitHub at that commit, so you paste exactly the reviewed bytes.

| Order | File | Bytes | SHA-256 (git content, LF line endings) |
|---|---|---|---|
| 1 | `20261209100000_sv_core.sql` | 26,434 | `5b6b3da3c96e7e4fba2809cdd199f6170456e88f1ae0efb2d1bd7c0e2fba59c4` |
| 2 | `20261209100100_sv_validation.sql` | 23,299 | `0e178dad8b4be0e9f22b5164a25a0b9bc105f1c8cfca86a063f29b323c45e9cb` |
| 3 | `20261209100200_sv_generated_schemas.sql` | 56,638 | `16122e7a0bdbc804c23a49b8a5776993982d5875c6b44e8c87d61ed8b87a7787` |
| 4 | `20261209100300_sv_rpc.sql` | 40,178 | `a0f79801d3d510d1ff14837d43ac6ba11f633c2d6cdb20627035bb3b5e2a1092` |

Before you start, Claude Code re-downloads the four raw files and confirms these checksums.

**Why each file can run as one transaction (checked 2026-12-10):**
- No file contains transaction control. Every `begin` in them is a PL/pgSQL function body.
- No file contains statements that PostgreSQL refuses inside a transaction: `CONCURRENTLY`, `VACUUM`, `ALTER SYSTEM`, `CREATE DATABASE` or `ALTER TYPE … ADD VALUE`.
- PostgreSQL DDL is transactional.

**[UNVERIFIED]** Supabase's documentation doesn't say whether the SQL Editor runs a script all-or-nothing (checked 2026-12-10: the database overview and migration guides). So the plan doesn't rely on it. Each file is wrapped in an explicit transaction, and that wrapping is proved first on the empty project:

1. **Transaction probe** (empty project, before any migration):
   ```sql
   begin;
   create table public.sv_tx_probe (x int);
   select 1/0;
   commit;
   ```
   It must fail with "division by zero". Then, as a new query: `select to_regclass('public.sv_tx_probe') is null as rolled_back;` must return **true**.
   - **If it returns false:** run `drop table public.sv_tx_probe;` and stop. Claude Code then revises this procedure before any migration.
2. **For each file, in order:**
   1. Run the **pre-check**.
   2. Paste the file between a first line `begin;` and a last line `commit;`, and run it.
   3. Run the **success check** as a new query.
   4. Report each result before moving on.

| File | Pre-check (must be true) | Success check (must be true) |
|---|---|---|
| 1 core | `select to_regnamespace('private') is null and to_regclass('public.sets') is null` | `select (select count(*) from private.entity_tables) = 15 and (select count(*) from pg_class c join private.entity_tables e on c.oid = format('public.%I', e.name)::regclass where c.relrowsecurity and c.relforcerowsecurity) = 15` |
| 2 validation | `select to_regprocedure('private.validate_row(uuid,text,jsonb)') is null` | `select to_regprocedure('private.validate_row(uuid,text,jsonb)') is not null and to_regprocedure('private.canonical_json(jsonb)') is not null` |
| 3 generated schemas | `select (select count(*) from private.row_schemas) = 0` | `select (select count(*) from private.row_schemas) = 15 and (select count(*) from private.program_schemas) = 1` |
| 4 RPCs | `select to_regprocedure('public.sv_account_status(int)') is null` | `select count(*) = 8 from pg_proc where pronamespace = 'public'::regnamespace and proname like 'sv\_%'` |

3. **On any failure: stop.**
   - Don't rerun the file, and don't run the next one.
   - Report the exact error message.
   - Claude Code first checks the database state with the pre-check and success-check queries. Nothing is reapplied blindly. Thanks to the probe, a failed file should have left nothing behind.
   - If the state is unclear, the development project is deleted and recreated (§1.8). It holds no real data.
4. **Record:** `docs/M3B_HOSTED_LOG.md` (committed with the M3b PR) records:
   - the date;
   - the project region;
   - the source commit;
   - each file's name, byte count and SHA-256 as downloaded;
   - each pre-check and success-check result;
   - the probe result.

   It contains no project URL, reference or key.
5. **Parity and permissions (after file 4):**
   - A **schema fingerprint** query covers tables, columns, constraints, indexes, triggers, function definitions and settings, policies, RLS flags and privileges in `public`, `private` and `sv_auth`.
   - It runs on the hosted project and on the CI disposable database, and the two must be **identical**.
   - The query is added as the first M3b commit and printed by the CI database job. Any difference is reviewed item by item.
   - The M3a privilege tests' key cases are also repeated on the hosted project with the synthetic accounts (D3).
6. **If the Supabase CLI is adopted later** (separate approval):
   - The SQL Editor doesn't record migration history. Supabase keeps that history in `supabase_migrations.schema_migrations`, and `db push` would try to rerun files missing from it.
   - **Reconciliation:**
     1. Confirm the fingerprint still matches.
     2. Run `supabase migration repair --status applied <version>` against the linked project (the targeting flag is documented as `--remote` in the migration guide and `--linked` in newer CLI references; use the one the installed CLI's help lists) for each of the four versions, for example `20261209100000`. This only updates the history table; it never runs SQL ([docs](https://supabase.com/docs/guides/deployment/database-migrations), [CLI reference](https://supabase.com/docs/reference/cli/supabase-migration-repair)).
     3. Check with `supabase migration list` against the linked project.
   - The exact flag spelling is re-verified against the CLI version used at that time.

### 1.4 Data API
- Dashboard → **Integrations → Data API**: **Exposed schemas = `public` only**.
- `private` and `sv_auth` must **not** be listed ([docs](https://supabase.com/docs/guides/api/using-custom-schemas)).

### 1.5 Authentication settings
Dashboard → **Authentication → Sign In / Providers**, and **URL Configuration** ([docs](https://supabase.com/docs/guides/auth/general-configuration), [redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)):

| Setting | Value |
|---|---|
| Email provider | On |
| **Allow new users to sign up** | **Off** (only existing users can sign in) |
| Confirm email | On |
| Secure password change | On |
| Minimum password length | 12 |
| Site URL | `http://127.0.0.1:5173` |
| Redirect URLs (exact, development only) | `http://127.0.0.1:5173/`, `http://127.0.0.1:4173/`, plus the phone-test HTTPS address when PH-1/PH-2 are done (§7) |

- **Email:** the built-in service sends **2 emails per hour, only to your organisation's team addresses** (`M3_PROPOSAL.md` §3). That covers recovery tests to your own address (OB-4).
- **Hosted recovery tests are budgeted** (§5, D5) so they fit this limit.

### 1.6 Accounts and allowlist
Dashboard → **Authentication → Users → Add user → Create new user**, ticking **Auto Confirm User**:

| Account | Email | Purpose |
|---|---|---|
| Owner test | your own address (the only one that can receive recovery email) | Sign-in, recovery, binding |
| Synthetic A | `sv-dev-a@example.invalid` | Authorized; isolation tests |
| Synthetic B | `sv-dev-b@example.invalid` | Authorized; isolation and account switching |
| Synthetic C | `sv-dev-c@example.invalid` | **Unauthorized** (not on the allowlist) |
| Synthetic D | `sv-dev-d@example.invalid` | Deletion check (§1.8), then deleted |

- **Passwords:** give each synthetic account a generated password and store it in your password manager.
- **Automated tests:** test credentials for the development project live in an untracked file **outside the repository**, never in chat.
- **Allowlist:** SQL Editor:
  ```sql
  insert into private.allowed_accounts (user_id)
  select id from auth.users where email in ('<your address>', 'sv-dev-a@example.invalid', 'sv-dev-b@example.invalid');
  ```

### 1.7 Security Advisor
- Dashboard → **Database → Advisors → Security** (and Performance): run the checks and send a screenshot or a copy of the findings ([docs](https://supabase.com/docs/guides/database/database-advisors)).
- **Every finding is reviewed individually** and recorded in `M3B_HOSTED_LOG.md` with one outcome:
  - fixed (by a new reviewed migration, never an ad-hoc edit);
  - accepted with a reason;
  - false positive with evidence.
- **Expected findings to discuss rather than "fix" blindly:**
  - the `SECURITY DEFINER` RPCs, which are intentional and reviewed (A28);
  - extensions installed in the `extensions` schema.
- **Any finding about tables without RLS, or exposed private data, blocks M3b.**

### 1.8 Synthetic account clean-up and reset (A39)

**What the schema does (checked 2026-12-10 against the core migration):**
- Every table references `auth.users` with `on delete cascade`.
- **All 15 synced tables also have the `b_no_delete` trigger** (tombstones only), which raises `sv:immutable` on *any* delete, including a cascaded one.
- The private tables (`allowed_accounts`, `devices`, `processed_ops`, `account_init`, `row_history`) have no such trigger.

**Consequences:**
- **An account with no synced records** (every M3b account, because M3b never uploads) **can be deleted**. Its allowlist, device and bookkeeping rows cascade away.
- **An account that owns any synced record cannot be deleted.** The whole deletion fails, and nothing is removed. This is intended: production deletion protection is **not** weakened for testing.
  - No trigger is disabled.
  - `session_replication_role` is never changed.
  - No bypass function is added.

**Verification:**
- **D4 (hosted):** delete Synthetic D after it has registered a device and been allow-listed. Its rows are gone, and nothing else changed.
- **S1 (CI database test, added in M3b):**
  - an account with only device and allowlist rows deletes cleanly;
  - an account with a synced record is refused, and every row stays.

**Development-only reset:**
- **Normal case:** delete synthetic users in **Authentication → Users**. This works for every M3b account.
- **If a synthetic account ever owns synced records** (only possible after M3c), or the database state is unclear, the reset is the **whole development project**:
  1. Project Settings → General → **Delete project**.
  2. Create it again (§1.2).
  3. Reapply the migrations (§1.3).

  It never holds real data.
- **At the end of M3:** pause or delete the development project.

---

## 2. Authentication implementation

### 2.1 Client, dependency and CSP
- **`@supabase/supabase-js` 2.119.2** (MIT, OB-5):
  - released 2026-11-19, the newest at least 14 days old at planning time;
  - **immediately before installing:** re-verify the version and publish date, the licence of it and its dependencies, `npm audit`, registry signatures, and any security advisories;
  - pin exactly; the lockfile is committed.
- **Lazy-loaded:** only Settings → Account and the sign-in, recovery and locked screens import it, so the 250 KB initial budget is unaffected. The chunk size is measured in the PR.
- **Configuration:**
  - `import.meta.env.VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` from the git-ignored `app/.env.development.local` (OB-7);
  - when either is absent, authentication is **unavailable**, not "off": a locked profile stays locked (§2.4);
  - the production build has no Supabase configuration until D13.
- **Client options:**
  - `auth.storageKey: 'sv2-auth'`;
  - `persistSession: true`, `autoRefreshToken: true`;
  - `flowType: 'pkce'`;
  - **`detectSessionInUrl: false`**: recovery links are processed explicitly by the app (A37, §2.8).
- **CSP:**
  - **Build and preview** (and the phone test, which serves the build): the existing strict policy, with `connect-src 'self' <exact configured project origin>`, nothing else. M3b uses only HTTPS requests, so no `wss:`.
  - **Dev server:** currently no CSP is injected, because Vite's hot reload needs an inline script. M3b adds a dev-only policy permitting exactly:
    - `script-src 'self' 'unsafe-inline'` (dev only, for the React refresh preamble);
    - `connect-src 'self' ws://127.0.0.1:5173 <project origin>`.
  - A test confirms that hot reload and sign-in work under it, and that the build policy contains no `unsafe-inline` script source and no `ws:`.
- **No privileged key:** the app never reads, bundles or logs one. A build check fails if a `sb_secret_`/JWT/service-role pattern, or any key other than the configured publishable key, appears in `dist/`.

### 2.2 Flows
| Flow | Behaviour |
|---|---|
| **Sign in** | A deliberate form submission. Order of steps: `signInWithPassword`, then `sv_account_status(1)` online (A36). The account is accepted only if both succeed. `sv:not_authorized` shows "This account can't use SOLO Virtus sync", signs out locally, and leaves every profile, lock and binding untouched. Errors (wrong password, rate limit, offline) get plain messages; nothing is retried automatically against a rate limit. |
| **Password recovery** | Isolated flow (A37, §2.8). |
| **Session restore** | On start, a stored session can open a bound profile only if **all** of these hold: no local lock (§2.6); the stored session's user is the bound user; that user has a locally recorded authorization (§2.7); no unfinished recovery (§2.8). Sync stays inactive in M3b. |
| **Refresh** | Automatic while online. A definitive revocation (§2.7) **locks** the bound profile; its data stays, and a sign-in prompt is shown. Network failures don't lock. |
| **Local sign-out** | Durable lock first, then the SDK call (A35, §2.6). Works offline. |
| **Sign out everywhere** (O3-5) | Explanation first: other devices stop at their next refresh, a disconnected device keeps offline access until it reconnects, and issued access tokens stay valid until they expire (≤ 1 h). It needs the server: if offline it's refused with a message, and nothing is locked or changed. Online: the durable local lock, then `signOut({ scope: 'global' })`. |
| **Sign out and erase this device** | Refused while any profile bound to this account has unsynchronized records. In M3b nothing is synchronized, so **all local records count as unsynchronized**. The option is shown disabled, with the reason. |

### 2.3 Explicit binding (A15, A32 preparation)
- **Registry change** (new `sv2-registry` version with an upgrade test). The entry fields become:
  - `bindingState: 'unbound' | 'bound'`;
  - `boundUserId`;
  - `boundEmail` (display only);
  - `boundAt`;
  - `deviceId`;
  - `lock` (§2.6);
  - `authorization` (§2.7).

  The validation that currently refuses any binding metadata is replaced by strict validation of these states.
- **Flow:**
  1. Signed in **and authorized by an online check made just before** (A36), go to Settings → Account → **"Link this profile to <email>"**.
  2. A confirmation screen shows:
     - the profile name;
     - the record counts;
     - that **nothing is uploaded now** (upload is a separate future step, M3c);
     - that the link can't be moved to another account;
     - that locking is **not encryption**.
  3. Typed confirmation: the profile name.
  4. The device registers through `sv_register_device`; the registry entry (binding + authorization) is written atomically.
- **Cancel, failure or an authorization error** leave the profile unbound and unchanged (tested).
- **Rules:**
  - one account per profile;
  - a profile bound to user U is never opened, linked or merged while V is signed in;
  - an authenticated but unauthorized account never binds or unlocks anything;
  - unbound profiles keep working exactly as in M2;
  - no data upload, no `sv_begin_initial_upload` and no `sv_apply_changes` in M3b.

### 2.4 States (A31, A35–A37) and feature-flag safety
| State | Bound profile | Unbound profiles |
|---|---|---|
| Not locked, stored session of the bound user, authorization recorded (online or offline, any token state) | Opens | Open |
| Signed in as another user | **Locked** ("linked to another account") | Open |
| Local lock set (deliberate sign-out, global sign-out, definitive revocation, authorization withdrawn) | **Locked** until a deliberate sign-in as the bound user (§2.6) | Open |
| Recovery session not finished | **Locked** (§2.8) | Open |
| Authentication unavailable (no configuration, or a feature flag off) | Opens **only** if not locked and the stored session and authorization match; otherwise locked | Open |
| Authorization check failed for network reasons | Unchanged (last known state); "Couldn't check your account" notice | Open |

- **What the lock decision reads:** only the registry (lock + authorization + binding) and the stored session, **never a feature flag**.
- **The lock is a UI/access lock, not encryption.** Anyone with full access to this browser's storage can read the data, or edit the lock flag. The app says so (A4, D6).

### 2.5 Errors
- **Authentication:** wrong password, unconfirmed email, rate limit, network, recovery link expired, reused or opened in another browser.
- **Authorization:** `sv:not_authorized`, `sv:update_required` (protocol), revoked session.
- **Storage:** registry or database blocked or failing.

Every error gets a calm, specific message and a next step. Nothing is retried in a loop, and nothing is erased.

### 2.6 Durable local lock (A35)
The SDK's sign-out is **not** trusted to clear the session. In particular, when the request fails offline, the stored session may survive. The app keeps its own lock, independent of the SDK.

- **Lock record:** in the registry entry of each profile bound to the signing-out user, written in one IndexedDB transaction:
  - `lock = { state: 'locked', reason, lockedAt, lockedSessionId }`;
  - `reason`: `signed_out | signed_out_everywhere | revoked | not_authorized | recovery`;
  - `lockedSessionId`: the `session_id` claim of the session being ended, if readable.
- **Order of a deliberate sign-out:**
  1. Write the lock and close the profile's database connection; the UI shows the locked screen immediately.
  2. Broadcast the lock to other tabs.
  3. Call `signOut({ scope: 'local' | 'global' })`.
  4. **Whatever its outcome, delete the `sv2-auth` storage entry ourselves.**
  5. Record the server result: `serverSignOut = 'confirmed' | 'not_confirmed'`.
- **Local records:** every one is kept. Lock and sign-out never delete, move or rewrite records. Record counts and content hashes are unchanged (B11).
- **What can never unlock a locked profile:**
  - a stored or restored session (even of the bound user);
  - `TOKEN_REFRESHED`, `SIGNED_IN` or `INITIAL_SESSION` events that don't come from the sign-in form;
  - a browser restart;
  - another tab's stale state;
  - configuration or feature-flag changes.
- **Unlock** requires all of:
  1. A deliberate sign-in submitted through this app's sign-in form (an in-memory token created by the submission), or completed recovery followed by that sign-in (§2.8).
  2. The resulting user is the bound user.
  3. The session's `session_id` differs from `lockedSessionId`.
  4. An **online** authorization check succeeded (§2.7).

  Only then is the lock cleared, in one transaction, and the unlock broadcast.
- **Tabs:**
  - Lock and unlock are coordinated through a `BroadcastChannel` (`sv2-lock`), with the `storage` event as a fallback.
  - Every tab re-reads the registry on such a message, on focus and visibility change, and **before opening a profile**.
  - A tab receiving a lock closes the profile's database connection and shows the locked screen.
  - The repository refuses writes to a profile whose registry entry is locked, re-checked at the start of each write transaction.
- **Messages keep local and server sign-out apart:**
  - "Locked on this device." **plus** either "Signed out on the server." (confirmed) or "The server couldn't be reached, so your session there hasn't been ended."
  - In the second case the message adds that the session's sign-in data has been removed from this device. To end it everywhere, use "Sign out everywhere" when you're online.
  - The app does not keep the old tokens in order to retry: they'd be a stale session by another name.

### 2.7 Authorization and offline access (A36)
- **Authentication ≠ authorization.** A valid Supabase session only proves who the user is. Application access additionally needs the allowlist, checked through `sv_account_status(1)`.
- **Persisted state:** in the registry entry, `authorization = { userId, status: 'authorized' | 'revoked', checkedAt, protocol }`. It's written only from an online check of the bound user.
- **When it's checked:**
  - online startup;
  - each sign-in (before unlock or binding);
  - reconnection (the `online` event, then once the network is confirmed);
  - just before binding.
- **Offline access** requires all of:
  - a previously recorded `authorized` state for the bound user;
  - the matching bound profile;
  - a stored session of that user;
  - no lock.
- **Outcomes:**

| Result | Classified as | Effect |
|---|---|---|
| `sv:not_authorized` (errcode 42501) | Definitive rejection | Lock (`not_authorized`), `status = 'revoked'`, data kept |
| Auth server says the refresh token or session is invalid (revoked, user deleted or banned) | Definitive revocation | Lock (`revoked`), data kept |
| `sv:update_required` | Not a revocation | "Update needed" notice; state unchanged |
| Network error, timeout, 5xx, 429, paused development project | **Temporary** | State unchanged; "Couldn't check your account; working offline" |

  The exact Supabase error codes for each class are confirmed against the SDK source and the development project during implementation **[UNVERIFIED until then]**.
- **A newly authenticated but unauthorized account:**
  - never binds, unlocks or opens a profile;
  - its session is removed locally;
  - unbound profiles stay usable as before.
- **Documented limitations** (shown in Settings → Account → "About this lock"):
  - A device that stays offline can't learn of a revocation; it keeps offline access to its already-authorized profile until it reconnects.
  - Issued access tokens stay valid on the server for up to an hour after revocation. The RPCs and RLS check the allowlist on every call, so allowlist removal takes effect immediately for data (M3a F15).
  - The lock lives in this browser's storage. It stops casual access and mistakes, not someone with full control of the browser or device. It is not encryption (D6).

### 2.8 Password recovery isolation (A37)
- **Request:** `resetPasswordForEmail(email, { redirectTo: <dev URL> })` stores a PKCE verifier in this browser. "Check your email" also says to open the link **in this same browser**. The 2-per-hour limit gets a clear message.
- **Arrival:**
  1. Before React renders, a bootstrap step reads `?code=` or the error parameters (`error`, `error_code`, `error_description`) **into memory**.
  2. It removes them with `history.replaceState`, before any other code, logging or analytics can see them. There is no analytics anyway.
  3. It writes a durable `recovery = { startedAt }` marker to the registry.
  4. Only then does it call `exchangeCodeForSession(code)`.

  The Referrer-Policy stays `no-referrer`.
- **A recovery session isn't normal access:**
  - While the marker exists, every bound profile is locked (`reason: 'recovery'`), unbound profiles are not opened automatically, and the only screen is "Set a new password", with Cancel.
  - Reloading or restarting the browser mid-recovery returns to that screen; it never opens a profile.
- **Completion:**
  1. `updateUser({ password })` succeeds.
  2. The app signs the recovery session out locally (deletes `sv2-auth`) and clears the marker.
  3. The user signs in with the new password through the normal form. That's the deliberate sign-in plus authorization check that unlocks (§2.6, §2.7).
- **Cancel:** sign out locally, clear the marker; locks stay.
- **Failures, each with a specific message and a safe next step:**

| Case | Behaviour |
|---|---|
| Expired link (`otp_expired`) | "This link has expired." Request a new one. |
| Reused link | "This link has already been used." Request a new one. |
| PKCE verifier missing (cleared storage, private window) | "This link must be opened in the browser where you asked for it." |
| Link opened in **another browser** | Same message. "Request a new link here" (this browser then holds the verifier). The other browser is unaffected. |

  In every failure case: no session is created, the marker is cleared, and no profile opens.
- **Never logged:** codes, tokens, passwords and full URLs are never written to the console, error reports or the registry.
  - Error messages are mapped to fixed text.
  - Tests capture console output and stored data and assert that none of these values appear.

---

## 3. Interface (design system, mobile-first)
- **Sign-in screen** (`#/account/sign-in`): email, password, "Forgot password?". No registration link.
- **Password recovery** (`#/account/recover`):
  - request form, then "Check your email (open the link in this browser)";
  - arriving from the link shows "Set a new password";
  - error screens per §2.8.
- **Settings → Account:**
  - signed-in email and authorization status (with "last checked");
  - the linked profile;
  - sync status "Not started — comes in a later update";
  - Sign out; Sign out everywhere (with explanation);
  - erase (disabled, with reason);
  - "About this lock" (§2.7 limitations).
- **Binding confirmation** as in §2.3.
- **Locked profile screen:**
  - "This profile is linked to <email>. Sign in to open it." Offline: "Sign in needs a connection."
  - The server sign-out result (§2.6).
  - The data-on-device notice.
- **Unsynchronized-data warning** on every sign-out path: "Records on this device haven't been uploaded. They stay here and are not deleted."
- **Accessibility:** WCAG 2.2 AA targets as in M1. axe scans of the new screens. 44 px targets; 200 % text.

---

## 4. Handoff to M3c (documented, not implemented)
M3c builds on the bound profile and must implement, against the M3a contract (`M3_PROPOSAL.md` §10–§13):
- a durable **initialization state** with the claim's `init_id`;
- the **approved snapshot** (records and content hashes) and its fingerprint;
- immutable **mutation envelopes**, and acknowledgement clearing only up to `local_revision`;
- **dependency-aware pull** application with a durable deferred store;
- **conflict retention**;
- **cursor advancement** only after applying or deferring;
- **retry and interruption** handling;
- separate approval of the first upload;
- the lock (A35) and authorization (A36) gate every sync call;
- after M3c, synthetic accounts with synced records can only be reset by recreating the development project (A39).

---

## 5. Acceptance criteria (M3b)

**Automated:** unit tests plus browser tests against a local mock Supabase Auth and RPC endpoint.

| # | Test |
|---|---|
| B1 | Successful sign-in; wrong password; unconfirmed or unknown user; rate-limit message |
| B2 | Authenticated but **unauthorized** account: refused, signed out locally, nothing linked, unlocked or changed (A36) |
| B3 | Account isolation: a profile bound to A is locked while B is signed in; never opened, linked or merged |
| B4 | Session persists across browser restart (the bound, unlocked profile opens) |
| B5 | Expired access token offline: the profile opens; a definitively revoked refresh token locks the profile and keeps its data |
| B6 | Explicit binding; cancelled, failed or unauthorized binding leaves the profile unbound and unchanged |
| B7 | Account switching (A → B → A) |
| B8 | Local sign-out locks; global sign-out explained, refused offline (nothing changed), applied online |
| B9 | Offline access for a previously authorized profile |
| B10 | **Feature-flag changes** (configuration removed, flag off) never unlock a locked profile |
| B11 | Pending local records preserved by every sign-out, lock, recovery and error path (record counts and hashes unchanged) |
| B12 | Password recovery link → new password → sign-in with the new password (PKCE) → unlock |
| B13 | **No upload:** no `sv_apply_changes`/`sv_begin_initial_upload` request is ever sent in M3b (request log) |
| B14 | **No privileged credentials:** the build scan finds no `sb_secret_`/JWT/service-role pattern. Build CSP `connect-src` is `'self'` + the configured origin only. Dev CSP as in §2.1, with hot reload working. |
| B15 | All M1/M2 unit and browser tests, the M3a database tests (plus S1), the V1 suite, bundle budget, privacy and secret scans, dependency audit, CI |
| **B16 (A35)** | **Offline sign-out:** lock written, `sv2-auth` removed, "server not reached" shown; after reconnecting, the profile stays locked |
| **B17 (A35)** | **Failed SDK sign-out** (mock: `signOut` throws or resolves with an error, and the stored session left in place): the profile stays locked, including after reload |
| **B18 (A35)** | **Stale session restoration:** a pre-lock session re-injected into `sv2-auth`, a `TOKEN_REFRESHED`/`SIGNED_IN` event, a browser restart and a flag change each leave it locked |
| **B19 (A35)** | **Concurrent tabs:** sign-out in tab 1 locks tab 2 at once (its writes refused, its screen locked); sign-in in tab 2 unlocks tab 1; a stale tab can't write after a lock |
| **B20 (A35)** | **Subsequent sign-in:** deliberate sign-in as the bound user, online and authorized, unlocks. As another user, or unauthorized, or offline: stays locked |
| **B21 (A36)** | Authorization is rechecked on online startup, sign-in and reconnection (request log). Definitive rejection or revocation locks. Network errors, timeouts, 5xx, 429 and a paused project don't lock and keep the last state |
| **B22 (A37)** | Recovery session isolation: after the code exchange, no profile opens. A reload mid-recovery returns to "Set a new password". Cancel locks nothing new and opens nothing |
| **B23 (A37)** | Expired link, reused link, missing PKCE verifier and link opened in another browser context: specific message, no session, no profile opened, "request a new link" works |
| **B24 (A37)** | URL cleaned before the first render. No code, token, password or full URL in the console, stored data or the request log |

**Database (CI):**

| # | Test |
|---|---|
| S1 (A39) | Deleting an auth user with only allowlist and device rows succeeds and cascades. Deleting one with a synced record is refused, and every row is kept. Triggers stay enabled. |
| S2 (A38) | The schema fingerprint is printed for comparison with the hosted project |

**Against the development project, synthetic accounts (owner-assisted):**

| # | Test |
|---|---|
| D1 (A38) | Transaction probe; migrations applied in order with all pre-checks and success checks; checksums recorded; fingerprint identical to CI; Data API exposes `public` only; Security Advisor findings reviewed individually |
| D2 | Sign-in, unauthorized account (Synthetic C) and authorized accounts end to end |
| D3 | Revocation via the allowlist stops RPCs and direct reads (the M3a F15 behaviour on the hosted project), and the app locks on its next online check |
| D4 (A39) | Synthetic D (allowlisted, device registered) deleted cleanly; nothing else changed |
| D5 (A37) | Recovery to the owner's address, within 2 emails per hour: (1) a valid link in the requesting browser, followed by a reuse of the same link; (2) a link opened first in another browser (refused), then a new link requested there. Expired links are covered by B23 (mock), because the shortest hosted link lifetime isn't practical for a test. |

**Physical device (owner-reported, iPhone Safari, M3b exit):**

| # | Test |
|---|---|
| P1 | Sign-in and session persistence after closing Safari |
| P2 (A37) | Recovery email link opens the app in Safari; the address bar no longer shows the code; a new password is set; sign-in with it unlocks |
| P3 | Offline open of the bound profile |
| P4 (A35) | Sign-out (also in airplane mode) locks; closing and reopening Safari keeps it locked; signing in again unlocks |
| P5 | A second synthetic account can't open the profile |

**PH-1 and PH-2** (phone-helper hardening) must be completed **before P1–P5** (OB-6), in the M3b PR, before the owner's phone run. The phone helper isn't reused until they are. PH-4 (the printed message) is also done then.

---

## 6. Security and privacy requirements
- **Credentials:**
  - Only the project URL and publishable key reach the browser.
  - Secret and service-role keys, database passwords and access tokens are never requested, committed, logged or bundled.
  - Credentials are never requested through chat.
  - The fail-closed scans run before commit and push and in CI (A34).
- **Synthetic data only** in the development project; no real owner data (not authorized). Photos stay device-only (O3-4).
- **No automatic upload;** binding ≠ upload (A15).
- **Locks:** durable and independent of the SDK (A35). A lock is not encryption; labels say so (D6).
- **Authorization:** persisted, rechecked online, never inferred from authentication (A36).
- **Recovery:** isolated, its parameters stripped from the URL, never logged (A37).
- **Feature flags** never unlock (A31).
- **Production:** the `solo-virtus` project is untouched (D13, O3-10).
- **Development project config:**
  - sign-ups off;
  - exposed schemas `public` only;
  - RLS forced (M3a);
  - allowlist;
  - development redirect URLs only;
  - deletion protection unchanged (A39).
- **Regression:** V1.1, its tests and all privacy requirements stay as they are.

## 7. Owner decisions (AUTH-14, 2026-12-10)
| # | Decision | Outcome |
|---|---|---|
| OB-1 | Authorize M3b and the creation of `solo-virtus-dev` | **Approved**, subject to A35–A39 |
| OB-2 | Region | **East US (North Virginia)** |
| OB-3 | How to apply migrations | **SQL Editor**, no software installation (§1.3, A38) |
| OB-4 | Recovery tests use the owner's email address | **Approved** |
| OB-5 | `@supabase/supabase-js` 2.119.2, pinned and lazy-loaded | **Approved**, subject to version, licence and security verification before install |
| OB-6 | Complete PH-1/PH-2 before physical-device testing | **Approved** |
| OB-7 | The owner enters the URL and publishable key into `app/.env.development.local` (git-ignored, verified) and tells Claude Code it's there. No keys in chat. | **Approved** |

## 8. Verified cost assumptions
- **Free plan** (verified 2026-12-09, `M3_PROPOSAL.md` §3):
  - two free projects (paused ones don't count);
  - 500 MB database per project;
  - 5 GB egress;
  - 50,000 MAU;
  - pause after one week inactive;
  - no automatic backups;
  - built-in email: 2 per hour, to team addresses.
- **Expected development usage:** a few MB of synthetic data and a handful of users.
- **Cost:** $0. No paid add-ons, no custom SMTP.
