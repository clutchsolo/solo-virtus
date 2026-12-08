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

const title = (page: Page) => page.locator('#page-title');
/** Navigate and wait until React has rendered the page (module scripts can finish after `load`). */
const go = async (page: Page, path: string) => {
  await page.goto(`./#${path}`);
  await title(page).waitFor();
};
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

const setTextSize = (page: Page, pct: number) =>
  pct === 100 ? Promise.resolve() : page.addStyleTag({ content: `html{font-size:${pct}% !important}` }).then(() => undefined);

/**
 * Bottom-tab labels must stay readable at any text size: rendered, not truncated or clipped, not shrunk
 * below the user's text size, inside their own link, not covered by anything, not overlapping each other
 * and fully on screen. Links stay at least 44×44 CSS px.
 */
async function expectBottomNavLabelsReadable(page: Page, textPct: number) {
  const r = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const links = [...document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Primary"] a')];
    const labels = links.map((a) => {
      const span = a.querySelector('span')!;
      const s = span.getBoundingClientRect();
      const l = a.getBoundingClientRect();
      const cs = getComputedStyle(span);
      const hit = document.elementFromPoint(s.left + s.width / 2, s.top + s.height / 2);
      return {
        text: span.textContent,
        rect: { left: s.left, right: s.right, top: s.top, bottom: s.bottom },
        rendered: cs.visibility === 'visible' && cs.display !== 'none' && s.width > 0 && s.height > 0,
        truncated: span.scrollWidth > Math.ceil(s.width) || cs.textOverflow === 'ellipsis',
        fontRatio: parseFloat(cs.fontSize) / rootPx,
        insideLink: s.left >= l.left - 0.5 && s.right <= l.right + 0.5 && s.top >= l.top - 0.5 && s.bottom <= l.bottom + 0.5,
        onScreen: s.left >= 0 && s.right <= vw && s.top >= 0 && s.bottom <= vh,
        uncovered: !!hit && span.contains(hit),
        link: { w: l.width, h: l.height },
      };
    });
    return { rootPx, labels };
  });
  expect(r.rootPx).toBeCloseTo(16 * (textPct / 100), 1);
  expect(r.labels.map((l) => l.text)).toEqual(TABS);
  for (const l of r.labels) {
    const where = `${l.text} at ${textPct}% text`;
    expect(l.rendered, `${where}: rendered`).toBe(true);
    expect(l.truncated, `${where}: truncated`).toBe(false);
    expect(l.fontRatio, `${where}: font not reduced`).toBeCloseTo(0.75, 2);
    expect(l.insideLink, `${where}: inside its link`).toBe(true);
    expect(l.onScreen, `${where}: on screen`).toBe(true);
    expect(l.uncovered, `${where}: not covered`).toBe(true);
    expect(l.link.w, `${where}: target width`).toBeGreaterThanOrEqual(44);
    expect(l.link.h, `${where}: target height`).toBeGreaterThanOrEqual(44);
  }
  const rects = r.labels.map((l) => l.rect);
  for (let i = 0; i < rects.length; i++)
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i]!;
      const b = rects[j]!;
      const overlap = a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      expect(overlap, `${TABS[i]} overlaps ${TABS[j]}`).toBe(false);
    }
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
        await setTextSize(page, 200);
        await expectNoHorizontalScroll(page);
        if (w < 1024) await expectContentClearOfBottomNav(page);
      }
    });
  }
});

test.describe('bottom tabs and header at large text sizes (review fix)', () => {
  const VIEWPORTS = [
    [320, 640], [390, 844], [768, 1024], [1023, 800], // portrait / tablet
    [844, 390], [667, 375], [932, 430], // landscape phones
    [640, 400], // 200% page zoom of 1280×800
  ] as const;

  for (const pct of [100, 150, 200]) {
    test(`tab labels readable at ${pct}% text on every mobile viewport`, async ({ page }) => {
      for (const [w, h] of VIEWPORTS) {
        await page.setViewportSize({ width: w, height: h });
        for (const path of ['/', '/progress']) {
          await go(page, path);
          await setTextSize(page, pct);
          await test.step(`${w}×${h} ${path}`, async () => {
            await expectBottomNavLabelsReadable(page, pct);
            await expectNoHorizontalScroll(page);
            await expectContentClearOfBottomNav(page);
          });
        }
      }
    });
  }

  test('tab labels readable at 400% page zoom (320×200)', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 200 });
    await go(page, '/');
    await expectBottomNavLabelsReadable(page, 100);
    await expectContentClearOfBottomNav(page);
  });

  test('normal text keeps the approved single row of five equal tabs, 64 px tall', async ({ page }) => {
    for (const [w, h] of [[320, 640], [390, 844], [844, 390]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await go(page, '/');
      const boxes = await bottomNav(page).getByRole('link').evaluateAll((els) =>
        els.map((e) => e.getBoundingClientRect()).map((r) => ({ top: r.top, w: r.width, h: r.height })),
      );
      const ulWidth = await bottomNav(page).locator('ul').evaluate((e) => e.getBoundingClientRect().width);
      expect(boxes).toHaveLength(5);
      expect(new Set(boxes.map((b) => Math.round(b.top))).size, `${w}×${h} one row`).toBe(1);
      for (const b of boxes) {
        expect(Math.abs(b.w - ulWidth / 5), `${w}×${h} equal widths`).toBeLessThanOrEqual(1);
        expect(b.h).toBe(64);
      }
    }
  });

  test('at 200% text on a phone the tabs wrap onto more rows instead of truncating', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await go(page, '/');
    await setTextSize(page, 200);
    const rows = await bottomNav(page).getByRole('link').evaluateAll(
      (els) => new Set(els.map((e) => Math.round(e.getBoundingClientRect().top))).size,
    );
    expect(rows).toBeGreaterThan(1);
  });

  for (const [w, h, pct] of [
    [390, 844, 200], [320, 640, 200], [667, 375, 200], [844, 390, 150],
    [844, 390, 100], [667, 375, 100], [320, 200, 100],
  ] as const) {
    test(`header and More menu usable at ${w}×${h}, ${pct}% text`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await go(page, '/');
      await setTextSize(page, pct);

      // Header: sticky only on tall viewports; on short ones it scrolls away.
      const header = page.getByRole('banner');
      expect(await header.evaluate((e) => getComputedStyle(e).position)).toBe(h >= 512 ? 'sticky' : 'relative');

      // Wordmark and More button are fully shown, not clipped, and on screen.
      for (const loc of [page.getByRole('link', { name: /SOLO VIRTUS/ }), moreButton(page)]) {
        await expect(loc).toBeInViewport({ ratio: 1 });
        const clipped = await loc.evaluate((e) =>
          [e, ...e.querySelectorAll(':not(.sr-only)')].some((c) => c.scrollWidth > c.clientWidth + 1 && getComputedStyle(c).overflow !== 'visible'),
        );
        expect(clipped).toBe(false);
      }

      await moreButton(page).click();
      const menu = page.getByRole('navigation', { name: 'More pages' });
      await expect(menu).toBeVisible();
      await expectNoHorizontalScroll(page);
      for (const label of MENU) {
        const link = menu.getByRole('link', { name: label });
        await link.scrollIntoViewIfNeeded();
        await expect(link, `${label} fully on screen`).toBeInViewport({ ratio: 1 });
        const box = (await link.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(w);
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
      }
      // Keyboard: reopen, Tab to the last item; it is focused and fully visible.
      await page.keyboard.press('Escape');
      await expect(moreButton(page)).toBeFocused();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(menu.getByRole('link', { name: 'Settings' })).toBeFocused();
      await expect(menu.getByRole('link', { name: 'Settings' })).toBeInViewport({ ratio: 1 });
    });
  }

  test('scroll padding matches the header and tab heights, so focus is never hidden under them', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await go(page, '/');
    await setTextSize(page, 200);
    await page.waitForFunction(() => {
      const nav = document.querySelector('nav[aria-label="Primary"]')!.getBoundingClientRect().height;
      return Math.abs(parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) - nav) < 1;
    });
    const r = await page.evaluate(() => ({
      top: parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop),
      header: document.querySelector('header')!.getBoundingClientRect().height,
    }));
    expect(Math.abs(r.top - r.header)).toBeLessThan(1);
  });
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
    // "Incomplete" = axe could not decide; each is reviewed by hand (docs/M1_ACCESSIBILITY_REVIEW.md).
    const incomplete: { scan: string; rule: string; impact: string | null | undefined; targets: string[]; message: string }[] = [];
    const scan = async (key: string) => {
      const r = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
        .analyze();
      summary[key] = { passes: r.passes.length, incomplete: r.incomplete.length, violations: r.violations.length };
      for (const v of r.violations) {
        summary[key]![`${v.impact}:${v.id}`] = v.nodes.length;
        if (v.impact === 'serious' || v.impact === 'critical') blocking.push(`${key} ${v.id}`);
      }
      for (const i of r.incomplete)
        incomplete.push({
          scan: key,
          rule: i.id,
          impact: i.impact,
          targets: i.nodes.map((n) => n.target.join(' ')),
          message: i.nodes[0]?.any[0]?.message ?? i.nodes[0]?.all[0]?.message ?? i.description,
        });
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
    await setTextSize(page, 200);
    await scan('390 menu-open 200% text');
    mkdirSync(RESULTS, { recursive: true });
    writeFileSync(`${RESULTS}/axe-summary.json`, JSON.stringify(summary, null, 2));
    writeFileSync(`${RESULTS}/axe-incomplete.json`, JSON.stringify(incomplete, null, 2));
    expect(blocking).toEqual([]);
  });
});
