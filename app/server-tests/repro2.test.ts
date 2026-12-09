import 'fake-indexeddb/auto';
import type pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { newId } from '../src/data/ids';
import { PROTOCOL, admin, apply, asUser, closeAll, envelope, errorOf, makeAccount, readyDevice, snapshotDigest, type Account, type ApplyResponse, type Envelope } from './helpers';
import { make } from './rows';

// TEMPORARY reproduction of the AUTH-12 follow-up findings against the UNCORRECTED server (PR #8 at 0b53dad).
// Each test asserts the CORRECT behaviour and is expected to FAIL; removed once the corrections land.

afterAll(closeAll);
const later = (r: Record<string, unknown>, f: Record<string, unknown>) => ({ ...r, ...f, updated_at: '2030-01-05T08:00:00.000Z', revision: (r.revision as number) + 1 });

describe('F14a', () => {
  it('an upload during initialization that names no claim is refused (uploads must be bound to the current claim)', async () => {
    const B = await makeAccount('r2-bind');
    const d = newId();
    await asUser(B, 'sv_register_device', PROTOCOL, d, 'phone');
    await asUser(B, 'sv_begin_initial_upload', PROTOCOL, d, false);
    expect(await errorOf(apply(B, d, [await envelope('meal_logs', 'insert', make.meal(), null)]))).toMatch(/sv:/);
  });

  it('completion is refused when a record with the declared identity holds different content than the claimant uploaded', async () => {
    const B = await makeAccount('r2-content');
    const [d1, d2] = [newId(), newId()];
    await asUser(B, 'sv_register_device', PROTOCOL, d1, 'one');
    await asUser(B, 'sv_register_device', PROTOCOL, d2, 'two');
    await asUser(B, 'sv_begin_initial_upload', PROTOCOL, d1, false);
    const m = make.meal('d1 version');
    await apply(B, d1, [await envelope('meal_logs', 'insert', m, null)]);
    const take = await asUser<{ init_id: string }>(B, 'sv_begin_initial_upload', PROTOCOL, d2, true);
    const [r] = await apply(B, d2, [await envelope('meal_logs', 'insert', { ...m, name: 'd2 version' }, null)]);
    expect(r!.status).toBe('conflict'); // d2's content was NOT stored
    const snap = await snapshotDigest([{ table: 'meal_logs', id: m.id }]);
    const res = await asUser<{ status: string }>(B, 'sv_complete_initial_upload', PROTOCOL, d2, take.init_id, snap.count, snap.digest);
    expect(res.status).not.toBe('initialized');
  });

  it('a completion retry for a superseded claim is not acknowledged as initialized', async () => {
    const B = await makeAccount('r2-ack');
    const [d1, d2] = [newId(), newId()];
    await asUser(B, 'sv_register_device', PROTOCOL, d1, 'one');
    await asUser(B, 'sv_register_device', PROTOCOL, d2, 'two');
    const c1 = await asUser<{ init_id: string }>(B, 'sv_begin_initial_upload', PROTOCOL, d1, false);
    const c2 = await asUser<{ init_id: string }>(B, 'sv_begin_initial_upload', PROTOCOL, d2, true);
    const empty = await snapshotDigest([]);
    await asUser(B, 'sv_complete_initial_upload', PROTOCOL, d2, c2.init_id, empty.count, empty.digest);
    expect(await errorOf(asUser(B, 'sv_complete_initial_upload', PROTOCOL, d1, c1.init_id, empty.count, empty.digest))).toMatch(/stale/);
  });
});

describe('F13a / F18a', () => {
  async function future(fn: (c: pg.PoolClient, A: Account, dev: string, m: Record<string, unknown>) => Promise<void>) {
    const A = await makeAccount('r2-final');
    const dev = await readyDevice(A);
    const m = make.meal('stored');
    await apply(A, dev, [await envelope('meal_logs', 'insert', m, null)]);
    const c = await admin().connect();
    try {
      await c.query('begin');
      await c.query(`insert into private.row_schemas select table_name, 2,
                       jsonb_set(jsonb_set(schema, '{properties,schema_version,const}', '2'), '{properties,future_field}', '{"type":"string"}')
                     from private.row_schemas where table_name = 'meal_logs' and schema_version = 1`);
      await c.query(`update private.protocol set current_version = 2`);
      await c.query(`insert into private.protocol_versions values (2, '{1,2}')`);
      await fn(c, A, dev, m);
    } finally {
      await c.query('rollback');
      c.release();
    }
  }
  const call = async (c: pg.PoolClient, A: Account, dev: string, ops: Envelope[]) => {
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: A.id, role: 'authenticated' })]);
    await c.query('set local role authenticated');
    const r = ((await c.query('select public.sv_apply_changes($1, $2, $3) r', [PROTOCOL, dev, JSON.stringify(ops)])).rows[0].r as ApplyResponse).results;
    await c.query('reset role');
    return r;
  };

  it('an update whose merged record would exceed the record limit is refused', async () => {
    await future(async (c, A, dev, m) => {
      await c.query(`update public.meal_logs set data = data || jsonb_build_object('schema_version', 2, 'future_field', repeat('z', 1570000)) where owner_id = $1 and id = $2`, [A.id, m.id]);
      const [r] = await call(c, A, dev, [await envelope('meal_logs', 'update', { ...later(m, {}), revision: 2, name: 'a longer name that tips it over the limit' }, 2)]);
      expect(r!.status).toBe('rejected');
    });
  });

  it('a delete whose merged record violates the stored schema is refused', async () => {
    await future(async (c, A, dev, m) => {
      await c.query(`update public.meal_logs set data = data || '{"schema_version": 2, "future_field": 123}' where owner_id = $1 and id = $2`, [A.id, m.id]);
      const [r] = await call(c, A, dev, [await envelope('meal_logs', 'delete', { ...later(m, {}), revision: 2, deleted_at: '2030-01-06T00:00:00.000Z' }, 2)]);
      expect(r!.status).toBe('rejected');
    });
  });
});
