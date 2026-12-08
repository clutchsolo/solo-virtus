import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { toBytes, typicalV1Backup } from '../src/test/v1Fixtures';

// M2b in a real browser (Edge): V1 import, undo, backup export → restore in a fresh profile, Replace
// confirmation, undo restore, tampered archives, accessibility, and V1 storage logically unchanged (M2-16).
// Synthetic data only.

const v1File = (days = 14, photos = 2) => ({ name: 'v1-backup.json', mimeType: 'application/json', buffer: Buffer.from(toBytes(typicalV1Backup({ days, photos, photoBytes: 300 }))) });
const region = (page: Page, name: string) => page.getByRole('region', { name });
const statusWith = (page: Page, text: RegExp | string) => page.getByRole('status').filter({ hasText: text });

async function openSettings(page: Page) {
  await page.goto('./#/settings');
  await expect(page.getByLabel('V1 backup file (.json)')).toBeVisible();
}

/** Seed V1.1's own storage (localStorage key + IndexedDB 'soloVirtus') on this origin, and read it back. */
async function seedV1Storage(page: Page) {
  await page.evaluate(async () => {
    localStorage.setItem('soloVirtus1', JSON.stringify({ days: { '2030-01-07': { foods: [{ name: 'V1 only', cal: 1, protein: 1 }] } } }));
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('soloVirtus', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('photos', { keyPath: 'id' });
        req.result.createObjectStore('meta');
      };
      req.onsuccess = () => {
        const tx = req.result.transaction(['photos', 'meta'], 'readwrite');
        tx.objectStore('photos').put({ id: 'legacy-x', date: '2030-01-07', src: 'data:image/png;base64,iVBORw0KGgo=' });
        tx.objectStore('meta').put({ snapshot: 'x' }, 'preRestore');
        tx.oncomplete = () => (req.result.close(), resolve());
        tx.onerror = () => reject(tx.error);
      };
    });
  });
}
const readV1Storage = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const req = indexedDB.open('soloVirtus');
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['photos', 'meta'], 'readonly');
          const photos = tx.objectStore('photos').getAll();
          const metaKeys = tx.objectStore('meta').getAllKeys();
          const metaVals = tx.objectStore('meta').getAll();
          tx.oncomplete = () => (db.close(), resolve(JSON.stringify({ ls: localStorage.getItem('soloVirtus1'), version: db.version, photos: photos.result, meta: [metaKeys.result, metaVals.result] })));
        };
      }),
  );

test('V1 import: preview → import → repeat is a no-op → undo; V1 storage stays logically identical (M2-16)', async ({ page }) => {
  await page.goto('./');
  await seedV1Storage(page);
  const v1Before = await readV1Storage(page);
  await openSettings(page);

  await page.getByLabel('V1 backup file (.json)').setInputFiles(v1File());
  await page.getByRole('button', { name: 'Preview import' }).click();
  const preview = region(page, 'V1 import preview');
  await expect(preview).toContainText('v1-backup.json');
  await expect(preview).toContainText('new');
  await preview.getByRole('button', { name: 'Import' }).click();
  await expect(statusWith(page, /^Imported \d+ records/)).toBeVisible();

  await page.getByLabel('V1 backup file (.json)').setInputFiles(v1File());
  await page.getByRole('button', { name: 'Preview import' }).click();
  await expect(region(page, 'V1 import preview')).toContainText('already here');
  await expect(region(page, 'V1 import preview').getByRole('button', { name: 'Nothing to import' })).toBeDisabled();
  await region(page, 'V1 import preview').getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Undo…' }).first().click();
  await region(page, 'Undo preview').getByRole('button', { name: 'Undo import' }).click();
  await expect(statusWith(page, /^Import undone/)).toBeVisible();

  expect(await readV1Storage(page)).toBe(v1Before); // V1 key and V1 IndexedDB (photos, meta) unchanged
});

test('backup export → restore into a fresh browser profile (cross-profile review) → undo restore', async ({ page, browser }) => {
  await openSettings(page);
  await page.getByLabel('V1 backup file (.json)').setInputFiles(v1File(10, 1));
  await page.getByRole('button', { name: 'Preview import' }).click();
  await region(page, 'V1 import preview').getByRole('button', { name: 'Import' }).click();
  await expect(statusWith(page, /^Imported/)).toBeVisible();

  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export backup' }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^solo-virtus-backup-\d{4}-\d{2}-\d{2}\.zip$/);
  const zipPath = test.info().outputPath('backup.zip');
  await dl.saveAs(zipPath);

  const ctx = await browser.newContext(); // a separate, empty browser profile
  const other = await ctx.newPage();
  await openSettings(other);
  await other.getByLabel('Backup file to restore (.zip)').setInputFiles(zipPath);
  await other.getByRole('button', { name: 'Preview restore' }).click();
  const rp = region(other, 'Restore preview');
  await expect(rp).toContainText('added');
  const restore = rp.getByRole('button', { name: 'Restore' });
  await expect(restore).toBeDisabled(); // another profile's backup needs explicit review
  await rp.getByLabel(/made by another profile/).check();
  await restore.click();
  await expect(statusWith(other, /^Restore complete \(merge\)/)).toBeVisible();

  await other.getByRole('button', { name: 'Undo…' }).click();
  await region(other, 'Undo restore preview').getByRole('button', { name: 'Undo restore' }).click();
  await expect(statusWith(other, /^Restore undone/)).toBeVisible();
  await expect(other.getByRole('button', { name: 'Download redo copy' })).toBeVisible();
  await ctx.close();
});

test('Replace needs the typed confirmation; a tampered backup is rejected with nothing changed', async ({ page }) => {
  await openSettings(page);
  await page.getByLabel('V1 backup file (.json)').setInputFiles(v1File(5, 0));
  await page.getByRole('button', { name: 'Preview import' }).click();
  await region(page, 'V1 import preview').getByRole('button', { name: 'Import' }).click();
  await expect(statusWith(page, /^Imported/)).toBeVisible();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export backup' }).click()]);
  const zipPath = test.info().outputPath('b.zip');
  await dl.saveAs(zipPath);

  await page.getByLabel('Backup file to restore (.zip)').setInputFiles(zipPath);
  await page.getByLabel(/^Replace/).check();
  await page.getByRole('button', { name: 'Preview restore' }).click();
  const rp = region(page, 'Restore preview');
  const restore = rp.getByRole('button', { name: 'Restore' });
  await expect(restore).toBeDisabled();
  await rp.getByLabel(/Type REPLACE/).fill('replace');
  await expect(restore).toBeDisabled();
  await rp.getByLabel(/Type REPLACE/).fill('REPLACE');
  await restore.click();
  await expect(statusWith(page, /^Restore complete \(replace\)/)).toBeVisible();

  const bytes = readFileSync(zipPath);
  const bad = Buffer.from(bytes);
  const mid = Math.floor(bad.length / 2);
  bad.writeUInt8(bad.readUInt8(mid) ^ 0xff, mid); // flip a byte inside the archive
  await page.getByLabel('Backup file to restore (.zip)').setInputFiles({ name: 'bad.zip', mimeType: 'application/zip', buffer: bad });
  await page.getByRole('button', { name: 'Preview restore' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /not restored, nothing was changed/ })).toBeVisible();
  await page.getByLabel('Backup file to restore (.zip)').setInputFiles({ name: 'not-a-backup.zip', mimeType: 'application/zip', buffer: Buffer.from('PK not really') });
  await page.getByRole('button', { name: 'Preview restore' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /not restored, nothing was changed/ })).toBeVisible();
});

test('the Data screen: previews have no axe violations, targets are 44 px, keyboard reaches the actions', async ({ page }) => {
  for (const [w, h] of [[390, 844], [1440, 900]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await openSettings(page);
    await page.getByLabel('V1 backup file (.json)').setInputFiles(v1File(7, 1));
    await page.getByRole('button', { name: 'Preview import' }).click();
    await expect(region(page, 'V1 import preview')).toBeVisible();
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
    expect(r.violations.map((v) => `${v.impact} ${v.id}: ${v.nodes[0]?.target}`), `${w}px`).toEqual([]);
    const small = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('main button, main input, main summary')]
        .filter((el) => el.offsetParent !== null && (el as HTMLInputElement).type !== 'radio' && (el as HTMLInputElement).type !== 'checkbox')
        .map((el) => ({ t: el.textContent?.trim() || (el as HTMLInputElement).type, r: el.getBoundingClientRect() }))
        .filter(({ r }) => r.height < 44)
        .map(({ t, r }) => `${t} ${Math.round(r.height)}`),
    );
    expect(small).toEqual([]);
    await region(page, 'V1 import preview').getByRole('button', { name: 'Import' }).focus();
    await page.keyboard.press('Tab');
    await expect(region(page, 'V1 import preview').getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(region(page, 'V1 import preview')).toHaveCount(0);
  }
});
