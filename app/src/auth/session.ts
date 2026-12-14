// The stored Supabase session, read WITHOUT the SDK (A35, A36, B10).
//
// The access decision must work when authentication is unavailable (no configuration, SDK not loaded, offline),
// so it reads supabase-js's persisted session straight from localStorage under our own storage key. Only the
// fields needed to identify the user and the session are kept; tokens are never returned, copied or logged.

export const AUTH_STORAGE_KEY = 'sv2-auth';
/** Every localStorage key supabase-js may write for this storage key (session, user, PKCE verifier). */
export const AUTH_STORAGE_KEYS = [AUTH_STORAGE_KEY, `${AUTH_STORAGE_KEY}-user`, `${AUTH_STORAGE_KEY}-code-verifier`] as const;

export type StoredSession = { userId: string; email: string | null; sessionId: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function jwtPayload(token: unknown): Record<string, unknown> | null {
  if (typeof token !== 'string') return null;
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='));
    const v = JSON.parse(json) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The session identity in an access token (no signature check: this only identifies, it never authorizes). */
export function sessionIdentity(accessToken: unknown): { userId: string; sessionId: string | null } | null {
  const p = jwtPayload(accessToken);
  if (!p || typeof p.sub !== 'string' || !UUID.test(p.sub)) return null;
  return { userId: p.sub, sessionId: typeof p.session_id === 'string' && p.session_id.length <= 100 ? p.session_id : null };
}

type KV = Pick<Storage, 'getItem'>;
const defaultStorage = (): KV | null => (typeof localStorage === 'undefined' ? null : localStorage);

/**
 * The persisted session's identity, or null when there is none or it is unreadable or inconsistent (an unreadable
 * session counts as "no session": it can only keep a profile locked, never open one).
 */
export function readStoredSession(storage: KV | null = defaultStorage()): StoredSession | null {
  const raw = storage?.getItem(AUTH_STORAGE_KEY) ?? null;
  if (!raw) return null;
  let s: unknown;
  try {
    s = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!s || typeof s !== 'object') return null;
  const o = s as { access_token?: unknown; user?: { id?: unknown; email?: unknown } };
  const id = sessionIdentity(o.access_token);
  if (!id) return null;
  if (o.user?.id !== undefined && o.user.id !== id.userId) return null; // inconsistent: refuse
  return { userId: id.userId, sessionId: id.sessionId, email: typeof o.user?.email === 'string' ? o.user.email : null };
}

/** The stored session's tokens with their identity, for requests that must use EXACTLY this session (F19).
 *  Internal to the account flows: tokens are passed to a pinned client and never copied, shown or logged. */
export type StoredTokens = StoredSession & { accessToken: string; refreshToken: string | null };
export function readStoredTokens(storage: KV | null = defaultStorage()): StoredTokens | null {
  const id = readStoredSession(storage);
  if (!id || !id.sessionId) return null;
  const o = JSON.parse(storage!.getItem(AUTH_STORAGE_KEY)!) as { access_token: string; refresh_token?: unknown };
  return { ...id, accessToken: o.access_token, refreshToken: typeof o.refresh_token === 'string' ? o.refresh_token : null };
}

/** The same session: same account AND same session id (a session without an id never matches anything). */
export function sameSession(a: { userId: string; sessionId: string | null } | null | undefined, b: { userId: string | null; sessionId: string | null } | null | undefined): boolean {
  return !!a && !!b && a.sessionId !== null && a.userId === b.userId && a.sessionId === b.sessionId;
}

/** The SDK's per-request PKCE slots (several reset requests may be pending; auth-js 2.119). */
const VERIFIER_SLOT = new RegExp(`^${AUTH_STORAGE_KEY}-(flows|flow-[0-9a-f]{32})-code-verifier$`);

export type ClearableStorage = Pick<Storage, 'removeItem'> & Partial<Pick<Storage, 'key' | 'length'>>;

/** Remove this app's session from storage ourselves, whatever the SDK did (A35). The PKCE verifiers of pending
 *  recovery requests (fixed key and per-request slots) are kept unless `includeVerifier`. */
export function clearStoredSession(storage: ClearableStorage | null = typeof localStorage === 'undefined' ? null : localStorage, includeVerifier = false) {
  if (!storage) return;
  const keys: string[] = AUTH_STORAGE_KEYS.filter((k) => includeVerifier || !k.endsWith('-code-verifier'));
  if (includeVerifier && storage.key && typeof storage.length === 'number') {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && VERIFIER_SLOT.test(k)) keys.push(k);
    }
  }
  for (const k of keys) storage.removeItem(k);
}

/** Remove only the PKCE verifiers of pending reset requests (fixed key and per-request slots). */
export function clearVerifiers(storage: ClearableStorage | null = typeof localStorage === 'undefined' ? null : localStorage) {
  if (!storage) return;
  const keys = [`${AUTH_STORAGE_KEY}-code-verifier`];
  if (storage.key && typeof storage.length === 'number') {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && VERIFIER_SLOT.test(k)) keys.push(k);
    }
  }
  for (const k of keys) storage.removeItem(k);
}
