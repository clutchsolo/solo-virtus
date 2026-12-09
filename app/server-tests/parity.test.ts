/* eslint-disable @typescript-eslint/no-explicit-any -- program-content mutations poke at arbitrary JSON */
import 'fake-indexeddb/auto'; // before anything that loads Dexie
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROW_SCHEMAS, checkRowSemantics } from '../src/data/backupSchemas';
import type { EntityTableName } from '../src/data/db';
import { programId, programVersionId, stableId } from '../src/data/ids';
import { canonicalJson, sha256Hex } from '../src/domain/canonical';
import { isLocalDate } from '../src/domain/dates';
import { parseProgram } from '../src/domain/program/schema';
import { SYNCED_TABLES } from '../src/test/serverSchemas';
import { admin, apply, closeAll, envelope, makeAccount, readyDevice, type Account } from './helpers';
import { first, make, realRows } from './rows';
import type { ClientRow } from './fixtures';

// O3-8 parity: the server's verdict must equal the client's (zod ROW_SCHEMAS + checkRowSemantics, which includes
// the full program schema) for every valid row the real client produces and for adversarial variants, and the
// server's canonical JSON, SHA-256 and UUID v5 must equal the client's. Mismatches are listed, not hidden.

let A: Account;
const programKeys = new Map<string, string>();
beforeAll(async () => {
  A = await makeAccount('parity');
  const dev = await readyDevice(A);
  const prog = await first('programs');
  programKeys.set(prog.id, prog.key as string);
  expect((await apply(A, dev, [await envelope('programs', 'insert', prog, null)]))[0]!.status).toBe('applied');
});
afterAll(closeAll);

async function clientVerdict(table: EntityTableName, row: unknown): Promise<boolean> {
  const r = ROW_SCHEMAS[table].safeParse(row);
  if (!r.success) return false;
  return (await checkRowSemantics(table, row as Record<string, unknown>, programKeys)) === null;
}
async function serverIssue(table: EntityTableName, row: unknown): Promise<string | null> {
  const { rows } = await admin().query('select private.validate_row($1, $2, $3::jsonb) issue', [A.id, table, JSON.stringify(row)]);
  return rows[0].issue;
}
async function compare(cases: { name: string; table: EntityTableName; row: unknown }[]) {
  const mismatches: string[] = [];
  for (const c of cases) {
    const client = await clientVerdict(c.table, c.row);
    const issue = await serverIssue(c.table, c.row);
    if (client !== (issue === null)) mismatches.push(`${c.table} / ${c.name}: client ${client ? 'accepts' : 'rejects'}, server ${issue === null ? 'accepts' : `rejects (${issue})`}`);
  }
  return mismatches;
}

describe('every real client row is accepted', () => {
  it('rows from the real program + V1 import, all synced tables', async () => {
    const rows = await realRows();
    const cases = SYNCED_TABLES.flatMap((t) => (rows[t] ?? []).slice(0, 60).map((row, i) => ({ name: `real #${i}`, table: t, row })));
    expect(cases.length).toBeGreaterThan(100);
    expect(await compare(cases)).toEqual([]);
    for (const c of cases) expect(await clientVerdict(c.table, c.row), `${c.table} ${c.name}`).toBe(true);
  });
});

describe('adversarial rows: same verdict on both sides', () => {
  it('structure, enums, numbers, dates, timestamps, Unicode lengths and ownership', async () => {
    const meal = make.meal('Oats');
    const set = make.set('0193f000-0000-7000-8000-0000000000aa');
    const smile = '\u{1F600}';
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}'; // one visible emoji, 5 code points
    const variants: [string, EntityTableName, Record<string, unknown>][] = [
      ['valid meal', 'meal_logs', meal],
      ['unknown field', 'meal_logs', { ...meal, extra: 1 }],
      ['missing field', 'meal_logs', (({ legacy_estimate: _l, ...r }) => (void _l, r as ClientRow))(meal)],
      ['wrong enum', 'sets', { ...set, kind: 'drop' }],
      ['owner id set by client', 'meal_logs', { ...meal, owner_id: A.id }],
      ['schema version 2', 'meal_logs', { ...meal, schema_version: 2 }],
      ['revision 0', 'meal_logs', { ...meal, revision: 0 }],
      ['revision 1.5', 'meal_logs', { ...meal, revision: 1.5 }],
      ['revision 2.0 (integer)', 'meal_logs', { ...meal, revision: 2.0 }],
      ['impossible date', 'meal_logs', { ...meal, local_date: '2030-02-30' }],
      ['leap day 2032', 'meal_logs', { ...meal, local_date: '2032-02-29' }],
      ['year 0000', 'meal_logs', { ...meal, local_date: '0000-01-01' }],
      ['Arabic-Indic digits in date', 'meal_logs', { ...meal, local_date: '٢٠٣٠-01-01' }],
      ['timestamp 24:00:00', 'meal_logs', { ...meal, updated_at: '2030-01-01T24:00:00Z' }],
      ['timestamp 24:00:00.000', 'meal_logs', { ...meal, updated_at: '2030-01-01T24:00:00.000Z' }],
      ['timestamp 24:00:00.5', 'meal_logs', { ...meal, updated_at: '2030-01-01T24:00:00.5Z' }],
      ['timestamp 23:59:60', 'meal_logs', { ...meal, updated_at: '2030-01-01T23:59:60Z' }],
      ['timestamp Feb 30', 'meal_logs', { ...meal, created_at: '2030-02-30T00:00:00Z' }],
      ['timestamp without Z', 'meal_logs', { ...meal, created_at: '2030-01-01T00:00:00' }],
      ['name of 200 emoji (200 code points, 400 UTF-16 units)', 'meal_logs', { ...meal, name: smile.repeat(200) }],
      ['name of 201 emoji', 'meal_logs', { ...meal, name: smile.repeat(201) }],
      ['name of 40 family emoji (200 code points)', 'meal_logs', { ...meal, name: family.repeat(40) }],
      ['name of 41 family emoji (205 code points)', 'meal_logs', { ...meal, name: family.repeat(41) }],
      ['name 200 BMP characters', 'meal_logs', { ...meal, name: 'é'.repeat(200) }],
      ['name 201 BMP characters', 'meal_logs', { ...meal, name: 'é'.repeat(201) }],
      ['negative distance', 'activities', { ...make.activity(), distance_m: -1 }],
      ['entry value as string', 'meal_logs', { ...meal, calories: { text: '400', value: '400', unit: null } }],
      ['entry extra key', 'meal_logs', { ...meal, calories: { text: '400', value: 400, unit: null, x: 1 } }],
      ['set number 0', 'sets', { ...set, set_number: 0 }],
      ['bad uuid', 'meal_logs', { ...meal, id: 'not-a-uuid' }],
      ['uppercase uuid', 'meal_logs', { ...meal, id: meal.id.toUpperCase() }],
      ['source not allowed', 'meal_logs', { ...meal, source: 'garmin' }],
      ['deleted_at Feb 30', 'meal_logs', { ...meal, deleted_at: '2030-02-30T00:00:00Z' }],
      ['program id mismatch', 'programs', { ...make.program('abc'), key: 'abd' }],
      ['exercise id mismatch', 'exercises', { ...(await first('exercises')), key: 'renamed' }],
      ['preferences with emoji keys', 'preferences', { ...make.preferences(), values: { [smile]: 1, '￿': 2, a: 3 } }],
      ['session snapshot of another version', 'sessions', { ...make.session(), program_version_id: '0193f000-0000-7000-8000-0000000000bb', prescription_snapshot: { program_version_id: '0193f000-0000-7000-8000-0000000000cc', content_sha256: 'a'.repeat(64), created_at: '2030-01-01T00:00:00Z', resolution: {} } }],
    ];
    const mismatches = await compare(variants.map(([name, table, row]) => ({ name, table, row })));
    expect(mismatches).toEqual([]);
  });
});

describe('program content: same verdict on both sides (hash and ids recomputed by the client)', () => {
  async function versionWith(mutate: (c: Record<string, any>) => void): Promise<ClientRow> {
    const v = await first('program_versions');
    const content = structuredClone(v.content) as Record<string, any>;
    mutate(content);
    const sha = await sha256Hex(canonicalJson(content));
    return { ...v, content, content_sha256: sha, id: programVersionId(v.program_key as string, sha), program_id: programId(v.program_key as string) };
  }
  const smile = '\u{1F600}';
  const cases: [string, (c: Record<string, any>) => void][] = [
    ['unchanged', () => {}],
    ['duplicate exercise key', (c) => c.exercises.push(structuredClone(c.exercises[0]))],
    ['unknown equipment in exercise', (c) => (c.exercises[0].requires = [['no-such-thing']])],
    ['unknown progression model', (c) => (c.exercises[0].progression = 'nope')],
    ['phase overlap', (c) => c.phases.length > 1 && (c.phases[1].start = c.phases[0].start)],
    ['phase gap', (c) => c.phases.length > 1 && (c.phases[0].end = '2000-01-01')],
    ['first phase open-ended', (c) => c.phases.length > 1 && (c.phases[0].end = null)],
    ['impossible phase date', (c) => (c.phases[0].start = '2030-02-30')],
    ['untrimmed name (space)', (c) => (c.exercises[0].name = ` ${c.exercises[0].name}`)],
    ['untrimmed name (no-break space)', (c) => (c.exercises[0].name = `${c.exercises[0].name}${String.fromCharCode(0xa0)}`)],
    ['untrimmed name (line separator)', (c) => (c.exercises[0].name = `${String.fromCharCode(0x2028)}${c.exercises[0].name}`)],
    ['untrimmed phase label', (c) => (c.phases[0].label = `${c.phases[0].label} `)],
    ['name of 120 emoji (120 code points)', (c) => (c.exercises[0].name = smile.repeat(120))],
    ['name of 121 emoji', (c) => (c.exercises[0].name = smile.repeat(121))],
    ['rest min > max', (c) => { const p = c.prescriptions.find((x: any) => x.rest_s); if (p) p.rest_s = { min: 120, max: 60 }; }],
    ['effort kind not allowed for role', (c) => { const p = c.prescriptions[0]; p.effort_override = { kind: 'range' }; if (p.role === 'mobility') p.role = 'primary'; }],
    ['unilateral target per set', (c) => { const ex = c.exercises.find((e: any) => e.laterality === 'unilateral'); const p = ex && c.prescriptions.find((x: any) => x.exercise === ex.key && x.target.kind !== 'pending'); if (p) p.target.per = 'set'; }],
    ['per direction outside mobility', (c) => { const p = c.prescriptions.find((x: any) => x.target.kind !== 'pending'); if (p) p.target.per = 'direction'; }],
    ['no phases in a prescription', (c) => (c.prescriptions[0].by_phase = {})],
    ['unknown phase in by_phase', (c) => (c.prescriptions[0].by_phase = { 'no-such-phase': { sets: 3 } })],
    ['set range without replaces', (c) => { const p = c.prescriptions.find((x: any) => !x.replaces); const k = Object.keys(p.by_phase)[0]!; p.by_phase[k] = { sets_range: { min: 1, max: 2 } }; }],
    ['substitution of itself', (c) => c.substitutions.push({ from: c.exercises[0].key, to: c.exercises[0].key })],
    ['routine without steps or note', (c) => c.mobility_routines.length && ((c.mobility_routines[0].steps = []), delete c.mobility_routines[0].pending_note)],
    ['missing defaulted field', (c) => delete c.exercises[0].related],
    ['unknown top-level field', (c) => (c.surprise = true)],
    ['template slot used twice', (c) => c.session_templates.push({ ...c.session_templates[0], key: 'dup-slot' })],
    ['skill stage unknown', (c) => { const p = c.prescriptions.find((x: any) => x.skill); if (p) p.skill.stage = 'no-stage'; }],
    ['quantity value with many decimals', (c) => c.progression_models.length && (c.progression_models[0].increment = { value: 0.30000000000000004, unit: 'kg' })],
    ['tiny quantity (exponent form in JSON)', (c) => c.progression_models.length && (c.progression_models[0].increment = { value: 1.5e-7, unit: 'kg' })],
  ];
  it('matches for every case', async () => {
    const mismatches = await compare(await Promise.all(cases.map(async ([name, m]) => ({ name, table: 'program_versions' as EntityTableName, row: await versionWith(m) }))));
    expect(mismatches).toEqual([]);
    // Sanity: the real content is accepted and in validated form.
    const v = await first('program_versions');
    expect(parseProgram(v.content).ok).toBe(true);
  });
});

describe('canonical JSON, SHA-256, UUID v5 and dates', () => {
  it('produce identical output on the server', async () => {
    const values: unknown[] = [
      { b: 1, a: [true, null, 'x'], c: { z: 0, y: -0 } },
      { 'é': 1, e: 2, E: 3, '￿': 4, '\u{1F600}': 5, '\u{1F601}': 6, '': 7 },
      ['quote " backslash \\ slash / tab \t newline \n bell \u0007 del \u007f', 'emoji \u{1F600}', 'line sep  '],
      [0.1, 0.30000000000000004, 1e-7, 1.5e-7, 123e-20, 1e21, 1.5e21, 123456789012345680000, -1e-7, 5e-324, 1e300, 100, 2.5, -0.000001, 0.000001],
      { nested: { deeper: [{ k: 'v' }, [], {}] } },
    ];
    for (const v of values) {
      const text = JSON.stringify(v);
      const { rows } = await admin().query('select private.canonical_json($1::jsonb) c, private.sha256_hex(private.canonical_json($1::jsonb)) h', [text]);
      expect(rows[0].c, text).toBe(canonicalJson(JSON.parse(text)));
      expect(rows[0].h).toBe(await sha256Hex(canonicalJson(JSON.parse(text))));
    }
    for (const key of ['program:demo', 'exercise:demo:squat', 'program:é-\u{1F600}', 'legacy:v1:session:2030-01-01']) {
      const { rows } = await admin().query('select private.stable_id($1)::text id', [key]);
      expect(rows[0].id, key).toBe(stableId(key));
    }
    for (const d of ['2030-01-01', '2032-02-29', '2030-02-29', '2030-13-01', '0001-01-01', '0000-12-31', '2030-1-01', '9999-12-31', '2030-04-31']) {
      const { rows } = await admin().query('select private.is_local_date($1) ok', [d]);
      expect(rows[0].ok, d).toBe(isLocalDate(d));
    }
  });

  it('documents what JSON can carry: NUL characters and unpaired surrogates never reach the server', async () => {
    // JSON.stringify writes these as \u0000 and \ud800; Postgres jsonb refuses both, so such a request fails as a
    // whole instead of storing something different from what the client hashed. Valid app data never contains them.
    for (const bad of ['"a\\u0000b"', '"\\ud800"']) {
      await expect(admin().query('select $1::jsonb', [bad])).rejects.toThrow();
    }
  });
});
