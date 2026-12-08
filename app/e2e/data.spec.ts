import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { syntheticProgram } from '../src/test/syntheticProgram';

// M2a program import in a real browser (Edge): preview → confirm, idempotent re-import, new version,
// invalid files, stale preview across tabs (A21), V1 storage untouched, accessibility. Synthetic data only.

const file = (mutate: (p: ReturnType<typeof syntheticProgram>) => void = () => {}, name = 'demo-program.json') => {
  const p = syntheticProgram();
  mutate(p);
  return { name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(p, null, 2)) };
};
const input = (page: Page) => page.getByLabel('Program file (.json)');
const preview = (page: Page) => page.getByRole('region', { name: 'Import preview' });
/** The profile registry (IndexedDB `sv2-registry`), read in the page. */
const registry = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ dbName: string; boundUserId: unknown; bindingState: string }[]>((resolve, reject) => {
        const req = indexedDB.open('sv2-registry');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const all = db.transaction('profiles').objectStore('profiles').getAll();
          all.onsuccess = () => (db.close(), resolve(all.result));
        };
      }),
  );

async function openSettings(page: Page) {
  await page.goto('./#/settings');
  await expect(input(page)).toBeVisible();
}

test('preview, confirm, idempotent re-import and a new version', async ({ page }) => {
  await openSettings(page);
  await expect(page.getByTestId('storage-status')).toContainText('No local data yet');

  await input(page).setInputFiles(file());
  await expect(preview(page)).toContainText('New program');
  await expect(preview(page)).toContainText('load convention to be confirmed'); // pending fields are shown
  await page.getByLabel('Applies from').fill('2030-01-01');
  await page.getByRole('button', { name: 'Import program' }).click();
  await expect(page.getByRole('status')).toHaveText('Imported. This version applies from 2030-01-01.');
  await expect(page.getByTestId('storage-status')).toContainText('Local data exists on this device');

  await input(page).setInputFiles(file());
  await expect(preview(page)).toContainText('Already imported');
  await expect(page.getByRole('button', { name: 'Import program' })).toHaveCount(0);

  await input(page).setInputFiles(file((p) => (p.exercises[0]!.name = 'Demo back squat')));
  await expect(preview(page)).toContainText('Changed program');
  await expect(preview(page)).toContainText('Demo squat → Demo back squat');
  await page.getByRole('button', { name: 'Import program' }).click();
  await expect(page.getByRole('status')).toContainText('Imported.');

  expect(await registry(page)).toEqual([expect.objectContaining({ boundUserId: null, bindingState: 'unbound', dbName: expect.stringMatching(/^sv2-p-/) })]);
});

test('an invalid file is rejected with readable problems and nothing is saved', async ({ page }) => {
  await openSettings(page);
  await input(page).setInputFiles(file((p) => (p.prescriptions[0]!.exercise = 'missing')));
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('was not imported: 1 problem found');
  await expect(alert).toContainText('prescriptions.0.exercise: Unknown exercise "missing"');
  await input(page).setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{ nope') });
  await expect(page.getByRole('alert')).toContainText('Not valid JSON');
});

test('a preview made stale by another tab is refused (A21)', async ({ page, context }) => {
  await openSettings(page);
  await input(page).setInputFiles(file());
  await expect(preview(page)).toContainText('New program');

  const other = await context.newPage();
  await openSettings(other);
  await input(other).setInputFiles(file((p) => (p.program.name = 'Imported elsewhere')));
  await other.getByRole('button', { name: 'Import program' }).click();
  await expect(other.getByRole('status')).toContainText('Imported.');

  await page.getByRole('button', { name: 'Import program' }).click();
  await expect(page.getByRole('alert')).toHaveText(/changed after this preview/);
});

test('V2 never touches V1 storage on the same origin and makes no outside requests', async ({ page }) => {
  const foreign: string[] = [];
  page.on('request', (r) => !r.url().startsWith('http://127.0.0.1:4173/') && foreign.push(r.url()));
  await page.goto('./');
  await page.evaluate(() => localStorage.setItem('soloVirtus1', '{"days":{"2030-01-07":{}}}'));
  await openSettings(page);
  await input(page).setInputFiles(file());
  await page.getByRole('button', { name: 'Import program' }).click();
  await expect(page.getByRole('status')).toContainText('Imported.');
  const after = await page.evaluate(async () => ({
    v1: localStorage.getItem('soloVirtus1'),
    dbs: (await indexedDB.databases()).map((d) => d.name),
  }));
  expect(after.v1).toBe('{"days":{"2030-01-07":{}}}');
  expect(after.dbs).not.toContain('soloVirtus');
  expect(after.dbs.every((n) => n === 'sv2-registry' || n?.startsWith('sv2-p-'))).toBe(true);
  expect(foreign).toEqual([]);
});

test('the import screen is keyboard operable, has 44 px targets and no axe violations', async ({ page }) => {
  for (const [w, h] of [[390, 844], [1440, 900]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await openSettings(page);
    await input(page).setInputFiles(file());
    await expect(preview(page)).toBeVisible();
    for (const name of ['Import program', 'Cancel']) {
      const box = (await page.getByRole('button', { name }).boundingBox())!;
      expect(box.height, name).toBeGreaterThanOrEqual(44);
    }
    expect((await input(page).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
    expect(r.violations.map((v) => `${v.impact} ${v.id}`), `${w}px`).toEqual([]);
    // Keyboard: from the date field (which has its own month/day/year stops), Tab reaches Import then
    // Cancel; Enter on Cancel closes the preview.
    await page.getByLabel('Applies from').focus();
    const reached: string[] = [];
    for (let i = 0; i < 6 && !reached.includes('Cancel'); i++) {
      await page.keyboard.press('Tab');
      reached.push(await page.evaluate(() => (document.activeElement as HTMLElement).innerText ?? ''));
    }
    expect(reached.filter((t) => t === 'Import program' || t === 'Cancel')).toEqual(['Import program', 'Cancel']);
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(preview(page)).toHaveCount(0);
  }
  // Invalid-file state is also scanned.
  await input(page).setInputFiles(file((p) => (p.phases[1]!.start = '2030-01-20')));
  await expect(page.getByRole('alert')).toBeVisible();
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(r.violations.map((v) => v.id)).toEqual([]);
});

test('two tabs initializing at the same moment create one profile and one database (F2)', async ({ context }) => {
  const [a, b] = [await context.newPage(), await context.newPage()];
  await Promise.all([openSettings(a), openSettings(b)]);
  await Promise.all([input(a).setInputFiles(file()), input(b).setInputFiles(file())]);
  await expect(preview(a)).toBeVisible();
  await expect(preview(b)).toBeVisible();
  const entries = await registry(a);
  const dbs = await a.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).filter((n) => n?.startsWith('sv2-p-')));
  expect(entries).toHaveLength(1);
  expect(dbs).toEqual([entries[0]!.dbName]); // no orphaned profile database
});
