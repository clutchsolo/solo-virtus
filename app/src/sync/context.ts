import { Dexie } from 'dexie';
import { SvDb, type SyncStateRow } from '../data/db';
import { authEpochOf, getProfile, listProfiles, recoveryMarkerOf, registryStep, type ProfileEntry, type RegistryOptions } from '../data/profiles';
import { readStoredSession, sameSession } from '../auth/session';

// The sync context and its guards (M3C_PLAN §8, A45; carries F19–F22 forward).
//
// A cycle captures an immutable context: exactly one profile, the account it is bound to, the session it uses, the
// deliberate-operation generation (`authEpoch`, registry) and the profile's sync generation (`syncGen`, profile DB).
// - Before EVERY request and EVERY commit, `check()` re-reads the registry and the stored session: same generation,
//   same account and session, profile still bound, not locked, authorized, no recovery pending, not aborted.
// - INSIDE every commit transaction, the profile's `syncGen` must still equal the context's. Every lock path raises
//   it right after writing the lock, so a commit that already passed `check()` cannot land after the raise.
// - The registry, the stored session and the profile database cannot be committed together, so one commit that
//   passed its checks just before a lock can still land (the residual gap, §8.4): it can only hold the SAME
//   account's data for its OWN profile. A browser closed between the lock and the raise leaves no cycle running;
//   startup repairs the generation for every locked profile (`repairSyncGenerations`).

export type SyncContext = Readonly<{ profileId: string; boundUserId: string; sessionId: string; epoch: number; syncGen: number; deviceId: string }>;

/** The cycle must stop: something changed. Nothing was committed by the step that saw it. */
export class SyncAbortedError extends Error {
  override name = 'SyncAbortedError';
  constructor(readonly why: string) {
    super(`Sync stopped: ${why}. Nothing was changed by this step.`);
  }
}

export interface ContextGuard {
  /** Throws SyncAbortedError when the context no longer holds. Called before every request and every commit. */
  check(): Promise<void>;
}

export const GEN_KEY = 'gen';
export const STATUS_KEY = 'status';

export async function readSyncGen(db: SvDb): Promise<number> {
  return Number(((await db.sync_state.get(GEN_KEY)) as SyncStateRow | undefined)?.value ?? 0);
}

/** Raise one profile database's sync generation (never creates a database). Failures are swallowed: the lock
 *  itself is already written, and startup repairs a missing raise. Returns whether it was raised. */
export async function raiseSyncGen(dbName: string): Promise<boolean> {
  try {
    if (!(await Dexie.exists(dbName))) return false;
    const db = new SvDb(dbName);
    try {
      await db.open();
      await db.transaction('rw', db.sync_state, async () => {
        const n = Number((await db.sync_state.get(GEN_KEY))?.value ?? 0);
        await db.sync_state.put({ key: GEN_KEY, value: n + 1 });
      });
      return true;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

/** Raise the generation of every BOUND profile (after a lock, a deliberate operation or a recovery start). */
export async function raiseBoundSyncGens(opts: RegistryOptions = {}, which: (e: ProfileEntry) => boolean = () => true): Promise<void> {
  let all;
  try {
    all = await listProfiles(opts);
  } catch {
    return;
  }
  for (const e of all) if (e.bindingState === 'bound' && which(e)) await raiseSyncGen(e.dbName);
}

/** Startup repair (§8.4, C21b): a browser closed between a lock and its raise. Raised for every locked profile,
 *  and for every bound profile while a password recovery is pending. */
export async function repairSyncGenerations(opts: RegistryOptions = {}): Promise<void> {
  let recovering = false;
  try {
    recovering = await registryStep((_a, device) => ({ result: recoveryMarkerOf(device) !== null }), opts);
  } catch {
    return;
  }
  await raiseBoundSyncGens(opts, (e) => recovering || e.lock !== null);
}

type KV = Pick<Storage, 'getItem'>;

/** The browser guard: registry + stored session + abort signal. */
export function registryGuard(ctx: SyncContext, opts: { registry?: RegistryOptions | undefined; storage?: KV | null; signal?: AbortSignal | undefined } = {}): ContextGuard {
  return {
    async check() {
      if (opts.signal?.aborted) throw new SyncAbortedError('the cycle was cancelled');
      const verdict = await registryStep((all, device) => {
        if (authEpochOf(device) !== ctx.epoch) return { result: 'a newer sign-in, sign-out or reset started' };
        if (recoveryMarkerOf(device)) return { result: 'a password reset is pending' };
        const e = all.find((p) => p.profileId === ctx.profileId);
        if (!e || e.bindingState !== 'bound' || e.boundUserId !== ctx.boundUserId) return { result: 'the profile is not bound to this account' };
        if (e.lock) return { result: 'the profile is locked' };
        if (e.authorization?.status !== 'authorized' || e.authorization.userId !== ctx.boundUserId) return { result: 'the account is not authorized' };
        return { result: null as string | null };
      }, opts.registry);
      if (verdict) throw new SyncAbortedError(verdict);
      const stored = readStoredSession(opts.storage === undefined ? (typeof localStorage === 'undefined' ? null : localStorage) : opts.storage);
      if (!sameSession({ userId: ctx.boundUserId, sessionId: ctx.sessionId }, stored)) throw new SyncAbortedError('the stored session changed');
      if (opts.signal?.aborted) throw new SyncAbortedError('the cycle was cancelled');
    },
  };
}

/** Capture the context for one profile, or say why sync can't run (§8.1). */
export async function captureContext(db: SvDb, profileId: string, opts: { registry?: RegistryOptions | undefined; storage?: KV | null } = {}): Promise<SyncContext | { blocked: string }> {
  const e = await getProfile(profileId, opts.registry);
  if (!e || e.bindingState !== 'bound' || !e.boundUserId || !e.deviceId) return { blocked: 'not bound' };
  if (e.lock) return { blocked: 'locked' };
  if (e.authorization?.status !== 'authorized') return { blocked: 'not authorized' };
  const stored = readStoredSession(opts.storage === undefined ? (typeof localStorage === 'undefined' ? null : localStorage) : opts.storage);
  if (!stored || stored.userId !== e.boundUserId || !stored.sessionId) return { blocked: 'another account or no session' };
  const epoch = await registryStep((_a, device) => ({ result: recoveryMarkerOf(device) ? -1 : authEpochOf(device) }), opts.registry);
  if (epoch < 0) return { blocked: 'password reset pending' };
  return Object.freeze({ profileId, boundUserId: e.boundUserId, sessionId: stored.sessionId, epoch, syncGen: await readSyncGen(db), deviceId: e.deviceId });
}
