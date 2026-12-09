import { writeFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { toBytes, typicalV1Backup } from '../src/test/v1Fixtures';

// Review findings in a real browser (Edge), synthetic data only:
// F9/F10 — an import interrupted by closing its tab, then continued and undone from two other tabs at once;
// F11 — oversized files refused before they are read, with existing data still usable afterwards;
// F7 — a record deleted here stays deleted when an older backup is merged.

const region = (page: Page, name: string) => page.getByRole('region', { name });
const statusWith = (page: Page, text: RegExp | string) => page.getByRole('status').filter({ hasText: text });

async function openSettings(page: Page) {
  await page.goto('./#/settings');
  await expect(page.getByLabel('V1 backup file (.json)')).toBeVisible();
}

/** Raw IndexedDB read of the V2 profile database: ledger states and live imported row counts. */
const inspect = (page: Page) =>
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
    const ledgers = (await all('import_ledger')).filter((l) => l.kind === 'v1-import');
    let liveImported = 0;
    for (const t of ['sessions', 'session_exercises', 'sets', 'activities', 'meal_logs', 'checkins', 'recovery_metrics', 'bodyweights', 'mobility_completions', 'photo_meta', 'profile']) {
      liveImported += (await all(t)).filter((r) => !r.deleted_at && r.source === 'legacy_import').length;
    }
    const conflicts = (await all('import_conflicts')).length;
    db.close();
    return { ledgers: ledgers.map((l) => ({ status: l.status as string, written: Number((l.details as Record<string, unknown>).written ?? 0) })), liveImported, conflicts };
  });

/** Start a 3-year import in its own tab and close that tab part-way (a real interruption). */
async function interruptedImport(context: BrowserContext) {
  const a = await context.newPage();
  await openSettings(a);
  await a.getByLabel('V1 backup file (.json)').setInputFiles({ name: 'v1-3y.json', mimeType: 'application/json', buffer: Buffer.from(toBytes(typicalV1Backup({ days: 1095, photos: 0 }))) });
  await a.getByRole('button', { name: 'Preview import' }).click();
  await region(a, 'V1 import preview').getByRole('button', { name: 'Import' }).click();
  await expect(a.getByRole('status').filter({ hasText: /Importing… step [2-9]\d* of \d+/ })).toBeVisible({ timeout: 60_000 });
  await a.close({ runBeforeUnload: false }); // the tab is gone mid-import
}

test.describe('F9/F10: two tabs after an interrupted import', () => {
  test.setTimeout(180_000);

  test('both tabs press "Continue import": one completes it, the other is refused; counts are exact', async ({ context }) => {
    await interruptedImport(context);
    const [b, c] = [await context.newPage(), await context.newPage()];
    await openSettings(b);
    await openSettings(c);
    for (const p of [b, c]) await expect(p.getByRole('button', { name: 'Continue import' })).toBeVisible();
    await Promise.all([b.getByRole('button', { name: 'Continue import' }).click(), c.getByRole('button', { name: 'Continue import' }).click()]);
    await expect.poll(async () => (await inspect(b)).ledgers[0]?.status, { timeout: 120_000 }).toBe('complete');
    // Exactly one tab reports success; the other gets a clear refusal (or also sees it finished, never a double import).
    for (const p of [b, c]) await expect(statusWith(p, /^Import finished/).or(p.getByRole('alert').filter({ hasText: /another tab|now complete|only an interrupted import/i })).first()).toBeVisible({ timeout: 60_000 });
    const s = await inspect(b);
    expect(s.ledgers).toHaveLength(1);
    expect(s.ledgers[0]!.status).toBe('complete');
    expect(s.ledgers[0]!.written).toBe(s.liveImported + s.conflicts); // never double-counted
    await b.reload();
    await expect(b.getByRole('button', { name: 'Continue import' })).toHaveCount(0);
  });

  test('one tab continues while the other undoes: the end state is consistent and never re-marked complete', async ({ context }) => {
    await interruptedImport(context);
    const [b, c] = [await context.newPage(), await context.newPage()];
    await openSettings(b);
    await openSettings(c);
    await c.getByRole('button', { name: 'Undo this import' }).click();
    const undo = region(c, 'Undo preview').getByRole('button', { name: 'Undo import' });
    await expect(undo).toBeVisible();
    await Promise.all([b.getByRole('button', { name: 'Continue import' }).click(), undo.click()]);
    // Each tab ends with a clear message: finished, undone, or refused because the other tab changed it.
    for (const p of [b, c]) await expect(p.getByRole('status').filter({ hasText: /finished|undone/ }).or(p.getByRole('alert').filter({ hasText: /another tab|now undoing|now complete|changed since|undone|only an interrupted import/i })).first()).toBeVisible({ timeout: 120_000 });
    await b.waitForTimeout(500);
    const s = await inspect(b);
    expect(s.ledgers).toHaveLength(1);
    const status = s.ledgers[0]!.status;
    expect(['complete', 'undone', 'undoing']).toContain(status);
    if (status === 'undone') expect(s.liveImported).toBe(0);
    if (status === 'complete') expect(s.ledgers[0]!.written).toBe(s.liveImported + s.conflicts);
    if (status === 'undoing') {
      // The undo was refused part-way (stale preview); it can be finished from the screen, never resumed as an import.
      await c.reload();
      await expect(c.getByRole('button', { name: 'Continue import' })).toHaveCount(0);
      await c.getByRole('button', { name: 'Undo this import' }).click();
      await region(c, 'Undo preview').getByRole('button', { name: 'Undo import' }).click();
      await expect(statusWith(c, /^Import undone/)).toBeVisible({ timeout: 60_000 });
      expect((await inspect(c)).liveImported).toBe(0);
    }
  });
});

test.describe('F11: oversized files are refused before they are read', () => {
  test.setTimeout(120_000);

  test('a 101 MB backup and a 51 MB V1 file are refused; existing data stays usable', async ({ page }) => {
    await openSettings(page);
    await page.getByLabel('V1 backup file (.json)').setInputFiles({ name: 'v1.json', mimeType: 'application/json', buffer: Buffer.from(toBytes(typicalV1Backup({ days: 10, photos: 0 }))) });
    await page.getByRole('button', { name: 'Preview import' }).click();
    await region(page, 'V1 import preview').getByRole('button', { name: 'Import' }).click();
    await expect(statusWith(page, /^Imported/)).toBeVisible();
    const before = await inspect(page);

    const bigZip = test.info().outputPath('too-big.zip');
    writeFileSync(bigZip, Buffer.alloc(101 * 1024 * 1024));
    const bigV1 = test.info().outputPath('too-big.json');
    writeFileSync(bigV1, Buffer.alloc(51 * 1024 * 1024, 0x20));
    const heap = () => page.evaluate(() => (performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize);
    const h0 = await heap();

    await page.getByLabel('Backup file to restore (.zip)').setInputFiles(bigZip);
    await page.getByRole('button', { name: 'Preview restore' }).click();
    await expect(page.getByRole('alert').filter({ hasText: /101\.0 MB, above the supported 100 MB\. Nothing was changed and your data is still here/ })).toBeVisible();
    await page.getByLabel('V1 backup file (.json)').setInputFiles(bigV1);
    await page.getByRole('button', { name: 'Preview import' }).click();
    await expect(page.getByRole('alert').filter({ hasText: /51\.0 MB, above the supported 50 MB/ })).toBeVisible();
    expect((await heap()) - h0).toBeLessThan(40 * 1024 * 1024); // the files were never read into memory

    expect(await inspect(page)).toEqual(before);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export backup' }).click()]);
    expect(dl.suggestedFilename()).toMatch(/\.zip$/); // still fully usable
  });
});

test('F7: merging an older backup does not bring back a record deleted here', async ({ page }) => {
  await openSettings(page);
  await page.getByLabel('V1 backup file (.json)').setInputFiles({ name: 'v1.json', mimeType: 'application/json', buffer: Buffer.from(toBytes(typicalV1Backup({ days: 5, photos: 0 }))) });
  await page.getByRole('button', { name: 'Preview import' }).click();
  await region(page, 'V1 import preview').getByRole('button', { name: 'Import' }).click();
  await expect(statusWith(page, /^Imported/)).toBeVisible();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export backup' }).click()]);
  const zipPath = test.info().outputPath('backup.zip');
  await dl.saveAs(zipPath);

  // Undo the import: every imported record is deleted here (kept in history).
  await page.getByRole('button', { name: 'Undo…' }).first().click();
  await region(page, 'Undo preview').getByRole('button', { name: 'Undo import' }).click();
  await expect(statusWith(page, /^Import undone/)).toBeVisible();

  await page.getByLabel('Backup file to restore (.zip)').setInputFiles(zipPath);
  await page.getByRole('button', { name: 'Preview restore' }).click();
  const rp = region(page, 'Restore preview');
  await expect(rp).toContainText('deleted here (stay deleted)');
  await expect(rp).toContainText(/were deleted on this device; they stay deleted/);
  await rp.getByRole('button', { name: 'Restore' }).click();
  await expect(statusWith(page, /^Restore complete/)).toBeVisible();
  expect((await inspect(page)).liveImported).toBe(0);
});
