import { test } from '@playwright/test';
import { syntheticProgram } from '../src/test/syntheticProgram';

// Review screenshots with empty/synthetic state and a fixed synthetic clock.
// Only runs when SCREENSHOT_DIR is set: SCREENSHOT_DIR=../docs/screenshots/m1 npx playwright test screenshots
const dir = process.env.SCREENSHOT_DIR;
test.skip(!dir, 'set SCREENSHOT_DIR to capture review screenshots');

const shots: { name: string; w: number; h: number; path: string; menu?: boolean; text?: number; importPreview?: boolean }[] = [
  { name: 'phone-today', w: 390, h: 844, path: '/' },
  { name: 'phone-recover', w: 390, h: 844, path: '/recover' },
  { name: 'phone-menu-open', w: 390, h: 844, path: '/train', menu: true },
  { name: 'phone-landscape-train', w: 844, h: 390, path: '/train' },
  // Navigation at increased text size (review fix): labels wrap onto more rows, never truncate.
  { name: 'phone-today-text200', w: 390, h: 844, path: '/', text: 200 },
  { name: 'phone-320-progress-text200', w: 320, h: 640, path: '/progress', text: 200 },
  { name: 'phone-menu-open-text200', w: 390, h: 844, path: '/train', menu: true, text: 200 },
  { name: 'phone-landscape-menu-open-text200', w: 667, h: 375, path: '/train', menu: true, text: 200 },
  { name: 'phone-landscape-today-text150', w: 844, h: 390, path: '/', text: 150 },
  { name: 'desktop-today', w: 1440, h: 900, path: '/' },
  // M2a: program import preview (synthetic program).
  { name: 'm2a-phone-import-preview', w: 390, h: 844, path: '/settings', importPreview: true },
  { name: 'm2a-desktop-import-preview', w: 1440, h: 900, path: '/settings', importPreview: true },
  { name: 'desktop-coach', w: 1440, h: 900, path: '/coach' },
];

for (const s of shots) {
  test(s.name, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await page.clock.setFixedTime(new Date(2030, 0, 7, 14, 0));
    await page.goto(`./#${s.path}`);
    if (s.text) await page.addStyleTag({ content: `html{font-size:${s.text}% !important}` });
    await page.evaluate(() => document.fonts.ready);
    if (s.menu) await page.getByRole('button', { name: 'More' }).click();
    if (s.importPreview) {
      const buffer = Buffer.from(JSON.stringify(syntheticProgram()));
      await page.getByLabel('Program file (.json)').setInputFiles({ name: 'demo-program.json', mimeType: 'application/json', buffer });
      await page.getByRole('region', { name: 'Import preview' }).scrollIntoViewIfNeeded();
    }
    await page.screenshot({ path: `${dir}/${s.name}.png` });
    await ctx.close();
  });
}
