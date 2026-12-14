import { defineConfig } from '@playwright/test';

// End-to-end tests run against the production build served locally on 127.0.0.1.
// Browser: Microsoft Edge (installed locally; CI installs it with `npx playwright install msedge`).
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4173/',
    channel: process.env.PW_CHANNEL ?? 'msedge',
    trace: 'off',
  },
  projects: [
    { name: 'app', testIgnore: /account\.spec\.ts/ },
    // M3b account flows: a separate build configured for a mock project origin (scripts/build-e2e.mjs);
    // every request to it is answered by the test, so nothing reaches a real server.
    { name: 'account', testMatch: /account\.spec\.ts/, use: { baseURL: 'http://127.0.0.1:4174/' } },
  ],
  webServer: [
    {
      command: 'npm run build && npm run preview',
      url: 'http://127.0.0.1:4173/',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: 'node scripts/build-e2e.mjs && npx vite preview --outDir dist-e2e --port 4174 --strictPort',
      url: 'http://127.0.0.1:4174/',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
