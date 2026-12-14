import type { SupabaseClient } from '@supabase/supabase-js';
import { authConfig } from './config';
import type { PinnedLike } from './service';
import { AUTH_STORAGE_KEY, sessionIdentity, type StoredSession } from './session';

// The Supabase client, loaded on demand (M3B_PLAN §2.1): only account screens and checks import it, so the
// initial bundle is unaffected. `detectSessionInUrl` is OFF: recovery links are handled explicitly (A37).

let current: Promise<SupabaseClient> | null = null;

export function authAvailable(): boolean {
  return authConfig() !== null;
}

export function getClient(): Promise<SupabaseClient> {
  current ??= (async () => {
    const config = authConfig();
    if (!config) throw new Error('Account sign-in isn’t set up in this version of the app.');
    const { createClient } = await import('@supabase/supabase-js');
    return createClient(config.url, config.publishableKey, {
      auth: { storageKey: AUTH_STORAGE_KEY, persistSession: true, autoRefreshToken: true, flowType: 'pkce', detectSessionInUrl: false },
    });
  })();
  return current;
}

/** Drop the client after a sign-out (A35): stops its refresh timer; a later use creates a fresh one. */
export async function discardClient() {
  const c = current;
  current = null;
  if (!c) return;
  try {
    const client = await c;
    await client.auth.stopAutoRefresh();
  } catch {
    /* never loaded or failed: nothing to stop */
  }
}

/**
 * A client bound to exactly one session (F19). It has its own in-memory auth state: it never reads or writes the
 * browser's stored session, never refreshes on a timer and never announces anything to other tabs, so a request
 * made through it can only ever act as that session. Requests to the database carry that session's token.
 */
export async function pinnedClient(tokens: { accessToken: string; refreshToken: string | null }): Promise<PinnedLike> {
  const config = authConfig();
  if (!config) throw new Error('Account sign-in isn’t set up in this version of the app.');
  const { createClient } = await import('@supabase/supabase-js');
  const c = createClient(config.url, config.publishableKey, {
    auth: { storageKey: `sv2-pinned-${crypto.randomUUID()}`, persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${tokens.accessToken}` } },
  });
  const expired = () => {
    try {
      const exp = (JSON.parse(atob(tokens.accessToken.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number }).exp;
      return typeof exp === 'number' && exp * 1000 < Date.now() + 10_000;
    } catch {
      return false;
    }
  };
  return {
    rpc: (fn, args) => c.rpc(fn, args),
    getUser: async () => ({ error: (await c.auth.getUser(tokens.accessToken)).error }),
    signOut: async (scope) => {
      let jwt = tokens.accessToken;
      // An expired access token can't end the session: refresh THIS session first (in memory only).
      if (expired() && tokens.refreshToken) {
        const r = await c.auth.refreshSession({ refresh_token: tokens.refreshToken });
        if (r.error) return { error: r.error };
        if (r.data.session) jwt = r.data.session.access_token;
      }
      const { error } = await c.auth.admin.signOut(jwt, scope);
      // The server no longer knows this session: it is ended either way.
      if (error && ((error as { status?: number }).status === 404 || (error as { code?: string }).code === 'session_not_found')) return { error: null };
      return { error };
    },
    updateUser: async ({ password }) => {
      if (!tokens.refreshToken) return { error: { code: 'session_not_found' } };
      const s = await c.auth.setSession({ access_token: tokens.accessToken, refresh_token: tokens.refreshToken });
      if (s.error) return { error: s.error };
      return { error: (await c.auth.updateUser({ password })).error };
    },
  };
}

/**
 * Report sessions the SDK removes BY ITSELF (F22). auth-js removes the stored session and emits SIGNED_OUT only
 * when the server definitively rejected it (a refresh token or session that no longer exists, a user check saying
 * the session is gone); network failures never remove it. The account flows never use the SDK to sign out, so a
 * SIGNED_OUT here is a confirmed loss of the session last seen.
 */
export function watchSessionLoss(client: SupabaseClient, onLost: (lost: StoredSession) => void) {
  let last: StoredSession | null = null;
  client.auth.onAuthStateChange((event, session) => {
    if (session) {
      const id = sessionIdentity(session.access_token);
      last = id ? { ...id, email: session.user?.email ?? null } : null;
    } else if (event === 'SIGNED_OUT' && last) {
      const lost = last;
      last = null;
      setTimeout(() => onLost(lost), 0); // never call back into the SDK from inside its own event
    }
  });
}
