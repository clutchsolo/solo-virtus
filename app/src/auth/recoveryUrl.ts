// Password-recovery link handling, run BEFORE the app renders (A37; M3B_PLAN §2.8).
//
// The recovery email's link returns to the app with `?code=…` (PKCE) or with error parameters (`error`,
// `error_code`, `error_description`, in the query or the hash). They are read into memory and removed from the
// address bar with history.replaceState straight away, before any other code, logging or rendering can see them.
// The code is never stored, logged or shown. This module has no dependency on the SDK.

export type Captured = { kind: 'code'; code: string; flowId: string | null } | { kind: 'error'; errorCode: string };

let captured: Captured | null = null;

const SENSITIVE = ['sb_flow_id', 'code', 'error', 'error_code', 'error_description', 'access_token', 'refresh_token', 'token_hash', 'type', 'expires_at', 'expires_in', 'token_type', 'provider_token', 'sb'];

/** Reads and strips recovery parameters from the current URL. Returns whether a recovery link was opened. */
export function captureRecoveryFromUrl(loc: Pick<Location, 'search' | 'hash' | 'pathname'> = window.location, hist: Pick<History, 'replaceState'> = window.history): boolean {
  const query = new URLSearchParams(loc.search);
  const hashParams = loc.hash.startsWith('#') && !loc.hash.startsWith('#/') ? new URLSearchParams(loc.hash.slice(1)) : new URLSearchParams();
  const get = (k: string) => query.get(k) ?? hashParams.get(k);
  const code = query.get('code');
  const error = get('error') ?? get('error_code');
  const sensitive = SENSITIVE.some((k) => query.has(k) || hashParams.has(k));
  if (!sensitive) return false;
  // The SDK appends its PKCE flow id to the redirect (auth-js 2.119); it is kept so the exchange uses this
  // request's own verifier, never another pending request's.
  const flow = query.get('sb_flow_id');
  if (code && /^[A-Za-z0-9-]{8,200}$/.test(code)) captured = { kind: 'code', code, flowId: flow && /^[0-9a-f]{32}$/.test(flow) ? flow : null };
  else if (error) captured = { kind: 'error', errorCode: (get('error_code') ?? get('error') ?? 'unknown').slice(0, 60) };
  else captured = { kind: 'error', errorCode: 'invalid_link' };
  // Remove every sensitive parameter: keep the path, drop the query, and route to the recovery screen.
  hist.replaceState(null, '', `${loc.pathname}#/account/recover`);
  return true;
}

/** The captured link, handed over exactly once. */
export function takeCapturedRecovery(): Captured | null {
  const c = captured;
  captured = null;
  return c;
}

/** True while a captured link hasn't been processed yet (no profile may open meanwhile). */
export function hasCapturedRecovery(): boolean {
  return captured !== null;
}
