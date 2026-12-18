import { defineConfig } from '@playwright/test';

/**
 * Runs against the real dev stack (Keycloak, LiveKit, Postgres, API, jobs, web), started by CI or
 * by `mise run dev`. One worker: the scenarios share one LiveKit and one Keycloak.
 */
export default defineConfig({
  testDir: './tests',
  workers: 1,
  retries: process.env['CI'] ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env['CI'] ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env['E2E_BASE_URL'] ?? 'http://localhost:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
