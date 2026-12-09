import 'fake-indexeddb/auto'; // before anything that loads Dexie
import type pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { newId } from '../src/data/ids';
import { PROTOCOL, admin, apply, asUser, closeAll, envelope, errorOf, makeAccount, readyDevice, snapshotDigest, type Account, type ApplyResponse, type Envelope } from './helpers';
import { T0, first, make } from './rows';

// AUTH-12 follow-up findings F14a, F13a/F18a and F18b (reproduced first: see HANDOFF). Synthetic data only.

afterAll(closeAll);
const later = (r: Record<string, unknown>, f: Record<string, unknown>) => ({ ...r, ...f, updated_at: '2030-01-05T08:00:00.000Z', revision: (r.revision as number) + 1 });
type Claim = { status: string; init_id: string; generation: number; existing_rows: number };

async function twoDevices(label: string) {
  const B = await makeAccount(label);
  const [d1, d2] = [newId(), newId()];
  await asUser(B, 'sv_register_device', PROTOCOL, d1, 'first');
  await asUser(B, 'sv_register_device', PROTOCOL, d2, 'second');
  return { B, d1, d2 };
}
const claim = (B: Account, d: string, takeOver = false) => asUser<Claim>(B, 'sv_begin_initial_upload', PROTOCOL, d, takeOver);
const complete = (B: Account, d: string, initId: string, snap: { count: number; digest: string }) =>
  asUser<{ status: string; server_row_count?: number }>(B, 'sv_complete_initial_upload', PROTOCOL, d, initId, snap.count, snap.digest);

describe('F14a: initialization uploads are bound to the current claim; completion verifies contents', () => {
  it('uploads must name the current claim; ordinary sync must not; superseded claims are refused even from the same device', async () => {
    const { B, d1, d2 } = await twoDevices('f14a-bind');
    const a = await claim(B, d1);
    const meal = () => envelope('meal_logs', 'insert', make.meal(), null);
    expect(await errorOf(apply(B, d1, [await meal()]))).toMatch(/sv:not_initialized/); // no claim named
    expect((await apply(B, d1, [await meal()], a.init_id))[0]!.status).toBe('applied');
    const b = await claim(B, d2, true); // take-over
    const c = await claim(B, d1, true); // the first device claims again: a NEW claim
    expect(c.init_id).not.toBe(a.init_id);
    expect(c.generation).toBe(3);
    expect(await errorOf(apply(B, d1, [await meal()], a.init_id))).toMatch(/sv:stale_initialization/); // delayed upload of claim A
    expect(await errorOf(apply(B, d2, [await meal()], b.init_id))).toMatch(/sv:stale_initialization/);
    expect((await apply(B, d1, [await meal()], c.init_id))[0]!.status).toBe('applied');
    // The same device re-claiming without a take-over resumes the SAME claim.
    expect(await claim(B, d1)).toMatchObject({ status: 'resumed', init_id: c.init_id });
    // Previously accepted records are kept across take-overs (2 uploads).
    expect((await asUser<{ row_count: number }>(B, 'sv_account_status', PROTOCOL)).row_count).toBe(2);
  });

  it('a record with the declared identity but different contents keeps the account initializing until reconciled', async () => {
    const { B, d1, d2 } = await twoDevices('f14a-content');
    const a = await claim(B, d1);
    const m = make.meal('first device version');
    await apply(B, d1, [await envelope('meal_logs', 'insert', m, null)], a.init_id);
    const b = await claim(B, d2, true);
    const mine = { ...m, name: 'second device version' };
    const [r] = await apply(B, d2, [await envelope('meal_logs', 'insert', mine, null)], b.init_id);
    expect(r).toMatchObject({ status: 'conflict', reason: 'exists' }); // a rejected mutation: its content was not stored
    expect(await complete(B, d2, b.init_id, await snapshotDigest([{ table: 'meal_logs', row: mine }]))).toMatchObject({ status: 'incomplete', server_row_count: 1 });
    // Reconciliation: the device adopts the server's version (or uploads a change), then declares what it intends.
    expect(await complete(B, d2, b.init_id, await snapshotDigest([{ table: 'meal_logs', row: m }]))).toMatchObject({ status: 'initialized' });
  });

  it('a rejected (invalid) upload and an interrupted upload both keep the account initializing', async () => {
    const { B, d1 } = await twoDevices('f14a-rejected');
    const a = await claim(B, d1);
    const good = make.meal('good');
    const bad = { ...make.meal('bad'), local_date: '2030-02-30' };
    const res = await apply(B, d1, [await envelope('meal_logs', 'insert', good, null), await envelope('meal_logs', 'insert', bad, null)], a.init_id);
    expect(res.map((x) => x.status)).toEqual(['applied', 'rejected']);
    const intended = await snapshotDigest([{ table: 'meal_logs', row: good }, { table: 'meal_logs', row: bad }]);
    expect(await complete(B, d1, a.init_id, intended)).toMatchObject({ status: 'incomplete', server_row_count: 1 });
    // Interrupted: a third record not yet uploaded.
    const third = make.meal('third');
    const plan = await snapshotDigest([{ table: 'meal_logs', row: good }, { table: 'meal_logs', row: third }]);
    expect(await complete(B, d1, a.init_id, plan)).toMatchObject({ status: 'incomplete' });
    await apply(B, d1, [await envelope('meal_logs', 'insert', third, null)], a.init_id);
    expect(await complete(B, d1, a.init_id, plan)).toMatchObject({ status: 'initialized' });
  });

  it('a lost completion acknowledgement is answered only for the claim that completed', async () => {
    const { B, d1, d2 } = await twoDevices('f14a-ack');
    const a = await claim(B, d1);
    const b = await claim(B, d2, true);
    const empty = await snapshotDigest([]);
    expect(await complete(B, d2, b.init_id, empty)).toMatchObject({ status: 'initialized' });
    expect(await complete(B, d2, b.init_id, empty)).toMatchObject({ status: 'initialized' }); // lost-ack retry
    expect(await errorOf(complete(B, d1, a.init_id, empty))).toMatch(/sv:stale_initialization/); // superseded claim
    // After initialization, uploads naming a claim are stale; ordinary sync names none.
    expect(await errorOf(apply(B, d2, [await envelope('meal_logs', 'insert', make.meal(), null)], b.init_id))).toMatch(/sv:stale_initialization/);
    expect((await apply(B, d2, [await envelope('meal_logs', 'insert', make.meal(), null)]))[0]!.status).toBe('applied');
  });
});

describe('F13a / F18a: the final stored record is validated and size-checked on every write path', () => {
  async function future(fn: (c: pg.PoolClient, call: (ops: Envelope[]) => Promise<ApplyResponse['results']>, A: Account, m: Record<string, unknown>) => Promise<void>) {
    const A = await makeAccount('f13a');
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
      const call = async (ops: Envelope[]) => {
        await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: A.id, role: 'authenticated' })]);
        await c.query('set local role authenticated');
        const r = ((await c.query('select public.sv_apply_changes($1, $2, $3) r', [PROTOCOL, dev, JSON.stringify(ops)])).rows[0].r as ApplyResponse).results;
        await c.query('reset role');
        return r;
      };
      await fn(c, call, A, m);
    } finally {
      await c.query('rollback');
      c.release();
    }
  }
  const stored = async (c: pg.PoolClient, A: Account, m: Record<string, unknown>) =>
    (await c.query('select revision, data from public.meal_logs where owner_id = $1 and id = $2', [A.id, m.id])).rows[0];

  it('a valid small update whose merged record would exceed 1.5 MiB is refused; nothing changes', async () => {
    await future(async (c, call, A, m) => {
      await c.query(`update public.meal_logs set data = data || jsonb_build_object('schema_version', 2, 'future_field', repeat('z', 1572700)) where owner_id = $1 and id = $2`, [A.id, m.id]);
      const before = await stored(c, A, m);
      const [r] = await call([await envelope('meal_logs', 'update', { ...later(m, {}), revision: 2, name: 'a longer name that tips the stored record over the limit' }, Number(before.revision))]);
      expect(r).toMatchObject({ status: 'rejected', reason: 'too_large' });
      expect(await stored(c, A, m)).toEqual(before);
    });
  });

  it('a delete whose merged record would violate the stored schema is refused; nothing changes', async () => {
    await future(async (c, call, A, m) => {
      await c.query(`update public.meal_logs set data = data || '{"schema_version": 2, "future_field": 123}' where owner_id = $1 and id = $2`, [A.id, m.id]);
      const before = await stored(c, A, m);
      const [r] = await call([await envelope('meal_logs', 'delete', { ...later(m, {}), revision: 2, deleted_at: T0 }, Number(before.revision))]);
      expect(r).toMatchObject({ status: 'rejected', reason: 'invalid' });
      expect(await stored(c, A, m)).toEqual(before);
    });
  });

  it('valid merges still apply and keep the newer schema version and fields', async () => {
    await future(async (c, call, A, m) => {
      await c.query(`update public.meal_logs set data = data || '{"schema_version": 2, "future_field": "kept"}' where owner_id = $1 and id = $2`, [A.id, m.id]);
      const before = await stored(c, A, m);
      const [u] = await call([await envelope('meal_logs', 'update', { ...later(m, {}), revision: 2, name: 'renamed' }, Number(before.revision))]);
      expect(u!.status).toBe('applied');
      const [d] = await call([await envelope('meal_logs', 'delete', { ...later(m, {}), revision: 3, name: 'renamed', deleted_at: T0 }, Number(before.revision) + 1)]);
      expect(d!.status).toBe('applied');
      expect((await stored(c, A, m)).data).toMatchObject({ schema_version: 2, future_field: 'kept', name: 'renamed', deleted_at: T0 });
    });
  });
});

describe('F18b: pages are chosen from metadata; many large records paginate completely', () => {
  it('twelve 600 KB records: every page holds at most 2 MiB of records, and all arrive exactly once', async () => {
    const B = await makeAccount('f18b');
    const d = await readyDevice(B);
    const prog = await first('programs');
    const version = await first('program_versions');
    await apply(B, d, [await envelope('programs', 'insert', prog, null), await envelope('program_versions', 'insert', version, null)]);
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const s = make.session(`2030-06-${String(i + 1).padStart(2, '0')}`, { program_version_id: version.id, prescription_snapshot: { program_version_id: version.id, content_sha256: version.content_sha256, created_at: T0, resolution: { blob: 'x'.repeat(600_000) } } });
      ids.push(s.id);
      expect((await apply(B, d, [await envelope('sessions', 'insert', s, null)]))[0]!.status).toBe('applied');
    }
    const { rows: meta } = await admin().query('select max(data_bytes) m from public.sessions where owner_id = $1', [B.id]);
    expect(Number(meta[0].m)).toBeGreaterThan(600_000); // the stored size metadata the page choice uses
    const seen: string[] = [];
    const pageBytes: number[] = [];
    let page = await asUser<{ rows: { id: string; table: string }[]; next_page_token: string | null; page_bytes: number }>(B, 'sv_pull_changes', PROTOCOL, d, '0', null, 1000);
    for (;;) {
      seen.push(...page.rows.filter((r) => r.table === 'sessions').map((r) => r.id));
      pageBytes.push(page.page_bytes);
      expect(page.page_bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
      if (!page.next_page_token) break;
      page = await asUser(B, 'sv_pull_changes', PROTOCOL, d, null, page.next_page_token, 1000);
    }
    expect(seen.sort()).toEqual(ids.sort());
    expect(pageBytes.length).toBeGreaterThanOrEqual(4);
    console.log(`F18B-PAGES ${JSON.stringify({ pages: pageBytes.length, page_bytes: pageBytes })}`);
  });
});
