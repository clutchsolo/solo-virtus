import 'fake-indexeddb/auto'; // before anything that loads Dexie
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, programId, programVersionId } from '../src/data/ids';
import { canonicalJson, sha256Hex } from '../src/domain/canonical';
import { parseProgram } from '../src/domain/program/schema';
import { PROTOCOL, UserTx, admin, api, apply, asUser, closeAll, envelope, envelopeHash, errorOf, makeAccount, readyDevice, rpc, snapshotDigest, type Account, type ApplyResponse, type Envelope, type Result } from './helpers';
import { T0, base, first, make } from './rows';

// Review findings F13–F18 on PR #8 (each was reproduced first against the uncorrected server: CI run 48389631216).

const later = (r: Record<string, unknown>, f: Record<string, unknown>) => ({ ...r, ...f, updated_at: '2030-01-05T08:00:00.000Z', revision: (r.revision as number) + 1 });
afterAll(closeAll);

/** Runs `fn` in ONE transaction that first installs a synthetic future (schema 2 for meal_logs, protocol 2) and is
 *  always rolled back, so no other test ever sees it. `as(who)` switches to that account; `asAdmin()` switches back. */
async function inSyntheticFuture(fn: (c: pg.PoolClient, as: (who: Account) => Promise<void>, asAdmin: () => Promise<void>) => Promise<void>) {
  const c = await admin().connect();
  try {
    await c.query('begin');
    await c.query(`insert into private.row_schemas select table_name, 2,
                     jsonb_set(jsonb_set(jsonb_set(schema, '{properties,schema_version,const}', '2'), '{properties,future_field}', '{"type":"string"}'),
                               '{required}', (schema->'required') || '["future_field"]')
                   from private.row_schemas where table_name = 'meal_logs' and schema_version = 1`);
    await c.query(`update private.protocol set current_version = 2`);
    await c.query(`insert into private.protocol_versions values (2, '{1,2}')`);
    const as = async (who: Account) => {
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: who.id, role: 'authenticated' })]);
      await c.query('set local role authenticated');
    };
    await fn(c, as, async () => void (await c.query('reset role')));
  } finally {
    await c.query('rollback');
    c.release();
  }
}
const call = async (c: pg.PoolClient, protocol: number, dev: string, ops: Envelope[]) =>
  ((await c.query('select public.sv_apply_changes($1, $2, $3) r', [protocol, dev, JSON.stringify(ops)])).rows[0].r as ApplyResponse).results;

describe('F13: record schema versions are a client capability', () => {
  let A: Account, dev: string;
  beforeAll(async () => {
    A = await makeAccount('f13');
    dev = await readyDevice(A);
  });

  it('an older client can not replace, restore, downgrade or insert newer-schema records; partial updates keep unknown fields and are validated as merged', async () => {
    const m1 = make.meal('stays v2');
    const m2 = make.meal('tombstoned v2');
    const m3 = make.meal('bad merged');
    await apply(A, dev, await Promise.all([m1, m2, m3].map((m) => envelope('meal_logs', 'insert', m, null))));
    await inSyntheticFuture(async (c, as, asAdmin) => {
      // A newer client (protocol 2) rewrote these records in schema 2.
      const v2 = (m: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ ...later(m, {}), schema_version: 2, future_field: 'from v2', ...extra });
      await as(A);
      const up = await call(c, 2, dev, [await envelope('meal_logs', 'replace', v2(m1), 1), await envelope('meal_logs', 'replace', v2(m2), 1), await envelope('meal_logs', 'replace', v2(m3), 1)]);
      expect(up.map((r) => r.status)).toEqual(['applied', 'applied', 'applied']);
      expect((await call(c, 2, dev, [await envelope('meal_logs', 'delete', { ...v2(m2), revision: 3, deleted_at: T0 }, 2)]))[0]!.status).toBe('applied');

      // Protocol-1 client: whole-record replace and restore are refused (update required); nothing changes.
      const [rep] = await call(c, PROTOCOL, dev, [await envelope('meal_logs', 'replace', { ...later(m1, {}), revision: 3, name: 'old overwrite' }, 2)]);
      expect(rep).toMatchObject({ status: 'rejected', reason: 'update_required' });
      const [und] = await call(c, PROTOCOL, dev, [await envelope('meal_logs', 'undelete', { ...later(m2, {}), revision: 4 }, 3)]);
      expect(und).toMatchObject({ status: 'rejected', reason: 'update_required' });
      // ...and it can't create schema-2 records either.
      const [ins] = await call(c, PROTOCOL, dev, [await envelope('meal_logs', 'insert', { ...make.meal('v2 by old client'), schema_version: 2, future_field: 'x' }, null)]);
      expect(ins).toMatchObject({ status: 'rejected', reason: 'update_required' });

      // A partial update from protocol 1 keeps schema 2 and the unknown field.
      const [upd] = await call(c, PROTOCOL, dev, [await envelope('meal_logs', 'update', { ...later(m1, {}), revision: 3, name: 'renamed by old client' }, 2)]);
      expect(upd).toMatchObject({ status: 'applied' });
      // A delete from protocol 1 also merges (schema 2 and the field survive in the tombstone).
      const [del] = await call(c, PROTOCOL, dev, [await envelope('meal_logs', 'delete', { ...later(m1, {}), revision: 4, name: 'renamed by old client', deleted_at: T0 }, 3)]);
      expect(del).toMatchObject({ status: 'applied' });

      // Even a protocol-2 client can't downgrade a schema-2 record to schema 1.
      const [down] = await call(c, 2, dev, [await envelope('meal_logs', 'replace', { ...later(m3, {}), revision: 3 }, 2)]);
      expect(down).toMatchObject({ status: 'rejected', reason: 'schema_downgrade' });

      // The merged record is validated: a stored schema-2 record with an invalid field can't be updated into validity
      // silently, and an update can't produce an invalid record.
      await asAdmin();
      await c.query(`update public.meal_logs set data = data || '{"future_field": 123}' where owner_id = $1 and id = $2`, [A.id, m3.id]);
      await as(A);
      const [bad] = await call(c, PROTOCOL, dev, [await envelope('meal_logs', 'update', { ...later(m3, {}), revision: 3, name: 'x' }, 3)]);
      expect(bad).toMatchObject({ status: 'rejected', reason: 'invalid' });

      await asAdmin();
      const { rows } = await c.query(`select id::text, data from public.meal_logs where owner_id = $1 and id = any($2::uuid[])`, [A.id, [m1.id, m2.id]]);
      const byId = new Map(rows.map((r) => [r.id, r.data]));
      expect(byId.get(m1.id)).toMatchObject({ schema_version: 2, future_field: 'from v2', name: 'renamed by old client' });
      expect(byId.get(m1.id).deleted_at).not.toBeNull();
      expect(byId.get(m2.id)).toMatchObject({ schema_version: 2, future_field: 'from v2' });
      expect(byId.get(m2.id).deleted_at).not.toBeNull();
    });
  });

  it('an update-required rejection is not recorded as final: the same envelope applies once the client speaks the newer protocol', async () => {
    const m = make.meal('retry after upgrade');
    await apply(A, dev, [await envelope('meal_logs', 'insert', m, null)]);
    await inSyntheticFuture(async (c, as) => {
      await as(A);
      const v2 = { ...later(m, {}), schema_version: 2, future_field: 'v2' };
      await call(c, 2, dev, [await envelope('meal_logs', 'replace', v2, 1)]);
      const pending = await envelope('meal_logs', 'replace', { ...later(m, {}), revision: 3, name: 'kept pending' }, 2);
      expect((await call(c, PROTOCOL, dev, [pending]))[0]).toMatchObject({ status: 'rejected', reason: 'update_required' });
      // Refused only for update_required, the op id is not consumed: after the device updates, its pending change
      // can be sent again under the same id (here re-frozen with the schema-2 payload the updated client produces).
      const sameId = await envelope('meal_logs', 'replace', { ...later(m, {}), revision: 3, name: 'kept pending', schema_version: 2, future_field: 'v2' }, 2, pending.op_id);
      expect((await call(c, 2, dev, [sameId]))[0]).toMatchObject({ status: 'applied' });
    });
  });
});

describe('F14: initial upload claims, take-over and completion', () => {
  async function account(label: string) {
    const B = await makeAccount(label);
    const [d1, d2] = [newId(), newId()];
    await asUser(B, 'sv_register_device', PROTOCOL, d1, 'first device');
    await asUser(B, 'sv_register_device', PROTOCOL, d2, 'second device');
    return { B, d1, d2 };
  }
  type Begin = { status: string; init_id: string; generation: number; existing_rows: number; taken_over?: boolean };

  it('completion needs the exact declared snapshot; incomplete uploads stay initializing; a lost acknowledgement is harmless', async () => {
    const { B, d1 } = await account('f14-complete');
    const begin = await asUser<Begin>(B, 'sv_begin_initial_upload', PROTOCOL, d1, false);
    expect(begin).toMatchObject({ status: 'claimed', generation: 1, existing_rows: 0 });
    const meals = [make.meal('1'), make.meal('2'), make.meal('3')];
    const snap = await snapshotDigest(meals.map((m) => ({ table: 'meal_logs', row: m })));
    await apply(B, d1, [await envelope('meal_logs', 'insert', meals[0]!, null)], begin.init_id);
    expect(await asUser(B, 'sv_complete_initial_upload', PROTOCOL, d1, begin.init_id, snap.count, snap.digest)).toMatchObject({ status: 'incomplete', server_row_count: 1 });
    expect(await asUser(B, 'sv_account_status', PROTOCOL)).toMatchObject({ state: 'initializing' });
    // The same device resumes its claim (same init id) and finishes the upload.
    expect(await asUser<Begin>(B, 'sv_begin_initial_upload', PROTOCOL, d1, false)).toMatchObject({ status: 'resumed', init_id: begin.init_id, existing_rows: 1 });
    await apply(B, d1, await Promise.all(meals.slice(1).map((m) => envelope('meal_logs', 'insert', m, null))), begin.init_id);
    expect(await asUser(B, 'sv_complete_initial_upload', PROTOCOL, d1, begin.init_id, snap.count, snap.digest)).toMatchObject({ status: 'initialized', row_count: 3 });
    expect(await asUser(B, 'sv_complete_initial_upload', PROTOCOL, d1, begin.init_id, snap.count, snap.digest)).toMatchObject({ status: 'initialized' });
    expect(await asUser(B, 'sv_account_status', PROTOCOL)).toMatchObject({ state: 'initialized', row_count: 3, digest: snap.digest });
  });

  it('after an explicit take-over, the old claim can neither upload nor complete; accepted records are kept and must be reconciled', async () => {
    const { B, d1, d2 } = await account('f14-takeover');
    const first1 = await asUser<Begin>(B, 'sv_begin_initial_upload', PROTOCOL, d1, false);
    const fromD1 = [make.meal('d1 a'), make.meal('d1 b')];
    await apply(B, d1, await Promise.all(fromD1.map((m) => envelope('meal_logs', 'insert', m, null))), first1.init_id);
    // Without explicit take-over, the second device is told to wait.
    expect(await asUser<Begin>(B, 'sv_begin_initial_upload', PROTOCOL, d2, false)).toMatchObject({ status: 'in_progress_elsewhere', device_id: d1, existing_rows: 2 });
    const take = await asUser<Begin>(B, 'sv_begin_initial_upload', PROTOCOL, d2, true);
    expect(take).toMatchObject({ status: 'claimed', taken_over: true, generation: 2, existing_rows: 2 });
    expect(take.init_id).not.toBe(first1.init_id);
    // The stale claim: no more uploads, no completion.
    expect(await errorOf(apply(B, d1, [await envelope('meal_logs', 'insert', make.meal('late'), null)], first1.init_id))).toMatch(/sv:stale_initialization/);
    const d1snap = await snapshotDigest(fromD1.map((m) => ({ table: 'meal_logs', row: m })));
    expect(await errorOf(asUser(B, 'sv_complete_initial_upload', PROTOCOL, d1, first1.init_id, d1snap.count, d1snap.digest))).toMatch(/sv:stale_initialization/);
    // The new claimant uploads its own snapshot; declaring only that is incomplete (d1's records exist).
    const fromD2 = [make.meal('d2 a')];
    await apply(B, d2, [await envelope('meal_logs', 'insert', fromD2[0]!, null)], take.init_id);
    const own = await snapshotDigest(fromD2.map((m) => ({ table: 'meal_logs', row: m })));
    expect(await asUser(B, 'sv_complete_initial_upload', PROTOCOL, d2, take.init_id, own.count, own.digest)).toMatchObject({ status: 'incomplete', server_row_count: 3 });
    // Reconciliation: d2 downloads what already exists (a pull is allowed during initialization), merges, declares all.
    const page = await asUser<{ rows: { table: string; data: Record<string, unknown> }[] }>(B, 'sv_pull_changes', PROTOCOL, d2, '0', null, 1000);
    const all = await snapshotDigest(page.rows.map((r) => ({ table: r.table, row: r.data })));
    expect(all.count).toBe(3);
    expect(await asUser(B, 'sv_complete_initial_upload', PROTOCOL, d2, take.init_id, all.count, all.digest)).toMatchObject({ status: 'initialized', row_count: 3 });
  });

  it('completion waits for an in-flight upload of the claimant, so it never completes over an unconfirmed write', async () => {
    const { B, d1 } = await account('f14-race');
    const begin = await asUser<Begin>(B, 'sv_begin_initial_upload', PROTOCOL, d1, false);
    const m = make.meal('in flight');
    const upload = await UserTx.begin(B);
    await upload.call('sv_apply_changes', PROTOCOL, d1, [await envelope('meal_logs', 'insert', m, null)], begin.init_id);
    const snap = await snapshotDigest([{ table: 'meal_logs', row: m }]);
    const completing = await UserTx.begin(B);
    const pid = (await completing.client.query('select pg_backend_pid() p')).rows[0].p as number;
    const pending = completing.call('sv_complete_initial_upload', PROTOCOL, d1, begin.init_id, snap.count, snap.digest);
    for (let i = 0; i < 200; i++) {
      const { rows } = await admin().query(`select wait_event_type from pg_stat_activity where pid = $1`, [pid]);
      if (rows[0]?.wait_event_type === 'Lock') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect((await admin().query(`select wait_event_type from pg_stat_activity where pid = $1`, [pid])).rows[0].wait_event_type).toBe('Lock');
    await upload.commit();
    expect(await pending).toMatchObject({ status: 'initialized', row_count: 1 });
    await completing.commit();
  });
});

describe('F15: authorization is the same for direct reads and RPCs', () => {
  it('revoking an account stops its direct reads and every RPC, without touching other accounts', async () => {
    const [A, B] = await Promise.all([makeAccount('f15-a'), makeAccount('f15-b')]);
    const [da, db] = await Promise.all([readyDevice(A), readyDevice(B)]);
    await apply(A, da, [await envelope('meal_logs', 'insert', make.meal('A record'), null)]);
    await apply(B, db, [await envelope('meal_logs', 'insert', make.meal('B record'), null)]);
    expect(((await api(A, 'GET', 'meal_logs?select=id')).body as unknown[]).length).toBe(1);
    await admin().query('delete from private.allowed_accounts where user_id = $1', [A.id]);
    expect((await api(A, 'GET', 'meal_logs?select=id')).body).toEqual([]);
    for (const [fn, args] of [
      ['sv_register_device', [PROTOCOL, newId(), 'x']],
      ['sv_account_status', [PROTOCOL]],
      ['sv_begin_initial_upload', [PROTOCOL, da, false]],
      ['sv_complete_initial_upload', [PROTOCOL, da, newId(), 0, 'x']],
      ['sv_apply_changes', [PROTOCOL, da, [await envelope('meal_logs', 'insert', make.meal(), null)]]],
      ['sv_pull_changes', [PROTOCOL, da, '0', null, 10]],
      ['sv_ack_pull', [PROTOCOL, da, 'x']],
      ['sv_list_manifest', [PROTOCOL, 'meal_logs', null, 10]],
    ] as const) {
      expect(await errorOf(asUser(A, fn, ...args)), fn).toMatch(/sv:not_authorized/);
    }
    // B is unaffected; A's data is still stored (revocation is not deletion).
    expect(((await api(B, 'GET', 'meal_logs?select=id')).body as unknown[]).length).toBe(1);
    expect((await admin().query('select count(*)::int n from public.meal_logs where owner_id = $1', [A.id])).rows[0].n).toBe(1);
    // Restoring authorization restores access.
    await admin().query('insert into private.allowed_accounts (user_id) values ($1)', [A.id]);
    expect(((await api(A, 'GET', 'meal_logs?select=id')).body as unknown[]).length).toBe(1);
  });

  it('the policy helper reveals only the caller\'s own status and the allowlist stays private', async () => {
    const C = await makeAccount('f15-c', { allowed: false });
    const tx = await UserTx.begin(C);
    try {
      expect((await tx.client.query('select sv_auth.is_allowed() a')).rows[0].a).toBe(false);
      await expect(tx.client.query('select * from private.allowed_accounts')).rejects.toThrow(/permission denied/);
    } finally {
      await tx.rollback();
    }
    expect((await rpc(C, 'is_allowed', {})).status).not.toBe(200); // not exposed through the Data API
    const { rows } = await admin().query(`select has_function_privilege('anon', 'sv_auth.is_allowed()', 'execute') a, has_schema_privilege('anon', 'sv_auth', 'usage') u`);
    expect(rows[0]).toEqual({ a: false, u: false });
  });
});

describe('F16: the whole envelope, including its acknowledgement boundary, is fingerprinted', () => {
  let A: Account, dev: string;
  beforeAll(async () => {
    A = await makeAccount('f16');
    dev = await readyDevice(A);
  });

  it('identical retries return the identical stored result (only `replayed` and `server_row` may differ)', async () => {
    const m = make.meal('fingerprint');
    await apply(A, dev, [await envelope('meal_logs', 'insert', m, null)]);
    const stale = await envelope('meal_logs', 'update', later(m, { name: 'stale' }), 7);
    const [first1] = await apply(A, dev, [stale]);
    const [again] = await apply(A, dev, [stale]);
    const strip = (r: Result) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'replayed' && k !== 'server_row'));
    expect(first1).toMatchObject({ status: 'conflict', reason: 'stale', local_revision: 2 });
    expect(strip(again!)).toEqual(strip(first1!));
    expect(again!.replayed).toBe(true);
  });

  it('an altered local revision, an altered payload or a mismatching boundary is refused', async () => {
    const e = await envelope('meal_logs', 'insert', make.meal('boundary'), null);
    await apply(A, dev, [e]);
    expect((await apply(A, dev, [{ ...e, local_revision: 99 }]))[0]).toMatchObject({ status: 'rejected', reason: 'op_id_reused' });
    expect((await apply(A, dev, [await envelope('meal_logs', 'insert', { ...e.payload, name: 'changed' }, null, e.op_id)]))[0]).toMatchObject({ status: 'rejected', reason: 'op_id_reused' });
    // A correctly fingerprinted envelope whose boundary doesn't match its payload revision is invalid.
    const odd = await envelope('meal_logs', 'insert', make.meal('odd boundary'), null);
    const forged = { ...odd, local_revision: 5 };
    forged.payload_hash = await envelopeHash(forged);
    expect((await apply(A, dev, [forged]))[0]).toMatchObject({ status: 'rejected', reason: 'invalid' });
  });
});

describe('F17: dependency-aware pull contract', () => {
  type Row = { table: string; id: string; deleted: boolean; txid: string };
  async function pullAll(who: Account, dev: string, limit: number): Promise<Row[]> {
    const out: Row[] = [];
    let page = await asUser<{ rows: Row[]; next_page_token: string | null }>(who, 'sv_pull_changes', PROTOCOL, dev, '0', null, limit);
    out.push(...page.rows);
    while (page.next_page_token) {
      page = await asUser(who, 'sv_pull_changes', PROTOCOL, dev, null, page.next_page_token, limit);
      out.push(...page.rows);
    }
    return out;
  }

  it('within one transaction live records arrive parents first and tombstones children first, also across pages', async () => {
    const B = await makeAccount('f17-order');
    const d = await readyDevice(B);
    const s = make.session('2030-04-01');
    const se = make.sessionExercise(s.id);
    const set = make.set(se.id);
    // Sent children-last but inserted in one transaction; then deleted together in one transaction.
    await apply(B, d, [await envelope('sessions', 'insert', s, null), await envelope('session_exercises', 'insert', se, null), await envelope('sets', 'insert', set, null)]);
    const live = await pullAll(B, d, 1);
    expect(live.map((r) => r.table)).toEqual(['sessions', 'session_exercises', 'sets']);
    await apply(B, d, [
      await envelope('sets', 'delete', later(set, { deleted_at: T0 }), 1),
      await envelope('session_exercises', 'delete', later(se, { deleted_at: T0 }), 1),
      await envelope('sessions', 'delete', later(s, { deleted_at: T0 }), 1),
    ]);
    const gone = await pullAll(B, d, 2);
    expect(gone.map((r) => `${r.table}:${r.deleted}`)).toEqual(['sets:true', 'session_exercises:true', 'sessions:true']);
  });

  it('a parent changed after its child arrives later in the same session (the client must hold the child until then)', async () => {
    const B = await makeAccount('f17-later-parent');
    const d = await readyDevice(B);
    const s = make.session('2030-04-02', { notes: 'v1' });
    const se = make.sessionExercise(s.id);
    await apply(B, d, [await envelope('sessions', 'insert', s, null)]);
    await apply(B, d, [await envelope('session_exercises', 'insert', se, null)]);
    await apply(B, d, [await envelope('sessions', 'update', later(s, { notes: 'v2' }), 1)]);
    const rows = await pullAll(B, d, 1);
    expect(rows.map((r) => r.table)).toEqual(['session_exercises', 'sessions']); // child first: the parent's txid is newer
  });

  it('a tombstone whose parent the server never had is delivered (never dropped) for the client to retain', async () => {
    const B = await makeAccount('f17-orphan-tombstone');
    const d = await readyDevice(B);
    const ghost = { ...make.set('0193f000-0000-7000-8000-00000000beef'), deleted_at: T0 };
    expect((await apply(B, d, [await envelope('sets', 'delete', ghost, null)]))[0]!.status).toBe('applied');
    expect((await pullAll(B, d, 10)).map((r) => `${r.table}:${r.id}:${r.deleted}`)).toEqual([`sets:${ghost.id}:true`]);
  });
});

describe('F18: bounded responses', () => {
  async function versionRow(content: unknown) {
    const parsed = parseProgram(content);
    if (!parsed.ok) throw new Error(`fixture program invalid: ${parsed.issues[0]?.path} ${parsed.issues[0]?.message}`);
    const v = await first('program_versions');
    const sha = await sha256Hex(canonicalJson(parsed.program));
    return { ...v, content: parsed.program, content_sha256: sha, id: programVersionId(v.program_key as string, sha), program_id: programId(v.program_key as string) };
  }
  /** A valid program grown by cloning one exercise `nEx` times and its prescription `nRx` times (round-robin). */
  async function bigProgram(nEx: number, nRx = nEx) {
    const v = await first('program_versions');
    const c = structuredClone(v.content) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const pres = c.prescriptions.find((p: any) => !p.replaces && !p.skill && !p.effort_override); // eslint-disable-line @typescript-eslint/no-explicit-any
    const ex = c.exercises.find((e: any) => e.key === pres.exercise); // eslint-disable-line @typescript-eslint/no-explicit-any
    for (let i = 0; i < nEx; i++) {
      c.exercises.push({ ...structuredClone(ex), key: `clone-ex-${i}`, name: `Clone exercise number ${i} with a realistic descriptive name`, related: [] });
    }
    for (let i = 0; i < nRx; i++) {
      c.prescriptions.push({ ...structuredClone(pres), key: `clone-rx-${i}`, exercise: `clone-ex-${i % nEx}`, notes: 'Representative coaching note '.repeat(4) });
    }
    return versionRow(c);
  }

  it('a large valid program (1,500 extra exercises and prescriptions) is accepted and transferable; a schema-maximum program is refused cleanly', async () => {
    const B = await makeAccount('f18-program');
    const d = await readyDevice(B);
    await apply(B, d, [await envelope('programs', 'insert', await first('programs'), null)]);
    const large = await bigProgram(1500);
    const largeBytes = Buffer.byteLength(JSON.stringify(large));
    const [ok] = await apply(B, d, [await envelope('program_versions', 'insert', large, null)]);
    expect(ok, `size ${largeBytes}`).toMatchObject({ status: 'applied' });
    const page = await asUser<{ rows: { table: string }[]; page_bytes: number }>(B, 'sv_pull_changes', PROTOCOL, d, '0', null, 1000);
    expect(page.rows.some((r) => r.table === 'program_versions')).toBe(true);
    const max = await bigProgram(1990, 4980); // near the schema maxima: 2,000 exercises and 5,000 prescriptions
    const maxBytes = Buffer.byteLength(JSON.stringify(max));
    const [res] = await apply(B, d, [await envelope('program_versions', 'insert', max, null)]).catch(async (e: Error) => [{ status: 'error', message: e.message } as unknown as Result]);
    console.log(`F18-PROGRAM-SIZES ${JSON.stringify({ large_1500_bytes: largeBytes, near_schema_max_bytes: maxBytes, near_schema_max_result: res })}`);
    if (maxBytes > 1572864) expect(JSON.stringify(res)).toMatch(/too_large|payload_too_large/);
    else expect(res!.status).toBe('applied');
  });

  it('pages stop at the byte budget, deliver every record exactly once, and never exceed budget + one record', async () => {
    const B = await makeAccount('f18-pages');
    const d = await readyDevice(B);
    const prog = await first('programs');
    const version = await first('program_versions');
    await apply(B, d, [await envelope('programs', 'insert', prog, null), await envelope('program_versions', 'insert', version, null)]);
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) {
      const s = make.session(`2030-05-${String(i + 1).padStart(2, '0')}`, { program_version_id: version.id, prescription_snapshot: { program_version_id: version.id, content_sha256: version.content_sha256, created_at: T0, resolution: { blob: 'x'.repeat(300_000) } } });
      ids.push(s.id);
      expect((await apply(B, d, [await envelope('sessions', 'insert', s, null)]))[0]!.status).toBe('applied');
    }
    const seen: string[] = [];
    const sizes: number[] = [];
    let page = await asUser<{ rows: { id: string; table: string }[]; next_page_token: string | null; page_bytes: number }>(B, 'sv_pull_changes', PROTOCOL, d, '0', null, 1000);
    for (;;) {
      seen.push(...page.rows.filter((r) => r.table === 'sessions').map((r) => r.id));
      sizes.push(Buffer.byteLength(JSON.stringify(page)));
      expect(page.page_bytes).toBeLessThanOrEqual(2097152 + 1572864);
      if (!page.next_page_token) break;
      page = await asUser(B, 'sv_pull_changes', PROTOCOL, d, null, page.next_page_token, 1000);
    }
    expect(seen.sort()).toEqual(ids.sort());
    expect(sizes.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...sizes)).toBeLessThan(4 * 1024 * 1024);
    console.log(`F18-PAGES ${JSON.stringify({ pages: sizes.length, largest_response_bytes: Math.max(...sizes) })}`);
  });

  it('an oversized record (only possible by bypassing the RPCs) is reported, not skipped, and the cursor cannot move past it', async () => {
    const B = await makeAccount('f18-oversized');
    const d = await readyDevice(B);
    const huge = base({ values: { blob: 'y'.repeat(1_700_000) } });
    await admin().query('insert into public.preferences (owner_id, id, data) values ($1, $2, $3)', [B.id, huge.id, JSON.stringify(huge)]);
    expect(await errorOf(asUser(B, 'sv_pull_changes', PROTOCOL, d, '0', null, 100))).toMatch(/sv:record_too_large: preferences\//);
    // Through the RPC the same record is refused at write time.
    const C = await makeAccount('f18-oversized-rpc');
    const dc = await readyDevice(C);
    const [single] = await apply(C, dc, [await envelope('preferences', 'insert', base({ values: { blob: 'y'.repeat(1_600_000) } }), null)]);
    expect(single).toMatchObject({ status: 'rejected', reason: 'too_large' });
    expect(await errorOf(apply(C, dc, [await envelope('preferences', 'insert', base({ values: { blob: 'y'.repeat(2_200_000) } }), null)]))).toMatch(/sv:payload_too_large/);
  });
});
