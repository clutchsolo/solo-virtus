import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { PROTOCOL, admin, apply, asUser, closeAll, deleteAuthUser, envelope, makeAccount, readyDevice } from './helpers';
import { make } from './rows';
import { newId } from '../src/data/ids';

// M3b (AUTH-14) database checks.
//   S1 (A39): deleting synthetic auth users with the foreign-key cascades and the tombstone-only protection intact.
//   S2 (A38): the schema fingerprint compared with the hosted development project (printed by the CI job).
//   Search-path hardening of the constant helpers (hosted Security Advisor lint 0011).

afterAll(closeAll);

const count = async (sql: string, id: string) => Number((await admin().query(sql, [id])).rows[0].n);
const BOOKKEEPING = ['allowed_accounts', 'devices', 'processed_ops', 'account_init', 'row_history'];

describe('S1: synthetic account deletion (A39)', () => {
  it('an account with only allowlist and device rows is deleted cleanly; its rows cascade away', async () => {
    const D = await makeAccount('m3b-delete-clean');
    await asUser(D, 'sv_register_device', PROTOCOL, newId(), 'synthetic device');
    expect(await count('select count(*) n from private.allowed_accounts where user_id = $1', D.id)).toBe(1);
    expect(await count('select count(*) n from private.devices where owner_id = $1', D.id)).toBe(1);

    const del = await deleteAuthUser(D.id);
    expect(del.status, del.text).toBeLessThan(300);
    expect(await count('select count(*) n from auth.users where id = $1', D.id)).toBe(0);
    for (const t of BOOKKEEPING) {
      const col = t === 'allowed_accounts' ? 'user_id' : 'owner_id';
      expect(await count(`select count(*) n from private.${t} where ${col} = $1`, D.id), t).toBe(0);
    }
  });

  it('an account that owns a synced record cannot be deleted: the whole deletion fails and every row stays', async () => {
    const E = await makeAccount('m3b-delete-blocked');
    const dev = await readyDevice(E);
    const [r] = await apply(E, dev, [await envelope('meal_logs', 'insert', make.meal('Synthetic oats'), null)]);
    expect(r).toMatchObject({ status: 'applied' });

    // Directly in SQL: the cascade reaches public.meal_logs and its b_no_delete trigger refuses.
    const client = await admin().connect();
    try {
      await client.query('begin');
      await expect(client.query('delete from auth.users where id = $1', [E.id])).rejects.toThrow(/sv:immutable/);
      await client.query('rollback');
    } finally {
      client.release();
    }
    // Through the Auth admin API (what the dashboard's "Delete user" does): refused as a whole.
    const del = await deleteAuthUser(E.id);
    expect(del.status).toBeGreaterThanOrEqual(400);

    expect(await count('select count(*) n from auth.users where id = $1', E.id)).toBe(1);
    expect(await count('select count(*) n from public.meal_logs where owner_id = $1', E.id)).toBe(1);
    expect(await count('select count(*) n from private.allowed_accounts where user_id = $1', E.id)).toBe(1);
    expect(await count('select count(*) n from private.devices where owner_id = $1', E.id)).toBe(1);
  });

  it('the protection is untouched: every synced table keeps an enabled b_no_delete trigger', async () => {
    const { rows } = await admin().query(`
      select count(*) filter (where t.tgenabled = 'O') as enabled, (select count(*) from private.entity_tables) as tables
      from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where c.relnamespace = 'public'::regnamespace and t.tgname = 'b_no_delete'`);
    expect(Number(rows[0].enabled)).toBe(15);
    expect(Number(rows[0].tables)).toBe(15);
  });
});

describe('search-path hardening (Security Advisor lint 0011)', () => {
  it('the constant helpers have a pinned, empty search path and still return the same values', async () => {
    const { rows } = await admin().query(`
      select p.proname, p.proconfig from pg_proc p
      where p.pronamespace = 'private'::regnamespace and p.proname in ('max_record_bytes', 'max_request_bytes', 'page_budget_bytes')
      order by 1`);
    expect(rows).toEqual([
      { proname: 'max_record_bytes', proconfig: ['search_path=""'] },
      { proname: 'max_request_bytes', proconfig: ['search_path=""'] },
      { proname: 'page_budget_bytes', proconfig: ['search_path=""'] },
    ]);
    const v = (await admin().query('select private.max_record_bytes() a, private.max_request_bytes() b, private.page_budget_bytes() c')).rows[0];
    expect(v).toEqual({ a: 1572864, b: 2097152, c: 2097152 });
  });

  it('no function in public, private or sv_auth is left without a pinned search path', async () => {
    const { rows } = await admin().query(`
      select n.nspname || '.' || p.proname as fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private', 'sv_auth') and p.prokind = 'f'
        and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
      order by 1`);
    expect(rows.map((r) => r.fn)).toEqual([]);
  });
});

describe('ASCII-only function definitions (A38: hosted copies via the SQL Editor must be byte-faithful)', () => {
  it('is_trimmed agrees with JavaScript trim() for every code point up to U+3100 and U+FEFF', async () => {
    const points = [...Array(0x3100).keys()].slice(1).concat([0xfeff, 0xfffe]);
    const { rows } = await admin().query<{ c: number; lead: boolean; trail: boolean }>(
      `select c, private.is_trimmed(chr(c) || 'a') as lead, private.is_trimmed('a' || chr(c)) as trail from unnest($1::int[]) c`,
      [points],
    );
    const wrong = rows.filter((r) => {
      const ch = String.fromCodePoint(r.c);
      return r.lead !== ((ch + 'a').trim() === ch + 'a') || r.trail !== (('a' + ch).trim() === 'a' + ch);
    });
    expect(wrong.map((r) => `U+${r.c.toString(16).toUpperCase().padStart(4, '0')}`)).toEqual([]);
  });

  it('every migration from M3b on is ASCII outside line comments (pasted into the hosted SQL Editor)', () => {
    // Comments are not stored by the database, so a character changed there by copy-paste is harmless; code and
    // string literals must be ASCII. (Migration 5's comment contains a section sign; it was applied before this
    // rule and its recorded checksum is kept.) The M3a file with the old is_trimmed is superseded by migration 6.
    const dir = new URL('../../supabase/migrations/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql') && f >= '20261210');
    expect(files.length).toBeGreaterThanOrEqual(2);
    const bad = files.flatMap((f) =>
      readFileSync(new URL(f, dir), 'utf8')
        .split(String.fromCharCode(10))
        .map((line, i) => ({ f, i: i + 1, code: line.split('--')[0]! }))
        .filter((l) => [...l.code].some((c) => c.charCodeAt(0) > 0x7f))
        .map((l) => `${l.f}:${l.i}`),
    );
    expect(bad).toEqual([]);
  });

  it('no function body in public, private or sv_auth contains a non-ASCII character', async () => {
    const { rows } = await admin().query(`
      select n.nspname || '.' || p.proname as fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private', 'sv_auth') and p.prosrc ~ $1 order by 1`, ['[^\u0001-\u007f]']);
    expect(rows.map((r) => r.fn)).toEqual([]);
  });
});

describe('S2: schema fingerprint (A38)', () => {
  it('is computed from the committed read-only query and saved for comparison with the hosted project', async () => {
    const sql = readFileSync(new URL('../../supabase/checks/schema_fingerprint.sql', import.meta.url), 'utf8');
    expect(sql).not.toMatch(/\b(insert|update|delete|create|alter|drop|grant|revoke|truncate)\b\s+(into|table|function|schema|on|from|role)/i);
    const { rows } = await admin().query<{ section: string; items: string; hash: string }>(sql);
    const sections = rows.map((r) => r.section);
    for (const s of ['ALL (except extensions)', 'columns', 'configuration', 'constraints', 'default_privileges', 'extensions', 'functions', 'indexes', 'policies', 'relations', 'schemas', 'triggers'])
      expect(sections).toContain(s);
    mkdirSync('test-results', { recursive: true });
    writeFileSync('test-results/schema-fingerprint.json', JSON.stringify(rows.map((r) => ({ section: r.section, items: Number(r.items), hash: r.hash })), null, 2));
  });

  it('the item-level detail of the ownership and privilege sections is saved too (to review any difference)', async () => {
    const sql = readFileSync(new URL('../../supabase/checks/schema_fingerprint_detail.sql', import.meta.url), 'utf8');
    const { rows } = await admin().query<{ section: string; key: string; detail: string }>(sql);
    expect(rows.length).toBe(28 + 40 + 3);
    writeFileSync('test-results/schema-fingerprint-detail.txt', rows.map((r) => `${r.section} | ${r.key} | ${r.detail}`).join(String.fromCharCode(10)) + String.fromCharCode(10));
  });
});
