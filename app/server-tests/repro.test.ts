import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../src/data/ids';
import { PROTOCOL, admin, api, apply, asUser, closeAll, envelope, makeAccount, readyDevice, type Account, type ApplyResponse } from './helpers';
import { T0, first, make } from './rows';

// TEMPORARY reproduction of review findings F13–F18 against the UNCORRECTED server (AUTH-12 review of PR #8).
// Each test asserts the CORRECT behaviour, so each is expected to FAIL before the fixes. Removed after the
// failing CI run is recorded; the permanent tests (with the corrected API) replace it.

let A: Account, dev: string;
const later = (r: Record<string, unknown>, f: Record<string, unknown>) => ({ ...r, ...f, updated_at: '2030-01-05T08:00:00.000Z', revision: (r.revision as number) + 1 });
beforeAll(async () => {
  A = await makeAccount('repro');
  dev = await readyDevice(A);
});
afterAll(closeAll);

describe('F13: an old client must not replace a newer-schema record', () => {
  it('protocol-1 replace over a synthetic schema-2 record is refused', async () => {
    const m = make.meal('v1 meal');
    await apply(A, dev, [await envelope('meal_logs', 'insert', m, null)]);
    const c = await admin().connect();
    try {
      await c.query('begin');
      // A synthetic future: the server also understands meal_logs schema 2 (with one extra field).
      await c.query(`insert into private.row_schemas select table_name, 2, jsonb_set(jsonb_set(schema, '{properties,schema_version,const}', '2'), '{properties,future_field}', '{"type":"string"}') from private.row_schemas where table_name = 'meal_logs' and schema_version = 1`);
      await c.query(`update private.protocol set supported_schema_versions = '{1,2}'`);
      await c.query(`update public.meal_logs set data = data || '{"schema_version": 2, "future_field": "kept"}' where owner_id = $1 and id = $2`, [A.id, m.id]);
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: A.id, role: 'authenticated' })]);
      await c.query('set local role authenticated');
      const e = await envelope('meal_logs', 'replace', later(m, { name: 'old client overwrite' }), 2);
      const r = (await c.query('select public.sv_apply_changes($1, $2, $3) r', [PROTOCOL, dev, JSON.stringify([e])])).rows[0].r as ApplyResponse;
      expect(r.results[0]).toMatchObject({ status: 'rejected', reason: 'update_required' });
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});

describe('F14: an initial upload must not complete with unconfirmed records', () => {
  it('completion after uploading 1 of 3 snapshot records does not initialize the account', async () => {
    const B = await makeAccount('repro-init');
    const d1 = newId();
    await asUser(B, 'sv_register_device', PROTOCOL, d1, 'phone');
    await asUser(B, 'sv_begin_initial_upload', PROTOCOL, d1, false);
    await apply(B, d1, [await envelope('meal_logs', 'insert', make.meal('1 of 3'), null)]);
    await asUser(B, 'sv_complete_initial_upload', PROTOCOL, d1).catch(() => null);
    expect((await asUser<{ state: string }>(B, 'sv_account_status', PROTOCOL)).state).not.toBe('initialized');
  });
});

describe('F15: revoking an account must also stop direct reads', () => {
  it('a formerly allowed account with records reads nothing after revocation', async () => {
    const C = await makeAccount('repro-revoked');
    const d = await readyDevice(C);
    await apply(C, d, [await envelope('meal_logs', 'insert', make.meal('before revocation'), null)]);
    await admin().query('delete from private.allowed_accounts where user_id = $1', [C.id]);
    expect((await api(C, 'GET', 'meal_logs?select=id')).body).toEqual([]);
  });
});

describe('F16: the acknowledgement boundary is part of the envelope fingerprint', () => {
  it('reusing an op id with a different local_revision is refused', async () => {
    const e = await envelope('meal_logs', 'insert', make.meal('boundary'), null);
    await apply(A, dev, [e]);
    const [r] = await apply(A, dev, [{ ...e, local_revision: 99 }]);
    expect(r).toMatchObject({ status: 'rejected', reason: 'op_id_reused' });
  });
});

describe('F17: within one transaction, parents are delivered before children (and tombstones children-first)', () => {
  it('a session and its exercise written together arrive parent first', async () => {
    const B = await makeAccount('repro-order');
    const d = await readyDevice(B);
    const s = make.session('2030-04-01');
    const se = make.sessionExercise(s.id);
    await apply(B, d, [await envelope('sessions', 'insert', s, null), await envelope('session_exercises', 'insert', se, null)]);
    const page = await asUser<{ rows: { table: string }[] }>(B, 'sv_pull_changes', PROTOCOL, d, '0', null, 100);
    expect(page.rows.map((r) => r.table)).toEqual(['sessions', 'session_exercises']);
  });
});

describe('F18: pull responses are bounded in bytes, not only in rows', () => {
  it('twenty 300 KB records are not returned in one response', async () => {
    const B = await makeAccount('repro-bytes');
    const d = await readyDevice(B);
    const prog = await first('programs');
    const version = await first('program_versions');
    await apply(B, d, [await envelope('programs', 'insert', prog, null), await envelope('program_versions', 'insert', version, null)]);
    const big = { blob: 'x'.repeat(300_000) };
    for (let i = 0; i < 20; i++) {
      const s = make.session(`2030-05-${String(i + 1).padStart(2, '0')}`, { program_version_id: version.id, prescription_snapshot: { program_version_id: version.id, content_sha256: version.content_sha256, created_at: T0, resolution: big } });
      const [r] = await apply(B, d, [await envelope('sessions', 'insert', s, null)]);
      expect(r!.status).toBe('applied');
    }
    const page = await asUser(B, 'sv_pull_changes', PROTOCOL, d, '0', null, 1000);
    expect(JSON.stringify(page).length).toBeLessThan(4 * 1024 * 1024);
  });
});
