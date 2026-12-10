// Authentication configuration (M3B_PLAN §2.1, OB-7). Only the PUBLIC project URL and publishable key ever reach
// the browser; they come from the git-ignored `app/.env.development.local` (or the e2e build's mock values).
// Without them, authentication is "unavailable" — which never unlocks anything (B10).

export type AuthConfig = { url: string; publishableKey: string };

export const PROTOCOL = 1;

export function authConfig(env: Record<string, unknown> = import.meta.env): AuthConfig | null {
  const url = typeof env.VITE_SUPABASE_URL === 'string' ? env.VITE_SUPABASE_URL.trim() : '';
  const key = typeof env.VITE_SUPABASE_PUBLISHABLE_KEY === 'string' ? env.VITE_SUPABASE_PUBLISHABLE_KEY.trim() : '';
  if (!url || !key) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.pathname.replace(/\/$/, '') !== '' || parsed.search || parsed.hash) return null;
  // Never a privileged key in the browser (B14): only publishable keys are accepted.
  if (!/^sb_publishable_[A-Za-z0-9_-]{10,}$/.test(key)) return null;
  return { url: parsed.origin, publishableKey: key };
}
