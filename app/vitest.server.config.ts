import { defineConfig } from 'vitest/config';

// M3a database tests (app/server-tests). They need the disposable Supabase stack that only the CI "database" job
// starts (O3-1); `npm test` never runs them. Files run one at a time because they share one database.
export default defineConfig({
  test: {
    include: ['server-tests/**/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 600_000,
  },
});
