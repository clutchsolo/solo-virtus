import { authEpochOf, recoveryMarkerOf, registryStep, updateProfiles, type Authorization, type DeviceMap, type LockReason, type ProfileEntry, type RecoveryMarker, type RegistryOptions, type ServerSignOut } from '../data/profiles';

import { raiseBoundSyncGens } from '../sync/context';

// Durable local locks and locally persisted authorization (A35, A36), as atomic registry steps.
//
// M3c (A45, M3C_PLAN §8.4): every path that restricts access — a lock, a revocation, a new deliberate operation, a
// password reset starting — then raises the sync generation of the affected profiles, so a sync commit that already
// passed its checks cannot land afterwards. The raise comes after the registry write (the lock always wins first);
// a browser closed in between is repaired at startup.
//
// Every change is announced to the other tabs of this browser (BroadcastChannel `sv2-lock`, with the `storage`
// event as a fallback). A tab that hears it re-reads the registry; nothing in the message itself is trusted.

export const LOCK_CHANNEL = 'sv2-lock';
const PING_KEY = 'sv2-lock-ping';

export type LockChange = 'locked' | 'unlocked' | 'authorization' | 'bound' | 'recovery';

export function announce(change: LockChange) {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(LOCK_CHANNEL);
      ch.postMessage({ change });
      ch.close();
    }
  } catch {
    /* best effort; the storage event below is the fallback */
  }
  try {
    localStorage.setItem(PING_KEY, `${change}:${Date.now()}:${Math.random()}`);
  } catch {
    /* no storage (tests) */
  }
}

/** Listen for registry changes made by other tabs (and by this tab). Returns an unsubscribe function. */
export function onLockChange(fn: () => void): () => void {
  const ch = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(LOCK_CHANNEL) : null;
  const onMsg = () => fn();
  const onStorage = (e: StorageEvent) => e.key === PING_KEY && fn();
  ch?.addEventListener('message', onMsg);
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', onMsg);
    document.addEventListener('visibilitychange', onMsg);
  }
  return () => {
    ch?.removeEventListener('message', onMsg);
    ch?.close();
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', onMsg);
      document.removeEventListener('visibilitychange', onMsg);
    }
  };
}

const nowIso = (opts: RegistryOptions) => (opts.now?.() ?? new Date()).toISOString();

// ---------------------------------------------------------------------------------------------------------
// Operation generations (F20)
//
// `authEpoch` (registry device store, shared by every tab) is raised by every DELIBERATE account operation: sign-in,
// sign-out, opening a reset link, cancelling a reset. An operation remembers the generation it started in. A
// change that GRANTS access (unlock, link, "authorized", an established reset) is committed only by a guarded
// registry step that re-checks, inside the same transaction, that no newer deliberate operation started and that
// the stored session is still the one the operation used. Changes that only RESTRICT (locks) are never guarded:
// locking is always safe.
// ---------------------------------------------------------------------------------------------------------

/** A guarded commit found that a newer operation or a different session took over: nothing was written. */
export class SupersededError extends Error {
  override name = 'SupersededError';
  constructor() {
    super('A newer account operation took over. Nothing was changed.');
  }
}

/** Checked inside the commit's transaction; false = superseded. */
export type Guard = (device: DeviceMap) => boolean;
const check = (guard: Guard | undefined, device: DeviceMap) => {
  if (guard && !guard(device)) throw new SupersededError();
};

/** Start a deliberate operation: raise the generation (atomically, across tabs) and return the new one. */
export async function beginOperation(opts: RegistryOptions = {}): Promise<number> {
  const epochOut = await registryStep((_all, device) => {
    const epoch = authEpochOf(device) + 1;
    return { put: [{ key: 'authEpoch', value: epoch }], result: epoch };
  }, opts);
  await raiseBoundSyncGens(opts);
  return epochOut;
}

export async function currentEpoch(opts: RegistryOptions = {}): Promise<number> {
  return registryStep((_all, device) => ({ result: authEpochOf(device) }), opts);
}

/**
 * Lock every profile bound to `userId` (A35). An existing lock is kept as it is (its first reason and session stay);
 * locking never touches records. Returns the ids of the profiles that are locked afterwards.
 */
export async function lockProfilesOf(userId: string, reason: LockReason, sessionId: string | null, opts: RegistryOptions = {}): Promise<string[]> {
  const at = nowIso(opts);
  const changed = await updateProfiles(
    (all) =>
      all
        .filter((e) => e.bindingState === 'bound' && e.boundUserId === userId && !e.lock)
        .map((e) => ({ ...e, lock: { reason, lockedAt: at, lockedSessionId: sessionId, serverSignOut: 'not_applicable' as ServerSignOut } })),
    opts,
  );
  await raiseBoundSyncGens(opts, (e) => e.boundUserId === userId);
  announce('locked');
  return changed.map((e) => e.profileId);
}

/** Record whether the server confirmed the sign-out, on the locks made by that sign-out. */
export async function recordServerSignOut(userId: string, sessionId: string | null, result: ServerSignOut, opts: RegistryOptions = {}) {
  await updateProfiles(
    (all) =>
      all
        .filter((e) => e.boundUserId === userId && e.lock && (e.lock.reason === 'signed_out' || e.lock.reason === 'signed_out_everywhere') && e.lock.lockedSessionId === sessionId)
        .map((e) => ({ ...e, lock: { ...e.lock!, serverSignOut: result } })),
    opts,
  );
  announce('locked');
}

/**
 * Definitive authorization rejection or revocation (A36): lock with the reason and record the authorization as
 * revoked. Temporary failures must never reach this function. `when` (optional) is checked in the same
 * transaction; false = nothing changes (used for session-level revocations that may be stale). Returns whether
 * it applied.
 */
export async function revokeAuthorizationOf(userId: string, reason: 'not_authorized' | 'revoked', sessionId: string | null, opts: RegistryOptions = {}, when?: Guard): Promise<boolean> {
  const at = nowIso(opts);
  const applied = await registryStep((all, device) => {
    if (when && !when(device)) return { result: false };
    const profiles = all
      .filter((e) => e.bindingState === 'bound' && e.boundUserId === userId)
      .map((e) => ({
        ...e,
        lock: e.lock ?? { reason, lockedAt: at, lockedSessionId: sessionId, serverSignOut: 'not_applicable' as ServerSignOut },
        authorization: reason === 'not_authorized' ? { ...e.authorization!, status: 'revoked' as const, checkedAt: at } : e.authorization,
      }));
    return { profiles, result: true };
  }, opts);
  if (applied) await raiseBoundSyncGens(opts, (e) => e.boundUserId === userId);
  announce('locked');
  return applied;
}

/** A successful online authorization check for `userId` (A36): recorded, never unlocking by itself. Guarded. */
export async function recordAuthorized(userId: string, protocol: number, opts: RegistryOptions = {}, guard?: Guard) {
  const at = nowIso(opts);
  await registryStep((all, device) => {
    check(guard, device);
    const profiles = all
      .filter((e) => e.bindingState === 'bound' && e.boundUserId === userId && !e.lock)
      .map((e) => ({ ...e, authorization: { userId, status: 'authorized', checkedAt: at, protocol } satisfies Authorization }));
    return { profiles, result: undefined };
  }, opts);
  announce('authorization');
}

/**
 * Unlock after a DELIBERATE sign-in (A35): only the sign-in flow calls this, after the user submitted the form,
 * the server returned a new session for `userId`, and an online authorization check with THAT session succeeded.
 * Guarded (F20): nothing changes if a newer operation started or the stored session is no longer this one. A lock
 * made for the same session id is never lifted (a stale session can't unlock). An older unfinished password reset
 * is ended in the same step. Returns the unlocked profile ids.
 */
export async function unlockAfterDeliberateSignIn(userId: string, sessionId: string, protocol: number, opts: RegistryOptions = {}, guard?: Guard): Promise<string[]> {
  const at = nowIso(opts);
  const ids = await registryStep((all, device) => {
    check(guard, device);
    const profiles = all
      .filter((e) => e.bindingState === 'bound' && e.boundUserId === userId)
      .filter((e) => !e.lock || e.lock.lockedSessionId !== sessionId)
      .map((e) => ({ ...e, lock: null, authorization: { userId, status: 'authorized', checkedAt: at, protocol } satisfies Authorization }));
    return { profiles, remove: recoveryMarkerOf(device) ? ['recovery' as const] : [], result: profiles.map((e) => e.profileId) };
  }, opts);
  announce('unlocked');
  announce('recovery');
  return ids;
}

/** Bind an unbound profile (A15): only when it is still unbound and its label still matches the confirmation.
 *  Guarded (F19): the session that was checked and registered must still be the stored one. */
export async function bindProfile(
  args: { profileId: string; expectedLabel: string; userId: string; email: string; deviceId: string; protocol: number },
  opts: RegistryOptions = {},
  guard?: Guard,
): Promise<ProfileEntry> {
  const at = nowIso(opts);
  const bound = await registryStep((all, device) => {
    check(guard, device);
    const e = all.find((x) => x.profileId === args.profileId);
    if (!e) throw new Error('This profile no longer exists. Nothing was linked.');
    if (e.bindingState !== 'unbound') throw new Error('This profile is already linked. Nothing was changed.');
    if (e.label !== args.expectedLabel) throw new Error('The profile changed while you were confirming. Nothing was linked.');
    const next: ProfileEntry = {
      ...e,
      bindingState: 'bound',
      boundUserId: args.userId,
      boundEmail: args.email,
      boundAt: at,
      deviceId: args.deviceId,
      lock: null,
      authorization: { userId: args.userId, status: 'authorized', checkedAt: at, protocol: args.protocol },
    };
    return { profiles: [next], result: next };
  }, opts);
  announce('bound');
  return bound;
}

// ---------------------------------------------------------------------------------------------------------
// Recovery marker (A37, F21)
// ---------------------------------------------------------------------------------------------------------

/** A reset link is being processed: a new generation and an `exchanging` marker, in one step. Returns the epoch. */
export async function startRecovery(nonce: string, priorSessionId: string | null, opts: RegistryOptions = {}): Promise<number> {
  const marker: RecoveryMarker = { nonce, startedAt: nowIso(opts), state: 'exchanging', priorSessionId, userId: null, sessionId: null };
  const epoch = await registryStep((_all, device) => {
    const next = authEpochOf(device) + 1;
    return { put: [{ key: 'authEpoch', value: next }, { key: 'recovery', value: marker }], result: next };
  }, opts);
  await raiseBoundSyncGens(opts);
  announce('recovery');
  return epoch;
}

/** The exchange created `userId`/`sessionId`: mark the reset established, only if it is still THIS reset (guarded). */
export async function establishRecovery(nonce: string, userId: string, sessionId: string, opts: RegistryOptions = {}, guard?: Guard) {
  await registryStep((_all, device) => {
    check(guard, device);
    const m = recoveryMarkerOf(device);
    if (!m || m === 'legacy' || m.nonce !== nonce || m.state !== 'exchanging') throw new SupersededError();
    return { put: [{ key: 'recovery', value: { ...m, state: 'established', userId, sessionId } }], result: undefined };
  }, opts);
  announce('recovery');
}

/** Remove the marker only if it is still the one identified by `nonce` (a stale operation never clears a newer
 *  reset). `nonce: null` = any marker (deliberate cancel, or an old-format marker). */
export async function clearRecovery(nonce: string | null, opts: RegistryOptions = {}): Promise<boolean> {
  const cleared = await registryStep((_all, device) => {
    const m = recoveryMarkerOf(device);
    if (!m || (nonce !== null && (m === 'legacy' || m.nonce !== nonce))) return { result: false };
    return { remove: ['recovery'], result: true };
  }, opts);
  if (cleared) announce('recovery');
  return cleared;
}
