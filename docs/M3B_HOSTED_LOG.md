# M3b hosted development project log

_Development project `solo-virtus-dev` (AUTH-14, A38). Synthetic accounts only; no real data. This log never contains the project URL, project id, keys, passwords or email addresses. Steps were carried out by the owner in the Supabase dashboard, guided step by step; Claude Code checked each reported result. The owner's reports are recorded as given._

## 1. Project (2026-12-10)

| Item | Result |
|---|---|
| Plan | Free; no card, no paid add-ons |
| Region | **us-east-1, East US (North Virginia)** (OB-2), confirmed on Project Settings → General. A first attempt came out as `us-west-2`: the form had chosen within the "Americas" group by itself. That empty project was deleted before any SQL ran, and the project was recreated with the exact region. |
| Data API | Enabled at creation; "automatically expose new tables" **off** |
| Production project `solo-virtus` | Untouched. Noted: it is in **us-west-2 (Oregon)**. This matters only when production is configured (after M3d, separate authorization). **[OPEN]** for that decision. |

## 2. Transaction probe (A38)

| Query | Result |
|---|---|
| `begin; create table public.sv_tx_probe (x int); select 1/0; commit;` | `ERROR: 22012: division by zero` |
| `select to_regclass('public.sv_tx_probe') is null` | **true**: the SQL Editor rolled the whole wrapped script back |

Default privileges observed in `public` before the migrations: for objects created by `postgres`, `anon`/`authenticated`/`service_role` get only `Dxtm` on tables (no read or write) and nothing on functions. The `supabase_admin` defaults grant more, but don't apply to objects the migrations create (owned by `postgres`).

## 3. Migrations (SQL Editor, each wrapped in `begin;` … `commit;`)

**Source:** raw files at commit `42745ec022c6007eaaac92a3f1b5589790862154`. Before the run, Claude Code downloaded them from GitHub and confirmed these SHA-256 values. "Run without RLS" was chosen at the editor's RLS prompt for file 1, so the reviewed file ran unmodified: the file enables and forces RLS itself, and the success check proves it.

| # | File | Bytes | SHA-256 | Pre-check | Run | Success check |
|---|---|---|---|---|---|---|
| 1 | `20261209100000_sv_core.sql` | 26,434 | `5b6b3da3c96e7e4fba2809cdd199f6170456e88f1ae0efb2d1bd7c0e2fba59c4` | true | Success, no rows | true (15 tables, RLS on and forced on all 15) |
| 2 | `20261209100100_sv_validation.sql` | 23,299 | `0e178dad8b4be0e9f22b5164a25a0b9bc105f1c8cfca86a063f29b323c45e9cb` | true | Success, no rows | true |
| 3 | `20261209100200_sv_generated_schemas.sql` | 56,638 | `16122e7a0bdbc804c23a49b8a5776993982d5875c6b44e8c87d61ed8b87a7787` | true | Success, no rows | true (15 row schemas, 1 program schema) |
| 4 | `20261209100300_sv_rpc.sql` | 40,178 | `a0f79801d3d510d1ff14837d43ac6ba11f633c2d6cdb20627035bb3b5e2a1092` | true | Success, no rows | true (8 `sv_` functions) |
| 5 | `20261210100000_sv_search_path.sql` (commit `7edba64`) | 652 | `cc14f13b392402072533848cafa6fa9e99ff09faae620612ef9ce6ab7e54af71` | true | Success, no rows | true (search path pinned on the 3 functions; values unchanged). Security Advisor afterwards: **9 warnings** (the 3 `function_search_path_mutable` gone) |
| 6 | `20261210100100_sv_is_trimmed_ascii.sql` (commit `33fc457`, CI-tested in run 48626813886) | 1,055 | `2f700d8f1366a0be56b70c82b1e76f69aca05d201446c9c9abfd7cbd6850f87b` | true, true, true (bug present) | Success, no rows (code part pasted; comments are not stored) | true: behaves like JavaScript `trim()`, body ASCII-only, search path pinned, definition md5 `6423cb6d…2781` = CI, ACL unchanged (owner only) |

### A38 finding: copy-paste altered one function (2026-12-10)

The first hosted fingerprint differed from CI in `functions`, `relations` and `default_privileges`. Item-by-item comparison (`supabase/checks/schema_fingerprint_detail.sql`, 71 items on each side):

- **Line endings:** 37 multi-line function bodies arrived with Windows line endings (CRLF). Whitespace only: no string literal in any migration spans a line. The fingerprint queries now normalize CRLF to LF.
- **`private.is_trimmed`: a real difference.** Its regular expression spelled JavaScript's whitespace as literal Unicode characters. In the hosted copy, **U+00A0 (no-break space) had become an ordinary space**; the other 9 characters survived. Effect: the server would have accepted an exercise or phase name starting or ending with a no-break space, which the app rejects. No data was affected (nothing has been uploaded). Fixed by migration 6, which uses ASCII `\uXXXX` escapes.
- **Rule since then:** migration code must be ASCII (CI checks every M3b file outside comments, and that no stored function body contains non-ASCII); `is_trimmed` is compared with JavaScript for every code point up to U+3100 plus U+FEFF.
- **Privileges of `service_role` (accepted):** the hosted project grants the admin role fewer rights than CI's local stack (no automatic table and function rights, from "automatically expose new tables" being off). Stricter, unused by the app, no effect on `anon`/`authenticated`, RLS or ownership; all other items match.


## 4. Permissions (read-only check after migration 4)

| public_tables | anon_tables | auth_read | auth_write | public_functions | anon_exec | auth_exec | anon_private | auth_private | anon_sv_auth | auth_sv_auth |
|---|---|---|---|---|---|---|---|---|---|---|
| 15 | **0** | 15 | **0** | 8 | **0** | 8 | false | false | false | true |

Every value is as designed (`M3B_PLAN.md` §1.3 step 5).

## 5. Configuration

| Area | Setting |
|---|---|
| Data API | Exposed schemas: **`public` only**. `graphql_public` was removed; `private` and `sv_auth` are not exposed. |
| Sign-in | Sign-ups **off**; anonymous sign-ins off; manual linking off; email provider only |
| Email | Confirm email on; secure email change on; secure password change on; minimum password length 12 |
| URLs | Site URL `http://127.0.0.1:5173`; redirect URLs exactly `http://127.0.0.1:5173/` and `http://127.0.0.1:4173/` |
| Accounts | 5, all confirmed: owner test, Synthetic A, B, C, D (`@example.invalid`) |
| Allowlist | 4 (owner test, A, B, D); **C deliberately not allowed** |
| Local env file | `app/.env.development.local` created by the owner (OB-7). Git-ignored. Exactly two keys; URL and publishable-key formats valid; no secret-looking value. The URL first included the `/rest/v1/` path, which Claude Code removed in place without displaying it. |

**External check with the publishable key (2026-12-10, read-only):**

| Check | Result |
|---|---|
| Auth settings | Providers: email only; `disable_signup` true; auto-confirm false; anonymous users false |
| Sign-up attempt | 422 `signup_disabled`; no account created |
| Signed-out read of `public.sets` | 401, permission denied |
| Signed-out call to `sv_account_status` | 401, permission denied for function |
| `allowed_accounts` through the API | 404, not exposed |
| GraphQL | 406, only `public` exposed |

## 6. Security Advisor (2026-12-10): 12 warnings, 0 errors

| Finding | Objects | Outcome |
|---|---|---|
| `authenticated_security_definer_function_executable` (0029) | the 8 `sv_` RPCs | **Accepted, intentional (A28).** They're the only write path. Each checks the caller and the allowlist, and filters by owner. Covered by the M3a privilege and isolation tests. Running them as the caller would require granting direct table writes. |
| `function_search_path_mutable` (0011) | `private.max_record_bytes`, `max_request_bytes`, `page_budget_bytes` | **Fixed in M3b** (owner decision): migration `20261210100000_sv_search_path.sql`. These are constant functions that resolve no names, so there was no practical risk. A database test now requires a pinned search path on every function in the three schemas. |
| `auth_leaked_password_protection` | Auth | **Accepted for development:** locked to the Pro plan (owner-checked). Synthetic accounts use generated passwords of 12+ characters. To be revisited at production configuration. |

**Performance Advisor: 23 info**

| Finding | Objects | Outcome |
|---|---|---|
| `unused_index` | 22: the `*_feed` indexes (15 tables), `*_parent` (6), `private.row_history_row` | **Kept.** The database is empty, and they serve the change feed, dependency checks and audit history from M3c on. |
| `unindexed_foreign_keys` | `private.entity_parents → entity_tables` | **Accepted.** Two tiny, fixed configuration tables, written once by the migrations. |

### Final schema fingerprint after migration 6 (2026-12-11): parity confirmed (A38, S2)

Hosted run of `supabase/checks/schema_fingerprint.sql` (CRLF-normalized version) compared with CI run 48626813886:

| Section | Items | Hosted = CI |
|---|---|---|
| columns, configuration, constraints, extensions, indexes, policies, schemas, triggers | 200, 39, 75, 3, 53, 30, 3, 59 | **equal** |
| functions | 40 | **equal** (`d993ec6525367ef5ebaeeaae4191d3aa`): every function body is identical to what CI tested |
| relations | 28 | differs (`7ac12a5d…` vs `8696865d…`): accepted `service_role` privilege difference only (item detail above) |
| default_privileges | 3 | differs (`d0d6dc3c…` vs `8a6dc10d…`): same accepted difference |
| ALL (except extensions) | 530 | differs, because of the two rows above |

## 7a. Owner-assisted hosted tests (app on the dev server `127.0.0.1:5173`, owner's desktop browser)

### D2: sign-in end to end (2026-12-11), passed (owner-reported)

| Step | Result |
|---|---|
| Synthetic C (not allow-listed) signs in | Refused: "This account can't use SOLO Virtus sync. You've been signed out on this device; nothing else changed." |
| Synthetic A signs in, links "This device" (typed name) | "Linked. Nothing was uploaded."; linked profile and "Allowed" shown; device registered |
| Sign out | "Locked on this device. Signed out on the server."; locked-profile screen |
| Synthetic B signs in | Still locked: "Another account is signed in on this device." |
| B signs out, A signs in | Unlocked; data tools back |
| Browser fully closed and reopened | Still signed in as A; profile opens (B4) |

Also verified by Claude Code (headless, no credentials): the dev page has no CSP violations, the Vite hot-reload socket connects, and the dev CSP `connect-src` is `'self'`, the one project origin and `ws://127.0.0.1:5173` (B14).

### D3: revocation through the allow-list (2026-12-11), passed (owner-reported)

| Step | Result |
|---|---|
| Synthetic A removed from `private.allowed_accounts` | `removed` |
| Acting as A (SQL, rolled back): `sv_auth.is_allowed()`, visible `public.sets` | `false`, 0 |
| Acting as A (SQL, rolled back): `public.sv_account_status(1)` | error `sv:not_authorized` |
| App reloaded online (A still signed in) | Locked: "…not currently allowed to use SOLO Virtus sync. It stays locked." |
| A signs in again | Refused ("can't use SOLO Virtus sync"); profile stays locked |
| A re-added to the allow-list; app reloaded | `restored`; **still locked** (re-adding never unlocks by itself) |
| A signs in deliberately | Unlocked, "Allowed" |

### D4: synthetic account deletion (A39, 2026-12-11), passed (owner-reported)

| Step | Result |
|---|---|
| Synthetic D signs in (private window) and links a profile | Device registered |
| Before deletion (read-only) | users 5, allowed 4, devices 2, D's devices 1, D's allow-list 1 |
| Dashboard → Authentication → Users → Delete user (D) | Deleted, no error |
| After deletion (read-only) | users 4, allowed 3, devices 1 (A's): D's rows cascaded away and nothing else changed; **15 `no_delete` triggers still enabled** |

### D5: password recovery to the owner's address (A37, 2026-12-11), passed (owner-reported; 2 emails, within the 2-per-hour limit)

| Step | Result |
|---|---|
| Email 1 requested in a private window; its link pasted into the normal window | Refused: "This link must be opened in the browser where you asked for it…"; address bar cleaned to `#/account/recover`; the normal window's Synthetic A sign-in and open profile **unchanged** |
| Email 2 requested and opened in the normal window | "Set a new password"; address bar cleaned |
| Reload before setting a password | Still "Set a new password" (no profile opens) |
| New password set | "Password changed. Sign in with your new password." |
| Same link opened again | Refused: "This link has expired. Request a new one below." (GoTrue reports a reused link as expired) |
| Sign-in with the new password | Works; A's profile stays locked ("Another account is signed in") |
| Sign-out, then sign-in as A | Profile opens, "Allowed" |

**Correction (2026-12-11, during P2):** D5 alone did not prove that the allow-list accepts the SDK's `?sb_flow_id=` parameter, because the requested address was also the Site URL that GoTrue falls back to. It was then checked without any email: `GET /auth/v1/verify` with an invalid token answers with a redirect to the requested address if it is accepted, otherwise to the Site URL. `http://127.0.0.1:4173/` (listed, not the Site URL) **is accepted with `?sb_flow_id=…`**. The exchange also works after a fallback, because the SDK mirrors the newest request's verifier under its fixed key.

**Fix made before D5** (found while planning it): a failed reset link no longer clears the browser's existing sign-in or other pending reset requests; it only clears its own marker (unit-tested).

### iPhone P1–P5 (2026-12-11), all passed (owner-reported; iPhone Safari, procedure `M3B_PHONE_TEST.md`)

| # | Result |
|---|---|
| P1 | Signed in as Synthetic A, profile linked; after Safari was fully closed and reopened, still signed in and the profile opens; no certificate warning |
| P2 | Reset email to the owner's address → link opened in Safari → "Set a new password", address bar cleaned → new password set → sign-in with it (A's profile locked: other account) → sign-out, A signs in → profile opens |
| P3 | Airplane Mode, in-app navigation without reload: the linked profile opens offline |
| P4 | Sign-out in Airplane Mode: locked at once with "server couldn't be reached"; back online, Safari closed and reopened: still locked; A signs in: unlocked |
| P5 | Synthetic B signed in: locked, "Another account is signed in on this device" |

Phone server log: 107 requests, all from the iPhone's address, all successful.

**P2 finding: hosted GoTrue refuses a local-network IP return address.** `https://172.20.10.2:8443/` was refused even when listed exactly and as `…/**`; an unlisted address got the same answer. **[UNVERIFIED cause]**, observed behaviour. Two attempts used up the hourly email limit. Workaround, owner-approved and temporary: Site URL set to `https://172.20.10.2:8443/` for P2, so the fallback reached the phone.

**Restored and checked:**
- Site URL back to `http://127.0.0.1:5173`; phone entries removed. The email-free check shows the phone address refused and `127.0.0.1:4173` accepted.
- iPhone: test site data deleted, test CA removed (no longer in Certificate Trust Settings).
- Computer: firewall test rules removed (the two broad Node.js rules stay off); nothing listening on 8080/8443; test folder deleted; back on the usual Wi-Fi.

## 7b. Repeated after the F19–F22 corrections

The review corrections change the real requests for sign-out, checks, registration and the password change (`M3B_REVIEW_F19_F22.md` §6). Repeated on the corrected code: D2, D3 and D5 on the development project. D4 (database only) is not affected.

**iPhone P1–P5 were NOT repeated after F19–F22.** They passed on `40a6ce3` only (§7a). On 2026-12-13 the owner approved deferring the physical retest to **M3d**, subject to the independent review of the corrected implementation. The corrected build has **not** passed physical iPhone acceptance.

Setup: a development-configured build of `7eecd32` served at `http://127.0.0.1:4173` (allow-listed). That is a new browser origin, so the local registry starts empty. Owner's desktop Edge.

**D2 repeat (2026-12-13), passed (owner-reported):**
1. C refused;
2. A signs in and links "This device" ("Linked. Nothing was uploaded.", "Allowed");
3. sign-out: "Locked on this device. **Signed out on the server.**" The real `/logout` request now goes through the pinned client;
4. B: still locked, "Another account is signed in";
5. B out, A in: unlocked, data tools back;
6. Edge fully closed and reopened: still A, profile opens, the startup check locks nothing.

**D3 repeat (2026-12-13), passed (owner-reported).** The database didn't change, so the SQL "acting as A" checks were not repeated.
1. A removed (`removed`); after a reload the pinned startup check locks: "…not currently allowed…";
2. A signs in: refused, still locked;
3. A re-added (`restored`), reload: still locked;
4. A signs in deliberately: unlocked, "Allowed".

**D5 repeat (2026-12-13), passed (owner-reported; 2 emails to the owner's address):**
1. Email 1, requested in an InPrivate window and pasted into the normal window: refused ("…browser where you asked for it…"), address bar cleaned; A stays signed in and the profile opens;
2. email 2, opened in the normal window: "Set a new password", address bar cleaned;
3. reload: still "Set a new password". The marker's recorded session matched the stored one;
4. new password set: "Password changed…" (the real `PUT /user` now goes through the pinned client); the same link again: "This link has expired";
5. sign-in with the new password works, and A's profile stays locked ("Another account is signed in"); sign-out, then A signs in: profile opens, "Allowed".

**Not repeated:** iPhone P1–P5, deferred to M3d (owner approval, 2026-12-13; see above).

## 7. Remaining

- Section 7b: D2, D3 and D5 repeated and passed. iPhone P1–P5 are deferred to M3d, where all five must be repeated on the corrected code, with particular attention to P2 (password recovery), P4 (offline sign-out) and P5 (account isolation).
- Synthetic A and B and the owner's account stay for M3c; Synthetic C stays not allow-listed; Synthetic D is deleted.
- At the end of M3: pause or delete the development project (§1.8).
