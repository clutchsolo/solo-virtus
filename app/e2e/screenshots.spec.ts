import { test } from '@playwright/test';

// Review screenshots with empty/synthetic state and a fixed synthetic clock.
// Only runs when SCREENSHOT_DIR is set: SCREENSHOT_DIR=../docs/screenshots/m1 npx playwright test screenshots
const dir = process.env.SCREENSHOT_DIR;
test.skip(!dir, 'set SCREENSHOT_DIR to capture review screenshots');

const shots = [
  { name: 'phone-today', w: 390, h: 844, path: '/' },
  { name: 'phone-recover', w: 390, h: 844, path: '/recover' },
  { name: 'phone-menu-open', w: 390, h: 844, path: '/train', menu: true },
  { name: 'phone-landscape-train', w: 844, h: 390, path: '/train' },
  { name: 'desktop-today', w: 1440, h: 900, path: '/' },
  { name: 'desktop-coach', w: 1440, h: 900, path: '/coach' },
];

for (const s of shots) {
  test(s.name, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await page.clock.setFixedTime(new Date(2030, 0, 7, 14, 0));
    await page.goto(`./#${s.path}`);
    await page.evaluate(() => document.fonts.ready);
    if (s.menu) await page.getByRole('button', { name: 'More' }).click();
    await page.screenshot({ path: `${dir}/${s.name}.png` });
    await ctx.close();
  });
}
