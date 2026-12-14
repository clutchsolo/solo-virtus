import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { syntheticProgram } from '../src/test/syntheticProgram';

// M3b account flows in a real browser (M3B_PLAN §5: B1–B24). The app under test is the e2e build
// (scripts/build-e2e.mjs), configured for a mock project origin that does not exist. Every request to it is
// answered here, so nothing reaches a real server. Accounts and passwords are synthetic.

const ORIGIN = 'https://sv-e2e.mock.invalid';
const PASSWORD = 'synthetic-password-0001';
const NEW_PASSWORD = 'synthetic-password-0002';
type User = { id: string; email: string; password: string; allowed: boolean };
const USERS: User[] = [
  { id: '11111111-1111-4111-8111-111111111111', email: 'synthetic-a@example.invalid', password: PASSWORD, allowed: true },
  { id: '22222222-2222-4222-8222-222222222222', email: 'synthetic-b@example.invalid', password: PASSWORD, allowed: true },
  { id: '33333333-3333-4333-8333-333333333333', email: 'synthetic-c@example.invalid', password: PASSWORD, allowed: false },
];
const A = USERS[0]!;
const B = USERS[1]!;
const C = USERS[2]!;

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

type Mock = {
  log: string[];
  bodies: { path: string; body: string }[];
  users: User[];
  statusMode: 'ok' | 'down';
  logout: 'ok' | 'fail';
  pkce: 'ok' | 'used';
  current: User | null; // the user of the most recent session issued (for /user)
  statusFor: string[]; // the account whose token each authorization check carried
  hold: { userId: string; until: Promise<void> } | null; // delay that account's next authorization check
};

async function mockServer(context: BrowserContext): Promise<Mock> {
  const m: Mock = { log: [], bodies: [], users: USERS.map((u) => ({ ...u })), statusMode: 'ok', logout: 'ok', pkce: 'ok', current: null, statusFor: [], hold: null };
  let sid = 0;
  const session = (u: User) => {
    m.current = u;
    const now = Math.floor(Date.now() / 1000);
    const sessionId = `e2e-session-${++sid}`;
    const access = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: u.id, session_id: sessionId, exp: now + 3600, aud: 'authenticated', role: 'authenticated', email: u.email })}.c2ln`;
    return {
      access_token: access,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: now + 3600,
      refresh_token: `refresh-${sid}`,
      user: { id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, app_metadata: {}, user_metadata: {}, created_at: '2030-01-01T00:00:00Z' },
    };
  };
  const userOf = (u: User) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, app_metadata: {}, user_metadata: {}, created_at: '2030-01-01T00:00:00Z' });
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS', 'x-supabase-api-version': '2024-01-01' };
  const json = (status: number, body: unknown) => ({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const authErr = (status: number, code: string) => json(status, { code, error_code: code, msg: 'synthetic error' });
  await context.route(`${ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const key = `${req.method()} ${url.pathname}${url.searchParams.has('grant_type') ? `?grant_type=${url.searchParams.get('grant_type')}` : ''}`;
    m.log.push(key);
    m.bodies.push({ path: url.pathname + url.search, body: req.postData() ?? '' });
    const body = (() => {
      try {
        return JSON.parse(req.postData() ?? '{}') as Record<string, unknown>;
      } catch {
        return {};
      }
    })();
    const bearerUser = () => {
      const auth = req.headers()['authorization'] ?? '';
      const sub = (JSON.parse(Buffer.from(auth.split('.')[1] ?? '', 'base64url').toString() || '{}') as { sub?: string }).sub;
      return m.users.find((x) => x.id === sub) ?? null;
    };
    switch (key) {
      case 'POST /auth/v1/token?grant_type=password': {
        const u = m.users.find((x) => x.email === body.email);
        if (!u || u.password !== body.password) return route.fulfill(authErr(400, 'invalid_credentials'));
        return route.fulfill(json(200, session(u)));
      }
      case 'POST /auth/v1/token?grant_type=pkce': {
        if (m.pkce === 'used' || !body.code_verifier) return route.fulfill(authErr(400, 'flow_state_not_found'));
        return route.fulfill(json(200, session(A)));
      }
      case 'POST /auth/v1/logout':
        return m.logout === 'ok' ? route.fulfill({ status: 204, headers: cors }) : route.abort('internetdisconnected');
      // Like GoTrue: /user acts as the session whose token it was SENT (F19), never "the latest" one.
      case 'GET /auth/v1/user': {
        const u = bearerUser();
        return u ? route.fulfill(json(200, userOf(u))) : route.fulfill(authErr(403, 'session_not_found'));
      }
      case 'PUT /auth/v1/user': {
        const u = bearerUser();
        if (!u) return route.fulfill(authErr(403, 'session_not_found'));
        u.password = String(body.password ?? u.password);
        if (u.id === A.id) A.password = u.password;
        return route.fulfill(json(200, userOf(u)));
      }
      case 'POST /auth/v1/recover':
        return route.fulfill(json(200, {}));
      case 'POST /rest/v1/rpc/sv_account_status': {
        if (m.statusMode === 'down') return route.fulfill(json(503, { message: 'synthetic outage' }));
        const auth = req.headers()['authorization'] ?? '';
        const sub = JSON.parse(Buffer.from(auth.split('.')[1] ?? '', 'base64url').toString() || '{}').sub as string;
        const u = m.users.find((x) => x.id === sub);
        m.statusFor.push(u?.email ?? '-');
        if (m.hold && m.hold.userId === sub) {
          const h = m.hold;
          m.hold = null;
          await h.until;
        }
        if (!u?.allowed) return route.fulfill(json(403, { code: '42501', message: 'sv:not_authorized', details: null, hint: null }));
        return route.fulfill(json(200, { allowed: true }));
      }
      case 'POST /rest/v1/rpc/sv_register_device':
        return route.fulfill(json(200, { registered: true }));
      default:
        return route.fulfill(json(404, { message: 'not mocked' }));
    }
  });
  return m;
}

// Reset the mutable synthetic password between tests (PUT /user changes it).
test.beforeEach(() => {
  A.password = PASSWORD;
});

const consoleOf = (page: Page) => {
  const lines: string[] = [];
  page.on('console', (msg) => lines.push(msg.text()));
  page.on('pageerror', (e) => lines.push(e.message));
  return lines;
};

async function signIn(page: Page, u: User, password = u.password) {
  await page.goto('#/account/sign-in');
  await page.getByLabel('Email').fill(u.email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function linkProfile(page: Page) {
  await page.getByRole('button', { name: 'Link this profile…' }).click();
  await page.getByLabel(/Type the profile name/).fill('This device');
  await page.getByRole('button', { name: 'Link profile' }).click();
  await expect(page.getByTestId('account-message')).toContainText('Linked. Nothing was uploaded.');
}

async function signOutHere(page: Page) {
  await page.goto('#/settings');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByText('Records on this device haven’t been uploaded.').first()).toBeVisible();
  await page.getByRole('group', { name: 'Confirm sign out' }).getByRole('button', { name: 'Sign out' }).click();
}

const locked = (page: Page) => page.getByTestId('locked-profile');
const storedAuth = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('sv2-auth')));
const UPLOADS = /sv_apply_changes|sv_begin_initial_upload|sv_complete_initial_upload/;

test.describe('sign-in and authorization (B1, B2, B13, B24)', () => {
  test('wrong password, then a successful sign-in; nothing uploaded; the password is never logged or stored', async ({ page, context }) => {
    const m = await mockServer(context);
    const logs = consoleOf(page);
    await signIn(page, A, 'wrong-password-000');
    await expect(page.getByTestId('account-message')).toHaveText('Wrong email or password.');
    await signIn(page, A);
    await expect(page).toHaveURL(/#\/settings$/);
    await expect(page.getByTestId('account-email')).toHaveText(A.email);
    expect(m.log).toContain('POST /rest/v1/rpc/sv_account_status');
    expect(m.log.some((l) => UPLOADS.test(l))).toBe(false);
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
    expect(stored).not.toContain(PASSWORD);
    expect(logs.join('\n')).not.toContain(PASSWORD);
  });

  test('an authenticated but unauthorized account is refused and signed out locally; nothing is linked', async ({ page, context }) => {
    await mockServer(context);
    await signIn(page, C);
    await expect(page.getByTestId('account-message')).toContainText('can’t use SOLO Virtus sync');
    expect(await storedAuth(page)).toEqual([]);
    await page.goto('#/settings');
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await expect(locked(page)).toHaveCount(0);
  });
});

test.describe('binding and the durable lock (B6, B8, B16–B20)', () => {
  test('cancelled binding changes nothing; confirmed binding links without uploading', async ({ page, context }) => {
    const m = await mockServer(context);
    await signIn(page, A);
    await page.getByRole('button', { name: 'Link this profile…' }).click();
    await expect(page.getByText('Nothing is uploaded now.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Link profile' })).toBeDisabled();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByText('Linked profile').locator('xpath=following-sibling::dd[1]')).toHaveText('None');
    await linkProfile(page);
    await expect(page.getByText('This device (synthetic-a@example.invalid)')).toBeVisible();
    expect(m.log).toContain('POST /rest/v1/rpc/sv_register_device');
    expect(m.log.some((l) => UPLOADS.test(l))).toBe(false);
  });

  test('sign-out with the server unreachable still locks, removes the session, and stays locked after reload and a restored session', async ({ page, context }) => {
    const m = await mockServer(context);
    await signIn(page, A);
    await linkProfile(page);
    const oldSession = await page.evaluate(() => localStorage.getItem('sv2-auth'));
    m.logout = 'fail';
    await signOutHere(page);
    await expect(page.getByTestId('account-message')).toContainText('Locked on this device.');
    await expect(page.getByTestId('account-message')).toContainText('server couldn’t be reached');
    await expect(locked(page)).toBeVisible();
    expect(await storedAuth(page)).toEqual([]);
    // B18: a pre-lock session put back, then a restart: still locked. F20: at startup the stale session is
    // recognised as the one that was signed out, removed again, and ended on the (now reachable) server.
    await page.evaluate((s) => localStorage.setItem('sv2-auth', s!), oldSession);
    m.logout = 'ok';
    const logouts = m.log.filter((l) => l === 'POST /auth/v1/logout').length;
    await page.reload();
    await expect(locked(page)).toBeVisible();
    await expect(locked(page)).toContainText('Signed out on the server.');
    expect(await storedAuth(page)).toEqual([]);
    expect(m.log.filter((l) => l === 'POST /auth/v1/logout').length).toBe(logouts + 1);
  });

  test('offline sign-out locks at once; reconnecting does not unlock (B16)', async ({ page, context }) => {
    await mockServer(context);
    await signIn(page, A);
    await linkProfile(page);
    await context.setOffline(true);
    await signOutHere(page);
    await expect(locked(page)).toBeVisible();
    await expect(locked(page)).toContainText('Sign-in needs a connection.');
    expect(await storedAuth(page)).toEqual([]);
    await context.setOffline(false);
    await page.reload();
    await expect(locked(page)).toBeVisible();
  });

  test('sign-out in one tab locks the other at once; sign-in in the other unlocks both (B19, B20)', async ({ page, context }) => {
    await mockServer(context);
    await signIn(page, A);
    await linkProfile(page);
    const tab2 = await context.newPage();
    await tab2.goto('#/settings');
    await expect(tab2.getByTestId('account-settings')).toBeVisible();
    await expect(locked(tab2)).toHaveCount(0);
    await signOutHere(page);
    await expect(locked(tab2)).toBeVisible();
    await signIn(tab2, A);
    await expect(tab2).toHaveURL(/#\/settings$/);
    await expect(locked(tab2)).toHaveCount(0);
    await page.bringToFront();
    await expect(locked(page)).toHaveCount(0);
  });

  test('F19/F20: a sign-in whose check is delayed while another tab switches account never unlocks with the other account', async ({ page, context }) => {
    const m = await mockServer(context);
    await signIn(page, A);
    await linkProfile(page);
    await signOutHere(page);
    await expect(locked(page)).toBeVisible();
    let release!: () => void;
    m.hold = { userId: A.id, until: new Promise<void>((r) => (release = r)) };
    m.statusFor.length = 0;
    await signIn(page, A); // tab 1: A's authorization check is held by the server
    await expect.poll(() => m.statusFor).toEqual([A.email]);
    const tab2 = await context.newPage();
    await signIn(tab2, B); // tab 2 switches this browser to B, completely
    await expect(tab2).toHaveURL(/#\/settings$/);
    release();
    await expect(page.getByTestId('account-message')).toContainText('Another sign-in, sign-out or password reset happened');
    // Tab 1's held check carried A's token; B's token was checked once, by tab 2's own sign-in. (Tab 2's startup
    // check, made before it signed in, also carried A's token, as A was still stored then.)
    expect(m.statusFor[0]).toBe(A.email);
    expect(m.statusFor.filter((e) => e === B.email)).toHaveLength(1);
    const who = await page.evaluate(() => (JSON.parse(localStorage.getItem('sv2-auth') ?? '{}') as { user?: { email?: string } }).user?.email);
    expect(who).toBe(B.email); // tab 2's newer session was not removed
    await page.goto('#/settings');
    await expect(locked(page)).toBeVisible(); // A's profile stays locked
    await expect(locked(page)).toContainText('Another account is signed in');
  });

  test('another account cannot open the linked profile; the bound account unlocks it (B3, B7, B20)', async ({ page, context }) => {
    await mockServer(context);
    await signIn(page, A);
    await linkProfile(page);
    await signOutHere(page);
    await signIn(page, B);
    await expect(page).toHaveURL(/#\/settings$/);
    await expect(locked(page)).toContainText('Another account is signed in');
    await signOutHere(page);
    await signIn(page, A);
    await expect(locked(page)).toHaveCount(0);
  });
});

/** Every record of every local profile database, hashed in the page (B11: locks never touch records). */
const recordsDigest = (page: Page) =>
  page.evaluate(async () => {
    const names = ((await indexedDB.databases()) ?? []).map((d) => d.name!).filter((n) => n.startsWith('sv2-p-')).sort();
    const dump: Record<string, unknown> = {};
    for (const name of names) {
      const db = await new Promise<IDBDatabase>((res, rej) => {
        const r = indexedDB.open(name);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      // `sync_state` holds the sync generation, which every lock raises by design (M3c, §8.4): bookkeeping, not records.
      for (const store of [...db.objectStoreNames].filter((s) => s !== 'sync_state').sort()) {
        dump[`${name}/${store}`] = await new Promise((res, rej) => {
          const r = db.transaction(store).objectStore(store).getAll();
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
      }
      db.close();
    }
    const text = JSON.stringify(dump);
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return { bytes: text.length, sha: [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('') };
  });

test('B11: records are identical after linking, a failed sign-out, a restart, recovery and unlock; writes are refused while locked', async ({ page, context }) => {
  const m = await mockServer(context);
  await page.goto('#/settings');
  await page.getByLabel('Program file (.json)').setInputFiles({ name: 'demo-program.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(syntheticProgram())) });
  await page.getByLabel('Applies from').fill('2030-01-01');
  await page.getByRole('button', { name: 'Import program' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Imported.' })).toBeVisible();
  const before = await recordsDigest(page);
  expect(before.bytes).toBeGreaterThan(1000);
  await signIn(page, A);
  await linkProfile(page);
  m.logout = 'fail';
  await signOutHere(page);
  await expect(locked(page)).toBeVisible();
  await expect(page.getByLabel('Program file (.json)')).toHaveCount(0); // no data tools while locked
  await page.reload();
  expect(await recordsDigest(page)).toEqual(before);
  m.logout = 'ok';
  await page.goto('#/account/recover');
  await page.getByLabel('Email').fill(A.email);
  await page.getByRole('button', { name: 'Send reset email' }).click();
  await expect(page.getByRole('status')).toContainText('same browser');
  await page.goto('/?code=synthetic-code-0009');
  await expect(page.getByRole('heading', { name: 'Set a new password' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('account-message')).toContainText('cancelled');
  expect(await recordsDigest(page)).toEqual(before);
  await signIn(page, A);
  await expect(locked(page)).toHaveCount(0);
  expect(await recordsDigest(page)).toEqual(before);
});

test.describe('authorization recheck (B5, B9, B21)', () => {
  test('a temporary outage never locks; withdrawal locks on the next online check; reconnection triggers a check', async ({ page, context }) => {
    const m = await mockServer(context);
    await signIn(page, A);
    await linkProfile(page);
    m.statusMode = 'down';
    await page.reload();
    await expect.poll(() => m.log.filter((l) => l.endsWith('sv_account_status')).length).toBeGreaterThanOrEqual(3);
    await expect(page.getByTestId('account-settings')).toBeVisible();
    await expect(locked(page)).toHaveCount(0);
    // Offline: the authorized profile still opens (B9).
    await context.setOffline(true);
    await page.reload().catch(() => undefined);
    await context.setOffline(false);
    await page.goto('#/settings');
    await expect(locked(page)).toHaveCount(0);
    // Allow-list withdrawal: the next check (on reconnection) locks, data kept.
    m.statusMode = 'ok';
    m.users[0]!.allowed = false;
    const before = m.log.length;
    await context.setOffline(true);
    await context.setOffline(false);
    await expect.poll(() => m.log.slice(before).filter((l) => l.endsWith('sv_account_status')).length).toBeGreaterThanOrEqual(1);
    await page.reload();
    await expect(locked(page)).toContainText('not currently allowed');
  });
});

test.describe('password recovery (B12, B22, B23, B24)', () => {
  test('request → link → new password → sign-in unlocks; the code never stays in the address bar', async ({ page, context }) => {
    const m = await mockServer(context);
    const logs = consoleOf(page);
    await signIn(page, A);
    await linkProfile(page);
    await signOutHere(page);
    await page.goto('#/account/recover');
    await page.getByLabel('Email').fill(A.email);
    await page.getByRole('button', { name: 'Send reset email' }).click();
    await expect(page.getByTestId('account-message')).toContainText('same browser');
    const redirect = new URL(m.bodies.find((b) => b.path.startsWith('/auth/v1/recover'))!.path, ORIGIN).searchParams.get('redirect_to')!;
    const flow = new URL(redirect).searchParams.get('sb_flow_id');
    const code = 'synthetic-code-0001';
    await page.goto(`/?${flow ? `sb_flow_id=${flow}&` : ''}code=${code}`);
    await expect(page.getByRole('heading', { name: 'Set a new password' })).toBeVisible();
    expect(page.url()).not.toContain(code);
    expect(page.url()).toMatch(/\/#\/account\/recover$/);
    const pkce = m.bodies.find((b) => b.path.includes('grant_type=pkce'))!;
    expect(JSON.parse(pkce.body).code_verifier).toBeTruthy();
    // B22: the recovery session opens nothing; a reload returns to "Set a new password".
    await page.goto('#/settings');
    await expect(locked(page)).toBeVisible();
    await page.reload();
    await expect(page).toHaveURL(/#\/account\/recover$/);
    await expect(page.getByRole('heading', { name: 'Set a new password' })).toBeVisible();
    await page.getByLabel('New password (at least 12 characters)').fill(NEW_PASSWORD);
    await page.getByLabel('New password again').fill(NEW_PASSWORD);
    await page.getByRole('button', { name: 'Set new password' }).click();
    await expect(page.getByTestId('account-message')).toContainText('Sign in with your new password');
    expect(await storedAuth(page)).toEqual([]);
    await page.goto('#/settings');
    await expect(locked(page)).toBeVisible();
    await signIn(page, A, NEW_PASSWORD);
    await expect(page).toHaveURL(/#\/settings$/);
    await expect(locked(page)).toHaveCount(0);
    const everything = logs.join('\n') + JSON.stringify(await page.evaluate(() => ({ ...localStorage })));
    for (const secret of [code, NEW_PASSWORD, PASSWORD]) expect(everything).not.toContain(secret);
  });

  test('a link opened without this browser\'s verifier, an expired link and a reused link each get a specific message and open nothing', async ({ page, context }) => {
    const m = await mockServer(context);
    await page.goto('/?code=synthetic-code-0002');
    await expect(page.getByRole('alert')).toContainText('browser where you asked for it');
    expect(page.url()).not.toContain('synthetic-code');
    expect(await storedAuth(page)).toEqual([]);
    expect(m.log.some((l) => l.includes('pkce'))).toBe(false); // the SDK refuses before contacting the server
    await page.goto('/?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');
    await expect(page.getByRole('alert')).toContainText('expired');
    expect(page.url()).not.toContain('error');
    // Reused: a verifier exists (a request was made here), but the server says the code was already used.
    await page.goto('#/account/recover');
    await page.getByLabel('Email').fill(A.email);
    await page.getByRole('button', { name: 'Send reset email' }).click();
    await expect(page.getByRole('status')).toContainText('same browser');
    m.pkce = 'used';
    await page.goto('/?code=synthetic-code-0003');
    await expect(page.getByRole('alert')).toContainText('already been used');
    expect(await page.evaluate(() => localStorage.getItem('sv2-auth'))).toBeNull();
    await expect(page.getByRole('button', { name: 'Send reset email' })).toBeVisible(); // request a new link works
  });
});

test.describe('accessibility of the account screens (axe)', () => {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1440, height: 900 },
  ]) {
    test(`no serious or critical violations at ${viewport.width}px`, async ({ page, context }) => {
      await mockServer(context);
      await page.setViewportSize(viewport);
      const scan = async (name: string) => {
        const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
        const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${name}: ${v.id}`);
        expect(bad).toEqual([]);
      };
      await page.goto('#/account/sign-in');
      await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
      await scan('sign-in');
      await page.goto('#/account/recover');
      await expect(page.getByRole('button', { name: 'Send reset email' })).toBeVisible();
      await scan('recover');
      await signIn(page, A);
      await linkProfile(page);
      await scan('account (signed in, linked)');
      await page.getByRole('button', { name: 'Sign out everywhere…' }).click();
      await scan('sign out everywhere');
      await page.getByRole('button', { name: 'Cancel' }).click();
      await signOutHere(page);
      await expect(locked(page)).toBeVisible();
      await scan('locked profile');
      // 44 px targets on the account screens.
      const small = await page.evaluate(() =>
        [...document.querySelectorAll('main a, main button, main summary, main input')]
          .filter((el) => (el as HTMLElement).offsetParent !== null)
          .map((el) => el.getBoundingClientRect())
          .filter((r) => r.height < 44)
          .map((r) => r.height),
      );
      expect(small).toEqual([]);
    });
  }
});
