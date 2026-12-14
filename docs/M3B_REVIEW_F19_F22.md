# M3b independent review: findings F19–F22 (response)

Review of PR #10 at `40a6ce3` (ChatGPT, independent, 2026-12-13). Merge approval was withheld pending F19–F22. This file records, for each finding:
- whether it reproduced, with the test that shows it;
- the correction;
- the resulting invariants;
- the limitations that remain.

M3b scope is unchanged: no upload, no sync, no production configuration, no real data.

## 1. Method

`app/src/auth/concurrency.test.ts` (27 deterministic tests) was written **before** any correction and run against the reviewed code. It uses:
- **two or more "tabs"** sharing one browser's storage and registry;
- **a fake server that decides every request by the token it was sent**, as GoTrue and PostgREST do. Any answer can be held and released in either order;
- **"restarts":** a new tab while an earlier operation's promise is abandoned.

The fake's shared client behaves like supabase-js 2.119 in the points that matter:
- the token is read when a request is sent;
- `signOut({scope:'local'})` removes the stored session before calling the server;
- a refresh or user check that the server definitively rejects removes the stored session.

**Result on the reviewed code: 19 of 27 failed** (reproduced). The 8 that passed are the "already prevented" cases in §3. After the correction, all 27 pass.

A real-browser test was added too: `e2e/account.spec.ts`, "F19/F20: a sign-in whose check is delayed…". In it, the mock server holds one account's check while a second tab switches account.

## 2. Findings

### F19: authentication identity consistency. **Reproduced; fixed.**

**What went wrong:**
- Authorization checks and device registration used the shared SDK client. That client attaches *whatever session is stored when the request is sent*, so if another tab switched account in that moment, A's sign-in was confirmed using **B's** authorization.
  - Test: "a sign-in checks authorization with ITS OWN session…". On the reviewed code the sign-in succeeded.
- Linking could bind a profile to A after the check or registration ran with B's session, or after a password reset started (3 tests, all bound on the reviewed code).
- A failing sign-in removed **another tab's newer session**: it cleared whatever was stored.

**Correction:**
1. **Pinned client** (`client.ts` `pinnedClient`): every request that checks, registers, signs out or changes a password goes through a separate SDK client bound to exactly one session.
   - Its own in-memory auth state; the database requests carry that session's token.
   - It never reads or writes the browser's stored session and never refreshes on a timer.
   - It also avoids an SDK behaviour found during this work: `getUser(jwt)` on the shared client removes the *stored* session when the server says a session is missing, even if the token checked was a different one.
2. **Guarded commits** (`locks.ts`): binding, unlocking and recording "authorized" are each written by one registry transaction. That transaction first re-checks:
   - the operation generation (F20);
   - that the stored session is still the exact one used (same account **and** session id);
   - for binding, that no reset is pending.
   If anything changed, nothing is written and the user is told what happened.
3. A flow only ever removes **its own** session from storage (`endSession`, compared by account and session id).

**Binding stays explicit:** a bound profile is never rebound. This was already prevented; see §3.

### F20: concurrent authentication operations. **Reproduced; fixed.**

**What went wrong on the reviewed code:**
- A sign-in still waiting for the server unlocked the profile after a **later** sign-out, in both orders: waiting for the password check, and waiting for the authorization check.
- An older sign-out, waiting for the server, cleared a **newer** session established meanwhile, and the SDK's local sign-out would also have ended it on the server.
- A browser closed in the middle of a sign-out left the signed-out session stored. The profile stayed locked, but the app showed the account as signed in.

**Correction:**
- **Operation generations:** `authEpoch` is kept in the registry's device store, which every tab shares. It is raised atomically by every deliberate operation: sign-in, sign-out, opening a reset link, cancelling a reset.
- An operation remembers the generation it started in. Anything that **grants** access commits only if that generation is still current and its session is still the stored one, checked inside the commit's transaction.
- Locks are never guarded: locking is always safe.
- A superseded sign-in ends its own session, if it is still stored, and says so.
- Sign-out ends exactly the session it locked, on the server through the pinned client and locally only if still stored.
- At startup, `finishInterruptedSignOut` removes a stored session whose id is the session of a sign-out lock, and ends it on the server when online.
- This uses transactions, not timestamps or disabled buttons.

### F21: recovery session isolation. **Reproduced; fixed.**

**What went wrong on the reviewed code:**
- **Another account's normal session was used for a pending reset.** After a reset link was opened in one tab, a sign-in to B in another tab made "Set a new password" change **B's** password.
- The same happened with a normal session of the same account.
- An exchange interrupted after the SDK saved the session resumed "Set a new password" with a session nobody could attribute.
- Overlapping links: an older link's late result (success or failure) cleared or replaced the newer reset.

**Correction:**
- **The recovery marker records which reset and which session.** It is `{ nonce, startedAt, state, priorSessionId, userId, sessionId }`:
  - `exchanging` = the code exchange started; `priorSessionId` is the session stored before it;
  - `established` = the exchange created exactly `userId`/`sessionId`. That state is written only if it is still this reset (`nonce`) and nothing newer started (guarded).
- **A new password is set only with that exact session**, through the pinned client. It is checked immediately before; any other session is refused with "This reset session has ended or was replaced…".
- **At startup:**
  - an `established` reset continues only with its own session;
  - otherwise the reset is treated as interrupted or replaced. A session that appeared during an interrupted exchange is locked out and ended, because it can't be attributed. An earlier session is left alone. A new link is needed.
- **Stale operations clear only their own marker** (by `nonce`).
- **Unchanged:** PKCE (the per-request `sb_flow_id`), capture-and-strip before render, nothing sensitive stored or logged.
- **The SDK itself:** `exchangeCodeForSession` saves its session before returning, so an older exchange finishing late can overwrite the newer reset's session in storage. The app can't prevent that write. It detects it: the newer reset then refuses to continue, and asks for a new link. It fails closed. Test: "overlapping reset links…", order `older-last`.

### F22: definitive authorization and session loss. **Partly reproduced; fixed.**

**What went wrong on the reviewed code:**
- **A session removed by the SDK itself** (a refresh rejected by the server outside one of our checks; auth-js then emits `SIGNED_OUT`) left no durable lock. The profile closed only because no session was stored, so a stale copy written back later would have reopened it. A session that vanished during a check was classed as "temporary".
- **`update_required`** gave a generic "couldn't be checked" message when linking.

**Correction:**
- **`watchSessionLoss` and `sessionLost`:** a `SIGNED_OUT` from the SDK means a confirmed loss, because the account flows never use the SDK to sign out.
  - The session last seen is then locked as `revoked`, unless a newer session is stored by then.
  - A session that disappears during a check is treated the same way, unless a deliberate operation raised the generation.
- **`update_required` is handled explicitly:**
  - it says nothing about the account, so it never locks, never unlocks and never changes the recorded authorization (local data stays usable, and nothing syncs in M3b);
  - sign-in and linking refuse with "needs an update".

**Already prevented** (passed on the reviewed code; kept, tested):
- definitive refresh rejection during a check;
- `session_not_found` from the user check;
- temporary failures keeping previously authorized access.

## 3. Already prevented (passed on the reviewed code)

| Scenario | Evidence |
|---|---|
| A bound profile is never rebound | `locks.ts` `bindProfile`: "already linked" unless `unbound`; test "a bound profile is never rebound…" |
| A stale "authorized" can't override a newer revocation (both orders) | `recordAuthorized` writes only to unlocked entries, and revocation always locks; test "a stale "authorized" answer…" |
| A restored or refreshed copy of a signed-out session never reopens | Only a deliberate sign-in unlocks, never with the locked session id; test "a restored or refreshed copy…"; e2e B18 |
| Restart in the middle of a sign-in stays locked | Unlock is the last step of the sign-in; test "a browser restart in the middle of a sign-in…" |
| Refresh rejection / `session_not_found` during a check locks; temporary failures don't | `checkAuthorization` with `classifyAuthError`; the three F22 tests above |

## 4. Authentication invariants (after F19–F22)

1. **The access decision is local and unchanged:** registry entry, stored session identity and recovery marker only (`access.ts`). No configuration, flag or SDK state can open a profile.
2. **Only a deliberate sign-in unlocks**, and only:
   - with the session that sign-in created;
   - after an online authorization check made with that same session;
   - if no newer deliberate operation started in any tab;
   - never with the session id a lock was made for.
3. **Every grant is a guarded commit.** Unlock, link, "authorized" and "reset established" are each written by one registry transaction. It re-checks the generation and the exact stored session; if either changed, nothing is written.
4. **Locks are unconditional and written first.** Restricting access never depends on the SDK, the network or ordering.
5. **A flow removes only its own session**, compared by account and session id. A newer session written by another tab or operation is never removed or ended by an older one.
6. **Requests act as one exact session.** Checks, registration, sign-out and password change use the pinned client.
7. **A password is changed only with the session the reset link created**, recorded in the marker before use and verified immediately before.
8. **Session loss:**
   - a definitive server answer (`sv:not_authorized`, `session_not_found` and similar, a refresh rejected for good, the SDK removing the session) locks;
   - network errors, 5xx, 429 and anything unrecognised change nothing.
9. **Interruptions fail closed:**
   - an interrupted sign-in leaves the profile locked;
   - an interrupted sign-out keeps its lock and is finished at the next startup;
   - an interrupted reset is abandoned, and its unattributed session is ended.

## 5. Limitations (unchanged or new, documented)

- **Offline revocation:**
  - a device that stays offline keeps previously authorized access until it reconnects and checks; nothing can reach it before then;
  - an access token already issued stays valid on the server for up to an hour;
  - "Sign out everywhere" reaches other devices at their next refresh or check.
- **The lock is an access lock, not encryption (D6):** anyone with full control of the browser can read the data or edit the registry.
- **Cross-storage atomicity:** the guard reads the stored session (localStorage) inside the registry transaction (IndexedDB). The two stores can't be committed together. The guard closes the race inside the app; the residual window is another tab writing localStorage during that synchronous check. Even then, the commit is only allowed because the session still exists, and locks remain unconditional.
- **SDK save before return:** an exchange's or sign-in's session is saved by the SDK before the app hears of it. A superseded operation ends that session itself, if it is still stored.
- **A second tab opened during a reset exchange** (about one second) sees an `exchanging` marker and treats the reset as interrupted. The reset then fails closed and needs a new link.
- **Device registration is not undone.** If linking is refused after registration (superseded in that window), the device stays registered on the server. That is harmless: registration is idempotent and grants nothing, and nothing is uploaded.

## 6. Tests and repeated acceptance

- **Unit:** 327 passed (22 files), including the 27 F19–F22 tests and 2 session-loss watcher tests.
- **Browser:** 74 passed (17 skipped by design), including 14 account tests and the new two-tab F19/F20 test.
- **Changed browser test:** B18 now also asserts that, at startup, the restored signed-out session is removed again and ended on the server (F20).
- **Hosted and physical tests affected:**
  - The pinned client changes the **real requests** for sign-in checks, sign-out (`/logout` with the session's own token), authorization checks, device registration and the password change (in-memory `setSession`, then `PUT /user`). Only the mock server exercises them automatically. **D2, D3 and D5 must be repeated** on the development project.
  - D4 (database deletion) is not affected.
  - **Repeated, all passed (owner-reported; the owner confirmed every expected result), 2026-12-13:** D2, D3, D5 (`M3B_HOSTED_LOG.md` §7b).
  - **iPhone P1–P5 passed on `40a6ce3` and were not repeated after these corrections.** The owner approved deferring the physical retest to M3d (2026-12-13), subject to the independent review. All five must be repeated in M3d, with particular attention to:
    - password recovery (P2);
    - offline sign-out (P4);
    - account isolation (P5).
  - The corrected build has **not** passed physical iPhone acceptance.
