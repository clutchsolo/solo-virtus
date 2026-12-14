import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { openProfileDb, type ProgramRow, type SessionRow } from './db';
import { logicalDump } from './dump';
import { ConflictError, ImmutableError, NotFoundError, ProfileMismatchError, StorageFullError } from './errors';
import { newId } from './ids';
import { Repository, TABLE_RULES } from './repo';
import { freshProfileDb, seed } from './testSupport';

// M2-05 persistence, M2-06 fault injection, M2-07 quota, M2-08 cross-tab compare-and-set,
// M2-32 tombstones, and the F5 repository invariants. Equality is logical, never physical bytes.

const program = { key: 'demo', name: 'Demo' };

describe('writes persist with full bookkeeping (M2-05)', () => {
  it('insert writes row + outbox op + counter, visible from a new connection', async () => {
    const { db, name, profileId } = await freshProfileDb();
    const row = await seed<ProgramRow>(new Repository(db, profileId), 'programs', program);
    db.close();
    const again = await openProfileDb(name);
    if (again.status !== 'ready') throw new Error(again.status);
    expect(await again.db.programs.get(row.id)).toMatchObject({ key: 'demo', revision: 1, profile_id: profileId, owner_id: null, deleted_at: null, schema_version: 1, source: 'manual' });
    expect(await again.db.outbox.toArray()).toEqual([expect.objectContaining({ table: 'programs', row_id: row.id, op: 'upsert', base_revision: null, revision: 1, profile_id: profileId })]);
    expect(await new Repository(again.db, profileId).changeCounter()).toBe(1);
    again.db.close();
  });

  it('update keeps the prior version in record_revisions and bumps the revision', async () => {
    const { db, repo } = await freshProfileDb();
    const row = await seed<ProgramRow>(repo, 'programs', program);
    const next = await repo.update<ProgramRow>('programs', row.id, 1, { name: 'Renamed' }, 'owner edit');
    expect(next).toMatchObject({ name: 'Renamed', revision: 2 });
    expect(await db.record_revisions.toArray()).toEqual([expect.objectContaining({ table: 'programs', row_id: row.id, revision: 1, reason: 'owner edit', row: expect.objectContaining({ name: 'Demo' }) })]);
    expect((await db.outbox.toArray()).map((o) => [o.op, o.base_revision, o.revision])).toEqual([['upsert', null, 1], ['upsert', 1, 2]]);
    db.close();
  });
});

describe('fault injection at every logical step (M2-06)', () => {
  const scenarios: [string, string[], (repo: Repository, id: string) => Promise<unknown>][] = [
    ['insert', ['row', 'outbox', 'counter'], (repo) => seed(repo, 'programs', { key: 'other', name: 'Other' })],
    ['update', ['read', 'history', 'row', 'outbox', 'counter'], (repo, id) => repo.update<ProgramRow>('programs', id, 1, { name: 'X' }, 'edit')],
    ['delete', ['read', 'history', 'row', 'outbox', 'counter'], (repo, id) => repo.remove('programs', id, 1, 'delete')],
  ];
  for (const [what, steps, run] of scenarios) {
    for (const step of steps) {
      it(`${what}: failure at "${step}" leaves the database logically unchanged`, async () => {
        const { db, repo, profileId } = await freshProfileDb();
        const row = await seed<ProgramRow>(repo, 'programs', program);
        const before = await logicalDump(db);
        const seen: string[] = [];
        const faulty = new Repository(db, profileId, {
          onStep: (s) => {
            seen.push(s);
            if (s === step) throw new Error(`injected at ${s}`);
          },
        });
        await expect(run(faulty, row.id)).rejects.toThrow(`injected at ${step}`);
        expect(seen).toContain(step);
        expect(await logicalDump(db)).toEqual(before);
        await run(repo, row.id); // and the same write still works afterwards
        db.close();
      });
    }
  }
});

describe('quota errors (M2-07)', () => {
  it('a QuotaExceededError becomes StorageFullError with nothing written', async () => {
    const { db, profileId } = await freshProfileDb();
    const before = await logicalDump(db);
    const repo = new Repository(db, profileId, {
      onStep: (s) => {
        if (s === 'outbox') throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      },
    });
    const err = await seed(repo, 'programs', program).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageFullError);
    expect((err as Error).message).toMatch(/storage .* is full/);
    expect(await logicalDump(db)).toEqual(before);
    db.close();
  });
});

describe('compare-and-set across connections (M2-08)', () => {
  it('a stale write from a second tab is rejected; no update is lost', async () => {
    const { db: tab1, name, profileId } = await freshProfileDb();
    const second = await openProfileDb(name);
    if (second.status !== 'ready') throw new Error(second.status);
    const tab2 = second.db;
    const r1 = new Repository(tab1, profileId);
    const r2 = new Repository(tab2, profileId);
    const row = await seed<ProgramRow>(r1, 'programs', program);
    const seenByTab2 = await r2.get<ProgramRow>('programs', row.id);
    await r1.update<ProgramRow>('programs', row.id, 1, { name: 'From tab 1' }, 'tab 1');
    await expect(r2.update<ProgramRow>('programs', row.id, seenByTab2!.revision, { name: 'From tab 2' }, 'tab 2')).rejects.toBeInstanceOf(ConflictError);
    expect(await tab1.programs.get(row.id)).toMatchObject({ name: 'From tab 1', revision: 2 });
    await expect(r2.remove('programs', row.id, 1, 'stale delete')).rejects.toBeInstanceOf(ConflictError);
    tab1.close();
    tab2.close();
  });
});

describe('tombstones and immutability (M2-32)', () => {
  it('delete is a tombstone with history and an outbox delete op; listed rows exclude it', async () => {
    const { db, repo } = await freshProfileDb();
    const row = await seed<ProgramRow>(repo, 'programs', program);
    const gone = await repo.remove('programs', row.id, 1, 'owner removed');
    expect(gone).toMatchObject({ revision: 2, deleted_at: expect.any(String) });
    expect(await db.programs.get(row.id)).toMatchObject({ key: 'demo', deleted_at: expect.any(String) }); // never hard-deleted
    expect(await repo.list('programs')).toEqual([]);
    expect((await db.outbox.toArray()).at(-1)).toMatchObject({ op: 'delete', base_revision: 1, revision: 2 });
    expect(await db.record_revisions.count()).toBe(1);
    await expect(repo.update<ProgramRow>('programs', row.id, 2, { name: 'Zombie' }, 'x')).rejects.toBeInstanceOf(ImmutableError);
    db.close();
  });
});

describe('repository invariants (F5)', () => {
  async function withVersion() {
    const kit = await freshProfileDb();
    const p = await seed<ProgramRow>(kit.repo, 'programs', program);
    const v = await seed(kit.repo, 'program_versions', { id: 'v1', program_id: p.id, program_key: 'demo', content_sha256: 'x', effective_from: '2030-01-01', import_seq: 1, format_version: 1, content: {} });
    const s = await seed<SessionRow>(kit.repo, 'sessions', { local_date: '2030-01-07', status: 'planned', program_version_id: v.id, prescription_snapshot: { a: 1 } });
    const ex = await seed(kit.repo, 'exercises', { program_id: p.id, key: 'squat', name: 'Squat' });
    const st = await seed(kit.repo, 'skill_stage_log', { pathway_key: 'mu', stage_key: 's1', program_version_id: v.id, recorded_at: '2030-01-07T00:00:00Z', note: null });
    return { ...kit, p, v, s, ex, st };
  }

  it('public updates may change only the allowed fields; keys, relationships and system fields are protected', async () => {
    const { db, repo, p, ex, s } = await withVersion();
    await expect(repo.update('programs', p.id, 1, { key: 'other' } as never, 'x')).rejects.toThrow(/programs.key cannot be changed/);
    await expect(repo.update('exercises', ex.id, 1, { key: 'other' } as never, 'x')).rejects.toThrow(/exercises.key/);
    await expect(repo.update('exercises', ex.id, 1, { program_id: newId() } as never, 'x')).rejects.toThrow(/exercises.program_id/);
    await expect(repo.update('sessions', s.id, 1, { prescription_snapshot: { a: 2 } } as never, 'x')).rejects.toBeInstanceOf(ImmutableError);
    for (const f of ['profile_id', 'owner_id', 'revision', 'source', 'source_ref', 'deleted_at', 'created_at']) {
      await expect(repo.update('programs', p.id, 1, { [f]: 'x' } as never, 'x'), f).rejects.toBeInstanceOf(ImmutableError);
    }
    await expect(repo.update('programs', p.id, 1, { name: '' } as never, 'x')).rejects.toThrow(RangeError);
    expect((await db.sessions.get(s.id))?.prescription_snapshot).toEqual({ a: 1 });
    expect(await repo.update<ProgramRow>('programs', p.id, 1, { name: 'Allowed rename' }, 'ok')).toMatchObject({ name: 'Allowed rename', key: 'demo' });
    db.close();
  });

  it('program versions are immutable and skill-stage history is append-only, even through the low-level path', async () => {
    const { db, repo, v, st } = await withVersion();
    expect(TABLE_RULES.program_versions).toEqual({ update: [], remove: false });
    expect(TABLE_RULES.skill_stage_log).toEqual({ update: [], remove: false });
    await expect(repo.update('program_versions', v.id, 1, { effective_from: '2031-01-01' } as never, 'x')).rejects.toBeInstanceOf(ImmutableError);
    await expect(repo.remove('program_versions', v.id, 1, 'x')).rejects.toBeInstanceOf(ImmutableError);
    await expect(repo.update('skill_stage_log', st.id, 1, { stage_key: 's2' } as never, 'x')).rejects.toBeInstanceOf(ImmutableError);
    await expect(repo.remove('skill_stage_log', st.id, 1, 'x')).rejects.toBeInstanceOf(ImmutableError);
    await expect(repo.internal.write(() => repo.internal.patch('program_versions', v.id, 1, {} as never, 'x'))).rejects.toBeInstanceOf(ImmutableError);
    await expect(repo.internal.write(() => repo.internal.patch('skill_stage_log', st.id, 1, {} as never, 'x'))).rejects.toBeInstanceOf(ImmutableError);
    db.close();
  });

  it('inserts need existing, live parents of the same profile; system fields cannot be supplied', async () => {
    const { db, repo, p } = await withVersion();
    await expect(seed(repo, 'exercises', { program_id: newId(), key: 'x', name: 'X' })).rejects.toBeInstanceOf(NotFoundError);
    await expect(seed(repo, 'sessions', { local_date: '2030-01-07', status: 'planned', program_version_id: 'missing', prescription_snapshot: {} })).rejects.toBeInstanceOf(NotFoundError);
    await expect(seed(repo, 'skill_stage_log', { pathway_key: 'mu', stage_key: 's1', program_version_id: 'missing', recorded_at: 'x', note: null })).rejects.toBeInstanceOf(NotFoundError);
    await expect(seed(repo, 'programs', { key: 'z', name: 'Z', profile_id: 'someone-else' })).rejects.toThrow(/profile_id is maintained/);
    await repo.remove('programs', p.id, 1, 'deleted');
    await expect(seed(repo, 'exercises', { program_id: p.id, key: 'y', name: 'Y' })).rejects.toThrow(/deleted programs row/);
    db.close();
  });

  it('a repository cannot be paired with another profile’s database', async () => {
    const { db } = await freshProfileDb();
    expect(() => new Repository(db, newId())).toThrow(ProfileMismatchError);
    db.close();
  });

  it('rows of another profile in the same database are refused (no cross-profile edits)', async () => {
    const { db, repo, p } = await withVersion();
    await db.programs.put({ ...(await db.programs.get(p.id))!, id: 'foreign', key: 'foreign', profile_id: newId() });
    await expect(repo.update('programs', 'foreign', 1, { name: 'x' } as never, 'x')).rejects.toBeInstanceOf(ProfileMismatchError);
    await expect(repo.remove('programs', 'foreign', 1, 'x')).rejects.toBeInstanceOf(ProfileMismatchError);
    db.close();
  });
});

describe('write guard (M3b, A35: a locked profile refuses writes)', () => {
  it('a guard that throws refuses the write before anything is written; an open guard lets it through', async () => {
    const { db, profileId } = await freshProfileDb();
    let lockedNow = false;
    const repo = new Repository(db, profileId, {
      guard: async () => {
        if (lockedNow) throw new Error('This profile is locked.');
      },
    });
    const row = await seed<ProgramRow>(repo, 'programs', program);
    const before = await logicalDump(db);
    lockedNow = true;
    await expect(repo.update<ProgramRow>('programs', row.id, 1, { name: 'Changed while locked' }, 'edit')).rejects.toThrow('locked');
    await expect(seed<ProgramRow>(repo, 'programs', { key: 'other', name: 'Other' })).rejects.toThrow('locked');
    expect(await logicalDump(db)).toEqual(before);
    lockedNow = false;
    await expect(repo.update<ProgramRow>('programs', row.id, 1, { name: 'Renamed' }, 'edit')).resolves.toMatchObject({ revision: 2 });
    db.close();
  });
});
