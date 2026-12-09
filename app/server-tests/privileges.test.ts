import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYNCED_TABLES } from '../src/test/serverSchemas';
import { PROTOCOL, admin, api, apply, asUser, closeAll, envelope, errorOf, makeAccount, readyDevice, rpc, type Account } from './helpers';
import { make } from './rows';

// A8, A28, A33: privileges, RLS, function grants, two authorized accounts + an unauthorized account + anonymous.

const RPCS = ['sv_register_device', 'sv_account_status', 'sv_begin_initial_upload', 'sv_complete_initial_upload', 'sv_apply_changes', 'sv_pull_changes', 'sv_ack_pull', 'sv_list_manifest'];

let A: Account, B: Account, C: Account, devA: string, devB: string;
beforeAll(async () => {
  [A, B, C] = await Promise.all([makeAccount('a'), makeAccount('b'), makeAccount('c', { allowed: false })]);
  devA = await readyDevice(A);
  devB = await readyDevice(B);
  // Each authorized account gets its own data, including the SAME deterministic program id (no collision).
  for (const [who, dev, meal] of [[A, devA, 'A-only meal'], [B, devB, 'B-only meal']] as const) {
    const r = await apply(who, dev, [await envelope('programs', 'insert', make.program('shared-key'), null), await envelope('meal_logs', 'insert', make.meal(meal), null)]);
    expect(r.map((x) => x.status)).toEqual(['applied', 'applied']);
  }
});
afterAll(closeAll);

describe('catalog: RLS, grants and function security', () => {
  it('every synced table has RLS enabled and forced, and API roles can only SELECT (authenticated)', async () => {
    const { rows } = await admin().query(
      `select c.relname, c.relrowsecurity, c.relforcerowsecurity,
              has_table_privilege('anon', c.oid, 'select') as anon_select,
              has_table_privilege('authenticated', c.oid, 'select') as auth_select,
              has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update')
                or has_table_privilege('authenticated', c.oid, 'delete') or has_table_privilege('authenticated', c.oid, 'truncate') as auth_write,
              has_table_privilege('anon', c.oid, 'insert') or has_table_privilege('anon', c.oid, 'update')
                or has_table_privilege('anon', c.oid, 'delete') or has_table_privilege('anon', c.oid, 'truncate') as anon_write
       from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`,
    );
    expect(rows.map((r) => r.relname).sort()).toEqual([...SYNCED_TABLES].sort());
    for (const r of rows) expect(r, r.relname).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true, anon_select: false, auth_select: true, auth_write: false, anon_write: false });
  });

  it('the private schema is unreachable for API roles; the policy helper schema exposes only is_allowed() to signed-in users', async () => {
    const { rows } = await admin().query(`select has_schema_privilege('anon', 'private', 'usage') a, has_schema_privilege('authenticated', 'private', 'usage') b,
      has_schema_privilege('anon', 'sv_auth', 'usage') c, has_schema_privilege('authenticated', 'sv_auth', 'usage') d,
      (select array_agg(p.proname::text) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'sv_auth') fns,
      (select bool_and(p.prosecdef) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'sv_auth') secdef`);
    expect(rows[0]).toEqual({ a: false, b: false, c: false, d: true, fns: ['is_allowed'], secdef: true });
    // Every read policy requires the allowlist as well as ownership (F15).
    const { rows: pol } = await admin().query(`select tablename, qual from pg_policies where schemaname = 'public' and roles = '{authenticated}'`);
    expect(pol.length).toBe(SYNCED_TABLES.length);
    for (const p of pol) expect(p.qual, p.tablename).toMatch(/auth\.uid\(\).*sv_auth\.is_allowed\(\)/s);
  });

  it('only the sv_* RPCs are executable, only by authenticated, all SECURITY DEFINER with an empty search_path', async () => {
    const { rows } = await admin().query(
      `select p.proname, n.nspname, p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner,
              (select rolbypassrls from pg_roles where oid = p.proowner) as owner_bypasses_rls,
              has_function_privilege('anon', p.oid, 'execute') anon_x, has_function_privilege('authenticated', p.oid, 'execute') auth_x,
              has_function_privilege('public', p.oid, 'execute') public_x
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private') order by 2, 1`,
    );
    const pub = rows.filter((r) => r.nspname === 'public');
    expect(pub.map((r) => r.proname).sort()).toEqual([...RPCS].sort());
    for (const r of pub) expect(r, r.proname).toMatchObject({ prosecdef: true, proconfig: ['search_path=""'], anon_x: false, auth_x: true, public_x: false });
    for (const r of rows.filter((x) => x.nspname === 'private')) expect(r, r.proname).toMatchObject({ anon_x: false, auth_x: false, public_x: false });
    // Reported, not assumed (A28): whether the RPC owner bypasses RLS. The RPCs filter by owner_id either way.
    console.log(`RPC owner: ${pub[0].owner}; bypasses RLS: ${pub[0].owner_bypasses_rls}`);
  });
});

describe('anonymous access', () => {
  it('cannot read any table or call any RPC', async () => {
    for (const t of SYNCED_TABLES) {
      const r = await api(null, 'GET', `${t}?select=id`);
      expect(r.status, t).not.toBe(200);
    }
    for (const fn of RPCS) {
      const r = await rpc(null, fn, { p_protocol: PROTOCOL });
      expect([401, 403, 404], fn).toContain(r.status);
    }
  });
});

describe('authenticated accounts through the Data API', () => {
  it('direct writes are refused for every table (insert, update, delete)', async () => {
    for (const t of SYNCED_TABLES) {
      const ins = await api(A, 'POST', t, { owner_id: A.id, id: crypto.randomUUID(), data: {} });
      expect([401, 403], `insert ${t}`).toContain(ins.status);
      const upd = await api(A, 'PATCH', `${t}?owner_id=eq.${A.id}`, { data: {} });
      expect([401, 403], `update ${t}`).toContain(upd.status);
      const del = await api(A, 'DELETE', `${t}?owner_id=eq.${A.id}`);
      expect([401, 403], `delete ${t}`).toContain(del.status);
    }
  });

  it('each authorized account reads only its own rows', async () => {
    const a = (await api(A, 'GET', 'meal_logs?select=owner_id,data')).body as { owner_id: string; data: { name: string } }[];
    const b = (await api(B, 'GET', 'meal_logs?select=owner_id,data')).body as { owner_id: string; data: { name: string } }[];
    expect(a.map((r) => r.data.name)).toEqual(['A-only meal']);
    expect(b.map((r) => r.data.name)).toEqual(['B-only meal']);
    expect(a.every((r) => r.owner_id === A.id) && b.every((r) => r.owner_id === B.id)).toBe(true);
    // The same deterministic program id exists for both, separately.
    expect(((await api(A, 'GET', 'programs?select=owner_id')).body as unknown[]).length).toBe(1);
    expect(((await api(B, 'GET', 'programs?select=owner_id')).body as unknown[]).length).toBe(1);
  });

  it('an authenticated but unauthorized account sees nothing and every RPC refuses it', async () => {
    for (const t of SYNCED_TABLES) expect((await api(C, 'GET', `${t}?select=id`)).body, t).toEqual([]);
    for (const fn of RPCS) {
      const r = await rpc(C, fn, { p_protocol: PROTOCOL });
      expect(r.status, fn).not.toBe(200);
      expect(JSON.stringify(r.body), fn).toMatch(/not_authorized|Could not find|PGRST/);
    }
    expect(await errorOf(asUser(C, 'sv_account_status', PROTOCOL))).toMatch(/sv:not_authorized/);
  });

  it('a forged owner_id in a payload is refused; ownership always comes from the session', async () => {
    const forged = { ...make.meal('forged'), owner_id: B.id };
    const [r] = await apply(A, devA, [await envelope('meal_logs', 'insert', forged, null)]);
    expect(r).toMatchObject({ status: 'rejected', reason: 'invalid' });
    const { rows } = await admin().query(`select count(*)::int n from public.meal_logs where owner_id = $1 and data->>'name' = 'forged'`, [B.id]);
    expect(rows[0].n).toBe(0);
  });

  it("references resolve only inside the caller's data (B can't attach a child to A's session)", async () => {
    const session = make.session();
    const [s] = await apply(A, devA, [await envelope('sessions', 'insert', session, null)]);
    expect(s!.status).toBe('applied');
    const child = make.sessionExercise(session.id);
    const [r] = await apply(B, devB, [await envelope('session_exercises', 'insert', child, null)]);
    expect(r).toMatchObject({ status: 'conflict', reason: 'parent_missing' });
  });

  it("devices are per account: B can't use A's device id", async () => {
    expect(await errorOf(asUser(B, 'sv_apply_changes', PROTOCOL, devA, [await envelope('meal_logs', 'insert', make.meal(), null)]))).toMatch(/sv:unknown_device/);
    expect(await errorOf(asUser(B, 'sv_pull_changes', PROTOCOL, devA, '0', null, 10))).toMatch(/sv:unknown_device/);
  });

  it("feeds and manifests contain only the caller's rows; conflicts never reveal another account's data", async () => {
    const feedB = await asUser<{ rows: { data: { name?: string } }[] }>(B, 'sv_pull_changes', PROTOCOL, devB, '0', null, 1000);
    expect(feedB.rows.some((r) => r.data.name === 'A-only meal')).toBe(false);
    const manA = await asUser<{ rows: { id: string }[] }>(A, 'sv_list_manifest', PROTOCOL, 'meal_logs', null, 1000);
    const { rows } = await admin().query(`select id::text from public.meal_logs where owner_id = $1`, [A.id]);
    expect(manA.rows.map((r) => r.id).sort()).toEqual(rows.map((r) => r.id).sort());
    // B inserting A's meal id is a plain insert in B's namespace (no conflict that could leak A's row).
    const aMealId = rows[0].id as string;
    const [r] = await apply(B, devB, [await envelope('meal_logs', 'insert', make.meal('B copy', '2030-01-03'), null)]);
    expect(r!.status).toBe('applied');
    const same = { ...make.meal('B with A id'), id: aMealId };
    const [r2] = await apply(B, devB, [await envelope('meal_logs', 'insert', same, null)]);
    expect(r2).toMatchObject({ status: 'applied' });
    expect(JSON.stringify(r2)).not.toContain('A-only meal');
  });

  it('unsupported protocol versions are refused before anything happens (A33)', async () => {
    const before = (await admin().query(`select count(*)::int n from private.processed_ops where owner_id = $1`, [A.id])).rows[0].n;
    for (const p of [0, 2, null]) {
      expect(await errorOf(asUser(A, 'sv_apply_changes', p, devA, [await envelope('meal_logs', 'insert', make.meal('never'), null)]))).toMatch(/sv:update_required/);
    }
    const after = (await admin().query(`select count(*)::int n from private.processed_ops where owner_id = $1`, [A.id])).rows[0].n;
    expect(after).toBe(before);
    expect((await admin().query(`select count(*)::int n from public.meal_logs where data->>'name' = 'never'`)).rows[0].n).toBe(0);
  });
});
