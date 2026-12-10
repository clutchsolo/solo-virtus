import 'fake-indexeddb/auto';
import { Dexie } from 'dexie';
import { describe, expect, it } from 'vitest';
import { openProfileDb } from './db';
import { newId } from './ids';
import {
  RegistryUnreadableError,
  checkEntry,
  createProfile,
  ensureDefaultProfile,
  listProfiles,
  unlistedProfileDatabases,
  type ProfileEntry,
  type RegistryOptions,
} from './profiles';

// F2: concurrent first-use initialization, registry validation, no automatic reset, no orphans (A15).
// The registry is an IndexedDB database; separate RegistryDb connections stand in for separate tabs.

const fresh = (extra: Partial<RegistryOptions> = {}): RegistryOptions => ({ name: `sv2-registry-test-${newId()}`, legacy: null, ...extra });
/** A version-1 (M2) entry, as stored by M2 builds and the legacy localStorage list. */
type V1Entry = { profileId: string; dbName: string; label: string; createdAt: string; boundUserId: null; bindingState: 'unbound' };
const entry = (createdAt: string, label = 'Other'): V1Entry => {
  const profileId = newId();
  return { profileId, dbName: `sv2-p-${profileId}`, label, createdAt, boundUserId: null, bindingState: 'unbound' };
};
const valid = entry('2030-01-01T00:00:00.000Z');
const UNBOUND = { boundEmail: null, boundAt: null, deviceId: null, lock: null, authorization: null } as const;
const v2 = (e: V1Entry): ProfileEntry => ({ ...e, ...UNBOUND });
const kv = (value: string | null) => ({ getItem: () => value });

/** Write raw rows into a registry, bypassing validation (simulates corruption or another tool). */
async function rawRegistry(name: string, rows: unknown[]) {
  const db = new Dexie(name);
  db.version(1).stores({ profiles: 'profileId, createdAt' });
  await db.table('profiles').bulkPut(rows as object[]);
  db.close();
}

describe('concurrent first use (F2)', () => {
  it('20 simultaneous initializations from separate connections (tabs) create exactly one default profile', async () => {
    const opts = fresh();
    const results = await Promise.all([...Array(20)].map(() => ensureDefaultProfile(opts)));
    expect(new Set(results.map((r) => r.profileId)).size).toBe(1);
    expect(await listProfiles(opts)).toEqual([results[0]]);
  });

  it('concurrent profile creation and default initialization lose no entries', async () => {
    const opts = fresh();
    const [made, defaults] = await Promise.all([
      Promise.all([...Array(10)].map((_, i) => createProfile(`P${i}`, opts))),
      Promise.all([...Array(5)].map(() => ensureDefaultProfile(opts))),
    ]);
    const ids = (await listProfiles(opts)).map((p) => p.profileId);
    for (const p of made) expect(ids).toContain(p.profileId);
    expect(new Set(defaults.map((d) => d.profileId)).size).toBe(1);
    expect(ids).toContain(defaults[0]!.profileId);
  });

  it('the default is the oldest profile, deterministically', async () => {
    const opts = fresh();
    const later = await createProfile('Later', { ...opts, now: () => new Date('2031-01-01T00:00:00Z') });
    const earlier = await createProfile('Earlier', { ...opts, now: () => new Date('2030-01-01T00:00:00Z') });
    expect((await ensureDefaultProfile(opts)).profileId).toBe(earlier.profileId);
    expect((await listProfiles(opts)).map((p) => p.profileId)).toEqual([earlier.profileId, later.profileId]);
  });
});

describe('registry validation (never reset)', () => {
  const broken: [string, unknown][] = [
    ['missing fields', { profileId: valid.profileId, dbName: valid.dbName }],
    ['extra field', { ...valid, extra: 1 }],
    ['invalid profileId', { ...valid, profileId: 'abc', dbName: 'sv2-p-abc' }],
    ['dbName mismatch', { ...valid, dbName: 'sv2-p-OTHER' }],
    ['empty label', { ...valid, label: '' }],
    ['bad createdAt', { ...valid, createdAt: 'yesterday' }],
    ['bound user with unbound state', { ...valid, boundUserId: 'user-1' }],
    ['bound state without user', { ...valid, bindingState: 'bound' }],
  ];
  for (const [label, row] of broken) {
    it(`${label} → RegistryUnreadableError; nothing is changed`, async () => {
      const opts = fresh();
      await rawRegistry(opts.name!, [row]);
      await expect(listProfiles(opts)).rejects.toBeInstanceOf(RegistryUnreadableError);
      await expect(ensureDefaultProfile(opts)).rejects.toBeInstanceOf(RegistryUnreadableError);
      await expect(createProfile('x', opts)).rejects.toBeInstanceOf(RegistryUnreadableError);
      const db = new Dexie(opts.name!);
      db.version(1).stores({ profiles: 'profileId, createdAt' });
      expect(await db.table('profiles').toArray()).toEqual([row]);
      db.close();
    });
  }

  it('duplicate dbName/identity in a legacy list is refused', () => {
    expect(() => checkEntry({ ...valid, profileId: valid.profileId.toUpperCase() })).toThrow(RegistryUnreadableError);
  });
});

describe('legacy localStorage registry (first M2a build)', () => {
  it('is copied once into the IndexedDB registry and left untouched', async () => {
    const raw = JSON.stringify([valid]);
    const opts = fresh({ legacy: kv(raw) });
    expect(await ensureDefaultProfile(opts)).toEqual(v2(valid));
    expect(await listProfiles({ ...opts, legacy: null })).toEqual([v2(valid)]);
  });

  it('an unreadable legacy registry is reported, never reset or ignored', async () => {
    for (const raw of ['{broken', '{"a":1}', JSON.stringify([valid, valid]), JSON.stringify([{ ...valid, boundUserId: 'u' }])]) {
      const opts = fresh({ legacy: kv(raw) });
      await expect(ensureDefaultProfile(opts), raw).rejects.toBeInstanceOf(RegistryUnreadableError);
      expect(await listProfiles({ ...opts, legacy: null })).toEqual([]); // nothing half-copied
    }
  });
});

describe('unlisted databases are reported, never deleted', () => {
  it('a sv2-p-* database missing from the registry is listed', async () => {
    const opts = fresh();
    const listed = await ensureDefaultProfile(opts);
    const strayId = newId();
    for (const name of [listed.dbName, `sv2-p-${strayId}`]) {
      const r = await openProfileDb(name);
      if (r.status === 'ready') r.db.close();
    }
    const unlisted = await unlistedProfileDatabases(opts);
    expect(unlisted).toContain(`sv2-p-${strayId}`);
    expect(unlisted).not.toContain(listed.dbName);
    expect((await indexedDB.databases()).map((d) => d.name)).toContain(`sv2-p-${strayId}`);
  });
});
