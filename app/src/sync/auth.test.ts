import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { beginOperation, lockProfilesOf, startRecovery, unlockAfterDeliberateSignIn } from '../auth/locks';
import { AUTH_STORAGE_KEY } from '../auth/session';
import { openProfileDb, type MealLogRow, type SvDb } from '../data/db';
import { logicalDump } from '../data/dump';
import { newId } from '../data/ids';
import { createProfile, getProfile, updateProfiles, type RegistryOptions } from '../data/profiles';
import { Repository } from '../data/repo';
import { seed } from '../data/testSupport';
import { GEN_KEY, readSyncGen, repairSyncGenerations } from './context';
import { SyncCoordinator } from './coordinator';
import { markInitialized } from './engine';
import { runSyncCycle, type RunnerDeps } from './runner';
import { FakeSyncServer } from './testServer';
import { rows, T0 } from './testKit';

// C13–C18, C20, C21, C21b (A45; F19–F22 carried forward): sync against the REAL M3b registry, locks and stored
// session, with a fake server that records which token every request carried. Synthetic accounts only.

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const token = (sub: string, sid: string) => `${b64({ alg: 'none' })}.${b64({ sub, session_id: sid })}.sig`;
const claims = (t: string) => JSON.parse(atob(t.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { sub: string; session_id: string };

class MemoryStorage {
  m = new Map<string, string>();
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, v);
  removeItem = (k: string) => void this.m.delete(k);
}

type World = { fake: FakeSyncServer; storage: MemoryStorage; registry: RegistryOptions; revoked: Set<string> };
let w: World;
beforeEach(() => {
  w = { fake: new FakeSyncServer(), storage: new MemoryStorage(), registry: { name: `sv2-registry-sync-${newId()}`, legacy: null }, revoked: new Set() };
});
afterEach(() => vi.useRealTimers());

const signIn = (user: string, sid: string, access = token(user, sid)) => w.storage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ access_token: access, refresh_token: `r-${sid}`, user: { id: user } }));

type P = { id: string; db: SvDb; repo: Repository; deviceId: string };
async function bound(user: string): Promise<P> {
  const e = await createProfile('Main', w.registry);
  const deviceId = newId();
  await updateProfiles(
    (all) => all.filter((x) => x.profileId === e.profileId).map((x) => ({ ...x, bindingState: 'bound' as const, boundUserId: user, boundEmail: 'synthetic@example.invalid', boundAt: T0, deviceId, authorization: { userId: user, status: 'authorized' as const, checkedAt: T0, protocol: 1 } })),
    w.registry,
  );
  const o = await openProfileDb(e.dbName);
  if (o.status !== 'ready') throw new Error(o.status);
  await markInitialized(o.db, T0);
  return { id: e.profileId, db: o.db, repo: new Repository(o.db, e.profileId), deviceId };
}
const deps = (p: P, extra: Partial<RunnerDeps> = {}): RunnerDeps => ({
  registry: w.registry,
  storage: w.storage,
  db: p.db,
  server: (t, deviceId) => w.fake.client(claims(t.accessToken).sub, deviceId, t.accessToken, () => !w.revoked.has(claims(t.accessToken).session_id)),
  ...extra,
});
const meal = (p: P, name = 'Oats') => seed<MealLogRow>(p.repo, 'meal_logs', rows.meal(name));
const tokensUsed = () => w.fake.log.map((l) => l.split('#')[1]!);
const syncState = async (p: P) => {
  const d = await logicalDump(p.db);
  return { outbox: d.outbox, server_meta: d.server_meta, sync_inflight: d.sync_inflight, sync_conflicts: d.sync_conflicts, sync_deferred: d.sync_deferred, sync_failed: d.sync_failed, meal_logs: d.meal_logs };
};

describe('C13 every request carries the context token', () => {
  it('another account stored mid-cycle never reaches a request; the cycle stops', async () => {
    signIn(A, 's1');
    const p = await bound(A);
    for (let i = 0; i < 3; i++) await meal(p, `m${i}`);
    const r = await runSyncCycle(p.id, deps(p, { hooks: { at: (pt) => (pt === 'after:push' ? signIn(B, 's9') : undefined) } }));
    expect(r).toMatchObject({ status: 'aborted' });
    expect(new Set(tokensUsed())).toEqual(new Set([token(A, 's1')]));
  });
});

describe('C14 a generation change at EVERY request and commit boundary', () => {
  const points = ['before:push', 'after:push', 'commit:settle', 'before:pull', 'after:pull', 'commit:page', 'before:ack', 'after:ack', 'commit:cursor', 'commit:round'];
  for (const point of points) {
    it(`${point}: nothing is committed by that step; the next run converges`, async () => {
      signIn(A, 's1');
      const p = await bound(A);
      await meal(p);
      w.fake.external(A, 'meal_logs', { ...rowFor(p.id), id: newId() }); // something to pull
      let fired = false;
      let before: unknown = null;
      const r = await runSyncCycle(
        p.id,
        deps(p, {
          hooks: {
            at: async (pt) => {
              if (pt !== point || fired) return;
              fired = true;
              before = await syncState(p);
              await beginOperation(w.registry); // e.g. another tab starts a sign-in
            },
          },
        }),
      );
      expect(fired).toBe(true);
      expect(r).toMatchObject({ status: 'aborted' });
      expect(await syncState(p)).toEqual(before); // nothing committed after the change
      const again = await runSyncCycle(p.id, deps(p));
      expect(again.status).toBe('ok');
      expect(await p.db.outbox.count()).toBe(0);
      expect(await p.db.sync_inflight.count()).toBe(0);
      expect((await p.db.meal_logs.toArray()).length).toBe(2);
      expect(w.fake.account(A).rows.size).toBe(2);
    });
  }
});

describe('C15 another account signed in mid-cycle', () => {
  it("nothing reaches A's profile, no request for A's profile uses B's token, B's profile is untouched", async () => {
    signIn(A, 's1');
    const pa = await bound(A);
    const pb = await bound(B);
    await meal(pa);
    const bBefore = await logicalDump(pb.db);
    let aBefore: unknown = null;
    const r = await runSyncCycle(
      pa.id,
      deps(pa, {
        hooks: {
          at: async (pt) => {
            if (pt !== 'before:push') return;
            aBefore = await syncState(pa); // after the freeze commit, before any request
            signIn(B, 's2');
          },
        },
      }),
    );
    expect(r.status).toBe('aborted');
    expect(await syncState(pa)).toEqual(aBefore);
    expect(await logicalDump(pb.db)).toEqual(bBefore);
    // A request already past its check still carries A's own pinned token (never B's); its response is discarded.
    expect(tokensUsed().every((t) => t === token(A, 's1'))).toBe(true);
    expect(w.fake.account(B).rows.size).toBe(0);
    // While B is stored, A's profile can't sync at all.
    expect(await runSyncCycle(pa.id, deps(pa))).toMatchObject({ status: 'blocked' });
  });
});

describe('C16 locks win', () => {
  it('a lock during a cycle aborts it', async () => {
    signIn(A, 's1');
    const p = await bound(A);
    await meal(p);
    const r = await runSyncCycle(p.id, deps(p, { hooks: { at: (pt) => (pt === 'after:push' ? lockProfilesOf(A, 'signed_out', 's1', w.registry).then(() => undefined) : undefined) } }));
    expect(r.status).toBe('aborted');
    expect(await p.db.sync_inflight.count()).toBe(1); // kept for the next time; nothing lost
    expect(await p.db.outbox.count()).toBe(1);
  });

  it('syncGen blocks a commit that already passed the registry check', async () => {
    signIn(A, 's1');
    const p = await bound(A);
    await meal(p);
    const gen0 = await readSyncGen(p.db);
    // 'commit:settle' runs AFTER the context check and BEFORE the transaction: the lock lands exactly in the gap.
    const r = await runSyncCycle(p.id, deps(p, { hooks: { at: (pt) => (pt === 'commit:settle' ? lockProfilesOf(A, 'revoked', 's1', w.registry).then(() => undefined) : undefined) } }));
    expect(r).toMatchObject({ status: 'aborted' });
    expect(await readSyncGen(p.db)).toBe(gen0 + 1);
    expect(await p.db.sync_inflight.count()).toBe(1); // the settle did not commit
    expect(await p.db.server_meta.count()).toBe(0);
  });
});

describe('C21b interruption between the registry lock and the syncGen raise', () => {
  it('a lock written without its raise (browser closed): no commit lands, and startup repairs the generation', async () => {
    signIn(A, 's1');
    const p = await bound(A);
    await meal(p);
    const gen0 = await readSyncGen(p.db);
    // The registry lock is written, then the "browser closes" before the raise.
    const lockOnly = () =>
      updateProfiles((all) => all.filter((e) => e.profileId === p.id).map((e) => ({ ...e, lock: { reason: 'signed_out' as const, lockedAt: T0, lockedSessionId: 's1', serverSignOut: 'not_applicable' as const } })), w.registry);
    const r = await runSyncCycle(p.id, deps(p, { hooks: { at: (pt) => (pt === 'after:push' ? lockOnly().then(() => undefined) : undefined) } }));
    expect(r.status).toBe('aborted'); // the registry check after the response sees the lock
    expect(await readSyncGen(p.db)).toBe(gen0); // the raise never happened
    // Restart: the repair raises it before anything else; no cycle can start for the locked profile.
    await repairSyncGenerations(w.registry);
    expect(await readSyncGen(p.db)).toBe(gen0 + 1);
    expect(await runSyncCycle(p.id, deps(p))).toMatchObject({ status: 'blocked', reason: 'locked' });
    expect(await p.db.server_meta.count()).toBe(0);
  });

  it('the residual gap: a commit already past BOTH checks lands, and only holds the same account data for its own profile', async () => {
    signIn(A, 's1');
    const p = await bound(A);
    await meal(p);
    // Lock the profile from INSIDE the settle transaction's window is impossible (separate databases); the closest
    // is right after the in-transaction check. The commit then lands; the next step stops.
    const r = await runSyncCycle(p.id, deps(p, { hooks: { at: (pt) => (pt === 'before:pull' ? lockProfilesOf(A, 'signed_out', 's1', w.registry).then(() => undefined) : undefined) } }));
    expect(r.status).toBe('aborted');
    expect(await p.db.server_meta.count()).toBe(1); // the settle of A's own envelope landed (same account, own profile)
    expect((await getProfile(p.id, w.registry))!.lock).not.toBeNull(); // and the lock is never undone
  });
});

describe('C17 sign-out and sign-in of the same account keep everything pending', () => {
  it('envelopes, outbox, conflicts, failures and deferred rows survive; resume answers replayed', async () => {
    signIn(A, 's1');
    const p = await bound(A);
    const m = await meal(p);
    w.fake.loseResponses = 1; // committed on the server, answer lost
    expect((await runSyncCycle(p.id, deps(p))).status).toBe('error');
    await p.db.sync_conflicts.add({ id: newId(), table: 'meal_logs', row_id: newId(), reason: 'stale', envelope: null, server: null, local_at_conflict: null, status: 'open', resolution: null, created_at: T0, resolved_at: null });
    const before = await syncState(p);
    await lockProfilesOf(A, 'signed_out', 's1', w.registry);
    w.storage.removeItem(AUTH_STORAGE_KEY);
    expect(await syncState(p)).toEqual(before);
    signIn(A, 's2');
    await unlockAfterDeliberateSignIn(A, 's2', 1, w.registry);
    const r = await runSyncCycle(p.id, deps(p));
    expect(r.status).toBe('ok');
    expect(w.fake.row(A, 'meal_logs', m.id)!.revision).toBe(1); // replayed, not applied twice
    expect(await p.db.sync_conflicts.where('status').equals('open').count()).toBe(1); // still there
  });
});

describe('C18 definitive vs temporary', () => {
  it('sv:not_authorized locks the account (A36)', async () => {
    signIn(A, 's1');
    const p = await bound(A);
    await meal(p);
    w.fake.account(A).allowed = false;
    expect(await runSyncCycle(p.id, deps(p))).toMatchObject({ status: 'error', kind: 'not_authorized' });
    expect((await getProfile(p.id, w.registry))!).toMatchObject({ lock: { reason: 'not_authorized' }, authorization: { status: 'revoked' } });
    expect(await p.db.outbox.count()).toBe(1); // nothing discarded
  });

  it('network, 5xx, 429 or a paused project change nothing', async () => {
    signIn(A, 's1');
    const p = await bound(A);
    await meal(p);
    w.fake.failNext.set('sv_apply_changes', 1);
    expect(await runSyncCycle(p.id, deps(p))).toMatchObject({ status: 'error', kind: 'temporary' });
    expect((await getProfile(p.id, w.registry))!.lock).toBeNull();
    expect((await runSyncCycle(p.id, deps(p))).status).toBe('ok');
  });

  it('an expired access token is refreshed for the SAME session only, then retried once', async () => {
    signIn(A, 's1', token(A, 's1') + 'old');
    const p = await bound(A);
    await meal(p);
    w.revoked.add('s1'); // the server refuses the old access token (JWT expired)
    const ok = await runSyncCycle(p.id, deps(p, { refresh: async () => (w.revoked.delete('s1'), signIn(A, 's1')) }));
    expect(ok.status).toBe('ok');
    // A refresh that yields ANOTHER session is not used.
    const p2 = await bound(A);
    await meal(p2);
    w.revoked.add('s1');
    const r = await runSyncCycle(p2.id, deps(p2, { refresh: async () => signIn(A, 's7') }));
    expect(r).toMatchObject({ status: 'error', kind: 'jwt' });
    expect(tokensUsed()).not.toContain(token(A, 's7'));
  });
});

describe('C20 password recovery blocks sync', () => {
  it('a pending recovery blocks a new cycle and aborts a running one', async () => {
    signIn(A, 's1');
    const p = await bound(A);
    await meal(p);
    const r = await runSyncCycle(p.id, deps(p, { hooks: { at: (pt) => (pt === 'after:push' ? startRecovery(newId(), 's1', w.registry).then(() => undefined) : undefined) } }));
    expect(r.status).toBe('aborted');
    expect(await runSyncCycle(p.id, deps(p))).toMatchObject({ status: 'blocked', reason: 'password reset pending' });
  });
});

describe('C21 tabs and Web Locks', () => {
  class Locks {
    held = new Set<string>();
    async request(name: string, _o: { ifAvailable: boolean }, cb: (l: unknown) => Promise<unknown>) {
      if (this.held.has(name)) return cb(null);
      this.held.add(name);
      try {
        return await cb({ name });
      } finally {
        this.held.delete(name);
      }
    }
  }

  it('only the lock holder syncs; the other tab skips', async () => {
    const locks = new Locks();
    let release!: () => void;
    const t1 = new SyncCoordinator({ profileId: 'p', locks, run: () => new Promise((r) => (release = () => r({ status: 'ok', pushed: 0, pulled: 0, conflicts: 0, failed: 0 }))) });
    let ran2 = 0;
    const t2 = new SyncCoordinator({ profileId: 'p', locks, run: async () => (ran2++, { status: 'ok', pushed: 0, pulled: 0, conflicts: 0, failed: 0 }) });
    const first = t1.syncNow();
    await new Promise((r) => setTimeout(r, 5));
    await t2.syncNow();
    expect(ran2).toBe(0);
    expect(t2.status.state).toBe('held_elsewhere');
    release();
    await first;
    await t2.syncNow();
    expect(ran2).toBe(1);
  });

  it('a lock announced by any tab aborts the running cycle', async () => {
    const listeners: (() => void)[] = [];
    let seen: AbortSignal | null = null;
    const c = new SyncCoordinator({
      profileId: 'p',
      locks: new Locks(),
      onLockChange: (fn) => (listeners.push(fn), () => undefined),
      run: (signal) =>
        new Promise((r) => {
          seen = signal;
          signal.addEventListener('abort', () => r({ status: 'aborted', reason: 'locked' }));
        }),
    });
    const run = c.syncNow();
    await new Promise((r) => setTimeout(r, 5));
    for (const l of listeners) l();
    await run;
    expect(seen!.aborted).toBe(true);
  });

  it('without Web Locks sync is disabled; local use is unaffected', async () => {
    signIn(A, 's1');
    const p = await bound(A);
    let ran = 0;
    const c = new SyncCoordinator({ profileId: p.id, locks: undefined, run: async () => (ran++, { status: 'ok', pushed: 0, pulled: 0, conflicts: 0, failed: 0 }) });
    c.start();
    await c.syncNow();
    expect(c.status).toEqual({ state: 'disabled', reason: 'web_locks_unavailable' });
    expect(ran).toBe(0);
    await meal(p); // logging still works
    expect(await p.db.meal_logs.count()).toBe(1);
  });

  it('scheduling: 5 s debounce after local changes, every 5 min while visible, backoff 5 s → 5 min with reset', async () => {
    vi.useFakeTimers();
    const results: string[] = [];
    let fail = true;
    const c = new SyncCoordinator({
      profileId: 'p',
      locks: new Locks(),
      random: () => 1,
      visible: () => true,
      run: async () => {
        results.push(fail ? 'fail' : 'ok');
        return fail ? { status: 'error', kind: 'temporary', code: 'network' } : { status: 'ok', pushed: 0, pulled: 0, conflicts: 0, failed: 0 };
      },
    });
    c.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(results).toEqual(['fail']);
    expect(c.status).toMatchObject({ state: 'backoff', retryInMs: 5_000 });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(c.status).toMatchObject({ state: 'backoff', retryInMs: 10_000 });
    for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync((c.status as { retryInMs: number }).retryInMs);
    expect((c.status as { retryInMs: number }).retryInMs).toBe(300_000); // capped at 5 min
    fail = false;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(c.status.state).toBe('done');
    const n = results.length;
    c.localChanged();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(results.length).toBe(n);
    c.localChanged(); // restarts the 5 s
    await vi.advanceTimersByTimeAsync(4_999);
    expect(results.length).toBe(n);
    await vi.advanceTimersByTimeAsync(1);
    expect(results.length).toBe(n + 1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(results.length).toBeGreaterThanOrEqual(n + 2); // the visible interval
    c.stop();
  });
});

describe('every lock path raises the sync generation', () => {
  it('sign-out lock, deliberate operation, recovery start', async () => {
    signIn(A, 's1');
    const p = await bound(A);
    const g = async () => Number((await p.db.sync_state.get(GEN_KEY))?.value ?? 0);
    const g0 = await g();
    await beginOperation(w.registry);
    expect(await g()).toBe(g0 + 1);
    await startRecovery(newId(), 's1', w.registry);
    expect(await g()).toBe(g0 + 2);
    await lockProfilesOf(A, 'signed_out', 's1', w.registry);
    expect(await g()).toBe(g0 + 3);
  });
});

function rowFor(profileId: string) {
  return { profile_id: profileId, owner_id: null, created_at: T0, updated_at: T0, revision: 1, deleted_at: null, schema_version: 1, source: 'manual', source_ref: null, ...rows.meal('Remote') };
}
