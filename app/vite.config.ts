/// <reference types="vitest/config" />
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { cspContent } from './src/auth/csp';

// Content Security Policy (M3B_PLAN section 2.1), in the dev server and in builds: connections only to the app's own
// origin and, when sign-in is configured for this mode, the one configured project origin. The dev server also
// allows Vite's hot-reload socket and its inline React-refresh script; builds never do.
// A default (production-mode) build reads no .env.development.local, so it has no project origin at all.
const csp = (dev: boolean, env: Record<string, string>): Plugin => ({
  name: 'solo-virtus-csp',
  transformIndexHtml: (html) =>
    html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${cspContent({ dev, env })}" />`),
});

export default defineConfig(({ command, mode }) => ({
  // Relative base + hash routing: the build works from any path (final Pages path is decided at M7).
  base: './',
  plugins: [react(), tailwindcss(), csp(command === 'serve', loadEnv(mode, process.cwd(), 'VITE_'))],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
  build: { target: 'es2022', sourcemap: false },
  test: { include: ['src/**/*.test.{ts,tsx}'], environment: 'node' },
}));
