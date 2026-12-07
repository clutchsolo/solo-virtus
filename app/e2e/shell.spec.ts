import { mkdirSync, writeFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// M1 acceptance (docs/M1_PROPOSAL.md §6, DECISIONS.md D2/Q2). Synthetic, empty state only.

const PAGES = [
  ['/', 'Today'],
  ['/train', 'Train'],
  ['/fuel', 'Fuel'],
  ['/recover', 'Recover'],
  ['/progress', 'Progress'],
  ['/coach', 'Coach'],
  ['/schedule', 'Schedule'],
  ['/settings', 'Settings'],
] as const;
const TABS = ['Today', 'Train', 'Fuel', 'Recover', 'Progress'];
const MENU = ['Coach', 'Schedule', 'Settings'];
const APPROVED_PATH = 'M3 8 C6 2 9 2 12 8 S18 14 21 8 M3 16 C6 10 9 10 12 16 S18 22 21 16';
const RESULTS = 'test-results';

const go = (page: Page, path: string) => page.goto(`./#${path}`);
const title = (page: Page) => page.locator('#page-title');
const bottomNav = (page: Page) => page.getByRole('navigation', { name: 'Primary' });
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const moreButton = (page: Page) => page.getByRole('button', { name: 'More' });

async function expectNoHorizontalScroll(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    width: document.documentElement.clientWidth,
  }));
  expect(scroll, 'horizontal overflow').toBeLessThanOrEqual(width);
}

/** Last piece of page content must end above the fixed bottom navigation when scrolled to the end. */
async function expectContentClearOfBottomNav(page: Page) {
  const r = await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    const nav = document.querySelector('nav[aria-label="Primary"]')!.getBoundingClientRect();
    let bottom = 0;
    for (const el of document.querySelectorAll('main *')) bottom = Math.max(bottom, el.getBoundingClientRect().bottom);
    return { bottom, navTop: nav.top };
  });
  expect(r.bottom).toBeLessThanOrEqual(r.navTop + 0.5);
}

async function expectMobileLayout(page: Page, mobile: boolean) {
  if (mobile) {
    await expect(bottomNav(page)).toBeVisible();
    await expect(moreButton(page)).toBeVisible();
    await expect(sidebar(page)).toBeHidden();
  } else {
    await expect(sidebar(page)).toBeVisible();
    await expect(bottomNav(page)).toBeHidden();
    await expect(moreButton(page)).toBeHidden();
  }
}

test.describe('responsive layout and breakpoint (Q2: 1024 px)', () => {
  for (const [w, h] of [[320, 640], [390, 844], [768, 1024], [1023, 800], [1024, 800], [1440, 900]] as const) {
    test(`${w}×${h}: ${w < 1024 ? 'mobile tabs + header menu' : 'desktop sidebar'}, no horizontal scroll`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      for (const [path] of PAGES) {
        await go(page, path);
        await expectMobileLayout(page, w < 1024);
        await expectNoHorizontalScroll(page);
        if (w < 1024) await expectContentClearOfBottomNav(page);
      }
    });
  }

  for (const [w, h] of [[844, 390], [667, 375], [932, 430]] as const) {
    test(`landscape phone ${w}×${h}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      for (const [path] of PAGES) {
        await go(page, path);
        await expectMobileLayout(page, true);
        await expectNoHorizontalScroll(page);
        await expectContentClearOfBottomNav(page);
      }
    });
  }
});

test.describe('zoom and text size', () => {
  // Browser zoom shrinks the CSS viewport: 1280×800 at 200% = 640×400, at 400% = 320×200 (WCAG reflow).
  for (const [w, h, label] of [[640, 400, '200%'], [320, 200, '400%']] as const) {
    test(`page zoom ${label} of 1280×800`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
      const page = await ctx.newPage();
      for (const [path] of PAGES) {
        await go(page, path);
        await expectMobileLayout(page, true);
        await expectNoHorizontalScroll(page);
      }
      await ctx.close();
    });
  }

  for (const [w, h] of [[390, 844], [1024, 800]] as const) {
    test(`text size 200% at ${w}×${h}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      for (const [path] of PAGES) {
        await go(page, path);
        await page.addStyleTag({ content: 'html{font-size:200% !important}' });
        await expectNoHorizontalScroll(page);
        if (w < 1024) await expectContentClearOfBottomNav(page);
      }
    });
  }
});

test.describe('navigation by touch and keyboard (D2)', () => {
  test('phone: every route reachable by touch', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    await go(page, '/');
    for (const label of TABS) {
      await bottomNav(page).getByRole('link', { name: label }).tap();
      await expect(title(page)).toHaveText(label === 'Today' ? /^Good (morning|afternoon|evening)\.$/ : label);
      await expect(bottomNav(page).getByRole('link', { name: label })).toHaveAttribute('aria-current', 'page');
    }
    for (const label of MENU) {
      await moreButton(page).tap();
      await page.getByRole('navigation', { name: 'More pages' }).getByRole('link', { name: label }).tap();
      await expect(title(page)).toHaveText(label);
      await expect(page.getByRole('navigation', { name: 'More pages' })).toBeHidden();
    }
    await ctx.close();
  });

  test('desktop: sidebar tab order covers all eight pages; Enter navigates and focuses the page title', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await go(page, '/');
    const order: string[] = [];
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      order.push(await page.evaluate(() => (document.activeElement as HTMLElement).innerText.trim().split('\n')[0] ?? ''));
    }
    expect(order.slice(0, 2)).toEqual(['Skip to content', 'SOLO VIRTUS']);
    expect(order.slice(2, 10)).toEqual(PAGES.map(([, l]) => l));

    for (const [, label] of PAGES.slice(1)) {
      await sidebar(page).getByRole('link', { name: label }).focus();
      await page.keyboard.press('Enter');
      await expect(title(page)).toHaveText(label);
      await expect(title(page)).toBeFocused();
    }
  });

  test('phone: keyboard reaches tabs and the header menu', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await go(page, '/');
    const names: string[] = [];
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab');
      names.push(await page.evaluate(() => (document.activeElement as HTMLElement).innerText.trim().split('\n')[0] ?? ''));
    }
    expect(names).toEqual(['Skip to content', 'SOLO VIRTUS', 'More', ...TABS]);
  });

  test('header menu: opens with focus on first item, Escape closes and restores focus, outside tap closes', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await go(page, '/');
    const button = moreButton(page);
    const menu = page.getByRole('navigation', { name: 'More pages' });

    await button.focus();
    await page.keyboard.press('Enter');
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await expect(menu.getByRole('link', { name: 'Coach' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toBeFocused();

    await button.click();
    await expect(menu).toBeVisible();
    await page.mouse.click(200, 500);
    await expect(menu).toBeHidden();

    // Keyboard: Tab through items, Enter navigates, menu closes, focus moves to the new page title.
    await button.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await expect(menu.getByRole('link', { name: 'Schedule' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(title(page)).toHaveText('Schedule');
    await expect(title(page)).toBeFocused();
    await expect(menu).toBeHidden();
    await expect(button).toHaveCSS('color', 'rgb(198, 166, 107)'); // bronze: current page is in the menu

    // Tabbing past the last item closes the menu.
    await button.focus();
    await page.keyboard.press('Enter');
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
    await expect(menu).toBeHidden();
  });

  test('skip link moves focus to the page title without changing the route', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await go(page, '/coach');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(title(page)).toBeFocused();
    expect(page.url()).toContain('#/coach');
  });

  test('unknown route falls back to Today', async ({ page }) => {
    await go(page, '/does-not-exist');
    await expect(title(page)).toHaveText(/^Good (morning|afternoon|evening)\.$/);
  });
});

test.describe('touch targets, motion, content', () => {
  for (const [w, h] of [[390, 844], [1440, 900]] as const) {
    test(`interactive targets are at least 44×44 CSS px at ${w}×${h}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      for (const [path] of PAGES) {
        await go(page, path);
        if (w < 1024) await moreButton(page).click();
        const small = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('a, button')]
            .filter((el) => el.offsetParent !== null && el.innerText !== 'Skip to content')
            .map((el) => ({ t: el.innerText.trim(), r: el.getBoundingClientRect() }))
            .filter(({ r }) => r.width < 44 || r.height < 44)
            .map(({ t, r }) => `${t} ${Math.round(r.width)}×${Math.round(r.height)}`),
        );
        expect(small).toEqual([]);
      }
    });
  }

  test('reduced motion disables transitions', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await go(page, '/');
    const link = bottomNav(page).getByRole('link', { name: 'Train' });
    expect(await link.evaluate((el) => getComputedStyle(el).transitionDuration)).not.toBe('0s');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await link.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s');
  });

  test('every page except Today shows a clearly labelled unavailable state', async ({ page }) => {
    for (const [path] of PAGES.slice(1)) {
      await go(page, path);
      await expect(page.getByText('Not yet available. Nothing on this page is recorded or saved yet.')).toBeVisible();
    }
    await go(page, '/');
    await expect(page.getByText(/^Not yet available\./).first()).toBeVisible();
  });

  for (const [hour, word] of [[8, 'morning'], [13, 'afternoon'], [19, 'evening']] as const) {
    test(`greeting at ${hour}:00 local is "${word}" with no personal identifiers`, async ({ page }) => {
      await page.clock.setFixedTime(new Date(2030, 0, 7, hour, 0));
      await go(page, '/');
      await expect(title(page)).toHaveText(`Good ${word}.`);
      await expect(page.getByText('Monday / January 7')).toBeVisible();
    });
  }

  test('Double Flow icon in the page matches the approved SVG exactly', async ({ page }) => {
    await go(page, '/recover');
    const svg = page.locator('svg:has(path[d="' + APPROVED_PATH + '"])');
    await expect(svg).toHaveCount(1);
    const attrs = await svg.evaluate((el) =>
      ['viewBox', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin'].map((a) => el.getAttribute(a)),
    );
    expect(attrs).toEqual(['0 0 24 24', 'none', 'currentColor', '2', 'round', 'round']);
  });
});

test.describe('network and security', () => {
  test('no third-party runtime requests, no console errors, CSP present', async ({ page }) => {
    const urls: string[] = [];
    const errors: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));
    for (const [w, h] of [[390, 844], [1440, 900]] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const [path] of PAGES) await go(page, path);
    }
    const foreign = urls.filter((u) => !u.startsWith('http://127.0.0.1:4173/') && !u.startsWith('data:'));
    expect(foreign).toEqual([]);
    expect(errors).toEqual([]);
    const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("connect-src 'self'");
  });

  test('fonts are served from the app origin (records sizes for the report)', async ({ page }) => {
    const fonts: { url: string; bytes: number }[] = [];
    page.on('response', async (r) => {
      if (/\.woff2?$/.test(r.url())) fonts.push({ url: r.url().split('/').pop()!, bytes: (await r.body()).length });
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await go(page, '/');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    expect(fonts.length).toBeGreaterThan(0);
    expect(fonts.every((f) => f.url.endsWith('.woff2'))).toBe(true);
    mkdirSync(RESULTS, { recursive: true });
    writeFileSync(`${RESULTS}/fonts-today.json`, JSON.stringify(fonts, null, 2));
  });
});

test.describe('automated accessibility scan (axe-core)', () => {
  // Automated checks catch only part of WCAG; this is not a full accessibility audit.
  test('no serious or critical violations on any page, phone and desktop, menu open and closed', async ({ page }) => {
    const summary: Record<string, Record<string, number>> = {};
    const blocking: string[] = [];
    const scan = async (key: string) => {
      const r = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
        .analyze();
      summary[key] = { passes: r.passes.length, incomplete: r.incomplete.length, violations: r.violations.length };
      for (const v of r.violations) {
        summary[key]![`${v.impact}:${v.id}`] = v.nodes.length;
        if (v.impact === 'serious' || v.impact === 'critical') blocking.push(`${key} ${v.id}`);
      }
    };
    for (const [w, h] of [[390, 844], [1440, 900]] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const [path, label] of PAGES) {
        await go(page, path);
        await scan(`${w} ${label}`);
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await go(page, '/');
    await moreButton(page).click();
    await scan('390 menu-open');
    mkdirSync(RESULTS, { recursive: true });
    writeFileSync(`${RESULTS}/axe-summary.json`, JSON.stringify(summary, null, 2));
    expect(blocking).toEqual([]);
  });
});
