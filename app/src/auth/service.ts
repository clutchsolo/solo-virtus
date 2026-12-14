import type { SupabaseClient } from '@supabase/supabase-js';
import { newId } from '../data/ids';
import { authEpochOf, ensureDeviceId, listProfiles, readDeviceState, recoveryMarkerOf, type ProfileEntry, type RegistryOptions } from '../data/profiles';
import { decideAccess, type Access } from './access';
import { PROTOCOL } from './config';
import { classifyAuthError, classifyRpcError, signInMessage, type Outcome } from './errors';
import { announce, beginOperation, bindProfile, clearRecovery, currentEpoch, establishRecovery, lockProfilesOf, recordAuthorized, recordServerSignOut, revokeAuthorizationOf, startRecovery, SupersededError, unlockAfterDeliberateSignIn, type Guard } from './locks';
import { hasCapturedRecovery, takeCapturedRecovery } from './recoveryUrl';
import { clearStoredSession, clearVerifiers, readStoredSession, readStoredTokens, sameSession, sessionIdentity, type StoredSession, type StoredTokens } from './session';

// M3b account flows (M3B_PLAN §2.2–§2.8). Every flow follows the same rules:
// - locks are written BEFORE any SDK call and never depend on the SDK succeeding (A35);
// - only the deliberate sign-in flow can unlock, after an online authorization check (A35, A36);
// - only definitive server answers lock; temporary failures change nothing (A36);
// - a recovery session never opens a profile (A37);
// - records are never touched by any of this (B11); nothing is uploaded (B13).
//
// Identity and ordering (independent review F19–F22):
// - Every request that checks, registers, signs out or changes a password goes through a PINNED client bound to
//   one exact session (`Deps.pinned`), never through whatever session the shared SDK client happens to hold.
// - Every deliberate operation raises the operation generation (locks.ts). Anything that grants access commits
//   only through a guarded registry step: same generation, same stored session, checked in that transaction.
// - A flow only ever removes ITS OWN session from storage (compared by account and session id); a newer session
//   written meanwhile by another tab or operation is left alone.

type Auth = Pick<SupabaseClient['auth'], 'signInWithPassword' | 'getSession' | 'resetPasswordForEmail' | 'exchangeCodeForSession'>;
/** The shared SDK client (persisted session): sign-in, reset emails, code exchange and refresh only. */
export type ClientLike = { auth: Auth };

/** A client bound to exactly one session. It never reads or writes the browser's stored session. */
export type PinnedLike = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
  getUser: () => Promise<{ error: unknown }>;
  /** Ends this session on the server (`global`: every session of the account). */
  signOut: (scope: 'local' | 'global') => Promise<{ error: unknown }>;
  updateUser: (attrs: { password: string }) => Promise<{ error: unknown }>;
};

export type Deps = {
  client: () => Promise<ClientLike>;
  pinned: (tokens: { accessToken: string; refreshToken: string | null }) => Promise<PinnedLike>;
  discard: () => Promise<void>;
  storage: Pick<Storage, 'getItem' | 'removeItem'> & Partial<Pick<Storage, 'key' | 'length'>>;
  registry: RegistryOptions;
  online: () => boolean;
  redirectTo: () => string;
};

export type Result = { ok: true; message?: string } | { ok: false; message: string };

const OFFLINE = 'This needs a connection. Nothing was changed.';
const INTERRUPTED = 'Another sign-in, sign-out or password reset happened while this one was in progress, so this one was stopped. Nothing was unlocked; sign in again if you need to.';
const UPDATE = 'This version of SOLO Virtus needs an update before it can use your account. Reload the page.';

async function accountStatus(p: Pick<PinnedLike, 'rpc'>): Promise<'authorized' | Outcome> {
  try {
    const { error } = await p.rpc('sv_account_status', { p_protocol: PROTOCOL });
    return error ? classifyRpcError(error) : 'authorized';
  } catch {
    return 'temporary';
  }
}

async function pinnedFor(d: Deps, t: StoredTokens): Promise<PinnedLike | null> {
  try {
    return await d.pinned({ accessToken: t.accessToken, refreshToken: t.refreshToken });
  } catch {
    return null;
  }
}

/** True while the stored session is exactly `s`. */
const isStored = (d: Deps, s: StoredSession) => sameSession(readStoredSession(d.storage), s);

/** The guard of an operation that started in generation `epoch` with session `s` (checked inside the commit). */
const guardOf = (d: Deps, epoch: number, s: StoredSession, noRecovery = false): Guard => (device) =>
  authEpochOf(device) === epoch && isStored(d, s) && !(noRecovery && recoveryMarkerOf(device));

/** A session-level revocation applies only while that session (or none) is stored, never over a newer one. */
const lostGuard = (d: Deps, s: StoredSession): Guard => () => {
  const now = readStoredSession(d.storage);
  return !now || sameSession(now, s);
};

/**
 * End session `t` (A35): on the server through a pinned client (best effort), and locally ONLY if it is still the
 * stored session, so a newer session saved meanwhile is never removed. `verifiers`: also remove pending reset
 * requests' PKCE verifiers (deliberate sign-out and cancel only). Returns whether the server confirmed.
 */
async function endSession(d: Deps, t: StoredTokens, scope: 'local' | 'global', verifiers: boolean): Promise<boolean> {
  let confirmed = false;
  if (d.online()) {
    const p = await pinnedFor(d, t);
    try {
      confirmed = !!p && !(await p.signOut(scope)).error;
    } catch {
      confirmed = false;
    }
  }
  if (isStored(d, t)) {
    clearStoredSession(d.storage, false);
    await d.discard();
  }
  if (verifiers) clearVerifiers(d.storage);
  return confirmed;
}

/** Tokens of exactly session `s`, if it is the stored one. */
function tokensOf(d: Deps, accessToken: string): StoredTokens | null {
  const t = readStoredTokens(d.storage);
  return t && t.accessToken === accessToken ? t : null;
}

export async function recoveryPending(d: Deps): Promise<boolean> {
  if (hasCapturedRecovery()) return true;
  return (await readDeviceState(d.registry)).has('recovery');
}

/** The access decision for every profile, from the registry and the stored session only. */
export async function accessFor(d: Deps, entry: ProfileEntry): Promise<Access> {
  return decideAccess(entry, readStoredSession(d.storage), await recoveryPending(d));
}

// ---------------------------------------------------------------------------------------------------------
// Sign in / sign out
// ---------------------------------------------------------------------------------------------------------

export type SignInResult = Result & { unlocked?: number; checked?: boolean };

/** The deliberate sign-in (form submission). The ONLY path that unlocks a locked profile. */
export async function signIn(d: Deps, email: string, password: string): Promise<SignInResult> {
  if (!d.online()) return { ok: false, message: 'Signing in needs a connection.' };
  const epoch = await beginOperation(d.registry); // supersedes every older operation, in every tab
  const c = await d.client();
  let access: string;
  try {
    const { data, error } = await c.auth.signInWithPassword({ email: email.trim(), password });
    if (error || !data.session) return { ok: false, message: signInMessage(error) };
    access = data.session.access_token;
  } catch (e) {
    return { ok: false, message: signInMessage(e) };
  }
  // The session this sign-in created, read back from storage by its exact token (never "whatever is stored").
  const t = tokensOf(d, access);
  const id = sessionIdentity(access);
  if (!t || !id?.sessionId) {
    // Already replaced (another tab or operation) or unusable: end it on the server; storage is not ours to touch.
    if (id?.sessionId) await endSession(d, { ...id, email: null, accessToken: access, refreshToken: null }, 'local', false);
    return { ok: false, message: INTERRUPTED };
  }
  if ((await currentEpoch(d.registry)) !== epoch) {
    await endSession(d, t, 'local', false); // a later sign-out (or other operation) wins
    return { ok: false, message: INTERRUPTED };
  }
  const p = await pinnedFor(d, t);
  const status = p ? await accountStatus(p) : 'temporary';
  if (status === 'not_authorized') {
    await revokeAuthorizationOf(t.userId, 'not_authorized', t.sessionId, d.registry); // a fact about the account
    await endSession(d, t, 'local', false);
    return { ok: false, message: 'This account can’t use SOLO Virtus sync. You’ve been signed out on this device; nothing else changed.' };
  }
  if (status === 'update_required') {
    await endSession(d, t, 'local', false);
    return { ok: false, message: UPDATE };
  }
  if (status !== 'authorized') {
    if ((await currentEpoch(d.registry)) !== epoch) {
      await endSession(d, t, 'local', false);
      return { ok: false, message: INTERRUPTED };
    }
    return { ok: true, checked: false, message: 'Signed in, but your account couldn’t be checked right now. Linked profiles stay locked until it can be; try again when your connection is back.' };
  }
  try {
    const unlocked = await unlockAfterDeliberateSignIn(t.userId, t.sessionId!, PROTOCOL, d.registry, guardOf(d, epoch, t));
    return { ok: true, checked: true, unlocked: unlocked.length };
  } catch (e) {
    if (!(e instanceof SupersededError)) throw e;
    await endSession(d, t, 'local', false);
    return { ok: false, message: INTERRUPTED };
  }
}

export type SignOutResult = Result & { locked?: number; server?: 'confirmed' | 'not_confirmed' };

/** Deliberate sign-out (A35): durable lock first, then the server, then our own clean-up, whatever happened. */
export async function signOut(d: Deps, scope: 'local' | 'global', onLocked?: () => void | Promise<void>): Promise<SignOutResult> {
  if (scope === 'global' && !d.online()) return { ok: false, message: 'Signing out everywhere needs a connection. Nothing was changed.' };
  await beginOperation(d.registry); // an older sign-in still in progress can no longer unlock anything
  const t = readStoredTokens(d.storage);
  const session = t ?? readStoredSession(d.storage);
  const locked = session ? await lockProfilesOf(session.userId, scope === 'global' ? 'signed_out_everywhere' : 'signed_out', session.sessionId, d.registry) : [];
  await onLocked?.();
  let confirmed = false;
  if (t) confirmed = await endSession(d, t, scope, true);
  else {
    clearStoredSession(d.storage, true); // nothing usable stored: remove whatever is there
    await d.discard();
  }
  if (session) await recordServerSignOut(session.userId, session.sessionId, confirmed ? 'confirmed' : 'not_confirmed', d.registry);
  return { ok: true, locked: locked.length, server: confirmed ? 'confirmed' : 'not_confirmed' };
}

/**
 * At startup (F20): a sign-out interrupted by closing the browser left its session stored. A session whose id is
 * the session of a sign-out lock is finished: removed locally and, when online, ended on the server.
 */
export async function finishInterruptedSignOut(d: Deps): Promise<boolean> {
  const t = readStoredTokens(d.storage);
  if (!t) return false;
  const stale = (await listProfiles(d.registry)).some(
    (e) => e.boundUserId === t.userId && e.lock && (e.lock.reason === 'signed_out' || e.lock.reason === 'signed_out_everywhere') && e.lock.lockedSessionId === t.sessionId,
  );
  if (!stale) return false;
  const confirmed = await endSession(d, t, 'local', false);
  if (confirmed) await recordServerSignOut(t.userId, t.sessionId, 'confirmed', d.registry);
  return true;
}

// ---------------------------------------------------------------------------------------------------------
// Authorization recheck (online startup, reconnection) and session loss (F22)
// ---------------------------------------------------------------------------------------------------------

export type CheckResult = 'skipped' | 'authorized' | Outcome;

/**
 * The SDK removed session `lost` by itself (a refresh or user check the server definitively rejected; auth-js
 * emits SIGNED_OUT): lock that account's profiles as revoked, unless a newer session is stored by now (that one
 * came from a deliberate sign-in, which the lost session can't speak for). An existing lock keeps its reason.
 */
export async function sessionLost(d: Deps, lost: StoredSession): Promise<boolean> {
  return revokeAuthorizationOf(lost.userId, 'revoked', lost.sessionId, d.registry, lostGuard(d, lost));
}

export async function checkAuthorization(d: Deps): Promise<CheckResult> {
  const before = readStoredTokens(d.storage);
  if (!before || !d.online()) return 'skipped';
  const bound = (await listProfiles(d.registry)).some((e) => e.bindingState === 'bound' && e.boundUserId === before.userId);
  if (!bound) return 'skipped'; // nothing to protect: the SDK isn't even loaded
  const epoch = await currentEpoch(d.registry);
  let c: ClientLike;
  try {
    c = await d.client();
  } catch {
    return 'temporary';
  }
  // Let the SDK refresh the session if it needs to. A refresh the server definitively rejects removes the session:
  // that is a confirmed loss. A network failure keeps it: temporary.
  try {
    const s = await c.auth.getSession();
    if (s.error) {
      const o = classifyAuthError(s.error);
      if (o === 'revoked') await sessionLost(d, before);
      return o;
    }
    if (!s.data.session) {
      // Gone during the check. A deliberate sign-out raised the generation (its own lock already applies).
      if ((await currentEpoch(d.registry)) !== epoch) return 'skipped';
      return (await sessionLost(d, before)) ? 'revoked' : 'skipped';
    }
  } catch {
    return 'temporary';
  }
  const t = readStoredTokens(d.storage); // possibly refreshed: same account and session id, new token
  if (!t || !sameSession(t, before)) return 'skipped'; // replaced meanwhile: whoever replaced it checks its own
  const p = await pinnedFor(d, t);
  if (!p) return 'temporary';
  try {
    const u = await p.getUser();
    if (u.error) {
      const o = classifyAuthError(u.error);
      if (o === 'revoked') await sessionLost(d, t);
      return o;
    }
  } catch {
    return 'temporary';
  }
  const status = await accountStatus(p);
  if (status === 'authorized') {
    try {
      await recordAuthorized(t.userId, PROTOCOL, d.registry, guardOf(d, epoch, t));
    } catch (e) {
      if (e instanceof SupersededError) return 'skipped';
      throw e;
    }
    return 'authorized';
  }
  if (status === 'not_authorized') await revokeAuthorizationOf(t.userId, 'not_authorized', t.sessionId, d.registry);
  // update_required: this app version is too old for the server. It says nothing about the account, so it never
  // locks, never unlocks and never changes the recorded authorization; sign-in and linking refuse until updated.
  return status;
}

// ---------------------------------------------------------------------------------------------------------
// Explicit binding (A15)
// ---------------------------------------------------------------------------------------------------------

export async function bindToAccount(d: Deps, profileId: string, typedLabel: string): Promise<Result> {
  if (!d.online()) return { ok: false, message: 'Linking needs a connection. Nothing was changed.' };
  const t = readStoredTokens(d.storage);
  if (!t) return { ok: false, message: 'Sign in first. Nothing was changed.' };
  const profile = (await listProfiles(d.registry)).find((p) => p.profileId === profileId);
  if (!profile) return { ok: false, message: 'This profile no longer exists. Nothing was linked.' };
  if (profile.bindingState !== 'unbound') return { ok: false, message: 'This profile is already linked. Nothing was changed.' };
  if (typedLabel !== profile.label) return { ok: false, message: 'The name you typed doesn’t match the profile name. Nothing was linked.' };
  if (await recoveryPending(d)) return { ok: false, message: 'Finish or cancel the password reset first. Nothing was linked.' };
  const epoch = await currentEpoch(d.registry);
  const p = await pinnedFor(d, t);
  if (!p) return { ok: false, message: 'Your account couldn’t be checked right now. Nothing was linked; try again.' };
  const status = await accountStatus(p); // fresh, with exactly this session, just before binding (A36, F19)
  if (status === 'not_authorized') {
    await revokeAuthorizationOf(t.userId, 'not_authorized', t.sessionId, d.registry);
    await endSession(d, t, 'local', false);
    return { ok: false, message: 'This account can’t use SOLO Virtus sync. Nothing was linked.' };
  }
  if (status === 'update_required') return { ok: false, message: 'This version of SOLO Virtus needs an update before it can link a profile. Reload the page. Nothing was linked.' };
  if (status !== 'authorized') return { ok: false, message: 'Your account couldn’t be checked right now. Nothing was linked; try again.' };
  const CHANGED = 'Your sign-in changed while you were confirming (another tab, a sign-out or a password reset). Nothing was linked; check who is signed in and try again.';
  if ((await currentEpoch(d.registry)) !== epoch || !isStored(d, t)) return { ok: false, message: CHANGED }; // don't register a stale session
  const deviceId = await ensureDeviceId(d.registry);
  try {
    const { error } = await p.rpc('sv_register_device', { p_protocol: PROTOCOL, p_device_id: deviceId, p_label: 'Browser' });
    if (error) return { ok: false, message: 'This device couldn’t be registered. Nothing was linked; try again.' };
  } catch {
    return { ok: false, message: 'This device couldn’t be registered. Nothing was linked; try again.' };
  }
  try {
    // Committed only if nothing changed meanwhile: same generation, same session, no reset started (F19).
    await bindProfile({ profileId, expectedLabel: typedLabel, userId: t.userId, email: t.email ?? 'your account', deviceId, protocol: PROTOCOL }, d.registry, guardOf(d, epoch, t, true));
  } catch (e) {
    if (e instanceof SupersededError) return { ok: false, message: CHANGED };
    return { ok: false, message: (e as Error).message };
  }
  return { ok: true, message: 'Linked. Nothing was uploaded.' };
}

// ---------------------------------------------------------------------------------------------------------
// Password recovery (A37)
// ---------------------------------------------------------------------------------------------------------

export async function requestRecovery(d: Deps, email: string): Promise<Result> {
  if (!d.online()) return { ok: false, message: OFFLINE };
  const c = await d.client();
  try {
    const { error } = await c.auth.resetPasswordForEmail(email.trim(), { redirectTo: d.redirectTo() });
    if (error) {
      const e = error as { status?: number; code?: string };
      if (e.status === 429 || (e.code ?? '').startsWith('over_')) return { ok: false, message: 'Too many reset emails. Only two can be sent per hour; wait, then try again.' };
      return { ok: false, message: 'The reset email couldn’t be sent. Try again later.' };
    }
  } catch {
    return { ok: false, message: 'Couldn’t reach the sign-in service. Check your connection and try again.' };
  }
  return { ok: true, message: 'If that address has an account, a reset email is on its way. Open its link in this same browser.' };
}

export type RecoveryState = { state: 'none' } | { state: 'set_password' } | { state: 'failed'; message: string };

const LINK_MESSAGES: Record<string, string> = {
  expired: 'This link has expired. Request a new one below.',
  used: 'This link has already been used or isn’t valid. Request a new one below.',
  wrong_browser: 'This link must be opened in the browser where you asked for it. Open the email on that device, or request a new link here — this browser will then be able to use it.',
  offline: 'Opening this link needs a connection. Open it again when you’re online.',
  temporary: 'The link couldn’t be checked right now. Open it again in a moment.',
};

function linkFailure(code: string): string {
  if (code === 'otp_expired' || code === 'flow_state_expired') return LINK_MESSAGES.expired!;
  if (code === 'pkce_code_verifier_not_found') return LINK_MESSAGES.wrong_browser!;
  return LINK_MESSAGES.used!;
}

const REPLACED = 'This password reset was interrupted or replaced by another one. Request a new link below.';

/**
 * Process a captured recovery link, or check an unfinished recovery found at startup (A37, F21).
 *
 * A link: a new generation and an `exchanging` marker (with the session stored before it) are written before the
 * exchange. Success: the account's profiles are locked for recovery, then the marker becomes `established` with the
 * exact new session, only if it is still this reset and nothing newer started (guarded). Otherwise the session this
 * exchange created is ended, if it is still stored. Failure: only this reset's own marker is removed.
 *
 * At startup: an `established` reset continues only with its own session. Anything else is an interrupted or
 * replaced reset: a session that appeared during an interrupted exchange is ended (it can't be attributed safely),
 * an earlier session is left alone, the marker is removed, and a new link is needed.
 */
export async function resumeRecovery(d: Deps): Promise<RecoveryState> {
  const cap = takeCapturedRecovery();
  if (cap?.kind === 'error') return { state: 'failed', message: linkFailure(cap.errorCode) }; // no exchange started: nothing to undo
  if (cap?.kind === 'code') {
    const nonce = newId();
    const epoch = await startRecovery(nonce, readStoredSession(d.storage)?.sessionId ?? null, d.registry);
    if (!d.online()) {
      await clearRecovery(nonce, d.registry);
      return { state: 'failed', message: LINK_MESSAGES.offline! };
    }
    let access: string;
    try {
      const c = await d.client();
      const { data, error } = await c.auth.exchangeCodeForSession(cap.code, cap.flowId ? { flowId: cap.flowId } : undefined);
      if (error || !data.session) {
        const e = (error ?? {}) as { name?: string; code?: string; status?: number };
        // A failed exchange creates no session. Whatever this browser already had (a normal sign-in, other
        // pending reset requests) is left alone, so a bad or foreign link can't sign anyone out.
        await clearRecovery(nonce, d.registry);
        if (e.name === 'AuthPKCECodeVerifierMissingError') return { state: 'failed', message: LINK_MESSAGES.wrong_browser! };
        if (e.name === 'AuthRetryableFetchError' || (e.status ?? 0) >= 500) return { state: 'failed', message: LINK_MESSAGES.temporary! };
        return { state: 'failed', message: linkFailure(e.code ?? '') };
      }
      access = data.session.access_token;
    } catch (e) {
      await clearRecovery(nonce, d.registry);
      return { state: 'failed', message: (e as { name?: string }).name === 'AuthPKCECodeVerifierMissingError' ? LINK_MESSAGES.wrong_browser! : LINK_MESSAGES.temporary! };
    }
    const id = sessionIdentity(access);
    if (!id?.sessionId) {
      await clearRecovery(nonce, d.registry);
      return { state: 'failed', message: REPLACED };
    }
    await lockProfilesOf(id.userId, 'recovery', id.sessionId, d.registry); // restrictive: always, first
    const t = tokensOf(d, access);
    try {
      if (!t) throw new SupersededError(); // the SDK-saved session was already replaced
      await establishRecovery(nonce, id.userId, id.sessionId, d.registry, guardOf(d, epoch, t));
      return { state: 'set_password' };
    } catch (e) {
      if (!(e instanceof SupersededError)) throw e;
      await endSession(d, t ?? { ...id, email: null, accessToken: access, refreshToken: null }, 'local', false);
      await clearRecovery(nonce, d.registry);
      return { state: 'failed', message: REPLACED };
    }
  }
  const marker = recoveryMarkerOf(await readDeviceState(d.registry));
  if (!marker) return { state: 'none' };
  const stored = readStoredTokens(d.storage);
  if (marker !== 'legacy' && marker.state === 'established' && sameSession(stored, marker)) return { state: 'set_password' };
  // Interrupted (the exchange's result was never recorded) or replaced: never continue with an unattributed session.
  const exchanging = marker === 'legacy' || marker.state === 'exchanging';
  if (exchanging && stored && stored.sessionId !== (marker === 'legacy' ? null : marker.priorSessionId)) {
    await lockProfilesOf(stored.userId, 'recovery', stored.sessionId, d.registry);
    await endSession(d, stored, 'local', false);
  }
  await clearRecovery(marker === 'legacy' ? null : marker.nonce, d.registry);
  return { state: 'failed', message: REPLACED };
}

/** The established recovery and its own stored session, or null (F21). */
async function recoverySession(d: Deps): Promise<{ nonce: string; t: StoredTokens } | null> {
  const m = recoveryMarkerOf(await readDeviceState(d.registry));
  const t = readStoredTokens(d.storage);
  if (!m || m === 'legacy' || m.state !== 'established' || !t || !sameSession(t, m)) return null;
  return { nonce: m.nonce, t };
}

export async function setNewPassword(d: Deps, password: string): Promise<Result> {
  if (password.length < 12) return { ok: false, message: 'Use at least 12 characters.' };
  if (!d.online()) return { ok: false, message: OFFLINE };
  // Only with the exact session this reset created: never a normal session, never another account's (F21).
  const r = await recoverySession(d);
  if (!r) return { ok: false, message: 'This reset session has ended or was replaced (for example by a sign-in in another tab). Nothing was changed; request a new link.' };
  const p = await pinnedFor(d, r.t);
  if (!p) return { ok: false, message: 'Couldn’t reach the sign-in service. Check your connection and try again.' };
  try {
    const { error } = await p.updateUser({ password });
    if (error) {
      const code = (error as { code?: string }).code ?? '';
      if (code === 'same_password') return { ok: false, message: 'Choose a password you haven’t used for this account.' };
      if (code === 'weak_password') return { ok: false, message: 'That password is too weak. Use at least 12 characters.' };
      if (code === 'session_not_found' || code === 'session_expired') return { ok: false, message: 'This reset session has ended. Request a new link.' };
      return { ok: false, message: 'The password couldn’t be changed. Try again.' };
    }
  } catch {
    return { ok: false, message: 'Couldn’t reach the sign-in service. Check your connection and try again.' };
  }
  // The recovery session never becomes normal access: end it, then the user signs in with the new password.
  await endSession(d, r.t, 'local', true);
  await clearRecovery(r.nonce, d.registry);
  announce('recovery');
  return { ok: true, message: 'Password changed. Sign in with your new password.' };
}

/** Deliberate cancel: ends the reset and ITS session only; a normal session stored meanwhile is left alone. */
export async function cancelRecovery(d: Deps): Promise<void> {
  await beginOperation(d.registry);
  const m = recoveryMarkerOf(await readDeviceState(d.registry));
  const t = readStoredTokens(d.storage);
  const own = !!t && !!m && (m === 'legacy' || (m.state === 'established' ? sameSession(t, m) : t.sessionId !== m.priorSessionId));
  if (t && own) {
    await lockProfilesOf(t.userId, 'recovery', t.sessionId, d.registry);
    await endSession(d, t, 'local', true);
  } else clearVerifiers(d.storage);
  await clearRecovery(null, d.registry);
}
