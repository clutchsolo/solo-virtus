import type { SupabaseClient } from '@supabase/supabase-js';
import { authConfig } from './config';
import { AUTH_STORAGE_KEY } from './session';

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
