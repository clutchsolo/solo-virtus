import { mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import type { EntityTableName, MealLogRow, SessionRow, SetRow } from '../src/data/db';
import { SYNCED_TABLES } from '../src/test/serverSchemas';
import { logicalDump } from '../src/data/dump';
import { newId } from '../src/data/ids';
import { freshProfileDb, seed } from '../src/data/testSupport';
import { previewConflict, resolveConflict } from '../src/sync/conflicts';
import { readSyncGen } from '../src/sync/context';
import { FaultyServer, compare, runConvergence, type ConvergenceEnv, type RoundReport, type SimDevice } from '../src/sync/convergenceKit';
import { SyncEngine, markInitialized } from '../src/sync/engine';
import { TestGuard, rows } from '../src/sync/testKit';
import { rpcServer } from '../src/sync/transport';
import { PROTOCOL, UserTx, admin, asUser, closeAll, envelope, makeAccount, readyDevice, rpc, type Account } from './helpers';

// M3c-1 against the REAL server (disposable CI stack): C5 (all M2 write paths through `update`), C22 (randomized
// convergence by content), C23 (account isolation), C24 (lossless ordering with concurrent pushes and a long
// transaction during pulls), C26 (deletion propagation, no resurrection, protected records), C29 (update_required),
// and the stage-1 resource measurements. The client engine runs in Node with an in-memory IndexedDB. Synthetic only.

afterAll(closeAll);

const T0 = '2030-01-01T08:00:00.000Z';
const rpcFor = (who: Account) => async (fn: string, args: Record<string, unknown>) => {
  const r = await rpc(who, fn, args);
  return r.status >= 400 ? { data: null, error: r.body } : { data: r.body, error: null };
};

type Dev = SimDevice & { engine: () => SyncEngine; guard: TestGuard };
async function dev(who: Account, name: string, first = false): Promise<Dev> {
  const deviceId = first ? await readyDevice(who, name) : newId();
  if (!first) await asUser(who, 'sv_register_device', PROTOCOL, deviceId, name);
  const { db, repo, profileId } = await freshProfileDb();
  await markInitialized(db, T0); // stage 1: the account was initialized empty (readyDevice); M3c-2 adds the real flow
  const d: Dev = {
    name,
    db,
    repo,
    ctx: Object.freeze({ profileId, boundUserId: who.id, sessionId: 's', epoch: 0, syncGen: await readSyncGen(db), deviceId }),
    server: new FaultyServer(rpcServer(rpcFor(who), deviceId)),
    guard: new TestGuard(),
    engine: () => new SyncEngine({ repo: d.repo, server: d.server, ctx: d.ctx, guard: d.guard }),
  };
  return d;
}
const ok = async (d: Dev) => {
  const r = await d.engine().runCycle();
  expect(r.status, JSON.stringify(r)).toBe('ok');
  return r as Extract<typeof r, { status: 'ok' }>;
};
/** Failed and conflicting changes with their reasons (record kinds and server reason codes only). */
const problems = async (d: Dev) => ({
  failed: (await d.db.sync_failed.toArray()).map((f) => `${f.table}:${f.envelope.op}:${f.reason}`),
  conflicts: (await d.db.sync_conflicts.where('status').equals('open').toArray()).map((c) => `${c.table}:${c.envelope?.op ?? 'pull'}:${c.reason}`),
});
async function serverRecords(who: Account): Promise<Map<string, { revision: number; deleted: boolean; data: Record<string, unknown> }>> {
  const out = new Map<string, { revision: number; deleted: boolean; data: Record<string, unknown> }>();
  for (const t of SYNCED_TABLES) {
    const r = await admin().query(`select id::text, revision::int, deleted, data from public.${t} where owner_id = $1`, [who.id]);
    for (const x of r.rows as { id: string; revision: number; deleted: boolean; data: Record<string, unknown> }[]) out.set(`${t}/${x.id}`, { revision: x.revision, deleted: x.deleted, data: x.data });
  }
  return out;
}
const env = (who: Account, devices: Dev[], pullLimit?: number): ConvergenceEnv => ({ devices, serverRecords: () => serverRecords(who), pullLimit });
const latest = async <T extends { revision: number }>(d: Dev, t: EntityTableName, id: string) => (await d.db.table(t).get(id)) as T;
const measurements: Record<string, unknown> = {};

describe('C5: every M2 write path is accepted by the real server', () => {
  it('insert, ordinary updates of every editable field, delete, undelete, replace', async () => {
    const A = await makeAccount('m3c1-c5');
    const d = await dev(A, 'c5', true);
    const p = await seed(d.repo, 'programs', { key: 'p1', name: 'P' });
    const s = await seed<SessionRow>(d.repo, 'sessions', rows.session());
    const se = await seed(d.repo, 'session_exercises', rows.sessionExercise(s.id));
    const st = await seed<SetRow>(d.repo, 'sets', rows.set(se.id));
    const m = await seed<MealLogRow>(d.repo, 'meal_logs', rows.meal());
    const pref = await seed(d.repo, 'preferences', { values: { density: 'comfortable' } });
    await ok(d);
    expect(await problems(d)).toEqual({ failed: [], conflicts: [] });
    await d.repo.update('programs', p.id, 1, { name: 'P2' }, 't');
    await d.repo.update('sessions', s.id, 1, { notes: 'n' } as never, 't');
    await d.repo.update('sets', st.id, 1, { done: true }, 't');
    await d.repo.update('meal_logs', m.id, 1, { name: 'M2' }, 't');
    await d.repo.update('preferences', pref.id, 1, { values: { density: 'compact' } } as never, 't');
    await ok(d);
    expect(await problems(d)).toEqual({ failed: [], conflicts: [] });
    const del = await d.repo.remove('meal_logs', m.id, 2, 't');
    await ok(d);
    await d.repo.internal.write(async () => {
      await d.repo.internal.restore('meal_logs', m.id, del.revision, {}, 't');
      await d.repo.internal.bump();
    });
    await d.repo.internal.write(async () => {
      await d.repo.internal.replace('programs', p.id, 2, { key: 'p1', name: 'Replaced' }, null, 't');
      await d.repo.internal.bump();
    });
    await ok(d);
    expect(await problems(d)).toEqual({ failed: [], conflicts: [] });
    expect(await d.db.sync_failed.count()).toBe(0);
    expect(await compare(env(A, [d]))).toEqual([]);
  });
});

describe('C22: convergence by content against the real server', () => {
  it('two devices, 25 seeded rounds with every fault; per-record content, revision and tombstone equal', async () => {
    const A = await makeAccount('m3c1-c22');
    const d1 = await dev(A, 'dev1', true);
    const d2 = await dev(A, 'dev2');
    const started = Date.now();
    const reports: RoundReport[] = await runConvergence(env(A, [d1, d2], 7), { seed: 2026, rounds: 25 });
    expect(reports).toHaveLength(25);
    expect(reports.reduce((s, x) => s + x.conflictsResolved, 0)).toBeGreaterThan(0);
    const last = reports.at(-1)!;
    measurements.c22 = { rounds: 25, devices: 2, records: last.records, requests: last.requests, bytesSent: last.bytesIn, bytesReceived: last.bytesOut, durationMs: Date.now() - started, conflictsResolved: reports.reduce((s, x) => s + x.conflictsResolved, 0), aborts: reports.reduce((s, x) => s + x.aborted, 0) };
  }, 900_000);
});

describe('C23: account isolation', () => {
  it('two accounts never see or affect each other; a forged device id is refused', async () => {
    const A = await makeAccount('m3c1-c23a');
    const B = await makeAccount('m3c1-c23b');
    const a = await dev(A, 'a', true);
    const b = await dev(B, 'b', true);
    const m = await seed<MealLogRow>(a.repo, 'meal_logs', rows.meal('Only A'));
    await ok(a);
    await ok(b);
    expect(await b.db.meal_logs.count()).toBe(0);
    // B writes a record with the SAME id: a separate record of B's account; A's is untouched.
    await seed(b.repo, 'meal_logs', { ...rows.meal('Only B'), id: m.id });
    await ok(b);
    await ok(a);
    expect((await latest<MealLogRow>(a, 'meal_logs', m.id)).name).toBe('Only A');
    expect((await serverRecords(A)).get(`meal_logs/${m.id}`)!.data.name).toBe('Only A');
    // B's token with A's device id: refused before anything happens.
    const forged = new SyncEngine({ repo: b.repo, server: rpcServer(rpcFor(B), a.ctx.deviceId), ctx: { ...b.ctx, deviceId: a.ctx.deviceId }, guard: new TestGuard() });
    await seed(b.repo, 'meal_logs', rows.meal('forged'));
    expect((await forged.runCycle()).status).toBe('error');
    expect((await serverRecords(A)).size).toBe(1);
  });
});

describe('C24: lossless ordering under concurrent pushes during pulls', () => {
  it('pushes between pages and a long transaction spanning the pull are all delivered, nothing skipped', async () => {
    const A = await makeAccount('m3c1-c24');
    const d1 = await dev(A, 'writer', true);
    const d2 = await dev(A, 'reader');
    for (let i = 0; i < 12; i++) await seed(d1.repo, 'meal_logs', rows.meal(`m${i}`));
    await ok(d1);
    // A transaction that started before the reader's pull and commits after its first page.
    const tx = await UserTx.begin(A);
    const late = await envelope('meal_logs', 'insert', { id: newId(), profile_id: newId(), owner_id: null, created_at: T0, updated_at: T0, revision: 1, deleted_at: null, schema_version: 1, source: 'manual', source_ref: null, ...rows.meal('late') }, null);
    await tx.call('sv_apply_changes', PROTOCOL, d1.ctx.deviceId, [late], null);
    let pages = 0;
    const reader = new SyncEngine({
      repo: d2.repo,
      server: d2.server,
      ctx: d2.ctx,
      guard: d2.guard,
      limits: { pullLimit: 3 },
      hooks: {
        at: async (pt) => {
          if (pt !== 'commit:page') return;
          pages++;
          if (pages === 1) {
            for (let i = 0; i < 3; i++) await seed(d1.repo, 'meal_logs', rows.meal(`during ${i}`));
            await ok(d1); // a concurrent push between pages
            await tx.commit(); // the long transaction finishes mid-pull
          }
        },
      },
    });
    expect((await reader.runCycle()).status).toBe('ok');
    await ok(d2); // the next session delivers what the watermark held back
    await ok(d1);
    expect(await compare(env(A, [d1, d2]))).toEqual([]);
    expect((await d2.db.meal_logs.toArray()).some((m) => m.name === 'late')).toBe(true);
  });
});

describe('C26: deletion propagation, no resurrection, protected records', () => {
  it('tombstones propagate and never come back; a stale protected edit vs delete is held and asked', async () => {
    const A = await makeAccount('m3c1-c26');
    const d1 = await dev(A, 'd1', true);
    const d2 = await dev(A, 'd2');
    const m = await seed<MealLogRow>(d1.repo, 'meal_logs', rows.meal());
    const s = await seed<SessionRow>(d1.repo, 'sessions', rows.session());
    const se = await seed(d1.repo, 'session_exercises', rows.sessionExercise(s.id));
    const st = await seed<SetRow>(d1.repo, 'sets', rows.set(se.id));
    await ok(d1);
    await ok(d2);
    await d1.repo.remove('meal_logs', m.id, 1, 't');
    await d1.repo.remove('sets', st.id, 1, 't');
    await d2.repo.update('sets', st.id, (await latest<SetRow>(d2, 'sets', st.id)).revision, { done: true }, 't'); // concurrent edit
    await ok(d1);
    await ok(d2);
    expect((await latest<MealLogRow>(d2, 'meal_logs', m.id)).deleted_at).not.toBeNull(); // propagated
    const c = (await d2.db.sync_conflicts.where('status').equals('open').toArray())[0]!;
    expect(c.table).toBe('sets');
    expect((await latest<SetRow>(d2, 'sets', st.id)).deleted_at).toBeNull(); // held, not applied
    await resolveConflict(d2.engine(), c.id, 'restore', await previewConflict(d2.engine(), c.id));
    await ok(d2);
    await ok(d1);
    await ok(d2);
    expect(await compare(env(A, [d1, d2]))).toEqual([]);
    expect((await serverRecords(A)).get(`sets/${st.id}`)!.deleted).toBe(false); // the user chose to restore
    expect((await serverRecords(A)).get(`meal_logs/${m.id}`)!.deleted).toBe(true); // never resurrected
  });
});

describe('C29: update_required keeps all data and pending work', () => {
  it('a protocol the server no longer supports pauses sync; nothing is discarded; it resumes when supported again', async () => {
    const A = await makeAccount('m3c1-c29');
    const d = await dev(A, 'd', true);
    await seed(d.repo, 'meal_logs', rows.meal());
    const before = await logicalDump(d.db);
    try {
      await admin().query('update private.protocol set current_version = 2, min_supported = 2');
      expect(await d.engine().runCycle()).toMatchObject({ status: 'error', kind: 'update_required' });
      const after = await logicalDump(d.db);
      for (const t of ['outbox', 'meal_logs', 'record_revisions']) expect(after[t], t).toBe(before[t]);
      expect(await d.db.outbox.count()).toBe(1);
      expect(await d.db.sync_inflight.count()).toBe(1); // frozen before the refused request, kept to be resent
      expect((await d.engine().status()).pausedReason).toBe('update_required');
    } finally {
      await admin().query('update private.protocol set min_supported = 1, current_version = 1');
    }
    // Automatic cycles stay paused; a manual "Sync now" tries again and, the server accepting again, uploads.
    expect((await d.engine().runCycle()).status).toBe('paused');
    expect((await d.engine().runCycle({ retryPaused: true })).status).toBe('ok');
    expect(await d.db.outbox.count()).toBe(0);
  });
});

describe('stage-1 resource measurements (A46; full Profile A measurements are M3c-2, C28/C49)', () => {
  it('an empty poll, a typical day of logging, and local sync-state growth', async () => {
    const A = await makeAccount('m3c1-resources');
    const d1 = await dev(A, 'd1', true);
    const d2 = await dev(A, 'd2');
    await ok(d1);
    await ok(d2);
    const snap = (d: Dev) => ({ calls: d.server.calls, bytesIn: d.server.bytesIn, bytesOut: d.server.bytesOut });
    const delta = (a: ReturnType<typeof snap>, b: ReturnType<typeof snap>) => ({ requests: b.calls - a.calls, bytesSent: b.bytesIn - a.bytesIn, bytesReceived: b.bytesOut - a.bytesOut });
    let s0 = snap(d1);
    let t = Date.now();
    await ok(d1);
    const emptyPoll = { ...delta(s0, snap(d1)), durationMs: Date.now() - t };
    // A typical day: one session with 6 exercises × 4 sets, 4 meals, 1 bodyweight (synthetic).
    const sess = await seed<SessionRow>(d1.repo, 'sessions', rows.session());
    for (let e = 0; e < 6; e++) {
      const se = await seed(d1.repo, 'session_exercises', { ...rows.sessionExercise(sess.id), order: e + 1 });
      for (let k = 1; k <= 4; k++) await seed(d1.repo, 'sets', rows.set(se.id, k));
    }
    for (let i = 0; i < 4; i++) await seed(d1.repo, 'meal_logs', rows.meal(`meal ${i}`));
    await seed(d1.repo, 'bodyweights', rows.bodyweight());
    s0 = snap(d1);
    t = Date.now();
    await ok(d1);
    const dayUpload = { records: 36, ...delta(s0, snap(d1)), durationMs: Date.now() - t };
    const r0 = snap(d2);
    t = Date.now();
    await ok(d2);
    const dayDownload = { records: 36, ...delta(r0, snap(d2)), durationMs: Date.now() - t };
    const dump = await logicalDump(d2.db);
    const syncBytes = Object.fromEntries(['server_meta', 'sync_state', 'sync_inflight', 'sync_conflicts', 'sync_deferred', 'sync_failed'].map((k) => [k, (dump[k] ?? '').length]));
    const db = await admin().query(
      `select (select count(*) from private.processed_ops where owner_id = $1)::int as processed_ops,
              (select pg_total_relation_size('private.processed_ops'))::bigint as processed_ops_relation_bytes,
              (select pg_database_size(current_database()))::bigint as database_bytes`,
      [A.id],
    );
    Object.assign(measurements, {
      emptyPoll,
      emptyPollPerDay: { polls: 288, bytes: 288 * (emptyPoll.bytesSent + emptyPoll.bytesReceived) },
      dayUpload,
      dayDownload,
      localSyncStateCharsAfterDay: syncBytes,
      server: db.rows[0],
      note: 'Byte counts are JSON text of requests and responses as seen by the client (approximate wire size, excluding HTTP headers). Free plan: 500 MB database, 5 GB egress per month (re-verified 2026-12-14).',
    });
    expect(emptyPoll.requests).toBeLessThanOrEqual(2); // pull + ack
    mkdirSync('test-results', { recursive: true });
    writeFileSync('test-results/m3c1-resources.json', JSON.stringify(measurements, null, 2));
  });
});
