// Classification of authentication and authorization failures (A36; M3B_PLAN §2.7).
//
// Only DEFINITIVE answers from the server may lock a profile: an explicit `sv:not_authorized` from the database,
// or the auth server saying the session/refresh token/user no longer exists. Everything else — network errors,
// timeouts, 5xx, 429, a paused project, anything unrecognized — is TEMPORARY and leaves the last state unchanged.

export type Outcome = 'not_authorized' | 'revoked' | 'update_required' | 'temporary';

type ErrLike = { name?: unknown; message?: unknown; code?: unknown; status?: unknown; error_code?: unknown };

/** Auth server error codes that mean the session can never be used again. */
export const REVOKED_CODES = new Set(['session_not_found', 'refresh_token_not_found', 'refresh_token_already_used', 'user_not_found', 'user_banned', 'session_expired']);

export function classifyAuthError(e: unknown): Outcome {
  if (!e || typeof e !== 'object') return 'temporary';
  const err = e as ErrLike;
  const code = typeof err.code === 'string' ? err.code : typeof err.error_code === 'string' ? err.error_code : '';
  const status = typeof err.status === 'number' ? err.status : 0;
  if (err.name === 'AuthRetryableFetchError') return 'temporary';
  if (REVOKED_CODES.has(code) && (status === 0 || (status >= 400 && status < 500))) return 'revoked';
  return 'temporary';
}

/** A PostgREST error (supabase-js `rpc` result) from one of our RPCs. */
export function classifyRpcError(e: unknown): Outcome {
  if (!e || typeof e !== 'object') return 'temporary';
  const err = e as ErrLike;
  const message = typeof err.message === 'string' ? err.message : '';
  if (err.code === '42501' && message.startsWith('sv:not_authorized')) return 'not_authorized';
  if (message.startsWith('sv:update_required')) return 'update_required';
  // JWT problems from PostgREST mean the session is unusable, but not that access was withdrawn: temporary.
  return 'temporary';
}

/** Fixed, plain-language messages for sign-in errors. Server texts, codes and tokens are never shown or logged. */
export function signInMessage(e: unknown): string {
  const err = (e ?? {}) as ErrLike;
  const code = typeof err.code === 'string' ? err.code : '';
  const status = typeof err.status === 'number' ? err.status : 0;
  if (code === 'invalid_credentials') return 'Wrong email or password.';
  if (code === 'email_not_confirmed') return 'This account’s email address hasn’t been confirmed yet.';
  if (code === 'user_banned') return 'This account can’t sign in.';
  if (code.startsWith('over_') || status === 429) return 'Too many attempts. Wait a few minutes, then try again.';
  if (err.name === 'AuthRetryableFetchError' || status === 0 || status >= 500) return 'Couldn’t reach the sign-in service. Check your connection and try again.';
  return 'Sign-in didn’t work. Try again.';
}
