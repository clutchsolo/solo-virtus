import { Dexie, type Table } from 'dexie';
import { newId } from './ids';

// Local profile registry (O-1, A15, review F2; M3b binding, lock and authorization: A35, A36, A37).
// Each profile has its own database `sv2-p-<profileId>`.
//
// Several tabs may initialize at the same moment. The registry therefore lives in its own small IndexedDB
// database (`sv2-registry`), not in localStorage: IndexedDB read-write transactions on the same store are
// serialized across tabs, so "create the default profile if there is none" is one atomic step. (A real-
// browser test showed that localStorage is not safe for this even under a Web Lock: Chromium propagates
// localStorage between tabs asynchronously, so a second tab could read a stale, empty registry.)
// A profile's database is only opened after its registry entry is committed, so no orphaned database can
// result; any `sv2-p-*` database missing from the registry is reported, never deleted.
//
// A registry written by the first M2a build in localStorage['sv2:profiles'] is copied once (read-only;
// never deleted). An unreadable or inconsistent registry is never reset or repaired.
//
// Version 2 (M3b) adds, per profile: the explicit account binding (A15), the durable local lock (A35) and the
// locally persisted authorization (A36); and a small `device` store for this browser's device id and the
// password-recovery marker (A37). The lock is an access lock, NOT encryption (D6): anyone with full access to
// this browser's storage can read the data or edit these fields.

export const REGISTRY_DB = 'sv2-registry';
export const LEGACY_REGISTRY_KEY = 'sv2:profiles';

export type LockReason = 'signed_out' | 'signed_out_everywhere' | 'revoked' | 'not_authorized' | 'recovery';
export const LOCK_REASONS: readonly LockReason[] = ['signed_out', 'signed_out_everywhere', 'revoked', 'not_authorized', 'recovery'];
export type ServerSignOut = 'confirmed' | 'not_confirmed' | 'not_applicable';
export type ProfileLock = { reason: LockReason; lockedAt: string; lockedSessionId: string | null; serverSignOut: ServerSignOut };
export type Authorization = { userId: string; status: 'authorized' | 'revoked'; checkedAt: string; protocol: number };

export type ProfileEntry = {
  profileId: string;
  dbName: string;
  label: string;
  createdAt: string;
  bindingState: 'unbound' | 'bound';
  boundUserId: string | null;
  boundEmail: string | null;
  boundAt: string | null;
  deviceId: string | null;
  lock: ProfileLock | null;
  authorization: Authorization | null;
};

/**
 * An unfinished password recovery (A37, F21): while present, no profile opens. `nonce` identifies the link being
 * processed; `exchanging` = the code exchange started but its result isn't known yet (`priorSessionId`: the session
 * stored before it, so an interrupted exchange can tell which session it created); `established` = the exchange
 * succeeded and created exactly the session `userId`/`sessionId`, the only one a new password may be set with.
 */
export type RecoveryMarker = {
  nonce: string;
  startedAt: string;
  state: 'exchanging' | 'established';
  priorSessionId: string | null;
  userId: string | null;
  sessionId: string | null;
};

/** Device-wide state (key → value). `deviceId`: this browser's sync device id. `recovery`: see RecoveryMarker.
 *  `authEpoch`: the operation generation (F20), raised by every deliberate account operation. */
export type DeviceState = { key: 'deviceId'; value: string } | { key: 'recovery'; value: RecoveryMarker | { startedAt: string } } | { key: 'authEpoch'; value: number };
export type DeviceMap = Map<string, DeviceState['value']>;

class RegistryDb extends Dexie {
  profiles!: Table<ProfileEntry, string>;
  device!: Table<DeviceState, string>;
  constructor(name: string) {
    super(name);
    this.version(1).stores({ profiles: 'profileId, createdAt' });
    // M3b: strict upgrade. Every version-1 entry must be valid; otherwise the upgrade is aborted and the
    // registry stays exactly as it was (version 1, untouched), reported as unreadable.
    this.version(2)
      .stores({ profiles: 'profileId, createdAt', device: 'key' })
      .upgrade(async (tx) => {
        const rows = await tx.table('profiles').toArray();
        const upgraded = rows.map((r, i) => fromV1(r, i));
        await tx.table('profiles').bulkPut(upgraded);
      });
  }
}

export type KeyValueStore = Pick<Storage, 'getItem'>;
export type RegistryOptions = { name?: string; legacy?: KeyValueStore | null; now?: () => Date };

export class RegistryUnreadableError extends Error {
  override name = 'RegistryUnreadableError';
  constructor(detail: string) {
    super(`The local profile list is unreadable or inconsistent (${detail}). Nothing was changed; it is never reset automatically.`);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isDate = (v: unknown) => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const V1_KEYS = 'bindingState,boundUserId,createdAt,dbName,label,profileId';
const V2_KEYS = 'authorization,bindingState,boundAt,boundEmail,boundUserId,createdAt,dbName,deviceId,label,lock,profileId';

function checkBase(e: Record<string, unknown>, bad: (why: string) => Error) {
  if (typeof e.profileId !== 'string' || !UUID.test(e.profileId)) throw bad('invalid profileId');
  if (e.dbName !== `sv2-p-${e.profileId}`) throw bad('dbName does not match profileId');
  if (typeof e.label !== 'string' || e.label.length < 1 || e.label.length > 80) throw bad('invalid label');
  if (!isDate(e.createdAt)) throw bad('invalid createdAt');
}

function asRecord(x: unknown, bad: (why: string) => Error): Record<string, unknown> {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw bad('not an object');
  return x as Record<string, unknown>;
}

/** A version-1 entry (M2), validated strictly and converted; M2 never had a binding. */
function fromV1(x: unknown, i: number | string): ProfileEntry {
  const bad = (why: string) => new RegistryUnreadableError(`entry ${i}: ${why}`);
  const e = asRecord(x, bad);
  const keys = Object.keys(e).sort().join(',');
  if (keys === V2_KEYS) return checkEntry(e, i); // already converted (legacy copy written by a newer build)
  if (keys !== V1_KEYS) throw bad(`unexpected fields [${keys}]`);
  checkBase(e, bad);
  if (e.boundUserId !== null || e.bindingState !== 'unbound') throw bad('inconsistent binding metadata');
  return { ...(e as Pick<ProfileEntry, 'profileId' | 'dbName' | 'label' | 'createdAt'>), bindingState: 'unbound', boundUserId: null, boundEmail: null, boundAt: null, deviceId: null, lock: null, authorization: null };
}

function checkLock(x: unknown, bad: (why: string) => Error): ProfileLock {
  const l = asRecord(x, () => bad('invalid lock'));
  if (Object.keys(l).sort().join(',') !== 'lockedAt,lockedSessionId,reason,serverSignOut') throw bad('invalid lock fields');
  if (!LOCK_REASONS.includes(l.reason as LockReason)) throw bad('invalid lock reason');
  if (!isDate(l.lockedAt)) throw bad('invalid lockedAt');
  if (l.lockedSessionId !== null && (typeof l.lockedSessionId !== 'string' || l.lockedSessionId.length > 100)) throw bad('invalid lockedSessionId');
  if (!['confirmed', 'not_confirmed', 'not_applicable'].includes(l.serverSignOut as string)) throw bad('invalid serverSignOut');
  return l as ProfileLock;
}

function checkAuthorization(x: unknown, userId: unknown, bad: (why: string) => Error): Authorization {
  const a = asRecord(x, () => bad('invalid authorization'));
  if (Object.keys(a).sort().join(',') !== 'checkedAt,protocol,status,userId') throw bad('invalid authorization fields');
  if (a.userId !== userId) throw bad('authorization belongs to another account');
  if (a.status !== 'authorized' && a.status !== 'revoked') throw bad('invalid authorization status');
  if (!isDate(a.checkedAt)) throw bad('invalid checkedAt');
  if (!Number.isInteger(a.protocol) || (a.protocol as number) < 1) throw bad('invalid protocol');
  return a as Authorization;
}

/** Strict entry check: malformed entries and inconsistent binding, lock or authorization metadata are errors,
 *  never repaired. */
export function checkEntry(x: unknown, i: number | string = '?'): ProfileEntry {
  const bad = (why: string) => new RegistryUnreadableError(`entry ${i}: ${why}`);
  const e = asRecord(x, bad);
  const keys = Object.keys(e).sort().join(',');
  if (keys !== V2_KEYS) throw bad(`unexpected fields [${keys}]`);
  checkBase(e, bad);
  if (e.bindingState === 'unbound') {
    for (const f of ['boundUserId', 'boundEmail', 'boundAt', 'deviceId', 'lock', 'authorization'] as const)
      if (e[f] !== null) throw bad('inconsistent binding metadata');
  } else if (e.bindingState === 'bound') {
    if (typeof e.boundUserId !== 'string' || !UUID.test(e.boundUserId)) throw bad('inconsistent binding metadata');
    if (typeof e.boundEmail !== 'string' || e.boundEmail.length < 3 || e.boundEmail.length > 320 || !e.boundEmail.includes('@')) throw bad('invalid boundEmail');
    if (!isDate(e.boundAt)) throw bad('invalid boundAt');
    if (typeof e.deviceId !== 'string' || !UUID.test(e.deviceId)) throw bad('invalid deviceId');
    if (e.authorization === null) throw bad('a bound profile needs its authorization record');
    checkAuthorization(e.authorization, e.boundUserId, bad);
    if (e.lock !== null) checkLock(e.lock, bad);
  } else {
    throw bad('inconsistent binding metadata');
  }
  return e as ProfileEntry;
}

function checkAll(list: unknown[], convert = false): ProfileEntry[] {
  const entries = list.map((x, i) => (convert ? fromV1(x, i) : checkEntry(x, i)));
  if (new Set(entries.map((e) => e.profileId)).size !== entries.length) throw new RegistryUnreadableError('duplicate profile identities');
  return entries.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.profileId < b.profileId ? -1 : 1));
}

/** The legacy localStorage registry (first M2a build), validated and converted; read only. */
function legacyEntries(kv: KeyValueStore | null): ProfileEntry[] {
  const raw = kv?.getItem(LEGACY_REGISTRY_KEY) ?? null;
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new RegistryUnreadableError('legacy list is not valid JSON');
  }
  if (!Array.isArray(parsed)) throw new RegistryUnreadableError('legacy list is not a list');
  return checkAll(parsed, true);
}

const defaultLegacy = (): KeyValueStore | null => (typeof localStorage === 'undefined' ? null : localStorage);

/** Dexie wraps errors thrown inside an upgrade; surface our own error so callers see "unreadable". */
function unwrap(e: unknown): unknown {
  let cur: unknown = e;
  for (let i = 0; i < 5 && cur && typeof cur === 'object'; i++) {
    if (cur instanceof RegistryUnreadableError) return cur;
    cur = (cur as { inner?: unknown; cause?: unknown }).inner ?? (cur as { cause?: unknown }).cause;
  }
  return e;
}

async function withRegistry<T>(opts: RegistryOptions, fn: (db: RegistryDb) => Promise<T>): Promise<T> {
  const db = new RegistryDb(opts.name ?? REGISTRY_DB);
  try {
    return await fn(db);
  } catch (e) {
    throw unwrap(e);
  } finally {
    db.close();
  }
}

/** One atomic read-write step on the registry (serialized across tabs by IndexedDB). */
function atomically<T>(opts: RegistryOptions, fn: (db: RegistryDb, current: ProfileEntry[]) => Promise<T>): Promise<T> {
  return withRegistry(opts, (db) =>
    db.transaction('rw', db.profiles, db.device, async () => {
      let current = checkAll(await db.profiles.toArray());
      if (current.length === 0) {
        const legacy = legacyEntries(opts.legacy === undefined ? defaultLegacy() : opts.legacy);
        if (legacy.length) {
          await db.profiles.bulkAdd(legacy); // one-time copy; the legacy key is left untouched
          current = legacy;
        }
      }
      return fn(db, current);
    }),
  );
}

export async function listProfiles(opts: RegistryOptions = {}): Promise<ProfileEntry[]> {
  return atomically(opts, async (_db, current) => current);
}

export async function getProfile(profileId: string, opts: RegistryOptions = {}): Promise<ProfileEntry | undefined> {
  return (await listProfiles(opts)).find((p) => p.profileId === profileId);
}

const newEntry = (label: string, now: Date): ProfileEntry => {
  const profileId = newId();
  return { profileId, dbName: `sv2-p-${profileId}`, label, createdAt: now.toISOString(), bindingState: 'unbound', boundUserId: null, boundEmail: null, boundAt: null, deviceId: null, lock: null, authorization: null };
};

/** Add a profile (atomic; concurrent additions from other tabs are never lost). */
export async function createProfile(label: string, opts: RegistryOptions = {}): Promise<ProfileEntry> {
  const entry = newEntry(label, (opts.now ?? (() => new Date()))());
  return atomically(opts, async (db) => (await db.profiles.add(checkEntry(entry, 'new')), entry));
}

/** The default (oldest) profile, created exactly once even when several tabs start together. */
export async function ensureDefaultProfile(opts: RegistryOptions = {}): Promise<ProfileEntry> {
  return atomically(opts, async (db, current) => {
    if (current[0]) return current[0];
    const entry = newEntry('This device', (opts.now ?? (() => new Date()))());
    await db.profiles.add(entry);
    return entry;
  });
}

/** One atomic registry step (F19, F20): what `fn` decided, written together or not at all. */
export type RegistryStep<T> = { profiles?: ProfileEntry[]; put?: DeviceState[]; remove?: DeviceState['key'][]; result: T };

const MARKER_KEYS = 'nonce,priorSessionId,sessionId,startedAt,state,userId';
function checkDevice(d: DeviceState): DeviceState {
  const bad = (why: string) => new RegistryUnreadableError(`device ${d.key}: ${why}`);
  if (d.key === 'authEpoch' && (!Number.isSafeInteger(d.value) || d.value < 0)) throw bad('invalid value');
  if (d.key === 'recovery') {
    const m = asRecord(d.value, bad);
    if (Object.keys(m).sort().join(',') !== MARKER_KEYS) throw bad('invalid fields');
    if (typeof m.nonce !== 'string' || !UUID.test(m.nonce) || !isDate(m.startedAt)) throw bad('invalid marker');
    if (m.state === 'exchanging' && (m.userId !== null || m.sessionId !== null)) throw bad('invalid exchanging marker');
    if (m.state === 'established' && (typeof m.userId !== 'string' || !UUID.test(m.userId) || typeof m.sessionId !== 'string')) throw bad('invalid established marker');
    if (m.state !== 'exchanging' && m.state !== 'established') throw bad('invalid state');
  }
  return d;
}

/**
 * Read and change the registry in ONE transaction (profiles and device state together). `fn` must be synchronous:
 * it decides from the current state (and may read the stored session, which is synchronous) and returns the
 * changes; throwing aborts the step and nothing is written. This is the only way guarded commits are made: a
 * check and the change it allows can never be separated by another tab's change.
 */
export async function registryStep<T>(fn: (current: ProfileEntry[], device: DeviceMap) => RegistryStep<T>, opts: RegistryOptions = {}): Promise<T> {
  return atomically(opts, async (db, current) => {
    const device: DeviceMap = new Map((await db.device.toArray()).map((d) => [d.key, d.value] as const));
    const step = fn(current.map((e) => structuredClone(e)), device);
    const changed = (step.profiles ?? []).map((e, i) => checkEntry(e, `update ${i}`));
    for (const e of changed) if (!current.some((c) => c.profileId === e.profileId)) throw new RegistryUnreadableError('update of an unknown profile');
    const puts = (step.put ?? []).map(checkDevice);
    if (changed.length) await db.profiles.bulkPut(changed);
    if (puts.length) await db.device.bulkPut(puts);
    if (step.remove?.length) await db.device.bulkDelete(step.remove);
    return step.result;
  });
}

/**
 * Change entries atomically. `fn` receives every current entry and returns the entries to write (validated
 * strictly before anything is written; one invalid result aborts the whole step).
 */
export async function updateProfiles(fn: (current: ProfileEntry[], device: DeviceMap) => ProfileEntry[], opts: RegistryOptions = {}): Promise<ProfileEntry[]> {
  return registryStep((current, device) => {
    const profiles = fn(current, device);
    return { profiles, result: profiles };
  }, opts);
}

export async function readDeviceState(opts: RegistryOptions = {}): Promise<Map<string, DeviceState['value']>> {
  return withRegistry(opts, async (db) => new Map((await db.device.toArray()).map((d) => [d.key, d.value] as const)));
}

/** This browser's device id, created once (atomic across tabs). */
export async function ensureDeviceId(opts: RegistryOptions = {}): Promise<string> {
  return withRegistry(opts, (db) =>
    db.transaction('rw', db.device, async () => {
      const cur = await db.device.get('deviceId');
      if (cur && typeof cur.value === 'string' && UUID.test(cur.value)) return cur.value;
      if (cur) throw new RegistryUnreadableError('invalid device id');
      const id = newId();
      await db.device.put({ key: 'deviceId', value: id });
      return id;
    }),
  );
}

/** The recovery marker, or null. A marker in an older format (M3b before F21) is returned as `legacy`. */
export function recoveryMarkerOf(device: DeviceMap): RecoveryMarker | 'legacy' | null {
  const v = device.get('recovery');
  if (v === undefined) return null;
  return v && typeof v === 'object' && 'nonce' in v ? v : 'legacy';
}
export const authEpochOf = (device: DeviceMap): number => {
  const v = device.get('authEpoch');
  return typeof v === 'number' ? v : 0;
};

/** `sv2-p-*` databases that exist in this browser but are not in the registry (reported, never deleted). */
export async function unlistedProfileDatabases(opts: RegistryOptions = {}): Promise<string[]> {
  if (typeof indexedDB === 'undefined' || !indexedDB.databases) return [];
  const known = new Set((await listProfiles(opts)).map((p) => p.dbName));
  return (await indexedDB.databases()).map((d) => d.name ?? '').filter((n) => n.startsWith('sv2-p-') && !known.has(n));
}
