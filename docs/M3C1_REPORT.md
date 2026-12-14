# M3c-1 Implementation Report: synchronization engine (stage 1)

**Status:** implemented on `feat/v1.2-m3c-sync` under **AUTH-17**; awaiting independent review.
- **Not authorized:** merging, or starting M3c-2 or M3c-3.
- **Scope:** synthetic accounts and data, and the disposable CI database only.
- **Untouched:**
  - production Supabase;
  - real owner data;
  - V1.2 deployment, Garmin, cloud photos, paid services;
  - the live V1.1 `index.html` (not in the diff).

**Plan:** `M3C_PLAN.md`. Stage-1 implementation notes, including how AUTH-17 §3 is implemented, are in its §20.

## 1. What was built

| Part | Files | Plan |
|---|---|---|
| Local schema v3: seven additive sync stores; outbox `intent: 'replace'` for whole-record overwrites; remote-apply path (history, counter, no outbox) | `data/db.ts`, `data/repo.ts`, `data/backup.ts` (exclusions) | §3, §20.2 |
| Immutable envelopes, freezing, batching, settling | `sync/engine.ts` | §4 |
| Pull sessions, page-by-page apply, dependency-aware deferral, cursor acknowledgement, token restart | `sync/engine.ts` | §5 |
| Known / base / applied revisions | `sync/engine.ts`, `ServerMetaRow` | §3, §5.2, §20.1 (AUTH-17 §3) |
| Conflict and failure storage; identical-content closure; resolution with fresh previews | `sync/engine.ts`, `sync/conflicts.ts` | §7 |
| Sync context, registry guard, `syncGen` commit guard, lock-path raises, startup repair | `sync/context.ts`, `auth/locks.ts`, `auth/boot.ts` | §8 |
| One cycle wired to M3b: pinned token, same-session refresh, definitive lock | `sync/runner.ts` | §8.1, §8.7 |
| Web Locks, scheduling (O-C1), backoff, abort on lock | `sync/coordinator.ts` | §9, §10 |
| Server transport (eight M3a RPCs, protocol 1) and error classes | `sync/transport.ts` | §8.7 |
| Synchronous SHA-256 for hashing inside IndexedDB transactions | `domain/sha256sync.ts` | §20.2 |
| Test-only: in-memory server model, convergence driver, test kit | `sync/testServer.ts`, `sync/convergenceKit.ts`, `sync/testKit.ts` | §15 |

**Sync is disabled for every real profile.** No production path marks a profile initialized (that is M3c-2), and the engine is not wired to the screens. AUTH-17 §2 holds by construction.

## 2. Stage-1 acceptance criteria (individually)

Status values:
- **Passed:** an automated test covers the whole stage-1 scope of the criterion.
- **Passed (stage 1 part):** the remaining coverage belongs to a later stage.

CI = the disposable-database job against the real server.

| ID | Criterion (§15) | Result | Evidence |
|---|---|---|---|
| C1 | Envelopes immutable; retries byte-identical; edits during flight stay pending | Passed | `engine.test.ts` C1 |
| C2 | Settle clears outbox only up to `covers_seq` | Passed | `engine.test.ts` C2 (×2) |
| C3 | ≤ 1 in-flight envelope per record; coalescing keeps delete/undelete/replace meaning | Passed | `engine.test.ts` C3 |
| C4 | Each result kind has exactly its effect, including a lost response after commit → `replayed` | Passed | `engine.test.ts` C4 (×4: lost response, update_required, rejected, too large); conflict effects in C12/C43 |
| C5 | Op mapping §4.1 incl. local-only tombstone; all M2 write paths accepted as `update` | Passed | `engine.test.ts` C5 (×3); `server-tests/sync.test.ts` C5 against the real server (CI) |
| C6 | Pulled rows with pending local work are deferred, never overwritten | Passed | `engine.test.ts` C6 |
| C7 | Dependency deferral across transactions, pages and sessions; tombstone with live children; unknown parent | Passed | `engine.test.ts` C7 |
| C8 | Remote apply writes history, sets the revisions, raises the counter, writes no outbox entry | Passed | `engine.test.ts` C8 |
| C9 | Interruption between page/ack/cursor; refused or expired tokens; repeated restart converges | Passed | `engine.test.ts` C9 (×2); C22 |
| C12 | Conflicts keep both versions; automatic closure only for identical content | Passed | `engine.test.ts` C12; `conflicts.test.ts` |
| C13 | Every request carries the context's exact token | Passed | `auth.test.ts` C13 |
| C14 | Generation change at every request and commit boundary | **Passed (stage 1 part)**: push, settle, pull, page, ack, cursor and round, each before and after the request (10 boundaries). Resolution commit: C43 / `engine.commit`. **Initialization boundaries: M3c-2** | `auth.test.ts` C14 (×10) |
| C15 | Another account mid-cycle: nothing committed to A's profile; never B's token; no other profile touched | Passed | `auth.test.ts` C15 |
| C16 | A lock aborts the cycle; `syncGen` blocks a commit already past the registry check | Passed | `auth.test.ts` C16 (×2) |
| C17 | After sign-out and sign-in, pending work is preserved; resume answers `replayed` | **Passed (stage 1 part)**: outbox, envelopes, conflicts, failures, deferred. **Snapshot preservation: M3c-2** | `auth.test.ts` C17 |
| C18 | `sv:not_authorized` locks; temporary errors change nothing; an expired JWT refreshes the same session only | Passed | `auth.test.ts` C18 (×3) |
| C20 | Recovery-pending blocks sync | Passed | `auth.test.ts` C20 |
| C21 | Only the Web Lock holder syncs; a lock in one tab stops the other; no Web Locks → disabled, local use intact | Passed | `auth.test.ts` C21 (×4, incl. scheduling and backoff) |
| C21b | Interruption between the registry lock and the `syncGen` raise, incl. browser closure; startup repair | Passed | `auth.test.ts` C21b (×2, incl. the residual gap as documented) |
| C22 | Convergence by content: ≥ 25 seeded rounds, all listed faults, per-record comparison | Passed | `convergence.test.ts` (3 seeds × 25 rounds × 2 devices; 1 × 25 × 3 devices; a check that the comparison catches content-only divergence); `server-tests/sync.test.ts` C22, 25 rounds against the real server (CI) |
| C23 | Account isolation; forged ids refused | Passed (CI) | `server-tests/sync.test.ts` C23 |
| C24 | Lossless ordering under concurrent pushes during pulls | Passed (CI) | `server-tests/sync.test.ts` C24 (pushes between pages and a long transaction spanning the pull) |
| C26 | Deletion propagation, no resurrection, protected records | Passed | `server-tests/sync.test.ts` C26 (CI); `conflicts.test.ts` C44 |
| C29 | `update_required` keeps all data and pending work | Passed | `engine.test.ts` C4; `server-tests/sync.test.ts` C29 (CI) |
| C41 | An acknowledgement never makes the next pull skip server-merged content; newer local edits handled | Passed | `engine.test.ts` C41 (×2) |
| C42 | `replayed`/`noop` settle without losing newer local edits | Passed | `engine.test.ts` C42 |
| C43 | Stale resolution previews refused and re-asked; later edits kept or confirmed; history complete | Passed | `conflicts.test.ts` C43 (×8) |
| C44 | Ordinary tombstone vs edit-vs-delete vs protected delete | Passed | `conflicts.test.ts` C44 (×7) |
| AUTH-17 §3 | No rebase onto a newer revision; both versions kept; `known` never decreases | Passed | `engine.test.ts` "AUTH-17" (×3); mutation-checked (§20.1) |

**Not claimed:**
- the stage-2 criteria (C10, C11, C25, C27, C28, C45–C47, C49, C50);
- the stage-3 criteria (C19, C30–C34, C48, C51, C35–C40, C52);
- M3d's physical tests.

**C1–C52 are not complete** until their stages pass.

## 3. Resource measurements available at stage 1

The figures come from the CI database job (`test-results/m3c1-resources.json`, printed by the job). Byte counts are the JSON request and response bodies as the client sees them, excluding HTTP headers, so they are approximate wire sizes.

Profile A upload and download, durations and server-storage growth are **M3c-2** (C28, C49).

CI run 49217356070 (disposable local Supabase stack, not the hosted project):

| Measurement | Value |
|---|---|
| Empty poll (nothing to sync) | 2 requests, 322 B sent, 401 B received |
| Empty polls per day (every 5 min while open, 288) | ≈ 208 KB/day ≈ 6.2 MB/month if open all day (≈ 0.1 % of 5 GB egress) |
| One synthetic training day up (36 records) | 3 requests, 27.0 KB sent, 27.8 KB received, 72 ms |
| Same day down on a second device | 2 requests, 0.3 KB sent, 21.8 KB received, 15 ms |
| Local sync bookkeeping after that day | `server_meta` ≈ 11.6 K characters (≈ 320 per record); other sync stores empty |
| Server idempotency log after 36 operations | 36 rows; relation 270 KB (mostly fixed page/index overhead) |
| Whole disposable database after all server tests | 13.1 MB (500 MB quota) |
| C22, 2 devices × 25 faulty rounds, 160 records | 510 requests, 350 KB sent, 549 KB received, 4.4 s, 54 injected aborts, 1 conflict resolved |

## 4. Changes to existing behaviour (for review)

- **Every lock path now raises each bound profile's sync generation**, after writing the registry:
  - sign-out and locks;
  - revocation;
  - every deliberate operation (`beginOperation`);
  - the start of a password reset.

  Startup raises it again for locked profiles. That adds a few IndexedDB round trips to those operations.
  - The M3b concurrency tests wait for operations to reach their hold points by letting queued work run. Their wait now allows 60 rounds instead of 4.
  - Browser test B11 fingerprints the profile database excluding `sync_state`, the generation counter that a lock raises by design.
- **Backups:**
  - the manifest's `schema_version` is 3;
  - the seven sync stores are listed as exclusions and never exported;
  - backup `format_version` stays 1. Format 2, with diagnostics, is M3c-3.
- **ESLint:** `src/sync` may use the repository's internal write steps, like `src/data`. It is the other validated write path, always inside the guarded sync commit.

## 5. Known limitations and open items

- **Not wired to the UI.** Initialization (M3c-2) and the screens (M3c-3) are needed before anyone can use sync.
- **The residual gap of §8.4 remains as documented.** A commit that passed both of its checks just before a lock lands; it can only hold the same account's data for its own profile. Covered by test C21b.
- **Duplicate natural keys with different ids**, e.g. two programs with the same key, cannot arise from the app's own paths, because those ids derive from the keys. If one arrives anyway, it is deferred as `duplicate_key` and stays visible until resolved. M3c-3 must offer a way to resolve it.
- **Photos stay on the device (O3-4).** Their outbox entries are kept untouched for a later photo-sync stage.
- **[OPEN] for review:** whether "Sync now" should be the only way out of an `update_required` pause (§20.2).
- **Free plan (re-verified 2026-12-14):** fixed 2 GB disk; read-only at 95 %. Budgets stay far below (§14).
