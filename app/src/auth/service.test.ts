import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { newId } from '../data/ids';
import { createProfile, getProfile, readDeviceState, type RegistryOptions } from '../data/profiles';
import { decideAccess } from './access';
import { captureRecoveryFromUrl, takeCapturedRecovery } from './recoveryUrl';
import { accessFor, bindToAccount, cancelRecovery, checkAuthorization, requestRecovery, resumeRecovery, setNewPassword, signIn, signOut, type ClientLike, type Deps } from './service';
import { AUTH_STORAGE_KEY, readStoredSession } from './session';

// M3b account flows against a fake auth server (A35, A36, A37, B1–B24). Synthetic identities only.

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const token = (sub: string, sid: string) => `${b64({ alg: 'none' })}.${b64({ sub, session_id: sid })}.sig`;

class MemoryStorage {
  m = new Map<string, string>();
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, v);
  removeItem = (k: string) => void this.m.delete(k);
  key = (i: number) => [...this.m.keys()][i] ?? null;
  get length() {
    return this.m.size;
  }
}

type Behaviour = {
  status?: () => { error: unknown } | Promise<never>; // sv_account_status
  signOutError?: unknown;
  signOutThrows?: boolean;
  getUserError?: unknown;
  exchange?: () => { data: { session: { access_token: string } | null }; error: unknown };
  updateUserError?: unknown;
  resetError?: unknown;
  onSignOut?: () => void | Promise<void>;
  onExchange?: () => void | Promise<void>;
};

function world(b: Behaviour = {}) {
  const storage = new MemoryStorage();
  const registry: RegistryOptions = { name: `sv2-registry-svc-${newId()}`, legacy: null };
  const calls: string[] = [];
  const exchanged: { code: string; flowId: string | null }[] = [];
  let online = true;
  let sid = 0;
  const persist = (user: string, sessionId: string) => {
    storage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ access_token: token(user, sessionId), user: { id: user, email: 'synthetic-a@example.invalid' } }));
    return { access_token: token(user, sessionId) };
  };
  const client = {
    auth: {
      signInWithPassword: (async ({ password }: { email: string; password: string }) => {
        calls.push('signInWithPassword');
        if (password !== 'correct horse battery') return { data: { session: null, user: null }, error: { code: 'invalid_credentials', status: 400 } };
        return { data: { session: persist(USER, `s${++sid}`), user: {} }, error: null };
      }) as never,
      signOut: (async ({ scope }: { scope: string }) => {
        calls.push(`signOut:${scope}`);
        await b.onSignOut?.();
        if (b.signOutThrows) throw new Error('network');
        return { error: b.signOutError ?? null };
      }) as never,
      getSession: (async () => {
        calls.push('getSession');
        return { data: { session: readStoredSession(storage) ? {} : null }, error: null };
      }) as never,
      getUser: (async () => {
        calls.push('getUser');
        return b.getUserError ? { data: { user: null }, error: b.getUserError } : { data: { user: {} }, error: null };
      }) as never,
      resetPasswordForEmail: (async () => {
        calls.push('resetPasswordForEmail');
        return { data: {}, error: b.resetError ?? null };
      }) as never,
      exchangeCodeForSession: (async (code: string, opts?: { flowId?: string }) => {
        calls.push('exchangeCodeForSession');
        exchanged.push({ code, flowId: opts?.flowId ?? null });
        await b.onExchange?.();
        if (b.exchange) return b.exchange();
        return { data: { session: persist(USER, 'recovery-session') }, error: null };
      }) as never,
      updateUser: (async () => {
        calls.push('updateUser');
        return { data: {}, error: b.updateUserError ?? null };
      }) as never,
    },
    rpc: async (fn: string) => {
      calls.push(`rpc:${fn}`);
      if (fn === 'sv_account_status') return b.status ? ((await b.status()) as { data: unknown; error: unknown }) : { data: {}, error: null };
      return { data: null, error: null };
    },
  };
  // The pinned client of this fake is the same fake server (it has one session at a time).
  const pinned = async () => ({
    rpc: client.rpc,
    getUser: client.auth.getUser as () => Promise<{ error: unknown }>,
    signOut: (scope: 'local' | 'global') => (client.auth.signOut as (o: { scope: string }) => Promise<{ error: unknown }>)({ scope }),
    updateUser: client.auth.updateUser as (a: { password: string }) => Promise<{ error: unknown }>,
  });
  const deps: Deps = {
    client: async () => client as unknown as ClientLike,
    pinned,
    discard: async () => void calls.push('discard'),
    storage,
    registry,
    online: () => online,
    redirectTo: () => 'https://app.example.invalid/solo/',
  };
  return { deps, storage, registry, calls, exchanged, setOnline: (v: boolean) => void (online = v), persist };
}

/** A profile bound to USER, signed in and authorized. */
async function boundWorld(b: Behaviour = {}) {
  const w = world(b);
  const p = await createProfile('Synthetic Profile', w.registry);
  expect((await signIn(w.deps, 'synthetic-a@example.invalid', 'correct horse battery')).ok).toBe(true);
  expect(await bindToAccount(w.deps, p.profileId, 'Synthetic Profile')).toEqual({ ok: true, message: 'Linked. Nothing was uploaded.' });
  const entry = (await getProfile(p.profileId, w.registry))!;
  expect(await accessFor(w.deps, entry)).toEqual({ open: true });
  w.calls.length = 0;
  return { ...w, profileId: p.profileId, entry: async () => (await getProfile(p.profileId, w.registry))! };
}

const UPLOADS = ['rpc:sv_apply_changes', 'rpc:sv_begin_initial_upload', 'rpc:sv_complete_initial_upload'];

describe('binding (A15, B3, B13)', () => {
  it('refuses a mismatched typed name, a missing session and offline; nothing changes', async () => {
    const w = world();
    const p = await createProfile('Synthetic Profile', w.registry);
    expect((await bindToAccount(w.deps, p.profileId, 'Synthetic Profile')).ok).toBe(false); // not signed in
    await signIn(w.deps, 'synthetic-a@example.invalid', 'correct horse battery');
    expect((await bindToAccount(w.deps, p.profileId, 'synthetic profile')).ok).toBe(false);
    w.setOnline(false);
    expect((await bindToAccount(w.deps, p.profileId, 'Synthetic Profile')).ok).toBe(false);
    expect((await getProfile(p.profileId, w.registry))!.bindingState).toBe('unbound');
    expect(w.calls).not.toContain('rpc:sv_register_device');
  });

  it('binds after a fresh authorization check and device registration, and uploads nothing', async () => {
    const w = world();
    const p = await createProfile('Synthetic Profile', w.registry);
    await signIn(w.deps, 'synthetic-a@example.invalid', 'correct horse battery');
    await bindToAccount(w.deps, p.profileId, 'Synthetic Profile');
    const e = (await getProfile(p.profileId, w.registry))!;
    expect(e).toMatchObject({ bindingState: 'bound', boundUserId: USER, lock: null, authorization: { userId: USER, status: 'authorized' } });
    expect(e.deviceId).toBe((await readDeviceState(w.registry)).get('deviceId'));
    expect(w.calls.filter((c) => c.startsWith('rpc:'))).toEqual(['rpc:sv_account_status', 'rpc:sv_account_status', 'rpc:sv_register_device']);
    expect(w.calls.some((c) => UPLOADS.includes(c))).toBe(false);
  });

  it('an unbound profile stays open whatever the session state', async () => {
    const w = world();
    const p = await createProfile('Synthetic Profile', w.registry);
    expect(await accessFor(w.deps, p)).toEqual({ open: true });
  });
});

describe('sign-out lock (A35)', () => {
  it('writes the durable lock BEFORE calling the SDK, then clears the session itself even if the SDK fails', async () => {
    let lockedDuringSdk: unknown = 'not called';
    const w = await boundWorld({ signOutThrows: true, onSignOut: async () => void (lockedDuringSdk = (await w.entry()).lock?.reason) });
    const r = await signOut(w.deps, 'local');
    expect(lockedDuringSdk).toBe('signed_out');
    expect(r).toMatchObject({ ok: true, locked: 1, server: 'not_confirmed' });
    expect(w.storage.m.size).toBe(0);
    expect(w.calls).toContain('discard');
    expect((await w.entry()).lock).toMatchObject({ reason: 'signed_out', serverSignOut: 'not_confirmed' });
    expect((await accessFor(w.deps, await w.entry())).open).toBe(false);
  });

  it('records a confirmed server sign-out', async () => {
    const w = await boundWorld();
    expect(await signOut(w.deps, 'local')).toMatchObject({ server: 'confirmed' });
    expect((await w.entry()).lock?.serverSignOut).toBe('confirmed');
  });

  it('a restored copy of the old session does not reopen the profile (stale session can never unlock)', async () => {
    const w = await boundWorld();
    const saved = w.storage.getItem(AUTH_STORAGE_KEY)!;
    await signOut(w.deps, 'local');
    w.storage.setItem(AUTH_STORAGE_KEY, saved); // e.g. a backup of localStorage put back
    expect(await accessFor(w.deps, await w.entry())).toEqual({ open: false, reason: 'signed_out' });
    expect(await checkAuthorization(w.deps)).toBe('authorized'); // even a successful check...
    expect((await w.entry()).lock?.reason).toBe('signed_out'); // ...never unlocks
  });

  it('only a deliberate sign-in with an authorized account unlocks', async () => {
    const w = await boundWorld();
    await signOut(w.deps, 'local');
    expect((await signIn(w.deps, 'synthetic-a@example.invalid', 'wrong')).ok).toBe(false);
    expect((await w.entry()).lock).not.toBeNull();
    expect(await signIn(w.deps, 'synthetic-a@example.invalid', 'correct horse battery')).toMatchObject({ ok: true, checked: true, unlocked: 1 });
    expect(await accessFor(w.deps, await w.entry())).toEqual({ open: true });
  });

  it('sign-out everywhere needs a connection and changes nothing offline', async () => {
    const w = await boundWorld();
    w.setOnline(false);
    expect((await signOut(w.deps, 'global')).ok).toBe(false);
    expect((await w.entry()).lock).toBeNull();
    expect(w.calls).toEqual([]);
    w.setOnline(true);
    await signOut(w.deps, 'global');
    expect(w.calls).toContain('signOut:global');
    expect((await w.entry()).lock?.reason).toBe('signed_out_everywhere');
  });

  it('a profile bound to another account is closed while this account is signed in', async () => {
    const w = await boundWorld();
    w.persist(OTHER, 'other-session');
    expect(await accessFor(w.deps, await w.entry())).toEqual({ open: false, reason: 'other_account' });
  });
});

describe('authorization recheck (A36)', () => {
  it('temporary failures (network, 5xx, unknown) change nothing', async () => {
    for (const status of [() => Promise.reject(new Error('offline')), () => ({ error: { code: 'PGRST301', message: 'JWT expired' } }), () => ({ error: { status: 503 } })]) {
      const w = await boundWorld();
      const real = w.deps.pinned;
      w.deps.pinned = async (t) => ({ ...(await real(t)), rpc: async () => (await status()) as { data: unknown; error: unknown } });
      expect(await checkAuthorization(w.deps)).toBe('temporary');
      expect(await accessFor(w.deps, await w.entry())).toEqual({ open: true });
    }
  });

  it('an explicit sv:not_authorized locks and records the revocation', async () => {
    const answer: { error: unknown } = { error: null };
    const w = await boundWorld({ status: () => answer });
    answer.error = { code: '42501', message: 'sv:not_authorized' };
    expect(await checkAuthorization(w.deps)).toBe('not_authorized');
    expect(await w.entry()).toMatchObject({ lock: { reason: 'not_authorized' }, authorization: { status: 'revoked' } });
  });

  it('a revoked session (session_not_found) locks; a retryable fetch error does not', async () => {
    const w = await boundWorld({ getUserError: { name: 'AuthRetryableFetchError', status: 0 } });
    expect(await checkAuthorization(w.deps)).toBe('temporary');
    expect((await w.entry()).lock).toBeNull();
    const v = await boundWorld({ getUserError: { code: 'session_not_found', status: 403 } });
    expect(await checkAuthorization(v.deps)).toBe('revoked');
    expect((await v.entry()).lock?.reason).toBe('revoked');
  });

  it('offline or without a bound profile, the SDK is not even used', async () => {
    const w = await boundWorld();
    w.setOnline(false);
    expect(await checkAuthorization(w.deps)).toBe('skipped');
    const u = world();
    expect(await checkAuthorization(u.deps)).toBe('skipped');
    expect(w.calls).toEqual([]);
    expect(u.calls).toEqual([]);
  });

  it('a sign-in that cannot be checked leaves locked profiles locked', async () => {
    let fail = false;
    const w = await boundWorld({ status: () => (fail ? Promise.reject(new Error('timeout')) : { error: null }) });
    await signOut(w.deps, 'local');
    fail = true;
    expect(await signIn(w.deps, 'synthetic-a@example.invalid', 'correct horse battery')).toMatchObject({ ok: true, checked: false });
    expect((await w.entry()).lock?.reason).toBe('signed_out');
  });

  it('a sign-in refused by the allowlist signs out locally and locks', async () => {
    const answer: { error: unknown } = { error: null };
    const w = await boundWorld({ status: () => answer });
    answer.error = { code: '42501', message: 'sv:not_authorized' };
    expect((await signIn(w.deps, 'synthetic-a@example.invalid', 'correct horse battery')).ok).toBe(false);
    expect(w.storage.m.size).toBe(0);
    expect((await w.entry()).lock?.reason).toBe('not_authorized');
  });
});

describe('password recovery (A37)', () => {
  const link = (search: string) => {
    const replaced: string[] = [];
    captureRecoveryFromUrl({ search, hash: '', pathname: '/solo/' }, { replaceState: (_s, _t, url) => void replaced.push(String(url)) });
    return replaced;
  };

  it('strips the code from the address bar and never opens a profile while recovery is pending', async () => {
    let markerDuringExchange = false;
    const w = await boundWorld({ onExchange: async () => void (markerDuringExchange = (await readDeviceState(w.registry)).has('recovery')) });
    expect(link('?code=abcdef12-3456')).toEqual(['/solo/#/account/recover']);
    expect((await accessFor(w.deps, await w.entry())).open).toBe(false); // captured, not yet processed
    expect(await resumeRecovery(w.deps)).toEqual({ state: 'set_password' });
    expect(markerDuringExchange).toBe(true);
    expect(await accessFor(w.deps, await w.entry())).toEqual({ open: false, reason: 'recovery_pending' });
    expect(await setNewPassword(w.deps, 'a new long password')).toMatchObject({ ok: true });
    expect(w.storage.m.size).toBe(0); // the recovery session never becomes normal access
    expect((await readDeviceState(w.registry)).has('recovery')).toBe(false);
    expect(await accessFor(w.deps, await w.entry())).toEqual({ open: false, reason: 'recovery' });
    expect(await signIn(w.deps, 'synthetic-a@example.invalid', 'correct horse battery')).toMatchObject({ unlocked: 1 });
    expect(await accessFor(w.deps, await w.entry())).toEqual({ open: true });
  });

  it('maps a missing PKCE verifier (other browser), expiry and reuse to plain messages, and clears the marker', async () => {
    for (const [error, expected] of [
      [{ name: 'AuthPKCECodeVerifierMissingError' }, 'opened in the browser where you asked'],
      [{ code: 'flow_state_expired', status: 400 }, 'expired'],
      [{ code: 'bad_code_verifier', status: 400 }, 'already been used'],
    ] as const) {
      const w = world({ exchange: () => ({ data: { session: null }, error }) });
      link('?code=abcdef12-3456');
      const r = await resumeRecovery(w.deps);
      expect(r.state).toBe('failed');
      expect((r as { message: string }).message).toContain(expected);
      expect((await readDeviceState(w.registry)).has('recovery')).toBe(false);
    }
  });

  it('a failed link leaves an existing sign-in and other pending reset requests alone', async () => {
    const w = await boundWorld({ exchange: () => ({ data: { session: null }, error: { name: 'AuthPKCECodeVerifierMissingError' } }) });
    w.storage.setItem('sv2-auth-code-verifier', 'pending-request');
    const before = [...w.storage.m.entries()];
    link('?code=abcdef12-3456');
    expect((await resumeRecovery(w.deps)).state).toBe('failed');
    expect([...w.storage.m.entries()]).toEqual(before);
    expect(await accessFor(w.deps, await w.entry())).toEqual({ open: true });
  });

  it('an error link (expired email) is reported without contacting the server', async () => {
    const w = world();
    link('?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid');
    expect(await resumeRecovery(w.deps)).toMatchObject({ state: 'failed', message: expect.stringContaining('expired') });
    expect(w.calls).toEqual([]);
  });

  it('cancelling ends the recovery session and clears the marker; the profile stays locked', async () => {
    const w = await boundWorld();
    link('?code=abcdef12-3456');
    await resumeRecovery(w.deps);
    await cancelRecovery(w.deps);
    expect(w.storage.m.size).toBe(0);
    expect((await readDeviceState(w.registry)).has('recovery')).toBe(false);
    expect((await w.entry()).lock?.reason).toBe('recovery');
  });

  it('rate-limited reset requests get the two-per-hour message', async () => {
    const w = world({ resetError: { status: 429, code: 'over_email_send_rate_limit' } });
    expect(await requestRecovery(w.deps, 'synthetic-a@example.invalid')).toMatchObject({ ok: false, message: expect.stringContaining('two') });
  });

  it('passes the link\'s own PKCE flow id to the exchange and strips it from the address bar', async () => {
    const w = world();
    const flow = 'a'.repeat(32);
    expect(link(`?sb_flow_id=${flow}&code=abcdef12-3456`)).toEqual(['/solo/#/account/recover']);
    await resumeRecovery(w.deps);
    expect(w.exchanged).toEqual([{ code: 'abcdef12-3456', flowId: flow }]);
    const v = world();
    link('?sb_flow_id=not-a-flow-id&code=abcdef12-3456');
    await resumeRecovery(v.deps);
    expect(v.exchanged).toEqual([{ code: 'abcdef12-3456', flowId: null }]);
  });

  it('sign-out and cancel remove every stored PKCE verifier slot, and nothing else', async () => {
    const w = await boundWorld();
    const keep = 'sv2-lock-ping';
    for (const k of ['sv2-auth-code-verifier', 'sv2-auth-flows-code-verifier', `sv2-auth-flow-${'b'.repeat(32)}-code-verifier`, keep]) w.storage.setItem(k, 'x');
    await signOut(w.deps, 'local');
    expect([...w.storage.m.keys()]).toEqual([keep]);
  });

  it('ignores ordinary app routes', () => {
    expect(link('')).toEqual([]);
    expect(takeCapturedRecovery()).toBeNull();
  });
});

describe('access decision (B10, B18)', () => {
  it('a lock outranks a valid session; an unreadable session counts as none', async () => {
    const w = await boundWorld();
    const e = await w.entry();
    const locked = { ...e, lock: { reason: 'revoked' as const, lockedAt: '2030-01-01T00:00:00.000Z', lockedSessionId: null, serverSignOut: 'not_applicable' as const } };
    expect(decideAccess(locked, readStoredSession(w.storage), false)).toEqual({ open: false, reason: 'revoked' });
    w.storage.setItem(AUTH_STORAGE_KEY, '{not json');
    expect(decideAccess(e, readStoredSession(w.storage), false)).toEqual({ open: false, reason: 'signed_out' });
  });
});
