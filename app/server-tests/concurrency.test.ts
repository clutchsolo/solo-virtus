import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROTOCOL, UserTx, admin, apply, closeAll, envelope, makeAccount, readyDevice, type Account, type ApplyResponse, type Envelope, type Result } from './helpers';
import { T0, first, make } from './rows';

// A26 (concurrent idempotency) and A29 (dependency integrity) with deliberately overlapping transactions on
// separate database connections. Each scenario proves the second transaction actually WAITED on the first.

let A: Account, dev: string;
beforeAll(async () => {
  A = await makeAccount('conc');
  dev = await readyDevice(A);
});
afterAll(closeAll);

const later = (r: Record<string, unknown>, f: Record<string, unknown>) => ({ ...r, ...f, updated_at: '2030-01-05T08:00:00.000Z', revision: (r.revision as number) + 1 });

/** Starts `ops` in a new open transaction and returns it with its (possibly blocked) pending result. */
async function startTx(ops: Envelope[]) {
  const tx = await UserTx.begin(A);
  const pid = (await tx.client.query('select pg_backend_pid() pid')).rows[0].pid as number;
  const pending = tx.call<ApplyResponse>('sv_apply_changes', PROTOCOL, dev, ops).then((r) => r.results);
  return { tx, pid, pending };
}
/** Waits until the backend is blocked on a lock held by another transaction. */
async function blocked(pid: number) {
  for (let i = 0; i < 200; i++) {
    const { rows } = await admin().query(`select wait_event_type from pg_stat_activity where pid = $1`, [pid]);
    if (rows[0]?.wait_event_type === 'Lock') return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('the second transaction never waited for the first');
}
async function race(first: Envelope[], second: Envelope[], end: 'commit' | 'rollback' = 'commit'): Promise<[Result[], Result[]]> {
  const t1 = await startTx(first);
  const r1 = await t1.pending; // t1 holds its locks, uncommitted
  const t2 = await startTx(second);
  await blocked(t2.pid);
  await (end === 'commit' ? t1.tx.commit() : t1.tx.rollback());
  const r2 = await t2.pending;
  await t2.tx.commit();
  return [r1, r2];
}

async function chain() {
  const s = make.session('2030-02-01');
  const se = make.sessionExercise(s.id);
  await apply(A, dev, [await envelope('sessions', 'insert', s, null), await envelope('session_exercises', 'insert', se, null)]);
  return { s, se };
}

describe('idempotency under concurrency (A26)', () => {
  it('two concurrent submissions of the same op id apply once', async () => {
    const e = await envelope('meal_logs', 'insert', make.meal('Concurrent'), null);
    const [[r1], [r2]] = await race([e], [e]);
    expect(r1).toMatchObject({ status: 'applied', revision: 1 });
    expect(r2).toMatchObject({ status: 'applied', revision: 1, replayed: true });
    expect((await admin().query(`select count(*)::int n from public.meal_logs where owner_id = $1 and id = $2`, [A.id, e.row_id])).rows[0].n).toBe(1);
  });

  it('if the first submission rolls back, the waiting duplicate applies it', async () => {
    const e = await envelope('meal_logs', 'insert', make.meal('Rolled back'), null);
    const [, [r2]] = await race([e], [e], 'rollback');
    expect(r2).toMatchObject({ status: 'applied', revision: 1 });
    expect(r2!.replayed).toBeUndefined();
  });

  it('two devices editing the same revision: one applies, the other gets a stale conflict with the winner', async () => {
    const m = make.meal('Shared');
    await apply(A, dev, [await envelope('meal_logs', 'insert', m, null)]);
    const [[r1], [r2]] = await race([await envelope('meal_logs', 'update', later(m, { name: 'Phone' }), 1)], [await envelope('meal_logs', 'update', later(m, { name: 'Laptop' }), 1)]);
    expect(r1).toMatchObject({ status: 'applied', revision: 2 });
    expect(r2).toMatchObject({ status: 'conflict', reason: 'stale' });
    expect(r2!.server_row).toMatchObject({ revision: 2, data: { name: 'Phone' } });
  });
});

describe('dependency integrity (A29)', () => {
  it('child creation first, parent deletion waits and is refused', async () => {
    const { se } = await chain();
    const [[c], [p]] = await race([await envelope('sets', 'insert', make.set(se.id), null)], [await envelope('session_exercises', 'delete', later(se, { deleted_at: T0 }), 1)]);
    expect(c!.status).toBe('applied');
    expect(p).toMatchObject({ status: 'conflict', reason: 'has_live_children' });
  });

  it('parent deletion first, child creation waits and is refused', async () => {
    const { se } = await chain();
    const [[p], [c]] = await race([await envelope('session_exercises', 'delete', later(se, { deleted_at: T0 }), 1)], [await envelope('sets', 'insert', make.set(se.id), null)]);
    expect(p!.status).toBe('applied');
    expect(c).toMatchObject({ status: 'conflict', reason: 'parent_deleted' });
  });

  it('parent deletion vs child restoration', async () => {
    const { se } = await chain();
    const set = make.set(se.id);
    await apply(A, dev, [await envelope('sets', 'insert', set, null)]);
    await apply(A, dev, [await envelope('sets', 'delete', later(set, { deleted_at: T0 }), 1)]);
    const restore = await envelope('sets', 'undelete', { ...later(set, {}), revision: 3 }, 2);
    const [[p], [c]] = await race([await envelope('session_exercises', 'delete', later(se, { deleted_at: T0 }), 1)], [restore]);
    expect(p!.status).toBe('applied');
    expect(c).toMatchObject({ status: 'conflict', reason: 'parent_deleted' });
  });

  it('child restoration first, parent deletion waits and is refused', async () => {
    const { se } = await chain();
    const set = make.set(se.id);
    await apply(A, dev, [await envelope('sets', 'insert', set, null)]);
    await apply(A, dev, [await envelope('sets', 'delete', later(set, { deleted_at: T0 }), 1)]);
    const [[c], [p]] = await race([await envelope('sets', 'undelete', { ...later(set, {}), revision: 3 }, 2)], [await envelope('session_exercises', 'delete', later(se, { deleted_at: T0 }), 1)]);
    expect(c!.status).toBe('applied');
    expect(p).toMatchObject({ status: 'conflict', reason: 'has_live_children' });
  });

  it('parent restoration vs child creation: commit lets the child in, rollback keeps it out', async () => {
    for (const end of ['commit', 'rollback'] as const) {
      const { se } = await chain();
      await apply(A, dev, [await envelope('session_exercises', 'delete', later(se, { deleted_at: T0 }), 1)]);
      const [[p], [c]] = await race([await envelope('session_exercises', 'undelete', { ...later(se, {}), revision: 3 }, 2)], [await envelope('sets', 'insert', make.set(se.id), null)], end);
      expect(p!.status).toBe('applied');
      expect(c, end).toMatchObject(end === 'commit' ? { status: 'applied' } : { status: 'conflict', reason: 'parent_deleted' });
    }
  });

  it('concurrent creation of the same logical key: one applies, the other is a duplicate-key conflict', async () => {
    const p = make.program('race-key');
    const [[r1], [r2]] = await race([await envelope('programs', 'insert', p, null)], [await envelope('programs', 'insert', { ...p }, null)]);
    expect(r1!.status).toBe('applied');
    expect(r2).toMatchObject({ status: 'conflict', reason: 'duplicate_key' });
  });

  it('program versions: sessions need an existing version, and versions can never be removed under them', async () => {
    const prog = await first('programs');
    const version = await first('program_versions');
    await apply(A, dev, [await envelope('programs', 'insert', prog, null), await envelope('program_versions', 'insert', version, null)]);
    const orphan = make.session('2030-03-01', { program_version_id: '0193f000-0000-7000-8000-00000000dead' });
    expect((await apply(A, dev, [await envelope('sessions', 'insert', orphan, null)]))[0]).toMatchObject({ status: 'conflict', reason: 'parent_missing' });
    const s = make.session('2030-03-02', { program_version_id: version.id });
    expect((await apply(A, dev, [await envelope('sessions', 'insert', s, null)]))[0]!.status).toBe('applied');
    // The program can't be removed under its (undeletable) version, and the version itself can't be deleted.
    expect((await apply(A, dev, [await envelope('programs', 'delete', later(prog, { deleted_at: T0 }), 1)]))[0]).toMatchObject({ status: 'conflict', reason: 'has_live_children' });
    expect((await apply(A, dev, [await envelope('program_versions', 'delete', later(version, { deleted_at: T0 }), 1)]))[0]).toMatchObject({ status: 'rejected', reason: 'not_allowed' });
  });

  it('after every race, no live child sits under a deleted or missing parent', async () => {
    const { rows } = await admin().query(`
      select 'sets' t, count(*)::int n from public.sets c where not c.deleted and not exists (select 1 from public.session_exercises p where p.owner_id = c.owner_id and p.id = c.session_exercise_id and not p.deleted)
      union all select 'session_exercises', count(*)::int from public.session_exercises c where not c.deleted and not exists (select 1 from public.sessions p where p.owner_id = c.owner_id and p.id = c.session_id and not p.deleted)
      union all select 'sessions', count(*)::int from public.sessions c where not c.deleted and c.program_version_id is not null and not exists (select 1 from public.program_versions p where p.owner_id = c.owner_id and p.id = c.program_version_id and not p.deleted)
      union all select 'exercises', count(*)::int from public.exercises c where not c.deleted and not exists (select 1 from public.programs p where p.owner_id = c.owner_id and p.id = c.program_id and not p.deleted)`);
    for (const r of rows) expect(r.n, r.t).toBe(0);
  });
});
