import 'fake-indexeddb/auto';
import { Dexie } from 'dexie';
import { describe, expect, it, vi } from 'vitest';
import { DB_VERSION, SCHEMA_V1, SvDb, openProfileDb } from './db';
import { logicalDump } from './dump';
import { REGISTRY_KEY, RegistryUnreadableError, createProfile, defaultProfile, listProfiles, type KeyValueStore } from './profiles';
import { Repository } from './repo';

// M2-01 (schema and upgrades), M2-27 (profile isolation, no automatic binding), M2-31 (A23 compatibility).

let n = 0;
const uniqueName = () => `sv2-test-db-${++n}-${Math.random().toString(36).slice(2)}`;

/** Test-only next version: adds a store and records schema 2, exactly as a real upgrade would. */
class SvDbV2 extends SvDb {
  constructor(name: string, upgrade: (tx: import('dexie').Transaction) => Promise<void> | void = async (tx) => {
    await tx.table('meta').put({ key: 'schema', value: 2 });
  }) {
    super(name);
    this.version(2).stores({ notes_v2: 'id' }).upgrade(upgrade);
  }
}

async function seededV1(name: string) {
  const opened = await openProfileDb(name);
  if (opened.status !== 'ready') throw new Error(opened.status);
  const repo = new Repository(opened.db, 'p1');
  await repo.create('programs', { key: 'demo', name: 'Demo' } as never, { source: 'manual' });
  await repo.create('sessions', { local_date: '2030-01-07', status: 'planned', program_version_id: 'x', prescription_snapshot: { a: 1 } } as never, { source: 'manual' });
  return opened.db;
}

describe('schema v1 (M2-01)', () => {
  it('declares exactly the planned stores and indexes, and starts with schema 1 and counter 0', async () => {
    const opened = await openProfileDb(uniqueName());
    if (opened.status !== 'ready') throw new Error(opened.status);
    const db = opened.db;
    expect(DB_VERSION).toBe(1);
    expect(db.tables.map((t) => t.name).sort()).toEqual(Object.keys(SCHEMA_V1).sort());
    const idx = (t: string) => db.table(t).schema.indexes.map((i) => i.src).sort();
    expect(idx('program_versions')).toEqual(['&[program_id+content_sha256]', 'effective_from', 'program_id']);
    expect(idx('exercises')).toEqual(['&[program_id+key]']);
    expect(idx('outbox')).toEqual(['&op_id', '[table+row_id]']);
    expect(await db.meta.get('schema')).toEqual({ key: 'schema', value: 1 });
    expect(await db.meta.get('change_counter')).toEqual({ key: 'change_counter', value: 0 });
    db.close();
  });

  it('an additive upgrade (test-only v2) preserves 100% of v1 rows', async () => {
    const name = uniqueName();
    const v1 = await seededV1(name);
    const before = await logicalDump(v1);
    v1.close();
    const opened = await openProfileDb(name, { create: (x) => new SvDbV2(x), supportedVersion: 2 });
    if (opened.status !== 'ready') throw new Error(opened.status);
    const after = await logicalDump(opened.db);
    for (const t of Object.keys(before)) if (t !== 'meta') expect(after[t], t).toBe(before[t]);
    expect(await opened.db.meta.get('schema')).toEqual({ key: 'schema', value: 2 });
    opened.db.close();
  });

  it('a failing upgrade leaves the database at v1 with its data intact', async () => {
    const name = uniqueName();
    const v1 = await seededV1(name);
    const before = await logicalDump(v1);
    v1.close();
    const failing = await openProfileDb(name, {
      create: (x) => new SvDbV2(x, async (tx) => {
        await tx.table('meta').put({ key: 'schema', value: 2 });
        throw new Error('simulated crash during upgrade');
      }),
      supportedVersion: 2,
    });
    expect(failing.status).toBe('error');
    const again = await openProfileDb(name);
    if (again.status !== 'ready') throw new Error(again.status);
    expect(again.db.verno).toBe(1);
    expect(await logicalDump(again.db)).toEqual(before);
    again.db.close();
  });
});

describe('database compatibility (A23, M2-31)', () => {
  it('a database written by a newer app → update-required, closed, nothing modified', async () => {
    const name = uniqueName();
    const v1 = await seededV1(name);
    v1.close();
    const v2 = await openProfileDb(name, { create: (x) => new SvDbV2(x), supportedVersion: 2 });
    if (v2.status !== 'ready') throw new Error(v2.status);
    const before = await logicalDump(v2.db);
    v2.db.close();

    const old = await openProfileDb(name); // this app supports v1 only
    expect(old).toMatchObject({ status: 'update-required', supported: 1 });

    const check = await openProfileDb(name, { create: (x) => new SvDbV2(x), supportedVersion: 2 });
    if (check.status !== 'ready') throw new Error(check.status);
    expect(await logicalDump(check.db)).toEqual(before);
    check.db.close();
  });

  it('an upgrade blocked by a stale tab → blocked (no reset, data intact)', async () => {
    const name = uniqueName();
    const v1 = await seededV1(name);
    v1.close();
    // A stale tab: a raw connection that ignores versionchange and never closes.
    const stale = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const r = await openProfileDb(name, { create: (x) => new SvDbV2(x), supportedVersion: 2 });
    expect(r.status).toBe('blocked');
    // IndexedDB cannot cancel a blocked upgrade request: it completes once the stale tab closes.
    stale.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const upgraded = await openProfileDb(name, { create: (x) => new SvDbV2(x), supportedVersion: 2 });
    if (upgraded.status !== 'ready') throw new Error(upgraded.status);
    expect((await upgraded.db.programs.toArray()).length).toBe(1); // data intact, nothing reset
    expect((await upgraded.db.sessions.toArray()).length).toBe(1);
    upgraded.db.close();
    expect((await openProfileDb(name)).status).toBe('update-required'); // the old app now stops safely
  });

  it('versionchange from another tab closes this connection and notifies', async () => {
    const name = uniqueName();
    const onClosedByOtherTab = vi.fn();
    const mine = await openProfileDb(name, { onClosedByOtherTab });
    if (mine.status !== 'ready') throw new Error(mine.status);
    const other = await openProfileDb(name, { create: (x) => new SvDbV2(x), supportedVersion: 2 });
    expect(other.status).toBe('ready');
    expect(onClosedByOtherTab).toHaveBeenCalledOnce();
    expect(mine.db.isOpen()).toBe(false);
    if (other.status === 'ready') other.db.close();
  });

  it('never deletes a database it cannot open', async () => {
    const name = uniqueName();
    const v1 = await seededV1(name);
    v1.close();
    const v2 = await openProfileDb(name, { create: (x) => new SvDbV2(x), supportedVersion: 2 });
    if (v2.status === 'ready') v2.db.close();
    await openProfileDb(name);
    expect(await Dexie.exists(name)).toBe(true);
  });
});

describe('profiles (O-1, A15, M2-27)', () => {
  const memory = (): KeyValueStore & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
  };

  it('creates unbound profiles with their own database names; nothing binds automatically', () => {
    const kv = memory();
    expect(listProfiles(kv)).toEqual([]);
    const a = defaultProfile(kv);
    expect(defaultProfile(kv)).toEqual(a);
    const b = createProfile('Second', kv);
    expect(a.dbName).toBe(`sv2-p-${a.profileId}`);
    expect(b.dbName).not.toBe(a.dbName);
    for (const p of listProfiles(kv)) expect(p).toMatchObject({ boundUserId: null, bindingState: 'unbound' });
  });

  it('refuses to overwrite an unreadable registry', () => {
    const kv = memory();
    kv.setItem(REGISTRY_KEY, '{broken');
    expect(() => listProfiles(kv)).toThrow(RegistryUnreadableError);
    expect(() => createProfile('x', kv)).toThrow(RegistryUnreadableError);
    expect(kv.getItem(REGISTRY_KEY)).toBe('{broken');
    kv.setItem(REGISTRY_KEY, JSON.stringify([{ profileId: 'a', dbName: 'sv2-p-OTHER' }]));
    expect(() => listProfiles(kv)).toThrow(RegistryUnreadableError);
  });

  it('profiles are isolated: separate databases, no cross-profile reads', async () => {
    const kv = memory();
    const a = createProfile('A', kv);
    const b = createProfile('B', kv);
    const da = await openProfileDb(a.dbName);
    const dbb = await openProfileDb(b.dbName);
    if (da.status !== 'ready' || dbb.status !== 'ready') throw new Error('open failed');
    await new Repository(da.db, a.profileId).create('programs', { key: 'only-a', name: 'A' } as never, { source: 'manual' });
    expect(await dbb.db.programs.toArray()).toEqual([]);
    expect((await da.db.programs.toArray())[0]).toMatchObject({ profile_id: a.profileId, owner_id: null });
    da.db.close();
    dbb.db.close();
  });
});
