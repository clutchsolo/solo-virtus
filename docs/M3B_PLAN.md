# M3b Plan — Authentication, authorization and explicit account binding

_Status: **PROPOSED (AUTH-13, 2026-12-09).** Planning only.
- **Not yet authorized:** creating the hosted development project, deploying migrations to it, and implementing M3b.
- **Builds on:** `M3_PROPOSAL.md` (§4.2, §10.7 A31, §10.8 A32, §12–§13) and the merged M3a server (`42745ec`).
- **Data:** synthetic data only._

**IDs:** D5, D6, D13, A4, A15, A28, A31, A32, A34, O3-2, O3-3, O3-5, AUTH-11, AUTH-12, AUTH-13.

---

## 0. Summary

| Part | What M3b delivers | Not in M3b |
|---|---|---|
| Development project | A separate free `solo-virtus-dev` Supabase project, created **by the owner**, with the M3a migrations, sign-ups off, synthetic accounts, allowlist, development redirect URLs, Security Advisor results | The existing `solo-virtus` production project (D13, O3-10) |
| Authentication | Email/password sign-in, password recovery, session restore and refresh, expired/revoked sessions, local and global sign-out | Registration, social login, MFA, account management |
| Account binding | An explicit, confirmed binding of one local profile to the signed-in account; a lock after sign-out; account switching; offline access for previously authorized profiles | **Any upload of local fitness data** (that's M3c, with its own approval) |
| Interface | Sign-in, password recovery, account status in Settings, binding confirmation, signed-out/offline states, sign-out confirmation, unsynchronized-data warnings | New pages beyond these |

---

## 1. Development project: owner setup instructions

These are the steps **you** carry out in the Supabase dashboard, once M3b is authorized. They create nothing in the repository, and you never paste a password, secret key, service-role key or access token into a chat.

### 1.1 What is public and what is privileged
| Item | Public? | Where it goes |
|---|---|---|
| Project URL `https://<ref>.supabase.co` | Public by design (it's in every browser request) | `app/.env.development.local` on your computer (git-ignored by `.env.*`; the privacy check also blocks project URLs in tracked files) |
| **Publishable key** `sb_publishable_…` | Public by design; it only reaches what RLS allows | Same local file |
| Database password | **Secret** | Your password manager only |
| **Secret key** `sb_secret_…` / legacy `service_role` | **Secret; bypasses RLS** | Never used by the app; never copied anywhere |
| Personal access token (CLI) | **Secret** | Not needed for the recommended path |

### 1.2 Create the project
1. Sign in at supabase.com, choose your **Free** organisation, then **New project**.
   - Name: **`solo-virtus-dev`**.
   - Database password: generate one and store it in your password manager.
   - **Region:** the one closest to you (for the eastern US, *East US (North Virginia)*). A project's region can't be changed later ([docs](https://supabase.com/docs/guides/troubleshooting/change-project-region-eWJo5Z)).
   - If offered, **untick "Automatically expose new tables"**. The migrations grant access explicitly; this is the new default ([changelog](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically)).
2. **Free plan:** this is your second free project; `solo-virtus` is the first, and paused projects don't count. The development project pauses after a week without use, which is fine (`M3_PROPOSAL.md` §3, verified 2026-12-09).

### 1.3 Apply the M3a migrations (no software installed)
1. Dashboard → **SQL Editor** → New query.
2. Paste the four files from `supabase/migrations/` **in filename order**, running each one before the next:
   1. `20261209100000_sv_core.sql`;
   2. `…100100_sv_validation.sql`;
   3. `…100200_sv_generated_schemas.sql`;
   4. `…100300_sv_rpc.sql`.
3. **If any file errors, stop and report the message.** The development project can be reset (§1.8).

> **Alternative** (needs separate approval, because it installs software): the Supabase CLI (`npx supabase@2.122.1 link` + `db push`) with a personal access token kept in your terminal only. It also records the migration history.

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

Email sending uses the built-in service: **2 emails per hour, only to your organisation's team addresses** (`M3_PROPOSAL.md` §3). That covers recovery tests to your own address.

### 1.6 Accounts and allowlist
Dashboard → **Authentication → Users → Add user → Create new user**, ticking **Auto Confirm User**:

| Account | Email | Purpose |
|---|---|---|
| Owner test | your own address (the only one that can receive recovery email) | Sign-in, recovery, binding |
| Synthetic A | `sv-dev-a@example.invalid` | Authorized; isolation tests |
| Synthetic B | `sv-dev-b@example.invalid` | Authorized; isolation and account switching |
| Synthetic C | `sv-dev-c@example.invalid` | **Unauthorized** (not on the allowlist) |

- **Passwords:** give each synthetic account a generated password and store it in your password manager.
- **Automated tests:** test credentials for the development project live in an untracked file **outside the repository**, never in chat.
- **Allowlist:** SQL Editor:
  ```sql
  insert into private.allowed_accounts (user_id)
  select id from auth.users where email in ('<your address>', 'sv-dev-a@example.invalid', 'sv-dev-b@example.invalid');
  ```

### 1.7 Security Advisor
- Dashboard → **Database → Advisors → Security** (and Performance): run the checks and send a screenshot or a copy of the findings ([docs](https://supabase.com/docs/guides/database/database-advisors)).
- **Expected findings to discuss rather than "fix" blindly:**
  - the `SECURITY DEFINER` RPCs, which are intentional and reviewed (A28);
  - extensions installed in the `extensions` schema.
- **Any finding about tables without RLS, or exposed private data, blocks M3b.**

### 1.8 Reset and clean-up
- **Remove synthetic data:** delete the synthetic users in Authentication → Users. Their rows cascade-delete, because every table references `auth.users` with `on delete cascade`.
- **Full reset:** Project Settings → General → **Delete project**, then create it again (§1.2).
- **At the end of M3:** pause or delete the development project. It never holds real data.

---

## 2. Authentication implementation

### 2.1 Client and dependency
- **`@supabase/supabase-js` 2.119.2** (MIT):
  - released 2026-11-19, the newest at least 14 days old today (2.120.0, 2026-11-30, is too new);
  - re-verify the version, licence and audit immediately before installing;
  - pin exactly; the lockfile is committed.
- **Lazy-loaded:** only Settings → Account and the sign-in screens import it, so the 250 KB initial budget is unaffected. Measure the chunk size in the PR.
- **Configuration:**
  - `import.meta.env.VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` from the git-ignored `app/.env.development.local`;
  - when either is absent, authentication is **unavailable**, not "off": a bound, signed-out profile stays locked (§2.4);
  - the production build has no Supabase configuration until D13.
- **Client options:**
  - `auth.storageKey: 'sv2-auth'`;
  - `persistSession: true`, `autoRefreshToken: true`;
  - `flowType: 'pkce'`, `detectSessionInUrl: true`.
- **CSP:** the build adds `connect-src` for exactly the configured project URL, nothing else.
- **No privileged key** is ever read, bundled or logged. A build check fails if a `sb_secret_`/JWT pattern or any key other than the configured publishable key appears in `dist/`.

### 2.2 Flows
| Flow | Behaviour |
|---|---|
| **Sign in** | `signInWithPassword`, then `sv_account_status(1)`. `sv:not_authorized` shows "This account can't use SOLO Virtus sync", signs out locally, and leaves all local profiles untouched. Errors (wrong password, rate limit, offline) get plain messages; nothing is retried automatically against a rate limit. |
| **Password recovery** | `resetPasswordForEmail(email, { redirectTo: <dev URL> })`. The PKCE link returns with a code, which supabase-js exchanges for a session (`PASSWORD_RECOVERY` event). The app then shows "Set a new password" and calls `updateUser({ password })` ([docs](https://supabase.com/docs/guides/auth/passwords)). The 2-per-hour limit is shown as a clear message. |
| **Session restore** | On start, the stored session (even with an expired access token) identifies the user offline, and the bound profile opens. Sync stays inactive in M3b. |
| **Refresh** | Automatic while online. A failed refresh because the session was revoked (global sign-out, password change elsewhere) emits `SIGNED_OUT`: the bound profile **locks**, its data stays, and a sign-in prompt is shown. |
| **Local sign-out** | `signOut({ scope: 'local' })` ([docs](https://supabase.com/docs/guides/auth/signout)). This removes this device's session; the bound profile locks. It works offline. |
| **Sign out everywhere** (O3-5) | `signOut({ scope: 'global' })`, with an explanation first: other devices stop syncing at their next refresh, a disconnected device keeps offline access until then, and already-issued access tokens stay valid until they expire (≤ 1 h). If offline, it's refused with a message, because the global scope needs the server. |
| **Sign out and erase this device** | Refused while any profile bound to this account has unsynchronized records. In M3b nothing is synchronized, so **all local records count as unsynchronized**, so this option is shown disabled, with the reason. |

### 2.3 Explicit binding (A15, A32 preparation)
- **Registry change** (new `sv2-registry` version with an upgrade test). The entry fields become:
  - `bindingState: 'unbound' | 'bound'`;
  - `boundUserId`;
  - `boundEmail` (display only);
  - `boundAt`;
  - `deviceId`.

  The validation that currently refuses any binding metadata is replaced by strict validation of these states.
- **Flow:**
  1. Signed in, Settings → Account → **"Link this profile to <email>"**.
  2. A confirmation screen shows:
     - the profile name;
     - the record counts;
     - that **nothing is uploaded now** (upload is a separate future step, M3c);
     - that the link can't be moved to another account;
     - that locking is **not encryption**.
  3. Typed confirmation: the profile name.
  4. The device registers through `sv_register_device`; the registry entry is written atomically.
- **Cancel or failure** leaves the profile unbound and unchanged (tested).
- **Rules:**
  - one account per profile;
  - a profile bound to user U is never opened, linked or merged while V is signed in;
  - unbound profiles keep working exactly as in M2;
  - no data upload, no `sv_begin_initial_upload` and no `sv_apply_changes` in M3b.

### 2.4 States (A31) and feature-flag safety
| State | Bound profile | Unbound profiles |
|---|---|---|
| Signed in (any token state, online or offline) as the bound user | Opens | Open |
| Signed in as another user | **Locked** ("linked to another account") | Open |
| Deliberately signed out (local or global) | **Locked** until the same user signs in | Open |
| Session revoked or refresh failed | **Locked**; data kept | Open |
| Authentication unavailable (no configuration or a feature flag off) | **Locked** if it was signed out, or the session can't be read; opens only with the stored session of the bound user | Open |

The lock decision reads only the registry and the stored session, **never a feature flag**. The lock is a UI/access lock, **not encryption**. Anyone with full access to this browser's storage can read the data, and the app says so (A4, D6).

### 2.5 Errors
- **Authentication:** wrong password, unconfirmed email, rate limit, network, recovery link expired.
- **Authorization:** `sv:not_authorized`, `sv:update_required` (protocol).
- **Storage:** registry or database blocked or failing.

Every error gets a calm, specific message and a next step. Nothing is retried in a loop, and nothing is erased.

---

## 3. Interface (design system, mobile-first)
- **Sign-in screen** (`#/account/sign-in`): email, password, "Forgot password?". No registration link.
- **Password recovery** (`#/account/recover`): request form, then "Check your email". Arriving from the link shows "Set a new password".
- **Settings → Account:**
  - signed-in email and authorization status;
  - the linked profile;
  - sync status "Not started — comes in a later update";
  - Sign out; Sign out everywhere (with explanation);
  - erase (disabled, with reason).
- **Binding confirmation** as in §2.3.
- **Locked profile screen:** "This profile is linked to <email>. Sign in to open it." Offline: "Sign in needs a connection." The data-on-device notice.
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
- separate approval of the first upload.

---

## 5. Acceptance criteria (M3b)

**Automated:** unit tests plus browser tests against a local mock Supabase Auth.

| # | Test |
|---|---|
| B1 | Successful sign-in; wrong password; unconfirmed or unknown user; rate-limit message |
| B2 | Authenticated but **unauthorized** account: refused, signed out locally, nothing linked or changed |
| B3 | Account isolation: a profile bound to A is locked while B is signed in; never opened, linked or merged |
| B4 | Session persists across browser restart (the bound profile opens) |
| B5 | Expired access token offline: the profile opens; a revoked refresh token locks the profile and keeps its data |
| B6 | Explicit binding; cancelled or failed binding leaves the profile unbound and unchanged |
| B7 | Account switching (A → B → A) |
| B8 | Local sign-out locks; global sign-out explained, refused offline, applied online |
| B9 | Offline access for a previously authorized profile |
| B10 | **Feature-flag changes** (configuration removed, flag off) never unlock a signed-out bound profile |
| B11 | Pending local records preserved by every sign-out, lock and error path (record counts and hashes unchanged) |
| B12 | Password recovery link → new password → sign-in (PKCE flow) |
| B13 | **No upload:** no `sv_apply_changes`/`sv_begin_initial_upload` request is ever sent in M3b (request log) |
| B14 | **No privileged credentials:** the build scan finds no `sb_secret_`/JWT/service-role pattern; CSP `connect-src` is the configured URL only |
| B15 | All M1/M2 unit and browser tests, the 76 M3a database tests, the V1 suite, bundle budget, privacy and secret scans, dependency audit, CI |

**Against the development project, synthetic accounts (owner-assisted):**

| # | Test |
|---|---|
| D1 | Migrations applied; Security Advisor findings reviewed |
| D2 | Sign-in, unauthorized account and recovery end to end |
| D3 | Revocation via the allowlist stops RPCs and direct reads (the M3a F15 behaviour on the hosted project) |

**Physical device (owner-reported, iPhone Safari, M3b exit):**

| # | Test |
|---|---|
| P1 | Sign-in and session persistence after closing Safari |
| P2 | Recovery email link opens the app in Safari and sets a new password |
| P3 | Offline open of the bound profile |
| P4 | Sign-out locks; signing in again unlocks |
| P5 | A second synthetic account can't open the profile |

**PH-1 and PH-2** (phone-helper hardening) must be completed **before P1–P5**, so in the M3b PR, before the owner's phone run. PH-4 (the printed message) is also done then.

---

## 6. Security and privacy requirements
- **Credentials:** only the project URL and publishable key reach the browser. Secret and service-role keys, database passwords and access tokens are never requested, committed, logged or bundled. The fail-closed scans run before commit and push and in CI (A34).
- **Synthetic data only** in the development project; no real owner data (not authorized). Photos stay device-only (O3-4).
- **No automatic upload;** binding ≠ upload (A15).
- **Locks:** a lock is not encryption; labels say so (D6).
- **Feature flags** never unlock (A31).
- **Production:** the `solo-virtus` project is untouched (D13, O3-10).
- **Development project config:** sign-ups off; exposed schemas `public` only; RLS forced (M3a); allowlist; development redirect URLs only.

## 7. Required owner actions and decisions
| # | Decision or action | Recommendation |
|---|---|---|
| OB-1 | Authorize M3b and the creation of `solo-virtus-dev` | — |
| OB-2 | Region | Closest to you (East US for eastern US) |
| OB-3 | How to apply migrations | SQL Editor (no installation); CLI only with separate approval |
| OB-4 | Recovery tests use your own email address (the only deliverable one on the built-in mail service) | Yes |
| OB-5 | `@supabase/supabase-js` 2.119.2, lazy-loaded | Yes |
| OB-6 | Complete PH-1/PH-2 within the M3b PR before the phone run | Yes |
| OB-7 | After the project exists: put the URL and publishable key into `app/.env.development.local` yourself, and tell Claude Code it's there. Don't paste keys into chat. | — |

## 8. Verified cost assumptions
- **Free plan:** two free projects (paused ones don't count); 500 MB database per project; 5 GB egress; 50,000 MAU; pause after one week inactive; no automatic backups; built-in email 2 per hour to team addresses. Verified 2026-12-09 (`M3_PROPOSAL.md` §3).
- **Expected development usage:** a few MB of synthetic data and a handful of users.
- **Cost:** $0. No paid add-ons, no custom SMTP.
