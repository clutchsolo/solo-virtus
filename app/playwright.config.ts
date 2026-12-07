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
  webServer: {
    command: 'npm run build && npm run preview',
    url: 'http://127.0.0.1:4173/',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
