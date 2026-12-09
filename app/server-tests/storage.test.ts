import { mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { newId } from '../src/data/ids';
import { PROTOCOL, admin, apply, asUser, closeAll, envelope, makeAccount, snapshotDigest, type Envelope } from './helpers';
import { clientRows, inUploadOrder, type ClientRow } from './fixtures';

// Storage measurement (AUTH-11 §4): the three-year, photo-free Profile A produced by the real client code, uploaded
// through the real RPCs, then a year's worth of representative edits, deletes and restores. Sizes include table
// heap, TOAST, indexes, tombstones, idempotency records, audit history and sync bookkeeping. Synthetic data only.

afterAll(closeAll);

const MB = 1024 * 1024;
const later = (r: ClientRow, f: Record<string, unknown>) => ({ ...r, ...f, updated_at: '2033-01-05T08:00:00.000Z', revision: (r.revision as number) + 1 });

describe('Profile A storage', () => {
  it('uploads 3 years, applies representative edits and reports measured sizes', async () => {
    const A = await makeAccount('storage');
    const dev = newId();
    await asUser(A, 'sv_register_device', PROTOCOL, dev, 'storage benchmark');
    const begin = await asUser<{ status: string; init_id: string }>(A, 'sv_begin_initial_upload', PROTOCOL, dev, false);
    expect(begin.status).toBe('claimed');

    const t0 = Date.now();
    const rows = await clientRows({ days: 1095 });
    const generation_s = (Date.now() - t0) / 1000;
    const ordered = inUploadOrder(rows);

    const t1 = Date.now();
    let applied = 0;
    for (let i = 0; i < ordered.length; i += 500) {
      const ops: Envelope[] = await Promise.all(ordered.slice(i, i + 500).map(({ table, row }) => envelope(table, row.deleted_at ? 'delete' : 'insert', row, null)));
      const res = await apply(A, dev, ops, begin.init_id);
      const bad = res.filter((r) => r.status !== 'applied');
      expect(bad, JSON.stringify(bad.slice(0, 3))).toEqual([]);
      applied += res.length;
    }
    const upload_s = (Date.now() - t1) / 1000;
    const snap = await snapshotDigest(ordered.map(({ table, row }) => ({ table, row })));
    expect(await asUser(A, 'sv_complete_initial_upload', PROTOCOL, dev, begin.init_id, snap.count, snap.digest)).toMatchObject({ status: 'initialized' });

    // A year of representative changes: meal renames, set completions toggled, set deletions, and restores.
    const t2 = Date.now();
    const meals = (rows.meal_logs ?? []).filter((r) => !r.deleted_at).slice(0, 1500);
    const sets = (rows.sets ?? []).filter((r) => !r.deleted_at).slice(0, 1500);
    const edits: Envelope[] = [];
    for (const m of meals) edits.push(await envelope('meal_logs', 'update', later(m, { name: `${String(m.name ?? 'meal').slice(0, 150)} (edited)` }), 1));
    for (const s of sets.slice(0, 1000)) edits.push(await envelope('sets', 'update', later(s, { done: !s.done }), 1));
    for (const s of sets.slice(1000, 1500)) edits.push(await envelope('sets', 'delete', later(s, { deleted_at: '2033-01-05T08:00:00.000Z' }), 1));
    for (let i = 0; i < edits.length; i += 500) {
      const res = await apply(A, dev, edits.slice(i, i + 500));
      expect(res.filter((r) => r.status !== 'applied')).toEqual([]);
    }
    const restores: Envelope[] = [];
    for (const s of sets.slice(1000, 1250)) restores.push(await envelope('sets', 'undelete', { ...later(s, {}), revision: (s.revision as number) + 2 }, 2));
    expect((await apply(A, dev, restores)).filter((r) => r.status !== 'applied')).toEqual([]);
    const edits_s = (Date.now() - t2) / 1000;

    // A second device downloads everything (F18): pages, response sizes and time.
    const reader = newId();
    await asUser(A, 'sv_register_device', PROTOCOL, reader, 'second device');
    const t3 = Date.now();
    type Page = { rows: unknown[]; next_page_token: string | null; page_bytes: number };
    const pageSizes: number[] = [];
    let pulled = 0;
    let page = await asUser<Page>(A, 'sv_pull_changes', PROTOCOL, reader, '0', null, 1000);
    for (;;) {
      pageSizes.push(Buffer.byteLength(JSON.stringify(page)));
      pulled += page.rows.length;
      if (!page.next_page_token) break;
      page = await asUser<Page>(A, 'sv_pull_changes', PROTOCOL, reader, null, page.next_page_token, 1000);
    }
    const download = { rows: pulled, pages: pageSizes.length, total_mb: pageSizes.reduce((x, y) => x + y, 0) / MB, largest_page_mb: Math.max(...pageSizes) / MB, seconds: (Date.now() - t3) / 1000 };
    expect(pulled).toBe(applied);

    await admin().query('vacuum analyze');
    const sizeOf = async (rel: string) => {
      const { rows: r } = await admin().query(`select pg_total_relation_size($1::regclass) total, pg_relation_size($1::regclass) heap, pg_indexes_size($1::regclass) idx`, [rel]);
      return { total: Number(r[0].total), heap: Number(r[0].heap), indexes: Number(r[0].idx) };
    };
    const tables: Record<string, { rows: number; live: number; tombstones: number; total_mb: number; indexes_mb: number }> = {};
    let entityTotal = 0;
    for (const t of Object.keys(rows)) {
      const s = await sizeOf(`public.${t}`);
      const { rows: c } = await admin().query(`select count(*)::int n, count(*) filter (where deleted)::int d from public.${t} where owner_id = $1`, [A.id]);
      tables[t] = { rows: c[0].n, live: c[0].n - c[0].d, tombstones: c[0].d, total_mb: s.total / MB, indexes_mb: s.indexes / MB };
      entityTotal += s.total;
    }
    const book: Record<string, number> = {};
    for (const rel of ['private.processed_ops', 'private.row_history', 'private.devices', 'private.account_init']) book[rel] = (await sizeOf(rel)).total / MB;
    const { rows: ops } = await admin().query(`select count(*)::int n from private.processed_ops where owner_id = $1`, [A.id]);
    const { rows: hist } = await admin().query(`select count(*)::int n from private.row_history where owner_id = $1`, [A.id]);
    const { rows: db } = await admin().query(`select pg_database_size(current_database()) s`);
    const { rows: other } = await admin().query(`select count(*)::int n from public.meal_logs where owner_id <> $1`, [A.id]);

    const bookTotal = Object.values(book).reduce((a, b) => a + b, 0);
    const result = {
      profile: 'A (3 years, no photos, synthetic, produced by the real client import)',
      uploaded_rows: applied,
      representative_changes: { meal_renames: meals.length, set_toggles: Math.min(1000, sets.length), set_deletes: 500, set_restores: 250 },
      processed_ops_rows: ops[0].n,
      row_history_rows: hist[0].n,
      timings_s: { client_rows: generation_s, upload: upload_s, changes: edits_s },
      full_download: download,
      tables,
      entity_tables_total_mb: entityTotal / MB,
      bookkeeping_mb: book,
      sync_total_mb: entityTotal / MB + bookTotal,
      per_year_estimate_mb: (entityTotal / MB + bookTotal) / 3,
      whole_database_mb: Number(db[0].s) / MB,
      note: `Table sizes include the few rows other test files wrote (${other[0].n} meals from other accounts): negligible.`,
    };
    mkdirSync('test-results', { recursive: true });
    writeFileSync('test-results/m3a-storage.json', JSON.stringify(result, null, 2));
    console.log(`M3A-STORAGE ${JSON.stringify(result)}`);
    expect(result.sync_total_mb).toBeLessThan(500); // the Free plan's database limit
  }, 1_200_000);
});
