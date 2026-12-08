import 'fake-indexeddb/auto';
import { Dexie } from 'dexie';
import { describe, expect, it, vi } from 'vitest';
import { DB_VERSION, SCHEMA_V1, SvDb, openProfileDb } from './db';
import { logicalDump } from './dump';
import { newId } from './ids';
import { Repository } from './repo';
import { seed } from './testSupport';

// M2-01 (schema and upgrades), M2-27 (profile isolation), M2-31 (A23 compatibility), F6 (open errors).

const uniqueName = () => `sv2-p-${newId()}`;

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
  const repo = new Repository(opened.db, name.slice('sv2-p-'.length));
  const p = await seed(repo, 'programs', { key: 'demo', name: 'Demo' });
  await seed(repo, 'program_versions', { id: 'v1', program_id: p.id, program_key: 'demo', content_sha256: 'x', effective_from: '2030-01-01', import_seq: 1, format_version: 1, content: {} });
  await seed(repo, 'sessions', { local_date: '2030-01-07', status: 'planned', program_version_id: 'v1', prescription_snapshot: { a: 1 } });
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

describe('profile isolation (M2-27)', () => {
  it('profiles have separate databases: no cross-profile reads', async () => {
    const [a, b] = [newId(), newId()];
    const da = await openProfileDb(`sv2-p-${a}`);
    const dbb = await openProfileDb(`sv2-p-${b}`);
    if (da.status !== 'ready' || dbb.status !== 'ready') throw new Error('open failed');
    await seed(new Repository(da.db, a), 'programs', { key: 'only-a', name: 'A' });
    expect(await dbb.db.programs.toArray()).toEqual([]);
    expect((await da.db.programs.toArray())[0]).toMatchObject({ profile_id: a, owner_id: null });
    da.db.close();
    dbb.db.close();
  });
});

describe('open errors are controlled (F6)', () => {
  /** Write directly with raw IndexedDB, bypassing the app (simulates corruption or another tool). */
  async function rawMeta(name: string, mutate: (store: IDBObjectStore) => void) {
    const conn = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = conn.transaction('meta', 'readwrite');
      mutate(tx.objectStore('meta'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    conn.close();
  }

  for (const [label, mutate] of [
    ['missing schema metadata', (st: IDBObjectStore) => st.delete('schema')],
    ['malformed schema metadata (text)', (st: IDBObjectStore) => st.put({ key: 'schema', value: 'abc' })],
    ['malformed schema metadata (zero)', (st: IDBObjectStore) => st.put({ key: 'schema', value: 0 })],
    ['malformed schema metadata (fraction)', (st: IDBObjectStore) => st.put({ key: 'schema', value: 1.5 })],
  ] as const) {
    it(`${label} → error result, connection closed, data untouched`, async () => {
      const name = uniqueName();
      const v1 = await seededV1(name);
      v1.close();
      await rawMeta(name, mutate);
      const r = await openProfileDb(name);
      expect(r).toMatchObject({ status: 'error', error: expect.objectContaining({ name: 'SchemaMetadataError' }) });
      // Data still there and the database was not deleted or reset.
      expect(await Dexie.exists(name)).toBe(true);
      const raw = new Dexie(name);
      await raw.open();
      expect(await raw.table('programs').count()).toBe(1);
      raw.close();
    });
  }

  it('a failure while reading metadata → error result and the connection is closed', async () => {
    const name = uniqueName();
    let created: SvDb | undefined;
    const r = await openProfileDb(name, {
      create: (n) => {
        created = new SvDb(n);
        const real = created.table.bind(created);
        created.table = ((t: string) => (t === 'meta' ? { get: () => Promise.reject(new Error('disk read failed')) } : real(t))) as typeof created.table;
        return created;
      },
    });
    expect(r).toMatchObject({ status: 'error', error: expect.objectContaining({ message: 'disk read failed' }) });
    expect(created!.isOpen()).toBe(false);
  });

  it('a blocked open closes its own connection (no leaked connection keeps blocking)', async () => {
    const name = uniqueName();
    (await seededV1(name)).close();
    const stale = await new Promise<IDBDatabase>((resolve) => {
      const req = indexedDB.open(name);
      req.onsuccess = () => resolve(req.result);
    });
    let mine: SvDbV2 | undefined;
    const r = await openProfileDb(name, { create: (x) => (mine = new SvDbV2(x)), supportedVersion: 2 });
    expect(r.status).toBe('blocked');
    expect(mine!.isOpen()).toBe(false);
    stale.close();
  });
});
