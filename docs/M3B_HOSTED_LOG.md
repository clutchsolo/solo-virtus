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
| 5 | `20261210100000_sv_search_path.sql` | — | — | — | **pending** (M3b PR) | — |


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

## 7. Pending (M3b)
- Migration 5 (search path), applied with the same procedure; then Security Advisor rerun.
- S2: schema fingerprint compared with CI.
- D3: revocation.
- D4: Synthetic D deletion.
- D5: recovery emails.
- D2: end-to-end sign-in with the app.
