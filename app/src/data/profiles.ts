import { Dexie, type Table } from 'dexie';
import { newId } from './ids';

// Local profile registry (O-1, A15, review F2). Each profile has its own database `sv2-p-<profileId>`.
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
// never deleted). There is deliberately NO binding function: in M3 a profile is bound to an account only
// after the owner explicitly confirms it. `profile_id` is a provenance and isolation key, not
// authorization, and browser-local isolation is not encryption. An unreadable or inconsistent registry is
// never reset.

export const REGISTRY_DB = 'sv2-registry';
export const LEGACY_REGISTRY_KEY = 'sv2:profiles';

export type ProfileEntry = {
  profileId: string;
  dbName: string;
  label: string;
  createdAt: string;
  boundUserId: null;
  bindingState: 'unbound';
};

class RegistryDb extends Dexie {
  profiles!: Table<ProfileEntry, string>;
  constructor(name: string) {
    super(name);
    this.version(1).stores({ profiles: 'profileId, createdAt' });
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

/** Strict entry check: malformed entries and inconsistent binding metadata are errors, never repaired. */
export function checkEntry(x: unknown, i: number | string = '?'): ProfileEntry {
  const bad = (why: string) => new RegistryUnreadableError(`entry ${i}: ${why}`);
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw bad('not an object');
  const e = x as Record<string, unknown>;
  const keys = Object.keys(e).sort().join(',');
  if (keys !== 'bindingState,boundUserId,createdAt,dbName,label,profileId') throw bad(`unexpected fields [${keys}]`);
  if (typeof e.profileId !== 'string' || !UUID.test(e.profileId)) throw bad('invalid profileId');
  if (e.dbName !== `sv2-p-${e.profileId}`) throw bad('dbName does not match profileId');
  if (typeof e.label !== 'string' || e.label.length < 1 || e.label.length > 80) throw bad('invalid label');
  if (typeof e.createdAt !== 'string' || Number.isNaN(Date.parse(e.createdAt))) throw bad('invalid createdAt');
  // M2 has no account binding: any other combination is inconsistent binding metadata.
  if (e.boundUserId !== null || e.bindingState !== 'unbound') throw bad('inconsistent binding metadata');
  return e as ProfileEntry;
}

function checkAll(list: unknown[]): ProfileEntry[] {
  const entries = list.map(checkEntry);
  if (new Set(entries.map((e) => e.profileId)).size !== entries.length) throw new RegistryUnreadableError('duplicate profile identities');
  return entries.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.profileId < b.profileId ? -1 : 1));
}

/** The legacy localStorage registry (first M2a build), validated; read only. */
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
  return checkAll(parsed);
}

const defaultLegacy = (): KeyValueStore | null => (typeof localStorage === 'undefined' ? null : localStorage);

async function withRegistry<T>(opts: RegistryOptions, fn: (db: RegistryDb) => Promise<T>): Promise<T> {
  const db = new RegistryDb(opts.name ?? REGISTRY_DB);
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

/** One atomic read-write step on the registry (serialized across tabs by IndexedDB). */
function atomically<T>(opts: RegistryOptions, fn: (db: RegistryDb, current: ProfileEntry[]) => Promise<T>): Promise<T> {
  return withRegistry(opts, (db) =>
    db.transaction('rw', db.profiles, async () => {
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

const newEntry = (label: string, now: Date): ProfileEntry => {
  const profileId = newId();
  return { profileId, dbName: `sv2-p-${profileId}`, label, createdAt: now.toISOString(), boundUserId: null, bindingState: 'unbound' };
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

/** `sv2-p-*` databases that exist in this browser but are not in the registry (reported, never deleted). */
export async function unlistedProfileDatabases(opts: RegistryOptions = {}): Promise<string[]> {
  if (typeof indexedDB === 'undefined' || !indexedDB.databases) return [];
  const known = new Set((await listProfiles(opts)).map((p) => p.dbName));
  return (await indexedDB.databases()).map((d) => d.name ?? '').filter((n) => n.startsWith('sv2-p-') && !known.has(n));
}
