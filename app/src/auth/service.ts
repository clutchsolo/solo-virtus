import type { SupabaseClient } from '@supabase/supabase-js';
import { clearRecoveryMarker, ensureDeviceId, listProfiles, readDeviceState, setRecoveryMarker, type ProfileEntry, type RegistryOptions } from '../data/profiles';
import { decideAccess, type Access } from './access';
import { PROTOCOL } from './config';
import { classifyAuthError, classifyRpcError, signInMessage, type Outcome } from './errors';
import { announce, bindProfile, lockProfilesOf, recordAuthorized, recordServerSignOut, revokeAuthorizationOf, unlockAfterDeliberateSignIn } from './locks';
import { hasCapturedRecovery, takeCapturedRecovery } from './recoveryUrl';
import { clearStoredSession, readStoredSession, sessionIdentity } from './session';

// M3b account flows (M3B_PLAN §2.2–§2.8). Every flow follows the same rules:
// - locks are written BEFORE any SDK call and never depend on the SDK succeeding (A35);
// - only the deliberate sign-in flow can unlock, after an online authorization check (A35, A36);
// - only definitive server answers lock; temporary failures change nothing (A36);
// - a recovery session never opens a profile (A37);
// - records are never touched by any of this (B11); nothing is uploaded (B13).

type Auth = Pick<SupabaseClient['auth'], 'signInWithPassword' | 'signOut' | 'getSession' | 'getUser' | 'resetPasswordForEmail' | 'exchangeCodeForSession' | 'updateUser'>;
export type ClientLike = { auth: Auth; rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> };

export type Deps = {
  client: () => Promise<ClientLike>;
  discard: () => Promise<void>;
  storage: Pick<Storage, 'getItem' | 'removeItem'> & Partial<Pick<Storage, 'key' | 'length'>>;
  registry: RegistryOptions;
  online: () => boolean;
  redirectTo: () => string;
};

export type Result = { ok: true; message?: string } | { ok: false; message: string };

const OFFLINE = 'This needs a connection. Nothing was changed.';

async function accountStatus(c: ClientLike): Promise<'authorized' | Outcome> {
  try {
    const { error } = await c.rpc('sv_account_status', { p_protocol: PROTOCOL });
    return error ? classifyRpcError(error) : 'authorized';
  } catch {
    return 'temporary';
  }
}

/** Remove the session locally whatever the SDK does (A35). */
async function dropSession(d: Deps, c: ClientLike | null, scope: 'local' | 'global' = 'local'): Promise<boolean> {
  let confirmed = false;
  if (c) {
    try {
      const { error } = await c.auth.signOut({ scope });
      confirmed = !error;
    } catch {
      confirmed = false;
    }
  }
  clearStoredSession(d.storage, true);
  await d.discard();
  return confirmed;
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
  const c = await d.client();
  let session;
  try {
    const { data, error } = await c.auth.signInWithPassword({ email: email.trim(), password });
    if (error || !data.session) return { ok: false, message: signInMessage(error) };
    session = data.session;
  } catch (e) {
    return { ok: false, message: signInMessage(e) };
  }
  const id = sessionIdentity(session.access_token);
  if (!id) {
    await dropSession(d, c);
    return { ok: false, message: 'Sign-in didn’t work. Try again.' };
  }
  const status = await accountStatus(c);
  if (status === 'not_authorized') {
    await revokeAuthorizationOf(id.userId, 'not_authorized', id.sessionId, d.registry);
    await dropSession(d, c);
    return { ok: false, message: 'This account can’t use SOLO Virtus sync. You’ve been signed out on this device; nothing else changed.' };
  }
  if (status === 'update_required') {
    await dropSession(d, c);
    return { ok: false, message: 'This version of SOLO Virtus needs an update before it can use your account. Reload the page.' };
  }
  if (status !== 'authorized') {
    return { ok: true, checked: false, message: 'Signed in, but your account couldn’t be checked right now. Linked profiles stay locked until it can be; try again when your connection is back.' };
  }
  const unlocked = await unlockAfterDeliberateSignIn(id.userId, id.sessionId, PROTOCOL, d.registry);
  await clearRecoveryMarker(d.registry);
  announce('recovery');
  return { ok: true, checked: true, unlocked: unlocked.length };
}

export type SignOutResult = Result & { locked?: number; server?: 'confirmed' | 'not_confirmed' };

/** Deliberate sign-out (A35): durable lock first, then the SDK, then our own clean-up, whatever happened. */
export async function signOut(d: Deps, scope: 'local' | 'global', onLocked?: () => void | Promise<void>): Promise<SignOutResult> {
  if (scope === 'global' && !d.online()) return { ok: false, message: 'Signing out everywhere needs a connection. Nothing was changed.' };
  const session = readStoredSession(d.storage);
  const locked = session ? await lockProfilesOf(session.userId, scope === 'global' ? 'signed_out_everywhere' : 'signed_out', session.sessionId, d.registry) : [];
  await onLocked?.();
  const c = await d.client().catch(() => null);
  const confirmed = await dropSession(d, c, scope);
  if (session) await recordServerSignOut(session.userId, session.sessionId, confirmed ? 'confirmed' : 'not_confirmed', d.registry);
  return { ok: true, locked: locked.length, server: confirmed ? 'confirmed' : 'not_confirmed' };
}

// ---------------------------------------------------------------------------------------------------------
// Authorization recheck (online startup, reconnection)
// ---------------------------------------------------------------------------------------------------------

export type CheckResult = 'skipped' | 'authorized' | Outcome;

export async function checkAuthorization(d: Deps): Promise<CheckResult> {
  const session = readStoredSession(d.storage);
  if (!session || !d.online()) return 'skipped';
  const bound = (await listProfiles(d.registry)).some((e) => e.bindingState === 'bound' && e.boundUserId === session.userId);
  if (!bound) return 'skipped'; // nothing to protect: the SDK isn't even loaded
  let c: ClientLike;
  try {
    c = await d.client();
  } catch {
    return 'temporary';
  }
  try {
    const s = await c.auth.getSession();
    if (s.error) {
      const o = classifyAuthError(s.error);
      if (o === 'revoked') await revokeAuthorizationOf(session.userId, 'revoked', session.sessionId, d.registry);
      return o;
    }
    if (!s.data.session) return 'temporary';
    const u = await c.auth.getUser();
    if (u.error) {
      const o = classifyAuthError(u.error);
      if (o === 'revoked') await revokeAuthorizationOf(session.userId, 'revoked', session.sessionId, d.registry);
      return o;
    }
  } catch {
    return 'temporary';
  }
  const status = await accountStatus(c);
  if (status === 'authorized') {
    await recordAuthorized(session.userId, PROTOCOL, d.registry);
    return 'authorized';
  }
  if (status === 'not_authorized') await revokeAuthorizationOf(session.userId, 'not_authorized', session.sessionId, d.registry);
  return status;
}

// ---------------------------------------------------------------------------------------------------------
// Explicit binding (A15)
// ---------------------------------------------------------------------------------------------------------

export async function bindToAccount(d: Deps, profileId: string, typedLabel: string): Promise<Result> {
  if (!d.online()) return { ok: false, message: 'Linking needs a connection. Nothing was changed.' };
  const session = readStoredSession(d.storage);
  if (!session) return { ok: false, message: 'Sign in first. Nothing was changed.' };
  const profile = (await listProfiles(d.registry)).find((p) => p.profileId === profileId);
  if (!profile) return { ok: false, message: 'This profile no longer exists. Nothing was linked.' };
  if (typedLabel !== profile.label) return { ok: false, message: 'The name you typed doesn’t match the profile name. Nothing was linked.' };
  if (await recoveryPending(d)) return { ok: false, message: 'Finish or cancel the password reset first. Nothing was linked.' };
  const c = await d.client();
  const status = await accountStatus(c); // fresh, just before binding (A36)
  if (status === 'not_authorized') {
    await revokeAuthorizationOf(session.userId, 'not_authorized', session.sessionId, d.registry);
    await dropSession(d, c);
    return { ok: false, message: 'This account can’t use SOLO Virtus sync. Nothing was linked.' };
  }
  if (status !== 'authorized') return { ok: false, message: 'Your account couldn’t be checked right now. Nothing was linked; try again.' };
  const deviceId = await ensureDeviceId(d.registry);
  try {
    const { error } = await c.rpc('sv_register_device', { p_protocol: PROTOCOL, p_device_id: deviceId, p_label: 'Browser' });
    if (error) return { ok: false, message: 'This device couldn’t be registered. Nothing was linked; try again.' };
  } catch {
    return { ok: false, message: 'This device couldn’t be registered. Nothing was linked; try again.' };
  }
  try {
    await bindProfile({ profileId, expectedLabel: typedLabel, userId: session.userId, email: session.email ?? 'your account', deviceId, protocol: PROTOCOL }, d.registry);
  } catch (e) {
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

/** Process a captured recovery link, or report an unfinished recovery found at startup. */
export async function resumeRecovery(d: Deps): Promise<RecoveryState> {
  const cap = takeCapturedRecovery();
  if (cap?.kind === 'error') {
    await clearRecoveryMarker(d.registry);
    return { state: 'failed', message: linkFailure(cap.errorCode) };
  }
  if (cap?.kind === 'code') {
    await setRecoveryMarker((d.registry.now?.() ?? new Date()).toISOString(), d.registry); // durable, before the exchange
    announce('recovery');
    if (!d.online()) {
      await clearRecoveryMarker(d.registry);
      return { state: 'failed', message: LINK_MESSAGES.offline! };
    }
    const c = await d.client();
    try {
      const { data, error } = await c.auth.exchangeCodeForSession(cap.code, cap.flowId ? { flowId: cap.flowId } : undefined);
      if (error || !data.session) {
        const e = (error ?? {}) as { name?: string; code?: string; status?: number };
        // A failed exchange creates no session. Whatever this browser already had (a normal sign-in, other
        // pending reset requests) is left alone, so a bad or foreign link can't sign anyone out.
        await clearRecoveryMarker(d.registry);
        announce('recovery');
        if (e.name === 'AuthPKCECodeVerifierMissingError') return { state: 'failed', message: LINK_MESSAGES.wrong_browser! };
        if (e.name === 'AuthRetryableFetchError' || (e.status ?? 0) >= 500) return { state: 'failed', message: LINK_MESSAGES.temporary! };
        return { state: 'failed', message: linkFailure(e.code ?? '') };
      }
      const id = sessionIdentity(data.session.access_token);
      if (id) await lockProfilesOf(id.userId, 'recovery', id.sessionId, d.registry);
      return { state: 'set_password' };
    } catch (e) {
      await clearRecoveryMarker(d.registry);
      announce('recovery');
      return { state: 'failed', message: (e as { name?: string }).name === 'AuthPKCECodeVerifierMissingError' ? LINK_MESSAGES.wrong_browser! : LINK_MESSAGES.temporary! };
    }
  }
  if (!(await readDeviceState(d.registry)).has('recovery')) return { state: 'none' };
  // An unfinished recovery from an earlier visit: with its session, continue; without one, nothing is left to finish.
  if (readStoredSession(d.storage)) return { state: 'set_password' };
  await clearRecoveryMarker(d.registry);
  announce('recovery');
  return { state: 'none' };
}

export async function setNewPassword(d: Deps, password: string): Promise<Result> {
  if (password.length < 12) return { ok: false, message: 'Use at least 12 characters.' };
  if (!d.online()) return { ok: false, message: OFFLINE };
  const c = await d.client();
  try {
    const { error } = await c.auth.updateUser({ password });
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
  await dropSession(d, c);
  await clearRecoveryMarker(d.registry);
  announce('recovery');
  return { ok: true, message: 'Password changed. Sign in with your new password.' };
}

export async function cancelRecovery(d: Deps): Promise<void> {
  const c = readStoredSession(d.storage) ? await d.client().catch(() => null) : null;
  await dropSession(d, c);
  await clearRecoveryMarker(d.registry);
  announce('recovery');
}
