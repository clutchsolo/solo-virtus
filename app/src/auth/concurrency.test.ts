import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../data/ids';
import { createProfile, getProfile, readDeviceState, type RegistryOptions } from '../data/profiles';
import { captureRecoveryFromUrl, takeCapturedRecovery } from './recoveryUrl';
import * as svc from './service';
import { AUTH_STORAGE_KEY, readStoredSession } from './session';

// F19–F22 (independent M3b review): identity consistency, overlapping operations, recovery isolation and
// definitive session loss. Deterministic: every server answer can be held and released in any order; two "tabs"
// share one browser's storage and registry; a "restart" is a new tab whose earlier promises are abandoned.
// The fake server decides every request by the token it was SENT, like GoTrue and PostgREST do. Synthetic only.

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const PW = 'correct horse battery';
const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const token = (sub: string, sid: string) => `${b64({ alg: 'none' })}.${b64({ sub, session_id: sid })}.sig`;
const claims = (t: string) => JSON.parse(atob(t.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { sub: string; session_id: string };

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

type Sess = { userId: string; sid: string; revoked: boolean };

class Server {
  users = new Map([
    [A, { email: 'synthetic-a@example.invalid', password: PW, allowed: true }],
    [B, { email: 'synthetic-b@example.invalid', password: PW, allowed: true }],
  ]);
  sessions = new Map<string, Sess>();
  codes = new Map<string, string>(); // recovery code → user
  log: string[] = [];
  protocolOk = true;
  private n = 0;
  private holds = new Map<string, Promise<void>[]>();
  /** The next call named `name` waits until the returned function is called. */
  hold(name: string): () => void {
    let open!: () => void;
    const p = new Promise<void>((r) => (open = r));
    this.holds.set(name, [...(this.holds.get(name) ?? []), p]);
    return open;
  }
  async pass(name: string) {
    const p = this.holds.get(name)?.shift();
    if (p) await p;
  }
  issue(userId: string): string {
    const sid = `s${++this.n}`;
    this.sessions.set(sid, { userId, sid, revoked: false });
    return token(userId, sid);
  }
  who(t: string | null): Sess | null {
    if (!t) return null;
    const s = this.sessions.get(claims(t).session_id);
    return s && !s.revoked ? s : null;
  }
  revoke(t: string, scope: string) {
    const s = this.sessions.get(claims(t).session_id);
    if (!s) return;
    for (const x of this.sessions.values()) if (x === s || (scope === 'global' && x.userId === s.userId)) x.revoked = true;
  }
  async rpc(t: string | null, fn: string) {
    const s = this.who(t);
    this.log.push(`${fn}@${s ? (s.userId === A ? 'A' : 'B') : '-'}`);
    if (fn === 'sv_account_status') {
      await this.pass('status');
      if (!s) return { data: null, error: { code: 'PGRST301', message: 'JWT expired' } };
      if (!this.protocolOk) return { data: null, error: { code: 'P0001', message: 'sv:update_required' } };
      if (!this.users.get(s.userId)!.allowed) return { data: null, error: { code: '42501', message: 'sv:not_authorized' } };
      return { data: {}, error: null };
    }
    if (fn === 'sv_register_device') {
      await this.pass('register');
      return s ? { data: {}, error: null } : { data: null, error: { code: 'PGRST301', message: 'JWT expired' } };
    }
    return { data: null, error: null };
  }
}

type World = { server: Server; storage: MemoryStorage; registry: RegistryOptions };
const newWorld = (): World => ({ server: new Server(), storage: new MemoryStorage(), registry: { name: `sv2-registry-cc-${newId()}`, legacy: null } });

const storedToken = (st: MemoryStorage) => {
  const raw = st.getItem(AUTH_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as { access_token: string }).access_token : null;
};

/** One tab: its own SDK client over the browser's shared storage (the SDK reads storage on every call). */
function tab(w: World) {
  const { server, storage } = w;
  const persist = (t: string) => {
    const userId = claims(t).sub;
    storage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ access_token: t, refresh_token: `r-${claims(t).session_id}`, user: { id: userId, email: server.users.get(userId)!.email } }));
    return { access_token: t, refresh_token: `r-${claims(t).session_id}` };
  };
  let refreshFails = false;
  const client = {
    auth: {
      signInWithPassword: async ({ email, password }: { email: string; password: string }) => {
        await server.pass('signIn');
        const id = [...server.users].find(([, u]) => u.email === email && u.password === password)?.[0];
        if (!id) return { data: { session: null, user: null }, error: { code: 'invalid_credentials', status: 400 } };
        return { data: { session: persist(server.issue(id)), user: {} }, error: null };
      },
      // Like auth-js: `local` removes the stored session first, then calls the server with it.
      signOut: async ({ scope }: { scope: string }) => {
        const t = storedToken(storage);
        if (scope !== 'global') storage.removeItem(AUTH_STORAGE_KEY);
        await server.pass('logout');
        if (t) server.revoke(t, scope);
        if (scope === 'global') storage.removeItem(AUTH_STORAGE_KEY);
        return { error: null };
      },
      // Like auth-js: a refresh that the server definitively rejects removes the stored session.
      getSession: async () => {
        await server.pass('getSession');
        const t = storedToken(storage);
        if (t && refreshFails) {
          storage.removeItem(AUTH_STORAGE_KEY);
          return { data: { session: null }, error: { name: 'AuthApiError', code: 'refresh_token_not_found', status: 400 } };
        }
        return { data: { session: t ? { access_token: t } : null }, error: null };
      },
      getUser: async () => {
        await server.pass('getUser');
        const t = storedToken(storage);
        if (!server.who(t)) {
          storage.removeItem(AUTH_STORAGE_KEY);
          return { data: { user: null }, error: { code: 'session_not_found', status: 403 } };
        }
        return { data: { user: {} }, error: null };
      },
      resetPasswordForEmail: async () => ({ data: {}, error: null }),
      exchangeCodeForSession: async (code: string) => {
        await server.pass('exchange');
        const userId = server.codes.get(code);
        if (!userId) return { data: { session: null }, error: { code: 'flow_state_not_found', status: 400 } };
        server.codes.delete(code);
        const s = persist(server.issue(userId));
        await server.pass('exchangeReturn'); // after the SDK saved the session, before the app hears of it
        return { data: { session: s }, error: null };
      },
      updateUser: async ({ password }: { password: string }) => {
        const s = server.who(storedToken(storage));
        if (!s) return { data: null, error: { code: 'session_not_found', status: 403 } };
        server.users.get(s.userId)!.password = password;
        return { data: {}, error: null };
      },
    },
    // supabase-js resolves the Authorization header (an awaited getSession) just before sending: the token used
    // is whatever is stored at THAT moment, not when the flow started.
    rpc: async (fn: string) => {
      await server.pass('send');
      return server.rpc(storedToken(storage), fn);
    },
  };
  // A separate in-memory client bound to exactly one token: never reads or writes the browser's storage.
  const pinned = async ({ accessToken: t }: { accessToken: string }) => ({
    rpc: (fn: string) => server.rpc(t, fn),
    getUser: async () => {
      await server.pass('getUser');
      return server.who(t) ? { data: { user: {} }, error: null } : { data: { user: null }, error: { code: 'session_not_found', status: 403 } };
    },
    signOut: async (scope: 'local' | 'global') => {
      await server.pass('logout');
      server.revoke(t, scope);
      return { error: null };
    },
    updateUser: async ({ password }: { password: string }) => {
      const s = server.who(t);
      if (!s) return { error: { code: 'session_not_found', status: 403 } };
      server.users.get(s.userId)!.password = password;
      return { error: null };
    },
  });
  const deps = {
    client: async () => client,
    pinned,
    discard: async () => undefined,
    storage,
    registry: w.registry,
    online: () => true,
    redirectTo: () => 'https://app.example.invalid/',
  } as unknown as svc.Deps;
  return { deps, setRefreshFails: (v: boolean) => void (refreshFails = v) };
}

const signIn = (t: ReturnType<typeof tab>, who: 'a' | 'b') => svc.signIn(t.deps, `synthetic-${who}@example.invalid`, PW);
const stored = (w: World) => readStoredSession(w.storage);
const entryOf = async (w: World, id: string) => (await getProfile(id, w.registry))!;
const access = async (t: ReturnType<typeof tab>, w: World, id: string) => svc.accessFor(t.deps, await entryOf(w, id));

/** A profile bound to A in tab 1 (signed in, authorized). */
async function boundToA(w: World) {
  const t1 = tab(w);
  const p = await createProfile('Synthetic Profile', w.registry);
  expect((await signIn(t1, 'a')).ok).toBe(true);
  expect((await svc.bindToAccount(t1.deps, p.profileId, 'Synthetic Profile')).ok).toBe(true);
  expect(await access(t1, w, p.profileId)).toEqual({ open: true });
  w.server.log.length = 0;
  return { t1, id: p.profileId };
}

function openRecoveryLink(code: string) {
  captureRecoveryFromUrl({ search: `?code=${code}`, hash: '', pathname: '/' }, { replaceState: () => undefined });
}

beforeEach(() => void takeCapturedRecovery());

// -------------------------------------------------------------------------------------------------------------
describe('F19: identity consistency', () => {
  it('a sign-in checks authorization with ITS OWN session, even if another tab switched account meanwhile', async () => {
    const w = newWorld();
    const { t1, id } = await boundToA(w);
    await svc.signOut(t1.deps, 'local');
    w.server.users.get(A)!.allowed = false; // A is no longer allowed; B is
    const t2 = tab(w);
    const release = w.server.hold('send');
    const pending = signIn(t1, 'a');
    await tick();
    expect((await signIn(t2, 'b')).ok).toBe(true); // tab 2 switches the browser to B
    release();
    const r = await pending;
    expect(r.ok).toBe(false);
    expect(w.server.log).toContain('sv_account_status@A'); // the check ran as A, never as B
    expect(w.server.log.filter((l) => l === 'sv_account_status@B')).toHaveLength(1); // only tab 2's own check
    const e = await entryOf(w, id);
    expect(e.lock).not.toBeNull(); // A's profile was not unlocked by B's authorization
    expect(stored(w)?.userId).toBe(B); // tab 2's newer session is untouched
  });

  it('binding is refused if the session changed account while it was being confirmed', async () => {
    const w = newWorld();
    const t1 = tab(w);
    const t2 = tab(w);
    const p = await createProfile('Synthetic Profile', w.registry);
    await signIn(t1, 'a');
    const release = w.server.hold('status');
    const pending = svc.bindToAccount(t1.deps, p.profileId, 'Synthetic Profile');
    await tick();
    await svc.signOut(t2.deps, 'local');
    await signIn(t2, 'b');
    release();
    expect((await pending).ok).toBe(false);
    expect((await entryOf(w, p.profileId)).bindingState).toBe('unbound');
    expect(w.server.log.filter((l) => l.startsWith('sv_register_device'))).toEqual([]); // never registered as B
  });

  it('binding is refused if the same account signed in again (new session) while it was being confirmed', async () => {
    const w = newWorld();
    const t1 = tab(w);
    const t2 = tab(w);
    const p = await createProfile('Synthetic Profile', w.registry);
    await signIn(t1, 'a');
    const release = w.server.hold('register');
    const pending = svc.bindToAccount(t1.deps, p.profileId, 'Synthetic Profile');
    await tick();
    await signIn(t2, 'a');
    release();
    expect((await pending).ok).toBe(false);
    expect((await entryOf(w, p.profileId)).bindingState).toBe('unbound');
  });

  it('binding is refused if a password reset started while it was being confirmed', async () => {
    const w = newWorld();
    const t1 = tab(w);
    const t2 = tab(w);
    const p = await createProfile('Synthetic Profile', w.registry);
    await signIn(t1, 'a');
    const release = w.server.hold('register');
    const pending = svc.bindToAccount(t1.deps, p.profileId, 'Synthetic Profile');
    await tick();
    w.server.codes.set('code-a-1', A);
    const holdEx = w.server.hold('exchange');
    openRecoveryLink('code-a-1');
    const rec = svc.resumeRecovery(t2.deps); // marker written, exchange pending
    await tick();
    release();
    expect((await pending).ok).toBe(false);
    expect((await entryOf(w, p.profileId)).bindingState).toBe('unbound');
    holdEx();
    await rec;
  });

  it('a bound profile is never rebound to another account', async () => {
    const w = newWorld();
    const { t1, id } = await boundToA(w);
    await svc.signOut(t1.deps, 'local');
    await signIn(t1, 'b');
    expect((await svc.bindToAccount(t1.deps, id, 'Synthetic Profile')).ok).toBe(false);
    expect((await entryOf(w, id)).boundUserId).toBe(A);
  });
});

// -------------------------------------------------------------------------------------------------------------
describe('F20: overlapping operations', () => {
  it('a sign-in still waiting for the server cannot undo a later sign-out (sign-out first)', async () => {
    const w = newWorld();
    const { t1, id } = await boundToA(w);
    await svc.signOut(t1.deps, 'local');
    const release = w.server.hold('signIn');
    const pending = signIn(t1, 'a');
    await tick();
    await svc.signOut(tab(w).deps, 'local'); // the user signs out (another tab) before the sign-in finished
    release();
    expect((await pending).ok).toBe(false);
    expect((await entryOf(w, id)).lock).not.toBeNull();
    expect(stored(w)).toBeNull(); // the late session is not left behind
  });

  it('a sign-in waiting for its authorization check cannot undo a later sign-out (sign-out second)', async () => {
    const w = newWorld();
    const { t1, id } = await boundToA(w);
    await svc.signOut(t1.deps, 'local');
    const release = w.server.hold('status');
    const pending = signIn(t1, 'a');
    await tick();
    await svc.signOut(tab(w).deps, 'local');
    release();
    expect((await pending).ok).toBe(false);
    expect((await entryOf(w, id)).lock).not.toBeNull();
    expect(stored(w)).toBeNull();
  });

  it('an older sign-out cannot clear a newer session established while it waited for the server', async () => {
    const w = newWorld();
    const { t1, id } = await boundToA(w);
    const old = stored(w)!;
    const release = w.server.hold('logout');
    const pending = svc.signOut(t1.deps, 'local');
    await tick();
    expect((await signIn(tab(w), 'a')).ok).toBe(true); // newer deliberate sign-in in another tab
    const fresh = stored(w)!;
    release();
    await pending;
    expect(stored(w)).toEqual(fresh); // still signed in with the newer session
    expect(fresh.sessionId).not.toBe(old.sessionId);
    expect(w.server.sessions.get(old.sessionId!)!.revoked).toBe(true); // the old one was ended on the server
    expect(w.server.sessions.get(fresh.sessionId!)!.revoked).toBe(false);
    expect(await access(t1, w, id)).toEqual({ open: true });
  });

  it('a stale "authorized" answer cannot override a newer revocation (both completion orders)', async () => {
    for (const order of ['stale-last', 'stale-first'] as const) {
      const w = newWorld();
      const { t1, id } = await boundToA(w);
      const t2 = tab(w);
      const r1 = w.server.hold('status');
      const first = svc.checkAuthorization(t1.deps); // sent while A is still allowed
      await tick();
      if (order === 'stale-first') {
        // The stale check is answered "authorized" by the server, but its reply arrives after the revocation.
      }
      w.server.users.get(A)!.allowed = false;
      const r2 = w.server.hold('status');
      const second = svc.checkAuthorization(t2.deps);
      await tick();
      if (order === 'stale-last') {
        r2();
        expect(await second).toBe('not_authorized');
        w.server.users.get(A)!.allowed = true; // the stale request was answered before the revocation
        r1();
        await first;
      } else {
        w.server.users.get(A)!.allowed = true;
        r1();
        await first;
        w.server.users.get(A)!.allowed = false;
        r2();
        expect(await second).toBe('not_authorized');
      }
      const e = await entryOf(w, id);
      expect(e.lock?.reason).toBe('not_authorized');
      expect(e.authorization?.status).toBe('revoked');
      expect((await access(t1, w, id)).open).toBe(false);
    }
  });

  it('a restored or refreshed copy of a signed-out session never reopens the profile', async () => {
    const w = newWorld();
    const { t1, id } = await boundToA(w);
    const raw = w.storage.getItem(AUTH_STORAGE_KEY)!;
    await svc.signOut(t1.deps, 'local');
    w.storage.setItem(AUTH_STORAGE_KEY, raw); // e.g. another tab's in-flight refresh writing it back
    expect((await access(t1, w, id)).open).toBe(false);
    await svc.checkAuthorization(t1.deps);
    expect((await access(t1, w, id)).open).toBe(false);
  });

  it('a browser restart in the middle of a sign-out keeps the lock and finishes the sign-out', async () => {
    const w = newWorld();
    const { t1, id } = await boundToA(w);
    const old = stored(w)!;
    w.server.hold('logout'); // never answered: the tab is closed while waiting
    void svc.signOut(t1.deps, 'local');
    await tick();
    const after = tab(w); // restart
    expect((await access(after, w, id)).open).toBe(false);
    w.server.hold('logout')();
    await svc.finishInterruptedSignOut(after.deps);
    expect(stored(w)).toBeNull();
    expect((await entryOf(w, id)).lock?.lockedSessionId).toBe(old.sessionId);
  });

  it('a browser restart in the middle of a sign-in leaves the profile locked', async () => {
    const w = newWorld();
    const { t1, id } = await boundToA(w);
    await svc.signOut(t1.deps, 'local');
    w.server.hold('status'); // never answered
    void signIn(t1, 'a');
    await tick();
    const after = tab(w);
    expect((await access(after, w, id)).open).toBe(false);
    await svc.checkAuthorization(after.deps); // a passive check never unlocks
    expect((await access(after, w, id)).open).toBe(false);
  });
});

// -------------------------------------------------------------------------------------------------------------
describe('F21: recovery isolation', () => {
  async function recoveryTab(w: World, code: string, user = A) {
    w.server.codes.set(code, user);
    openRecoveryLink(code);
    const t = tab(w);
    return { t, state: await svc.resumeRecovery(t.deps) };
  }

  it('records who the recovery is for, and which session, once the exchange succeeded', async () => {
    const w = newWorld();
    const { state } = await recoveryTab(w, 'code-one-1');
    expect(state).toEqual({ state: 'set_password' });
    const marker = (await readDeviceState(w.registry)).get('recovery') as Record<string, unknown>;
    expect(marker).toMatchObject({ state: 'established', userId: A, sessionId: stored(w)!.sessionId });
  });

  it('never changes the password of a normal session that replaced the recovery session (other account)', async () => {
    const w = newWorld();
    const { t } = await recoveryTab(w, 'code-one-1');
    await signIn(tab(w), 'b'); // tab 2 signs in B normally
    const r = await svc.setNewPassword(t.deps, 'a brand new password');
    expect(r.ok).toBe(false);
    expect(w.server.users.get(B)!.password).toBe(PW);
    expect(w.server.users.get(A)!.password).toBe(PW);
  });

  it('never changes the password with a normal session of the same account', async () => {
    const w = newWorld();
    const { t } = await recoveryTab(w, 'code-one-1');
    await svc.signOut(tab(w).deps, 'local');
    await signIn(tab(w), 'a');
    expect((await svc.setNewPassword(t.deps, 'a brand new password')).ok).toBe(false);
    expect(w.server.users.get(A)!.password).toBe(PW);
  });

  it('a recovery found at startup resumes only with its own session', async () => {
    const w = newWorld();
    await recoveryTab(w, 'code-one-1');
    const rec = w.storage.getItem(AUTH_STORAGE_KEY)!;
    await signIn(tab(w), 'b');
    expect(await svc.resumeRecovery(tab(w).deps)).not.toEqual({ state: 'set_password' }); // B's session: refused
    expect(stored(w)?.userId).toBe(B); // and B's session is left alone
    // A recovery that is still established with its own session resumes after a restart:
    const w2 = newWorld();
    await recoveryTab(w2, 'code-two-2');
    expect(await svc.resumeRecovery(tab(w2).deps)).toEqual({ state: 'set_password' });
    void rec;
  });

  it('an exchange interrupted after the session was saved fails closed after a restart', async () => {
    const w = newWorld();
    const { id } = await boundToA(w);
    w.server.codes.set('code-one-1', A);
    w.server.hold('exchangeReturn'); // the tab dies after the SDK saved the recovery session
    openRecoveryLink('code-one-1');
    void svc.resumeRecovery(tab(w).deps);
    await tick(6);
    const after = tab(w);
    const r = await svc.resumeRecovery(after.deps);
    expect(r.state).toBe('failed');
    expect(stored(w)).toBeNull(); // the unattributed recovery session is not kept as a normal session
    expect((await entryOf(w, id)).lock).not.toBeNull();
    expect((await readDeviceState(w.registry)).has('recovery')).toBe(false);
    expect(w.server.users.get(A)!.password).toBe(PW);
  });

  it('an exchange interrupted before anything was saved leaves an earlier normal session alone', async () => {
    const w = newWorld();
    const t1 = tab(w);
    await signIn(t1, 'b');
    const before = stored(w);
    w.server.codes.set('code-one-1', A);
    w.server.hold('exchange'); // the tab dies before the exchange returned
    openRecoveryLink('code-one-1');
    void svc.resumeRecovery(tab(w).deps);
    await tick(6);
    expect((await svc.resumeRecovery(tab(w).deps)).state).toBe('failed');
    expect(stored(w)).toEqual(before);
    expect((await readDeviceState(w.registry)).has('recovery')).toBe(false);
  });

  it('overlapping reset links: an older exchange finishing late does not clear the newer reset (both orders)', async () => {
    for (const order of ['older-last', 'older-first'] as const) {
      const w = newWorld();
      w.server.codes.set('code-old', A).set('code-new', A);
      const hOld = w.server.hold('exchange');
      openRecoveryLink('code-old');
      const tOld = tab(w);
      const pOld = svc.resumeRecovery(tOld.deps);
      await tick(6);
      const hNew = w.server.hold('exchange');
      openRecoveryLink('code-new');
      const tNew = tab(w);
      const pNew = svc.resumeRecovery(tNew.deps);
      await tick(6);
      if (order === 'older-last') {
        hNew();
        expect(await pNew).toEqual({ state: 'set_password' });
        hOld();
        expect((await pOld).state).toBe('failed');
      } else {
        hOld();
        expect((await pOld).state).toBe('failed');
        hNew();
        expect(await pNew).toEqual({ state: 'set_password' });
      }
      const marker = (await readDeviceState(w.registry)).get('recovery') as Record<string, unknown>;
      expect(marker).toMatchObject({ state: 'established', userId: A });
      if (order === 'older-first') {
        expect(stored(w)?.sessionId).toBe(marker.sessionId);
        expect((await svc.setNewPassword(tNew.deps, 'a brand new password')).ok).toBe(true);
        expect(w.server.users.get(A)!.password).toBe('a brand new password');
      } else {
        // The older exchange's session overwrote the newer one in storage (the SDK saves before returning): the
        // reset can't continue with a session that isn't its own, and fails closed.
        expect((await svc.setNewPassword(tNew.deps, 'a brand new password')).ok).toBe(false);
        expect(w.server.users.get(A)!.password).toBe(PW);
      }
    }
  });

  it('a stale failure of an older link never clears a newer recovery', async () => {
    const w = newWorld();
    const hOld = w.server.hold('exchange');
    openRecoveryLink('code-unknown'); // will fail
    const pOld = svc.resumeRecovery(tab(w).deps);
    await tick(6);
    w.server.codes.set('code-new', A);
    openRecoveryLink('code-new');
    expect(await svc.resumeRecovery(tab(w).deps)).toEqual({ state: 'set_password' });
    hOld();
    expect((await pOld).state).toBe('failed');
    expect((await readDeviceState(w.registry)).get('recovery')).toMatchObject({ state: 'established' });
  });
});

// -------------------------------------------------------------------------------------------------------------
describe('F22: definitive authorization and session loss', () => {
  it('a refresh rejected by the server during a check locks the profile; a stale copy cannot reopen it', async () => {
    const w = newWorld();
    const { t1, id } = await boundToA(w);
    const raw = w.storage.getItem(AUTH_STORAGE_KEY)!;
    t1.setRefreshFails(true);
    expect(await svc.checkAuthorization(t1.deps)).toBe('revoked');
    expect((await entryOf(w, id)).lock?.reason).toBe('revoked');
    w.storage.setItem(AUTH_STORAGE_KEY, raw);
    expect((await access(t1, w, id)).open).toBe(false);
  });

  it('a session revoked on the server (getUser) locks the profile', async () => {
    const w = newWorld();
    const { t1, id } = await boundToA(w);
    w.server.revoke(storedToken(w.storage)!, 'global');
    expect(await svc.checkAuthorization(t1.deps)).toBe('revoked');
    expect((await entryOf(w, id)).lock?.reason).toBe('revoked');
  });

  it('the SDK removing the session by itself (automatic refresh) locks that account’s profiles', async () => {
    const w = newWorld();
    const { t1, id } = await boundToA(w);
    const lost = stored(w)!;
    w.storage.removeItem(AUTH_STORAGE_KEY); // what auth-js does before emitting SIGNED_OUT
    await svc.sessionLost(t1.deps, lost);
    expect((await entryOf(w, id)).lock?.reason).toBe('revoked');
  });

  it('a session-loss notice for an older session never locks a newer session’s profile', async () => {
    const w = newWorld();
    const { t1, id } = await boundToA(w);
    const old = stored(w)!;
    await signIn(tab(w), 'a'); // newer session of the same account
    await svc.sessionLost(t1.deps, old);
    expect(await access(t1, w, id)).toEqual({ open: true });
  });

  it('a session that vanished because of a deliberate sign-out in another tab is not reported as revoked', async () => {
    const w = newWorld();
    const { t1, id } = await boundToA(w);
    const s = stored(w)!;
    await svc.signOut(tab(w).deps, 'local');
    await svc.sessionLost(t1.deps, s);
    expect((await entryOf(w, id)).lock?.reason).toBe('signed_out');
  });

  it('temporary failures keep previously authorized offline access', async () => {
    const w = newWorld();
    const { t1, id } = await boundToA(w);
    w.server.sessions.get(stored(w)!.sessionId!)!.revoked = false;
    const deps = { ...t1.deps, client: async () => Promise.reject(new Error('offline')) } as svc.Deps;
    expect(await svc.checkAuthorization(deps)).toBe('temporary');
    expect(await access(t1, w, id)).toEqual({ open: true });
  });

  it('update_required never locks or unlocks, and binding and sign-in refuse with an explicit message', async () => {
    const w = newWorld();
    const { t1, id } = await boundToA(w);
    w.server.protocolOk = false;
    expect(await svc.checkAuthorization(t1.deps)).toBe('update_required');
    expect(await access(t1, w, id)).toEqual({ open: true }); // local data stays usable; nothing syncs in M3b
    const p2 = await createProfile('Second Profile', w.registry);
    const r = await svc.bindToAccount(t1.deps, p2.profileId, 'Second Profile');
    expect(r).toEqual({ ok: false, message: expect.stringContaining('needs an update') });
    await svc.signOut(t1.deps, 'local');
    const s = await signIn(t1, 'a');
    expect(s).toEqual({ ok: false, message: expect.stringContaining('needs an update') });
    expect((await entryOf(w, id)).lock).not.toBeNull();
  });
});

/** Let pending microtasks and fake-IndexedDB callbacks run until every started operation has reached its hold point.
 *  (M3c: lock paths and deliberate operations now also raise the sync generation in each bound profile's database,
 *  which takes a few more IndexedDB round trips before the hold point is reached.) */
async function tick(n = 60) {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
}
