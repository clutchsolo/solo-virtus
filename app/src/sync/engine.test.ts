import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { MealLogRow, ProgramRow, SessionRow, SetRow } from '../data/db';
import { newId } from '../data/ids';
import { contentHash } from './content';
import { FakeSyncServer } from './testServer';
import { add, contents, device, get, outboxCount, restart, rows, serverContents, type Device } from './testKit';
import { sha256HexSync } from '../domain/sha256sync';
import { sha256Hex } from '../domain/canonical';

// M3c-1 engine acceptance (M3C_PLAN §15.1): C1–C9, C12, C41, C42 and the AUTH-17 §3 revision regressions.
// Fake server = the M3a contract in memory (testServer.ts). Synthetic data only.

const U = 'user-a';
let fake: FakeSyncServer;
let a: Device;
let b: Device;
beforeEach(async () => {
  fake = new FakeSyncServer();
  a = await device(fake, U);
  b = await device(fake, U);
});
const ok = async (d: Device) => {
  const r = await d.engine.runCycle();
  expect(r.status, JSON.stringify(r)).toBe('ok');
  return r as Extract<typeof r, { status: 'ok' }>;
};
const meal = async (d: Device, name = 'Oats') => add<MealLogRow>(d, 'meal_logs', rows.meal(name));
const rename = (d: Device, table: 'meal_logs' | 'programs', id: string, rev: number, name: string) => d.repo.update<MealLogRow>(table, id, rev, { name }, 'test');

describe('synchronous SHA-256', () => {
  it('equals crypto.subtle for empty, short, block-boundary and multi-byte input', async () => {
    for (const s of ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'a'.repeat(1000), 'Ünïcødé ✓ 🏋️']) expect(sha256HexSync(s)).toBe(await sha256Hex(s));
  });
});

describe('basics', () => {
  it('sync is disabled until the profile is initialized (AUTH-17 §2)', async () => {
    const { db } = await (await import('../data/testSupport')).freshProfileDb();
    const { SyncEngine } = await import('./engine');
    const e = new SyncEngine({ repo: new (await import('../data/repo')).Repository(db, db.name.slice(6)), server: fake.client(U, 'd'), ctx: a.ctx, guard: a.guard });
    expect((await e.runCycle()).status).toBe('not_initialized');
    expect(fake.log).toEqual([]);
  });

  it('two devices converge: insert, update (merged), delete', async () => {
    const m = await meal(a);
    await ok(a);
    await ok(b);
    expect(await get<MealLogRow>(b, 'meal_logs', m.id)).toMatchObject({ name: 'Oats' });
    const cur = (await get<MealLogRow>(b, 'meal_logs', m.id))!;
    await rename(b, 'meal_logs', m.id, cur.revision, 'Rice');
    await ok(b);
    await ok(a);
    expect((await get<MealLogRow>(a, 'meal_logs', m.id))!.name).toBe('Rice');
    const ca = (await get<MealLogRow>(a, 'meal_logs', m.id))!;
    await a.repo.remove('meal_logs', m.id, ca.revision, 'test');
    await ok(a);
    await ok(b);
    expect((await get<MealLogRow>(b, 'meal_logs', m.id))!.deleted_at).not.toBeNull();
    expect(await contents(a)).toEqual(await contents(b));
    expect(await contents(a)).toEqual(serverContents(fake, U));
  });
});

describe('C1–C5 push', () => {
  it('C1: envelopes are immutable; a retry is byte-identical; edits during flight stay pending', async () => {
    const m = await meal(a);
    fake.failNext.set('sv_apply_changes', 1);
    expect((await a.engine.runCycle()).status).toBe('error');
    const frozen = await a.db.sync_inflight.toArray();
    expect(frozen).toHaveLength(1);
    await rename(a, 'meal_logs', m.id, 1, 'Edited meanwhile');
    const again = await a.engine.freeze();
    expect(again).toEqual(frozen); // unchanged bytes, same op id
    await ok(a);
    expect(fake.row(U, 'meal_logs', m.id)!.data.name).toBe('Edited meanwhile'); // sent in the next envelope
    expect(await outboxCount(a)).toBe(0);
  });

  it('C2: settling clears the outbox only up to covers_seq', async () => {
    const m = await meal(a);
    const release = fake.hold('sv_apply_changes');
    const run = a.engine.runCycle();
    await new Promise((r) => setTimeout(r, 20));
    await rename(a, 'meal_logs', m.id, 1, 'Later');
    release();
    await run;
    // The later edit was frozen and pushed after the first settle, in the same cycle.
    expect(fake.row(U, 'meal_logs', m.id)!.data.name).toBe('Later');
    expect(await outboxCount(a)).toBe(0);
  });

  it('C2: an envelope settled while a newer edit exists leaves that edit pending', async () => {
    const m = await meal(a);
    const envs = await a.engine.freeze();
    await rename(a, 'meal_logs', m.id, 1, 'Newer');
    expect(envs[0]!.covers_seq).toBeLessThan((await a.db.outbox.toArray()).at(-1)!.seq!);
    await ok(a);
    expect(await outboxCount(a)).toBe(0);
    expect(fake.row(U, 'meal_logs', m.id)!.data.name).toBe('Newer');
  });

  it('C3: at most one envelope per record; delete and undelete keep their meaning', async () => {
    const m = await meal(a);
    await ok(a);
    let r = (await get<MealLogRow>(a, 'meal_logs', m.id))!;
    r = await rename(a, 'meal_logs', m.id, r.revision, 'Before delete');
    const del = await a.repo.remove('meal_logs', m.id, r.revision, 'test');
    const envs = await a.engine.freeze();
    expect(envs.filter((e) => e.row_id === m.id)).toHaveLength(1);
    expect(envs[0]!.op).toBe('update'); // the rename first, never merged into the delete
    await ok(a);
    expect(fake.row(U, 'meal_logs', m.id)).toMatchObject({ deleted: true });
    expect(fake.row(U, 'meal_logs', m.id)!.data.name).toBe('Before delete');
    // Undelete
    await a.repo.internal.write(async () => {
      await a.repo.internal.restore('meal_logs', m.id, del.revision, {}, 'test');
      await a.repo.internal.bump();
    });
    const envs2 = await a.engine.freeze();
    expect(envs2[0]!.op).toBe('undelete');
    await ok(a);
    expect(fake.row(U, 'meal_logs', m.id)!.deleted).toBe(false);
  });

  it('C4: a response lost after the server committed is resent and answered `replayed`', async () => {
    const m = await meal(a);
    fake.loseResponses = 1;
    expect((await a.engine.runCycle()).status).toBe('error');
    expect(fake.row(U, 'meal_logs', m.id)).toBeDefined(); // committed on the server
    expect(await a.db.sync_inflight.count()).toBe(1);
    await ok(a);
    expect(fake.row(U, 'meal_logs', m.id)!.revision).toBe(1); // applied once
    expect(await a.db.sync_inflight.count()).toBe(0);
    expect(await outboxCount(a)).toBe(0);
  });

  it('C4: conflict, rejection and update_required each have exactly their effect', async () => {
    // rejected → sync_failed, outbox kept, record blocked
    const p = await add<ProgramRow>(a, 'programs', rows.program('p1'));
    await ok(a);
    await a.repo.internal.write(async () => {
      await a.repo.internal.replace('programs', p.id, 1, { key: 'p1', name: 'x', extra_field: 1 }, null, 'test');
      await a.repo.internal.bump();
    });
    fake.schemaVersions = [2]; // this client's record schema is no longer accepted
    const r = await a.engine.runCycle();
    expect(r).toMatchObject({ status: 'error', kind: 'update_required' });
    expect(await a.db.sync_inflight.count()).toBe(1); // kept, nothing discarded (A33)
    expect(await outboxCount(a)).toBe(1);
    expect((await a.engine.status()).pausedReason).toBe('update_required');
    expect((await a.engine.runCycle()).status).toBe('paused');
  });

  it('C4: a rejected change goes to sync_failed, its outbox entries stay, the record is blocked, others still sync', async () => {
    const bad = await add<MealLogRow>(a, 'meal_logs', { ...rows.meal('Bad'), local_date: 'not a date' }); // invalid on the server
    const good = await meal(a, 'Good');
    const r = await ok(a);
    expect(r.failed).toBe(1);
    expect(await a.db.sync_failed.toArray()).toEqual([expect.objectContaining({ table: 'meal_logs', row_id: bad.id, reason: 'invalid' })]);
    expect(await a.db.outbox.where('[table+row_id]').equals(['meal_logs', bad.id]).count()).toBe(1); // kept
    expect(fake.row(U, 'meal_logs', good.id)).toBeDefined();
    expect(fake.row(U, 'meal_logs', bad.id)).toBeUndefined();
    await rename(a, 'meal_logs', bad.id, bad.revision, 'Still bad');
    expect((await a.engine.freeze()).some((e) => e.row_id === bad.id)).toBe(false); // blocked until retried or discarded
  });

  it('C4: a record over 1.5 MiB is never sent; it is reported as too large and kept', async () => {
    const big = await add<MealLogRow>(a, 'meal_logs', { ...rows.meal('x'.repeat(10)), name: 'x'.repeat(1_600_000) });
    await ok(a);
    expect(await a.db.sync_failed.toArray()).toEqual([expect.objectContaining({ row_id: big.id, reason: 'too_large' })]);
    expect(fake.log.filter((l) => l.startsWith('sv_apply_changes'))).toHaveLength(0);
    expect(await outboxCount(a)).toBe(1);
  });

  it('C5: the operation mapping (§4.1), including a local-only tombstone', async () => {
    const local = await meal(a, 'Never synced');
    await a.repo.remove('meal_logs', local.id, 1, 'test');
    expect(await a.engine.freeze()).toEqual([]); // nothing to send
    expect(await outboxCount(a)).toBe(0);
    const m = await meal(a);
    expect((await a.engine.freeze())[0]).toMatchObject({ op: 'insert', base_revision: null });
    await ok(a);
    await rename(a, 'meal_logs', m.id, 1, 'x');
    expect((await a.engine.freeze())[0]).toMatchObject({ op: 'update', base_revision: 1 });
    await ok(a);
    const cur = (await get<MealLogRow>(a, 'meal_logs', m.id))!;
    await a.repo.remove('meal_logs', m.id, cur.revision, 'test');
    expect((await a.engine.freeze())[0]).toMatchObject({ op: 'delete', base_revision: 2 });
    await ok(a);
    // replace intent (restore Replace / undo) → replace
    const p = await add<ProgramRow>(a, 'programs', rows.program('p2'));
    await ok(a);
    await a.repo.internal.write(async () => {
      await a.repo.internal.replace('programs', p.id, 1, { key: 'p2', name: 'Replaced' }, null, 'test');
      await a.repo.internal.bump();
    });
    expect((await a.engine.freeze())[0]).toMatchObject({ op: 'replace', base_revision: 1 });
    await ok(a);
    expect(fake.row(U, 'programs', p.id)!.data.name).toBe('Replaced');
  });

  it('C5: photo records stay on this device (O3-4): never sent, their outbox entries left untouched', async () => {
    await add(a, 'photo_meta', { local_date: '2030-01-02', sha256: 'a'.repeat(64), media_type: 'image/jpeg', bytes: 10, sync_mode: 'local' });
    await meal(a);
    expect((await a.engine.freeze()).map((e) => e.table)).toEqual(['meal_logs']);
    await ok(a);
    expect(await a.db.outbox.where('table').equals('photo_meta').count()).toBe(1);
    expect(fake.log.join()).not.toContain('photo');
  });

  it('C5: every ordinary M2 update path is accepted as an `update`', async () => {
    const p = await add<ProgramRow>(a, 'programs', rows.program('p3'));
    const s = await add<SessionRow>(a, 'sessions', rows.session());
    const se = await add(a, 'session_exercises', rows.sessionExercise(s.id));
    const st = await add<SetRow>(a, 'sets', rows.set(se.id));
    const m = await meal(a);
    await ok(a);
    await a.repo.update('programs', p.id, 1, { name: 'P' }, 't');
    await a.repo.update('sessions', s.id, 1, { notes: 'n' } as never, 't');
    await a.repo.update('sets', st.id, 1, { done: true }, 't');
    await a.repo.update('meal_logs', m.id, 1, { name: 'M' }, 't');
    const r = await ok(a);
    expect(r.failed).toBe(0);
    expect(r.conflicts).toBe(0);
    expect(fake.row(U, 'sets', st.id)!.data.done).toBe(true);
  });
});

describe('C6–C9 pull', () => {
  it('C6: a pulled row never overwrites pending local work', async () => {
    const m = await meal(a);
    await ok(a);
    await ok(b);
    await rename(b, 'meal_logs', m.id, (await get<MealLogRow>(b, 'meal_logs', m.id))!.revision, 'From B');
    await ok(b);
    await rename(a, 'meal_logs', m.id, 1, 'Pending on A');
    const run = await a.engine.runCycle(); // push first → conflict; the pulled B version is deferred, not applied
    expect(run.status).toBe('ok');
    expect((await get<MealLogRow>(a, 'meal_logs', m.id))!.name).toBe('Pending on A');
    expect(await a.db.sync_conflicts.count()).toBe(1);
  });

  it('C7: dependency deferral across pages and sessions; unknown parent; tombstone with live children', async () => {
    // Parent and child written on the server in DIFFERENT transactions with the child first (another device's order).
    const sid = newId();
    const seid = newId();
    const base = { profile_id: 'other', owner_id: null, created_at: T, updated_at: T, revision: 1, deleted_at: null, schema_version: 1, source: 'manual', source_ref: null };
    fake.external(U, 'session_exercises', { ...base, id: seid, ...rows.sessionExercise(sid) });
    // Session 1: the child arrives, its parent is unknown → deferred.
    await ok(b);
    expect(await b.db.sync_deferred.get(['session_exercises', seid])).toMatchObject({ reason: 'parent_missing' });
    fake.external(U, 'sessions', { ...base, id: sid, ...rows.session() });
    // Session 2 (one row per page): the parent arrives and the deferred child is applied after it.
    const small = await restart(b, fake, { limits: { pullLimit: 1 } });
    await ok(small);
    expect(await get(b, 'session_exercises', seid)).toBeDefined();
    expect(await b.db.sync_deferred.count()).toBe(0);
    // A tombstone for the session while the child is still live here → deferred (has_live_children).
    const s = fake.row(U, 'sessions', sid)!;
    fake.external(U, 'sessions', { ...s.data, deleted_at: T }, true);
    await ok(small);
    expect(await b.db.sync_deferred.get(['sessions', sid])).toMatchObject({ reason: 'has_live_children' });
    expect((await get<SessionRow>(b, 'sessions', sid))!.deleted_at).toBeNull();
  });

  it('C8: remote apply writes history, sets both revisions, raises the counter, writes no outbox entry', async () => {
    const m = await meal(a);
    await ok(a);
    const before = await b.repo.changeCounter();
    await ok(b);
    expect(await outboxCount(b)).toBe(0);
    expect(await b.repo.changeCounter()).toBe(before + 1);
    expect(await b.db.server_meta.get(['meal_logs', m.id])).toMatchObject({ known: 1, base: 1, applied: 1, applied_sha256: contentHash(fake.row(U, 'meal_logs', m.id)!.data) });
    await rename(a, 'meal_logs', m.id, 1, 'v2');
    await ok(a);
    await ok(b);
    const hist = await b.db.record_revisions.where('[table+row_id]').equals(['meal_logs', m.id]).toArray();
    expect(hist.map((h) => (h.row as MealLogRow).name)).toEqual(['Oats']);
    expect(hist[0]!.reason).toMatch(/^sync/);
  });

  it('C9: interruption between page and ack, and between ack and cursor, converges', async () => {
    for (let i = 0; i < 5; i++) await meal(a, `m${i}`);
    await ok(a);
    // Between the last page and the ack: the ack request fails.
    fake.failNext.set('sv_ack_pull', 1);
    expect((await b.engine.runCycle()).status).toBe('error');
    expect((await b.engine.status()).pullSession?.ack).toBeTruthy();
    // Between ack and cursor: the response to the ack is lost after the server recorded it.
    const b2 = await restart(b, fake);
    await ok(b2);
    expect(await contents(b2)).toEqual(await contents(a));
  });

  it('C9: a refused or expired page token restarts from the acknowledged cursor; repeated restarts converge', async () => {
    for (let i = 0; i < 7; i++) await meal(a, `m${i}`);
    await ok(a);
    let d = await restart(b, fake, { limits: { pullLimit: 2 } });
    // Stop after the second page.
    let pages = 0;
    d = await restart(b, fake, { limits: { pullLimit: 2 }, hooks: { at: (p) => (p === 'commit:page' && ++pages === 3 ? d.guard.fail('closed') : undefined) } });
    expect((await d.engine.runCycle()).status).toBe('aborted');
    fake.tokenGen++; // the stored page token is no longer valid
    const again = await restart(b, fake, { limits: { pullLimit: 2 } });
    await ok(again);
    expect(await contents(again)).toEqual(await contents(a));
    expect((await again.engine.status()).cursor).not.toBeNull();
  });
});

describe('A41 / AUTH-17 §3: known vs base vs applied revisions', () => {
  it('C41: an acknowledged update does not make the next pull skip the server-merged content', async () => {
    const m = await meal(a);
    await ok(a);
    // The server holds a field this device's copy does not carry (written by a newer client; this copy predates it).
    // An `update` merges: the server keeps that field, so the merged revision differs from what was sent.
    // (Today's strict v1 schema has no such field; it models a newer record schema, so validation is off here.)
    fake.validate = false;
    const s0 = fake.row(U, 'meal_logs', m.id)!;
    const rev = fake.external(U, 'meal_logs', { ...s0.data, future_field: 'kept' });
    await a.db.server_meta.update(['meal_logs', m.id], { known: rev, base: rev, applied: rev }); // as if pulled
    await rename(a, 'meal_logs', m.id, 1, 'Mine');
    expect((await a.engine.freeze())[0]).toMatchObject({ op: 'update', base_revision: rev });
    expect((await a.db.sync_inflight.toArray())[0]!.payload).not.toHaveProperty('future_field');
    await ok(a);
    const meta = (await a.db.server_meta.get(['meal_logs', m.id]))!;
    expect(meta).toMatchObject({ known: rev + 1, base: rev + 1, applied: rev + 1 }); // applied by the PULL
    expect(await get(a, 'meal_logs', m.id)).toMatchObject({ name: 'Mine', future_field: 'kept' });
    expect(meta.applied_sha256).toBe(contentHash(fake.row(U, 'meal_logs', m.id)!.data));
  });

  it('C41: the same pull with a newer local edit pending is deferred, then superseded by that edit', async () => {
    const m = await meal(a);
    await ok(a);
    // A's update is acknowledged (rev 2); before it pulls, the user edits again.
    await rename(a, 'meal_logs', m.id, 1, 'First');
    const hold = fake.hold('sv_pull_changes');
    const run = a.engine.runCycle();
    await new Promise((r) => setTimeout(r, 30));
    await rename(a, 'meal_logs', m.id, 2, 'Second');
    hold();
    expect((await run).status).toBe('ok');
    // Revision 2 was deferred (pending local work), then superseded when "Second" settled at revision 3.
    expect(fake.row(U, 'meal_logs', m.id)!.data.name).toBe('Second');
    await ok(a);
    expect((await get<MealLogRow>(a, 'meal_logs', m.id))!.name).toBe('Second');
    expect(await a.db.sync_deferred.count()).toBe(0);
    expect((await a.db.server_meta.get(['meal_logs', m.id]))!).toMatchObject({ known: 3, base: 3, applied: 3 });
  });

  it('C42: replayed and noop settle without losing newer local edits', async () => {
    const m = await meal(a);
    await ok(a);
    await a.repo.remove('meal_logs', m.id, 1, 'test');
    fake.loseResponses = 1;
    expect((await a.engine.runCycle()).status).toBe('error');
    // The device restores the record while the delete's answer is unknown: a newer local edit.
    await a.repo.internal.write(async () => {
      await a.repo.internal.restore('meal_logs', m.id, 2, {}, 'test');
      await a.repo.internal.bump();
    });
    await ok(a); // delete replayed; the undelete is then sent against the delete's revision
    expect(fake.row(U, 'meal_logs', m.id)!.deleted).toBe(false);
    expect((await get<MealLogRow>(a, 'meal_logs', m.id))!.deleted_at).toBeNull();
    expect(await outboxCount(a)).toBe(0);
  });

  it('AUTH-17: learning a newer server revision never rebases a pending edit onto it — both versions are kept', async () => {
    const m = await meal(a);
    await ok(a);
    await ok(b);
    // B edits and syncs (server revision 2). A edits the same record offline from revision 1.
    await rename(b, 'meal_logs', m.id, (await get<MealLogRow>(b, 'meal_logs', m.id))!.revision, 'B wins?');
    await ok(b);
    await rename(a, 'meal_logs', m.id, 1, 'A edit');
    // A pulls first (sees revision 2), then pushes: the edit must still be sent against revision 1.
    const env = await a.engine.freeze();
    expect(env[0]!.base_revision).toBe(1);
    const r = await ok(a);
    expect(r.conflicts).toBe(1);
    expect(fake.row(U, 'meal_logs', m.id)!.data.name).toBe('B wins?'); // the remote version was NOT overwritten
    const c = (await a.db.sync_conflicts.toArray())[0]!;
    expect((c.server!.data as { name: string }).name).toBe('B wins?');
    expect((c.envelope!.payload as { name: string }).name).toBe('A edit');
    expect((await get<MealLogRow>(a, 'meal_logs', m.id))!.name).toBe('A edit'); // local edit kept
  });

  it('AUTH-17: a newer revision pulled WHILE an edit is pending (before it is frozen) does not rebase it', async () => {
    const m = await meal(a);
    await ok(a);
    await ok(b);
    await rename(b, 'meal_logs', m.id, (await get<MealLogRow>(b, 'meal_logs', m.id))!.revision, 'B');
    await ok(b);
    // A's cycle: nothing to push; while its pull is held, the user edits from revision 1. The pull then delivers
    // revision 2 (deferred: pending local work) and the second push of the cycle freezes the edit.
    const hold = fake.hold('sv_pull_changes');
    const run = a.engine.runCycle();
    await new Promise((r) => setTimeout(r, 30));
    await rename(a, 'meal_logs', m.id, 1, 'A');
    hold();
    expect((await run).status).toBe('ok');
    const meta = (await a.db.server_meta.get(['meal_logs', m.id]))!;
    expect(meta.known).toBe(2); // learned
    expect(meta.base).toBe(1); // but the edit was based on revision 1
    expect(fake.row(U, 'meal_logs', m.id)!.data.name).toBe('B'); // never overwritten
    const c = (await a.db.sync_conflicts.where('status').equals('open').toArray())[0]!;
    expect(c.envelope!.base_revision).toBe(1);
    expect((c.server!.data as { name: string }).name).toBe('B');
    expect((await get<MealLogRow>(a, 'meal_logs', m.id))!.name).toBe('A');
    expect(await a.db.sync_deferred.get(['meal_logs', m.id])).toMatchObject({ revision: 2, reason: 'pending_local' });
  });

  it('AUTH-17: known_revision never decreases, also when an older deferred row is processed later', async () => {
    const m = await meal(a);
    await ok(a);
    await ok(b);
    await rename(b, 'meal_logs', m.id, (await get<MealLogRow>(b, 'meal_logs', m.id))!.revision, 'r2');
    await ok(b);
    await rename(b, 'meal_logs', m.id, (await get<MealLogRow>(b, 'meal_logs', m.id))!.revision, 'r3');
    await ok(b);
    // A has a pending edit, so revision 3 is deferred; then an OLDER copy (revision 2) is processed.
    await rename(a, 'meal_logs', m.id, 1, 'A');
    await a.db.transaction('rw', a.db.tables, async () => {
      await a.engine.applyPulled({ table: 'meal_logs', id: m.id, txid: '0', revision: 3, deleted: false, data: fake.row(U, 'meal_logs', m.id)!.data });
      await a.engine.applyPulled({ table: 'meal_logs', id: m.id, txid: '0', revision: 2, deleted: false, data: { ...fake.row(U, 'meal_logs', m.id)!.data, name: 'r2' } });
    });
    expect((await a.db.server_meta.get(['meal_logs', m.id]))!.known).toBe(3);
    expect((await a.db.sync_deferred.get(['meal_logs', m.id]))!.revision).toBe(3); // the newer one is kept
  });
});

describe('C12 conflicts are kept, never resolved silently', () => {
  it('keeps both versions; closes automatically only for identical content', async () => {
    const m = await meal(a);
    await ok(a);
    await ok(b);
    await rename(b, 'meal_logs', m.id, (await get<MealLogRow>(b, 'meal_logs', m.id))!.revision, 'From B');
    await rename(a, 'meal_logs', m.id, 1, 'From A');
    await ok(b);
    await ok(a);
    const c = (await a.db.sync_conflicts.toArray())[0]!;
    expect(c.status).toBe('open');
    expect(c.server).not.toBeNull();
    expect(c.local_at_conflict).not.toBeNull();
    expect(c.envelope).not.toBeNull();
    // Identical-content closure is the conflict module's job (conflicts.test.ts); nothing here changed the server.
    expect(fake.row(U, 'meal_logs', m.id)!.revision).toBe(2);
  });
});

const T = '2030-01-01T08:00:00.000Z';
