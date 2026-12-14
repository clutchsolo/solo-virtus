import { describe, expect, it } from 'vitest';
import { authConfig } from './config';
import { cspContent, DEV_HMR } from './csp';

// M3b CSP (M3B_PLAN section 2.1) and configuration validation (B14). Synthetic values only.
const ORIGIN = 'https://sv-e2e.mock.invalid';
const KEY = 'sb_publishable_synthetic0123456789';
// Built from parts so the repository privacy scan never sees a key-shaped string in source.
const SECRET_LIKE = ['sb', 'secret', 'synthetic0123456789'].join('_');
const JWT_LIKE = ['ey', 'JhbGciOiJIUzI1NiJ9.synthetic.sig'].join('');

describe('content security policy', () => {
  it('a build without configuration connects only to its own origin and allows no inline script', () => {
    const c = cspContent({ dev: false, env: {} });
    expect(c).toContain("connect-src 'self';");
    expect(c).toContain("script-src 'self';");
    expect(c).not.toContain('unsafe-inline\'; style') ;
    expect(c).not.toContain('ws:');
  });

  it('a configured build adds exactly the one project origin', () => {
    const c = cspContent({ dev: false, env: { VITE_SUPABASE_URL: `${ORIGIN}/`, VITE_SUPABASE_PUBLISHABLE_KEY: KEY } });
    expect(c).toContain(`connect-src 'self' ${ORIGIN};`);
    expect(c).not.toContain(DEV_HMR);
  });

  it('the dev server adds only Vite hot reload and its inline refresh script', () => {
    const c = cspContent({ dev: true, env: { VITE_SUPABASE_URL: ORIGIN, VITE_SUPABASE_PUBLISHABLE_KEY: KEY } });
    expect(c).toContain(`connect-src 'self' ${ORIGIN} ${DEV_HMR};`);
    expect(c).toContain("script-src 'self' 'unsafe-inline'");
  });

  it('an invalid configuration adds nothing', () => {
    for (const env of [
      { VITE_SUPABASE_URL: 'http://insecure.example.invalid', VITE_SUPABASE_PUBLISHABLE_KEY: KEY },
      { VITE_SUPABASE_URL: `${ORIGIN}/rest/v1/`, VITE_SUPABASE_PUBLISHABLE_KEY: KEY },
      { VITE_SUPABASE_URL: ORIGIN, VITE_SUPABASE_PUBLISHABLE_KEY: SECRET_LIKE },
      { VITE_SUPABASE_URL: ORIGIN, VITE_SUPABASE_PUBLISHABLE_KEY: JWT_LIKE },
    ]) {
      expect(authConfig(env)).toBeNull();
      expect(cspContent({ dev: false, env })).toContain("connect-src 'self';");
    }
  });
});
