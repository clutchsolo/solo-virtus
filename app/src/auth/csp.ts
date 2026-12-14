import { authConfig } from './config';

// Content Security Policy for the app page (M3B_PLAN §2.1). Used by vite.config.ts for both the dev server and
// builds. Connections are allowed only to the app's own origin and, when authentication is configured, to the
// ONE configured project origin (https only). The dev server additionally needs Vite's own hot-reload socket and
// the inline script Vite injects for React refresh; neither is ever allowed in a build.

export const DEV_HMR = 'ws://127.0.0.1:5173';

export function cspContent(opts: { dev: boolean; env: Record<string, unknown> }): string {
  const origin = authConfig(opts.env)?.url;
  const connect = ["'self'", ...(origin ? [origin] : []), ...(opts.dev ? [DEV_HMR] : [])];
  return [
    "default-src 'self'",
    opts.dev ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${connect.join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}
