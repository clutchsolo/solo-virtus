import { updateProfiles, type Authorization, type LockReason, type ProfileEntry, type RegistryOptions, type ServerSignOut } from '../data/profiles';

// Durable local locks and locally persisted authorization (A35, A36), as atomic registry steps.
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
 * revoked. Temporary failures must never reach this function.
 */
export async function revokeAuthorizationOf(userId: string, reason: 'not_authorized' | 'revoked', sessionId: string | null, opts: RegistryOptions = {}) {
  const at = nowIso(opts);
  await updateProfiles(
    (all) =>
      all
        .filter((e) => e.bindingState === 'bound' && e.boundUserId === userId)
        .map((e) => ({
          ...e,
          lock: e.lock ?? { reason, lockedAt: at, lockedSessionId: sessionId, serverSignOut: 'not_applicable' },
          authorization: reason === 'not_authorized' ? { ...e.authorization!, status: 'revoked', checkedAt: at } : e.authorization,
        })),
    opts,
  );
  announce('locked');
}

/** A successful online authorization check for `userId` (A36): recorded, never unlocking by itself. */
export async function recordAuthorized(userId: string, protocol: number, opts: RegistryOptions = {}) {
  const at = nowIso(opts);
  await updateProfiles(
    (all) =>
      all
        .filter((e) => e.bindingState === 'bound' && e.boundUserId === userId && !e.lock)
        .map((e) => ({ ...e, authorization: { userId, status: 'authorized', checkedAt: at, protocol } satisfies Authorization })),
    opts,
  );
  announce('authorization');
}

/**
 * Unlock after a DELIBERATE sign-in (A35): only the sign-in flow calls this, after the user submitted the form,
 * the server returned a new session for `userId`, and an online authorization check succeeded. A lock made for
 * the same session id is never lifted (a stale session can't unlock). Returns the unlocked profile ids.
 */
export async function unlockAfterDeliberateSignIn(userId: string, sessionId: string | null, protocol: number, opts: RegistryOptions = {}): Promise<string[]> {
  const at = nowIso(opts);
  const changed = await updateProfiles(
    (all) =>
      all
        .filter((e) => e.bindingState === 'bound' && e.boundUserId === userId)
        .filter((e) => !e.lock || sessionId === null || e.lock.lockedSessionId !== sessionId)
        .map((e) => ({ ...e, lock: null, authorization: { userId, status: 'authorized', checkedAt: at, protocol } satisfies Authorization })),
    opts,
  );
  announce('unlocked');
  return changed.map((e) => e.profileId);
}

/** Bind an unbound profile (A15): only when it is still unbound and its label still matches the confirmation. */
export async function bindProfile(
  args: { profileId: string; expectedLabel: string; userId: string; email: string; deviceId: string; protocol: number },
  opts: RegistryOptions = {},
): Promise<ProfileEntry> {
  const at = nowIso(opts);
  const [bound] = await updateProfiles((all) => {
    const e = all.find((x) => x.profileId === args.profileId);
    if (!e) throw new Error('This profile no longer exists. Nothing was linked.');
    if (e.bindingState !== 'unbound') throw new Error('This profile is already linked. Nothing was changed.');
    if (e.label !== args.expectedLabel) throw new Error('The profile changed while you were confirming. Nothing was linked.');
    return [
      {
        ...e,
        bindingState: 'bound',
        boundUserId: args.userId,
        boundEmail: args.email,
        boundAt: at,
        deviceId: args.deviceId,
        lock: null,
        authorization: { userId: args.userId, status: 'authorized', checkedAt: at, protocol: args.protocol },
      },
    ];
  }, opts);
  announce('bound');
  return bound!;
}
