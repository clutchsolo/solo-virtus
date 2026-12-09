import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../src/data/ids';
import { PROTOCOL, admin, apply, asUser, closeAll, envelope, errorOf, makeAccount, readyDevice, type Account } from './helpers';
import { T0, first, make } from './rows';

// Mutation semantics: compare-and-set revisions, tombstones, explicit undelete, immutability, table update rules,
// audit history, initialization coordination (A32), idempotency (A26) and envelopes (A27).

let A: Account, dev: string;
const later = (r: Record<string, unknown>, fields: Record<string, unknown>) => ({ ...r, ...fields, updated_at: '2030-01-05T08:00:00.000Z', revision: (r.revision as number) + 1 });
beforeAll(async () => {
  A = await makeAccount('apply');
  dev = await readyDevice(A);
});
afterAll(closeAll);

describe('compare-and-set and conflicts', () => {
  it('insert → update → stale update conflicts with the current server row', async () => {
    const m = make.meal('Rice');
    expect((await apply(A, dev, [await envelope('meal_logs', 'insert', m, null)]))[0]).toMatchObject({ status: 'applied', revision: 1 });
    const m2 = later(m, { name: 'Rice and beans' });
    expect((await apply(A, dev, [await envelope('meal_logs', 'update', m2, 1)]))[0]).toMatchObject({ status: 'applied', revision: 2 });
    const stale = later(m, { name: 'Other device edit' });
    const [r] = await apply(A, dev, [await envelope('meal_logs', 'update', stale, 1)]);
    expect(r).toMatchObject({ status: 'conflict', reason: 'stale' });
    expect(r!.server_row).toMatchObject({ revision: 2, deleted: false, data: { name: 'Rice and beans' } });
  });

  it('an ordinary update may change only the allowed fields; unknown stored fields are kept (A33)', async () => {
    const m = make.meal('Toast');
    await apply(A, dev, [await envelope('meal_logs', 'insert', m, null)]);
    const [bad] = await apply(A, dev, [await envelope('meal_logs', 'update', later(m, { local_date: '2030-02-01' }), 1)]);
    expect(bad).toMatchObject({ status: 'rejected', reason: 'not_allowed' });
    // Simulate a field written by a newer client version, then an update from this (older) client.
    await admin().query(`update public.meal_logs set data = data || '{"future_field": 42}' where owner_id = $1 and id = $2`, [A.id, m.id]);
    const [ok] = await apply(A, dev, [await envelope('meal_logs', 'update', later(m, { name: 'Toast and jam' }), 2)]);
    expect(ok).toMatchObject({ status: 'applied' });
    const { rows } = await admin().query(`select data from public.meal_logs where owner_id = $1 and id = $2`, [A.id, m.id]);
    expect(rows[0].data).toMatchObject({ name: 'Toast and jam', future_field: 42 });
    // A whole-row replace from a client that doesn't know newer schema versions is refused.
    await admin().query(`update public.meal_logs set data = jsonb_set(data, '{schema_version}', '2') where owner_id = $1 and id = $2`, [A.id, m.id]);
    const cur = (await admin().query(`select revision from public.meal_logs where owner_id = $1 and id = $2`, [A.id, m.id])).rows[0].revision;
    const [rep] = await apply(A, dev, [await envelope('meal_logs', 'replace', later(m, { name: 'overwrite' }), Number(cur))]);
    expect(rep).toMatchObject({ status: 'rejected', reason: 'update_required' });
  });
});

describe('tombstones, no resurrection, explicit undelete', () => {
  it('a deleted record is never revived by insert, update or replace; only by an explicit undelete', async () => {
    const m = make.meal('Soup');
    await apply(A, dev, [await envelope('meal_logs', 'insert', m, null)]);
    const tomb = later(m, { deleted_at: '2030-01-05T08:00:00.000Z' });
    expect((await apply(A, dev, [await envelope('meal_logs', 'delete', tomb, 1)]))[0]).toMatchObject({ status: 'applied', revision: 2 });
    expect((await apply(A, dev, [await envelope('meal_logs', 'insert', m, null)]))[0]).toMatchObject({ status: 'conflict', reason: 'deleted' });
    expect((await apply(A, dev, [await envelope('meal_logs', 'update', later(m, { name: 'x' }), 2)]))[0]).toMatchObject({ status: 'conflict', reason: 'deleted' });
    expect((await apply(A, dev, [await envelope('meal_logs', 'replace', later(m, { name: 'x' }), 2)]))[0]).toMatchObject({ status: 'conflict', reason: 'deleted' });
    const back = { ...later(tomb, {}), deleted_at: null };
    expect((await apply(A, dev, [await envelope('meal_logs', 'undelete', back, 2)]))[0]).toMatchObject({ status: 'applied', revision: 3 });
  });

  it('a delete may only set deleted_at; a second delete is a no-op; tombstones for unknown records are kept', async () => {
    const m = make.meal('Pasta');
    await apply(A, dev, [await envelope('meal_logs', 'insert', m, null)]);
    const sneaky = later(m, { deleted_at: '2030-01-05T08:00:00.000Z', name: 'changed' });
    expect((await apply(A, dev, [await envelope('meal_logs', 'delete', sneaky, 1)]))[0]).toMatchObject({ status: 'rejected', reason: 'not_allowed' });
    const tomb = later(m, { deleted_at: '2030-01-05T08:00:00.000Z' });
    await apply(A, dev, [await envelope('meal_logs', 'delete', tomb, 1)]);
    expect((await apply(A, dev, [await envelope('meal_logs', 'delete', later(tomb, {}), 2)]))[0]).toMatchObject({ status: 'applied', noop: true });
    const ghost = { ...make.meal('never here'), deleted_at: T0 };
    expect((await apply(A, dev, [await envelope('meal_logs', 'delete', ghost, null)]))[0]).toMatchObject({ status: 'applied', revision: 1 });
  });

  it('parents with live children cannot be deleted; children cannot attach to deleted parents', async () => {
    const s = make.session('2030-01-03');
    const se = make.sessionExercise(s.id);
    const set = make.set(se.id);
    const r = await apply(A, dev, [await envelope('sessions', 'insert', s, null), await envelope('session_exercises', 'insert', se, null), await envelope('sets', 'insert', set, null)]);
    expect(r.map((x) => x.status)).toEqual(['applied', 'applied', 'applied']);
    expect((await apply(A, dev, [await envelope('session_exercises', 'delete', later(se, { deleted_at: T0 }), 1)]))[0]).toMatchObject({ status: 'conflict', reason: 'has_live_children' });
    expect((await apply(A, dev, [await envelope('sets', 'delete', later(set, { deleted_at: T0 }), 1)]))[0]!.status).toBe('applied');
    expect((await apply(A, dev, [await envelope('session_exercises', 'delete', later(se, { deleted_at: T0 }), 1)]))[0]!.status).toBe('applied');
    expect((await apply(A, dev, [await envelope('sets', 'insert', make.set(se.id, 2), null)]))[0]).toMatchObject({ status: 'conflict', reason: 'parent_deleted' });
    expect((await apply(A, dev, [await envelope('sets', 'undelete', { ...later(set, {}), revision: 3, deleted_at: null }, 2)]))[0]).toMatchObject({ status: 'conflict', reason: 'parent_deleted' });
  });
});

describe('immutability and audit history', () => {
  it('program versions and skill-stage records can never change; programs keep their key', async () => {
    const rows = [await first('programs'), await first('program_versions')];
    const r = await apply(A, dev, [await envelope('programs', 'insert', rows[0]!, null), await envelope('program_versions', 'insert', rows[1]!, null)]);
    expect(r.map((x) => x.status)).toEqual(['applied', 'applied']);
    expect((await apply(A, dev, [await envelope('program_versions', 'replace', later(rows[1]!, {}), 1)]))[0]).toMatchObject({ status: 'rejected', reason: 'immutable' });
    expect((await apply(A, dev, [await envelope('program_versions', 'delete', later(rows[1]!, { deleted_at: T0 }), 1)]))[0]).toMatchObject({ status: 'rejected', reason: 'not_allowed' });
    expect((await apply(A, dev, [await envelope('programs', 'delete', later(rows[0]!, { deleted_at: T0 }), 1)]))[0]).toMatchObject({ status: 'conflict', reason: 'has_live_children' });
    // Even the database owner can't bypass the triggers.
    expect(await errorOf(admin().query(`update public.program_versions set data = data where owner_id = $1`, [A.id]))).toMatch(/sv:immutable/);
    expect(await errorOf(admin().query(`delete from public.meal_logs where owner_id = $1`, [A.id]))).toMatch(/sv:immutable/);
  });

  it('a session prescription snapshot can never change; completed training records keep their history', async () => {
    const s = make.session('2030-01-04', { notes: 'first' });
    await apply(A, dev, [await envelope('sessions', 'insert', s, null)]);
    const [snap] = await apply(A, dev, [await envelope('sessions', 'replace', later(s, { program_version_id: newId(), prescription_snapshot: null }), 1)]);
    expect(snap).toMatchObject({ status: 'rejected' });
    expect((await apply(A, dev, [await envelope('sessions', 'update', later(s, { notes: 'second' }), 1)]))[0]!.status).toBe('applied');
    const { rows } = await admin().query(`select revision, data->>'notes' notes from private.row_history where owner_id = $1 and row_id = $2`, [A.id, s.id]);
    expect(rows).toEqual([{ revision: '1', notes: 'first' }]);
  });
});

describe('initialization coordination (A32) and request limits', () => {
  it('only one device can initialize an empty account; writes before initialization are refused', async () => {
    const B = await makeAccount('init');
    const d1 = newId();
    const d2 = newId();
    await asUser(B, 'sv_register_device', PROTOCOL, d1, 'phone');
    await asUser(B, 'sv_register_device', PROTOCOL, d2, 'laptop');
    expect(await errorOf(asUser(B, 'sv_apply_changes', PROTOCOL, d1, [await envelope('meal_logs', 'insert', make.meal(), null)]))).toMatch(/sv:not_initialized/);
    expect(await asUser(B, 'sv_begin_initial_upload', PROTOCOL, d1, false)).toMatchObject({ status: 'claimed' });
    expect(await asUser(B, 'sv_begin_initial_upload', PROTOCOL, d2, false)).toMatchObject({ status: 'in_progress_elsewhere', device_id: d1 });
    expect(await errorOf(asUser(B, 'sv_apply_changes', PROTOCOL, d2, [await envelope('meal_logs', 'insert', make.meal(), null)]))).toMatch(/sv:not_initialized/);
    expect((await apply(B, d1, [await envelope('meal_logs', 'insert', make.meal(), null)]))[0]!.status).toBe('applied');
    expect(await errorOf(asUser(B, 'sv_complete_initial_upload', PROTOCOL, d2))).toMatch(/sv:not_initializing/);
    expect(await asUser(B, 'sv_complete_initial_upload', PROTOCOL, d1)).toMatchObject({ status: 'initialized' });
    expect(await asUser(B, 'sv_begin_initial_upload', PROTOCOL, d2, false)).toMatchObject({ status: 'has_data' });
    expect(await asUser(B, 'sv_account_status', PROTOCOL)).toMatchObject({ state: 'initialized' });
  });

  it('an explicit take-over moves a stalled initialization to another device', async () => {
    const B = await makeAccount('takeover');
    const [d1, d2] = [newId(), newId()];
    await asUser(B, 'sv_register_device', PROTOCOL, d1, 'old');
    await asUser(B, 'sv_register_device', PROTOCOL, d2, 'new');
    await asUser(B, 'sv_begin_initial_upload', PROTOCOL, d1, false);
    expect(await asUser(B, 'sv_begin_initial_upload', PROTOCOL, d2, true)).toMatchObject({ status: 'claimed', taken_over: true });
    expect(await errorOf(asUser(B, 'sv_apply_changes', PROTOCOL, d1, [await envelope('meal_logs', 'insert', make.meal(), null)]))).toMatch(/sv:not_initialized/);
  });

  it('refuses empty, oversized and malformed requests', async () => {
    expect(await errorOf(asUser(A, 'sv_apply_changes', PROTOCOL, dev, []))).toMatch(/sv:invalid_request/);
    const many = await Promise.all(Array.from({ length: 501 }, () => envelope('meal_logs', 'insert', make.meal(), null)));
    expect(await errorOf(asUser(A, 'sv_apply_changes', PROTOCOL, dev, many))).toMatch(/sv:invalid_request/);
    const big = await envelope('meal_logs', 'insert', make.meal('x'.repeat(100)), null);
    const huge = Array.from({ length: 450 }, () => ({ ...big, op_id: newId(), pad: 'y'.repeat(5000) }));
    expect(await errorOf(asUser(A, 'sv_apply_changes', PROTOCOL, dev, huge))).toMatch(/sv:payload_too_large/);
    expect(await errorOf(asUser(A, 'sv_apply_changes', PROTOCOL, dev, [{ op_id: 'nope' }]))).toMatch(/sv:invalid_request/);
  });
});

describe('envelopes and idempotency (A26, A27)', () => {
  it('a replayed envelope returns the stored result and is not applied twice', async () => {
    const e = await envelope('meal_logs', 'insert', make.meal('Once'), null);
    const [r1] = await apply(A, dev, [e]);
    const [r2] = await apply(A, dev, [e]);
    expect(r1).toMatchObject({ status: 'applied', revision: 1 });
    expect(r2).toMatchObject({ status: 'applied', revision: 1, replayed: true });
    const { rows } = await admin().query(`select revision from public.meal_logs where owner_id = $1 and id = $2`, [A.id, e.row_id]);
    expect(rows[0].revision).toBe('1');
  });

  it('a reused op id with a different payload is refused; a wrong payload hash is refused', async () => {
    const e = await envelope('meal_logs', 'insert', make.meal('First'), null);
    await apply(A, dev, [e]);
    const other = await envelope('meal_logs', 'insert', make.meal('Different'), null, e.op_id);
    expect((await apply(A, dev, [other]))[0]).toMatchObject({ status: 'rejected', reason: 'op_id_reused' });
    const forged = { ...(await envelope('meal_logs', 'insert', make.meal('Hash'), null)), payload_hash: '0'.repeat(64) };
    expect((await apply(A, dev, [forged]))[0]).toMatchObject({ status: 'rejected', reason: 'payload_hash_mismatch' });
  });

  it('replay after delete and explicit undelete still returns the original result (records kept indefinitely)', async () => {
    const m = make.meal('Cycle');
    const ins = await envelope('meal_logs', 'insert', m, null);
    await apply(A, dev, [ins]);
    await apply(A, dev, [await envelope('meal_logs', 'delete', later(m, { deleted_at: T0 }), 1)]);
    await apply(A, dev, [await envelope('meal_logs', 'undelete', { ...later(m, {}), revision: 3 }, 2)]);
    // Age the idempotency record beyond the former 180-day idea: it is still honoured.
    await admin().query(`update private.processed_ops set created_at = now() - interval '400 days' where owner_id = $1 and op_id = $2`, [A.id, ins.op_id]);
    const [again] = await apply(A, dev, [ins]);
    expect(again).toMatchObject({ status: 'applied', revision: 1, replayed: true });
    const { rows } = await admin().query(`select revision, deleted from public.meal_logs where owner_id = $1 and id = $2`, [A.id, m.id]);
    expect(rows[0]).toEqual({ revision: '3', deleted: false });
  });

  it('a reinstalled device replaying an interrupted initial upload (same deterministic op ids) creates no duplicates', async () => {
    const B = await makeAccount('reinstall');
    const d1 = await readyDevice(B, 'before reinstall');
    const meals = [make.meal('a'), make.meal('b'), make.meal('c')];
    const ops = await Promise.all(meals.map((m) => envelope('meal_logs', 'insert', m, null, newId())));
    await apply(B, d1, ops.slice(0, 2)); // interrupted after two
    const d2 = newId();
    await asUser(B, 'sv_register_device', PROTOCOL, d2, 'after reinstall');
    const res = await apply(B, d2, ops);
    expect(res.map((r) => [r.status, r.replayed ?? false])).toEqual([['applied', true], ['applied', true], ['applied', false]]);
    expect((await admin().query(`select count(*)::int n from public.meal_logs where owner_id = $1`, [B.id])).rows[0].n).toBe(3);
  });
});
