// Builds the app for the account end-to-end tests (M3b) into dist-e2e/, configured for a MOCK project origin
// that does not exist (`.invalid`). Playwright intercepts every request to it; nothing reaches a real server.
// These values are synthetic and public by design; they are never a real project's URL or key.
import { build } from 'vite';

process.env.VITE_SUPABASE_URL = 'https://sv-e2e.mock.invalid';
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_e2e_mock_not_a_real_key';
await build({ mode: 'e2e', build: { outDir: 'dist-e2e', emptyOutDir: true }, logLevel: 'warn' });
