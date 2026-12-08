/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Production builds get a strict Content Security Policy: everything from the app's own origin only.
// (Not applied in dev, where Vite injects inline scripts for hot reload.)
const csp: Plugin = {
  name: 'solo-virtus-csp',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace(
      '<meta charset="UTF-8" />',
      `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'" />`,
    ),
};

export default defineConfig({
  // Relative base + hash routing: the build works from any path (final Pages path is decided at M7).
  base: './',
  plugins: [react(), tailwindcss(), csp],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
  build: { target: 'es2022', sourcemap: false },
  test: { include: ['src/**/*.test.{ts,tsx}'], environment: 'node' },
});
