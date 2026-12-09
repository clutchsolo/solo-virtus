import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { toBytes, typicalV1Backup } from '../src/test/v1Fixtures';

// Opt-in large-backup benchmark (M2b §5). A TEST TARGET measured on this computer's Edge, not a claim about
// any phone. Run: SV_LARGE_BENCH=1 [SV_BENCH_PHOTOS=200 SV_BENCH_PHOTO_KB=1500 SV_BENCH_DAYS=730] npx playwright test bench
// Records wall time per step and the peak JS heap (Chromium performance.memory, sampled; approximate).

const on = !!process.env.SV_LARGE_BENCH;
const DAYS = Number(process.env.SV_BENCH_DAYS ?? 730);
const PHOTOS = Number(process.env.SV_BENCH_PHOTOS ?? 200);
const PHOTO_KB = Number(process.env.SV_BENCH_PHOTO_KB ?? 1500);

async function sampleHeap(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __peak: number; __t: number };
    w.__peak = 0;
    w.__t = window.setInterval(() => {
      const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
      if (m) w.__peak = Math.max(w.__peak, m.usedJSHeapSize);
    }, 200);
  });
  return async () =>
    page.evaluate(() => {
      const w = window as unknown as { __peak: number; __t: number };
      clearInterval(w.__t);
      return Math.round(w.__peak / 1024 / 1024);
    });
}

test.skip(!on, 'set SV_LARGE_BENCH=1 to run the large-backup benchmark');

test('large synthetic backup: V1 import, export and restore (measured)', async ({ page, browser }) => {
  test.setTimeout(30 * 60_000);
  const results: Record<string, unknown> = { days: DAYS, photos: PHOTOS, photo_kb: PHOTO_KB, browser: browser.version(), platform: `${process.platform} ${process.arch}` };
  const t0 = Date.now();
  const v1 = Buffer.from(toBytes(typicalV1Backup({ days: DAYS, photos: PHOTOS, photoBytes: PHOTO_KB * 1024 })));
  results.v1_json_mb = +(v1.length / 1024 / 1024).toFixed(1);
  results.fixture_build_s = (Date.now() - t0) / 1000;

  await page.goto('./#/settings');
  await page.evaluate(() => navigator.storage.persist());
  let stop = await sampleHeap(page);
  let t = Date.now();
  const v1Path = test.info().outputPath('big-v1.json'); // Playwright uploads >50 MB from a file path
  writeFileSync(v1Path, v1);
  await page.getByLabel('V1 backup file (.json)').setInputFiles(v1Path);
  await page.getByRole('button', { name: 'Preview import' }).click();
  await expect(page.getByRole('region', { name: 'V1 import preview' })).toBeVisible({ timeout: 10 * 60_000 });
  results.v1_preview_s = (Date.now() - t) / 1000;
  t = Date.now();
  await page.getByRole('region', { name: 'V1 import preview' }).getByRole('button', { name: 'Import' }).click();
  await expect(page.getByRole('status').filter({ hasText: /^Imported/ })).toBeVisible({ timeout: 20 * 60_000 });
  results.v1_import_s = (Date.now() - t) / 1000;
  results.v1_peak_heap_mb = await stop();

  stop = await sampleHeap(page);
  t = Date.now();
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20 * 60_000 }), page.getByRole('button', { name: 'Export backup' }).click()]);
  const zip = test.info().outputPath('big.zip');
  await dl.saveAs(zip);
  results.export_s = (Date.now() - t) / 1000;
  results.export_peak_heap_mb = await stop();
  results.archive_mb = +(statSync(zip).size / 1024 / 1024).toFixed(1);

  const ctx = await browser.newContext();
  const other = await ctx.newPage();
  await other.goto('./#/settings');
  stop = await sampleHeap(other);
  t = Date.now();
  await other.getByLabel('Backup file to restore (.zip)').setInputFiles(zip);
  await other.getByRole('button', { name: 'Preview restore' }).click();
  const rp = other.getByRole('region', { name: 'Restore preview' });
  await expect(rp).toBeVisible({ timeout: 20 * 60_000 });
  results.restore_preview_s = (Date.now() - t) / 1000;
  t = Date.now();
  await rp.getByLabel(/made by another profile/).check();
  await rp.getByRole('button', { name: 'Restore' }).click();
  await expect(other.getByRole('status').filter({ hasText: /^Restore complete/ })).toBeVisible({ timeout: 20 * 60_000 });
  results.restore_s = (Date.now() - t) / 1000;
  results.restore_peak_heap_mb = await stop();
  results.storage_after_restore_mb = await other.evaluate(async () => Math.round(((await navigator.storage.estimate()).usage ?? 0) / 1024 / 1024));
  await ctx.close();

  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/bench.json', JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
});
