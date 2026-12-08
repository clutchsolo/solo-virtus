import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { openProfileDb, type ProgramRow, type SessionRow, type SvDb } from './db';
import { logicalDump } from './dump';
import { ConflictError, ImmutableError, StorageFullError } from './errors';
import { Repository } from './repo';

// M2-05 persistence, M2-06 fault injection, M2-07 quota, M2-08 cross-tab compare-and-set,
// M2-32 tombstones; record history and immutable fields. Equality is logical, never physical bytes.

let n = 0;
async function fresh(): Promise<{ db: SvDb; name: string }> {
  const name = `sv2-repo-${++n}-${Math.random().toString(36).slice(2)}`;
  const r = await openProfileDb(name);
  if (r.status !== 'ready') throw new Error(r.status);
  return { db: r.db, name };
}
const prov = { source: 'manual' as const };
const program = { key: 'demo', name: 'Demo' } as Omit<ProgramRow, keyof import('./db').BaseRow>;

describe('writes persist with full bookkeeping (M2-05)', () => {
  it('create writes row + outbox op + counter, visible from a new connection', async () => {
    const { db, name } = await fresh();
    const row = await new Repository(db, 'p1').create<ProgramRow>('programs', program, prov);
    db.close();
    const again = await openProfileDb(name);
    if (again.status !== 'ready') throw new Error(again.status);
    expect(await again.db.programs.get(row.id)).toMatchObject({ key: 'demo', revision: 1, profile_id: 'p1', owner_id: null, deleted_at: null, schema_version: 1, source: 'manual' });
    expect(await again.db.outbox.toArray()).toEqual([expect.objectContaining({ table: 'programs', row_id: row.id, op: 'upsert', base_revision: null, revision: 1, profile_id: 'p1' })]);
    expect(await new Repository(again.db, 'p1').changeCounter()).toBe(1);
    again.db.close();
  });

  it('update keeps the prior version in record_revisions and bumps the revision', async () => {
    const { db } = await fresh();
    const repo = new Repository(db, 'p1');
    const row = await repo.create<ProgramRow>('programs', program, prov);
    const next = await repo.update<ProgramRow>('programs', row.id, 1, { name: 'Renamed' }, 'owner edit');
    expect(next).toMatchObject({ name: 'Renamed', revision: 2 });
    expect(await db.record_revisions.toArray()).toEqual([expect.objectContaining({ table: 'programs', row_id: row.id, revision: 1, reason: 'owner edit', row: expect.objectContaining({ name: 'Demo' }) })]);
    expect((await db.outbox.toArray()).map((o) => [o.op, o.base_revision, o.revision])).toEqual([['upsert', null, 1], ['upsert', 1, 2]]);
    db.close();
  });
});

describe('fault injection at every logical step (M2-06)', () => {
  const scenarios: [string, string[], (repo: Repository, id: string) => Promise<unknown>][] = [
    ['create', ['row', 'outbox', 'counter'], (repo) => repo.create('programs', { key: 'other', name: 'Other' } as never, prov)],
    ['update', ['read', 'history', 'row', 'outbox', 'counter'], (repo, id) => repo.update('programs', id, 1, { name: 'X' } as never, 'edit')],
    ['delete', ['read', 'history', 'row', 'outbox', 'counter'], (repo, id) => repo.remove('programs', id, 1, 'delete')],
  ];
  for (const [what, steps, run] of scenarios) {
    for (const step of steps) {
      it(`${what}: failure at "${step}" leaves the database logically unchanged`, async () => {
        const { db } = await fresh();
        const row = await new Repository(db, 'p1').create<ProgramRow>('programs', program, prov);
        const before = await logicalDump(db);
        const seen: string[] = [];
        const faulty = new Repository(db, 'p1', {
          onStep: (s) => {
            seen.push(s);
            if (s === step) throw new Error(`injected at ${s}`);
          },
        });
        await expect(run(faulty, row.id)).rejects.toThrow(`injected at ${step}`);
        expect(seen).toContain(step);
        expect(await logicalDump(db)).toEqual(before);
        await run(new Repository(db, 'p1'), row.id); // and the same write still works afterwards
        db.close();
      });
    }
  }
});

describe('quota errors (M2-07)', () => {
  it('a QuotaExceededError becomes StorageFullError with nothing written', async () => {
    const { db } = await fresh();
    const before = await logicalDump(db);
    const repo = new Repository(db, 'p1', {
      onStep: (s) => {
        if (s === 'outbox') throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      },
    });
    const err = await repo.create('programs', program as never, prov).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageFullError);
    expect((err as Error).message).toMatch(/storage .* is full/);
    expect(await logicalDump(db)).toEqual(before);
    db.close();
  });
});

describe('compare-and-set across connections (M2-08)', () => {
  it('a stale write from a second tab is rejected; no update is lost', async () => {
    const { db: tab1, name } = await fresh();
    const second = await openProfileDb(name);
    if (second.status !== 'ready') throw new Error(second.status);
    const tab2 = second.db;
    const r1 = new Repository(tab1, 'p1');
    const r2 = new Repository(tab2, 'p1');
    const row = await r1.create<ProgramRow>('programs', program, prov);
    const seenByTab2 = await r2.get<ProgramRow>('programs', row.id);
    await r1.update('programs', row.id, 1, { name: 'From tab 1' } as never, 'tab 1');
    await expect(r2.update('programs', row.id, seenByTab2!.revision, { name: 'From tab 2' } as never, 'tab 2')).rejects.toBeInstanceOf(ConflictError);
    expect(await tab1.programs.get(row.id)).toMatchObject({ name: 'From tab 1', revision: 2 });
    await expect(r2.remove('programs', row.id, 1, 'stale delete')).rejects.toBeInstanceOf(ConflictError);
    tab1.close();
    tab2.close();
  });
});

describe('tombstones and immutability (M2-32)', () => {
  it('delete is a tombstone with history and an outbox delete op; listed rows exclude it', async () => {
    const { db } = await fresh();
    const repo = new Repository(db, 'p1');
    const row = await repo.create<ProgramRow>('programs', program, prov);
    const gone = await repo.remove('programs', row.id, 1, 'owner removed');
    expect(gone).toMatchObject({ revision: 2, deleted_at: expect.any(String) });
    expect(await db.programs.get(row.id)).toMatchObject({ key: 'demo', deleted_at: expect.any(String) }); // never hard-deleted
    expect(await repo.list('programs')).toEqual([]);
    expect((await db.outbox.toArray()).at(-1)).toMatchObject({ op: 'delete', base_revision: 1, revision: 2 });
    expect(await db.record_revisions.count()).toBe(1);
    await expect(repo.update('programs', row.id, 2, { name: 'Zombie' } as never, 'x')).rejects.toBeInstanceOf(ImmutableError);
    db.close();
  });

  it('program versions cannot be edited or deleted; session snapshots cannot be rewritten', async () => {
    const { db } = await fresh();
    const repo = new Repository(db, 'p1');
    await expect(repo.update('program_versions', 'any', 1, {}, 'x')).rejects.toBeInstanceOf(ImmutableError);
    await expect(repo.remove('program_versions', 'any', 1, 'x')).rejects.toBeInstanceOf(ImmutableError);
    const s = await repo.create<SessionRow>('sessions', { local_date: '2030-01-07', status: 'planned', program_version_id: 'v', prescription_snapshot: { a: 1 } }, prov);
    await expect(repo.update<SessionRow>('sessions', s.id, 1, { prescription_snapshot: { a: 2 } }, 'x')).rejects.toBeInstanceOf(ImmutableError);
    await expect(repo.update('sessions', s.id, 1, { revision: 9 } as never, 'x')).rejects.toBeInstanceOf(ImmutableError);
    expect((await db.sessions.get(s.id))?.prescription_snapshot).toEqual({ a: 1 });
    db.close();
  });
});
