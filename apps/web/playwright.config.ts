import { defineConfig, devices } from '@playwright/test';

const PORT = 8099;
const url = `http://localhost:${String(PORT)}`;
// Machines without Playwright's own browser can point at an installed Chrome.
const executablePath = process.env.PLAYWRIGHT_CHROME_PATH;

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 2,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: url,
    trace: 'retain-on-failure',
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'pnpm --filter @colophon/api e2e:server',
      url: `${url}/api/health`,
      timeout: 120_000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    },
    {
      command: `pnpm exec next start --port ${String(PORT + 2)}`,
      url: `http://localhost:${String(PORT + 2)}/login`,
      env: { APP_ORIGIN: url, GOOGLE_SIGN_IN: 'yes' },
    },
  ],
});
