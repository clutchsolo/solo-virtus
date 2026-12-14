import type { SvDb } from '../data/db';
import { revokeAuthorizationOf } from '../auth/locks';
import { readStoredTokens, sameSession, type StoredTokens } from '../auth/session';
import type { RegistryOptions } from '../data/profiles';
import { Repository } from '../data/repo';
import { captureContext, registryGuard, type SyncContext } from './context';
import { SyncEngine, type CycleResult, type Hooks } from './engine';
import type { SyncServer } from './transport';

// One sync cycle for one profile, wired to M3b (M3C_PLAN §8.1–§8.3, §8.7):
// - the context is captured from the registry and the stored session; the server client is PINNED to exactly that
//   session's token, so every request of the cycle carries it (whatever another tab stores meanwhile);
// - an expired access token is refreshed through the shared client and the cycle is retried once, only if the
//   stored session afterwards is still the SAME account and session (never another one);
// - `sv:not_authorized` locks the account's profiles through M3b (definitive, A36); everything else is temporary.

type KV = Pick<Storage, 'getItem'>;
export type RunnerDeps = {
  registry?: RegistryOptions;
  storage: KV | null;
  db: SvDb;
  /** A server client pinned to these tokens (the app: supabase-js pinned client + rpcServer). */
  server: (tokens: { accessToken: string; refreshToken: string | null }, deviceId: string) => Promise<SyncServer> | SyncServer;
  /** Refresh the stored session through the shared client (the app: getSession). */
  refresh?: () => Promise<void>;
  signal?: AbortSignal;
  hooks?: Hooks | undefined;
  now?: (() => Date) | undefined;
};
export type RunResult = CycleResult | { status: 'blocked'; reason: string };

export async function runSyncCycle(profileId: string, d: RunnerDeps): Promise<RunResult> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctx = await captureContext(d.db, profileId, { registry: d.registry, storage: d.storage });
    if ('blocked' in ctx) return { status: 'blocked', reason: ctx.blocked };
    const tokens = readStoredTokens(d.storage as never);
    if (!tokens || !sameSession({ userId: ctx.boundUserId, sessionId: ctx.sessionId }, tokens)) return { status: 'blocked', reason: 'the stored session changed' };
    const engine = engineFor(ctx, tokens, await d.server({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken }, ctx.deviceId), d);
    const r = await engine.runCycle();
    if (r.status === 'error' && r.kind === 'jwt' && attempt === 0 && d.refresh) {
      await d.refresh().catch(() => undefined);
      const after = readStoredTokens(d.storage as never);
      if (!after || !sameSession({ userId: ctx.boundUserId, sessionId: ctx.sessionId }, after) || after.accessToken === tokens.accessToken) return r;
      continue; // same session, new access token: re-pin and retry once
    }
    return r;
  }
  return { status: 'blocked', reason: 'unreachable' };
}

function engineFor(ctx: SyncContext, _tokens: StoredTokens, server: SyncServer, d: RunnerDeps): SyncEngine {
  return new SyncEngine({
    repo: new Repository(d.db, ctx.profileId),
    server,
    ctx,
    guard: registryGuard(ctx, { registry: d.registry, storage: d.storage, signal: d.signal }),
    onNotAuthorized: async () => {
      await revokeAuthorizationOf(ctx.boundUserId, 'not_authorized', ctx.sessionId, d.registry);
    },
    hooks: d.hooks,
    now: d.now,
  });
}
