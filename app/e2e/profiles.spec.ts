import { createHash } from 'node:crypto';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { toBytes, typicalV1Backup } from '../src/test/v1Fixtures';

// Opt-in realistic-profile benchmark (review §4). Measured on THIS computer's Edge; not a phone claim.
// Run: SV_PROFILE_BENCH=1 npx playwright test profiles   (writes test-results/profiles.json)
//
// Profile A — 3 years of synthetic records, no photos, with realistic bookkeeping: the backup that is
//   measured comes from a profile that went through restore → undo → restore-with-deleted, so it carries
//   revision history, ledgers, conflicts and the original V1 source.
// Profile B — A plus 50 photos of ≈ 600 KB of incompressible bytes (like JPEG after D30 compression).
// Profile C — a V1 backup the size of the owner's real V1 file (only its size, 119 bytes, was read; no
//   content). That file is essentially empty, so C is a minimal synthetic V1 file of comparable size.

const on = !!process.env.SV_PROFILE_BENCH;
test.skip(!on, 'set SV_PROFILE_BENCH=1 to run the realistic-profile benchmark');
test.describe.configure({ mode: 'serial' });

const PROFILES = {
  A: { days: 1095, photos: 0, photoBytes: 0 },
  B: { days: 1095, photos: 50, photoBytes: 600 * 1024 },
  C: { days: 1, photos: 0, photoBytes: 0 },
} as const;

async function instrument(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __longest: number };
    w.__longest = 0;
    try {
      new PerformanceObserver((l) => l.getEntries().forEach((e) => (w.__longest = Math.max(w.__longest, e.duration)))).observe({ type: 'longtask', buffered: true });
    } catch {
      /* not supported */
    }
  });
}
async function sampleHeap(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __peak: number; __t: number; __longest: number };
    w.__peak = 0;
    w.__longest = 0;
    w.__t = window.setInterval(() => {
      const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
      if (m) w.__peak = Math.max(w.__peak, m.usedJSHeapSize);
    }, 100);
  });
  return () =>
    page.evaluate(() => {
      const w = window as unknown as { __peak: number; __t: number; __longest: number };
      clearInterval(w.__t);
      return { heap_mb: Math.round(w.__peak / 1024 / 1024), longest_task_ms: Math.round(w.__longest) };
    });
}

/** Logical content of the V2 database (live business fields only), plus photo and source checksums. */
const logical = (page: Page) =>
  page.evaluate(async () => {
    const name = (await indexedDB.databases()).map((d) => d.name!).find((n) => n.startsWith('sv2-p-'))!;
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open(name);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const all = (store: string) =>
      new Promise<Record<string, unknown>[]>((res) => {
        const q = db.transaction(store, 'readonly').objectStore(store).getAll();
        q.onsuccess = () => res(q.result as Record<string, unknown>[]);
      });
    const SKIP = new Set(['profile_id', 'owner_id', 'created_at', 'updated_at', 'revision', 'source', 'source_ref', 'restored_from', 'deleted_at']);
    const sortKeys = (v: unknown): unknown => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])])) : v);
    const tables = ['programs', 'exercises', 'program_versions', 'skill_stage_log', 'sessions', 'session_exercises', 'sets', 'activities', 'mobility_completions', 'meal_logs', 'checkins', 'recovery_metrics', 'bodyweights', 'photo_meta', 'profile', 'preferences'];
    const counts: Record<string, number> = {};
    let text = '';
    for (const t of tables) {
      const live = (await all(t)).filter((r) => !r.deleted_at).sort((a, b) => String(a.id).localeCompare(String(b.id)));
      counts[t] = live.length;
      text += t + JSON.stringify(live.map((r) => sortKeys(Object.fromEntries(Object.entries(r).filter(([k]) => !SKIP.has(k))))));
    }
    const hex = async (b: BufferSource) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const photos: string[] = [];
    for (const p of await all('photo_blobs')) photos.push(await hex(p.bytes as Uint8Array<ArrayBuffer>));
    const sources = (await all('legacy_sources')).map((s) => s.sha256 as string);
    const bookkeeping = { revisions: (await all('record_revisions')).length, ledgers: (await all('import_ledger')).length, conflicts: (await all('import_conflicts')).length, sources: sources.length };
    db.close();
    return { hash: await hex(new TextEncoder().encode(text)), counts, records: Object.values(counts).reduce((a, b) => a + b, 0), photos: photos.sort(), sources: sources.sort(), bookkeeping };
  });

async function settingsPage(browser: Browser) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await instrument(page);
  await page.goto('./#/settings');
  await page.evaluate(() => navigator.storage.persist());
  await expect(page.getByLabel('V1 backup file (.json)')).toBeVisible();
  return { ctx, page };
}
const status = (page: Page, re: RegExp) => expect(page.getByRole('status').filter({ hasText: re })).toBeVisible({ timeout: 20 * 60_000 });

async function restoreFile(page: Page, zip: string, opts: { other?: boolean; bringBack?: boolean } = {}) {
  if (opts.bringBack) await page.getByLabel(/bring back records I deleted/).check();
  await page.getByLabel('Backup file to restore (.zip)').setInputFiles(zip);
  await page.getByRole('button', { name: 'Preview restore' }).click();
  const rp = page.getByRole('region', { name: 'Restore preview' });
  await expect(rp).toBeVisible({ timeout: 20 * 60_000 });
  return async () => {
    if (opts.other) await rp.getByLabel(/made by another profile/).check();
    await rp.getByRole('button', { name: 'Restore' }).click();
    await status(page, /^Restore complete/);
  };
}
async function exportTo(page: Page, path: string) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20 * 60_000 }), page.getByRole('button', { name: 'Export backup' }).click()]);
  await dl.saveAs(path);
  return dl.suggestedFilename();
}

for (const [key, p] of Object.entries(PROFILES)) {
  test(`Profile ${key}: import → bookkeeping cycle → export → validate → restore (measured, verified)`, async ({ browser }) => {
    test.setTimeout(60 * 60_000);
    const r: Record<string, unknown> = { profile: key, ...p, browser: `Edge ${browser.version()}`, platform: `${process.platform} ${process.arch}` };
    const v1 = Buffer.from(toBytes(typicalV1Backup({ days: p.days, photos: p.photos, photoBytes: p.photoBytes })));
    r.v1_source_bytes = v1.length;
    const v1Path = test.info().outputPath(`profile-${key}-v1.json`);
    writeFileSync(v1Path, v1);
    const tStart = Date.now();

    // 1. V1 import (context 1).
    const one = await settingsPage(browser);
    let stop = await sampleHeap(one.page);
    let t = Date.now();
    await one.page.getByLabel('V1 backup file (.json)').setInputFiles(v1Path);
    await one.page.getByRole('button', { name: 'Preview import' }).click();
    await expect(one.page.getByRole('region', { name: 'V1 import preview' })).toBeVisible({ timeout: 20 * 60_000 });
    r.v1_validate_s = (Date.now() - t) / 1000;
    t = Date.now();
    await one.page.getByRole('region', { name: 'V1 import preview' }).getByRole('button', { name: 'Import' }).click();
    await status(one.page, /^Imported/);
    r.v1_import_s = (Date.now() - t) / 1000;
    Object.assign(r, Object.fromEntries(Object.entries(await stop()).map(([k, v]) => [`import_${k}`, v])));
    const zip1 = test.info().outputPath(`profile-${key}-1.zip`);
    await exportTo(one.page, zip1);
    await one.ctx.close();

    // 2. Bookkeeping cycle (context 2): restore → undo → restore again bringing back deleted records.
    const two = await settingsPage(browser);
    await (await restoreFile(two.page, zip1, { other: true }))();
    await two.page.getByRole('button', { name: 'Undo…' }).first().click();
    await two.page.getByRole('region', { name: 'Undo restore preview' }).getByRole('button', { name: 'Undo restore' }).click();
    await status(two.page, /^Restore undone/);
    await (await restoreFile(two.page, zip1, { other: true, bringBack: true }))();
    const before = await logical(two.page);
    r.records = before.records;
    r.photos = before.photos.length;
    r.bookkeeping = before.bookkeeping;

    // 3. Export (measured).
    stop = await sampleHeap(two.page);
    t = Date.now();
    const zip2 = test.info().outputPath(`profile-${key}-2.zip`);
    r.export_file = await exportTo(two.page, zip2);
    r.export_s = (Date.now() - t) / 1000;
    Object.assign(r, Object.fromEntries(Object.entries(await stop()).map(([k, v]) => [`export_${k}`, v])));
    r.zip_bytes = statSync(zip2).size;
    await two.ctx.close();

    // 4. Validation (preview) and restore (measured) into a fresh profile (context 3).
    const three = await settingsPage(browser);
    stop = await sampleHeap(three.page);
    t = Date.now();
    const apply = await restoreFile(three.page, zip2, { other: true });
    r.validate_s = (Date.now() - t) / 1000;
    t = Date.now();
    await apply();
    r.restore_s = (Date.now() - t) / 1000;
    Object.assign(r, Object.fromEntries(Object.entries(await stop()).map(([k, v]) => [`restore_${k}`, v])));
    const after = await logical(three.page);
    r.total_s = (Date.now() - tStart) / 1000;

    // 5. Integrity.
    const v1Sha = createHash('sha256').update(v1).digest('hex');
    r.integrity = {
      logical_equal: after.hash === before.hash,
      counts_equal: JSON.stringify(after.counts) === JSON.stringify(before.counts),
      photos_equal: JSON.stringify(after.photos) === JSON.stringify(before.photos),
      source_checksum_ok: after.sources.includes(v1Sha) && before.sources.includes(v1Sha),
    };
    expect(r.integrity).toEqual({ logical_equal: true, counts_equal: true, photos_equal: true, source_checksum_ok: true });
    expect(r.export_file).not.toMatch(/INCOMPLETE/);
    await three.ctx.close();

    mkdirSync('test-results', { recursive: true });
    writeFileSync(`test-results/profile-${key}.json`, JSON.stringify(r, null, 2));
    console.log(JSON.stringify(r));
  });
}
