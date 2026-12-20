// Reader tests in a real Chrome (page turns, ink, auto-scroll), against a production build
// served by `vite preview`. Uses the Chrome already installed (channel 'chrome'); nothing is
// downloaded. Every request that would leave this machine is blocked by the tests.
//
//   npm run test:e2e        builds, then runs them
//   npx playwright test     runs them against the current dist/
import { defineConfig } from '@playwright/test';

const PORT = 4179;
const BASE = process.env.VITE_BASE_PATH || '/';

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 3,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    channel: 'chrome',
    headless: true,
    baseURL: `http://localhost:${PORT}${BASE}`,
    viewport: { width: 1180, height: 820 },
    // The app's offline cache would answer instead of the server under test.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `npx vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}${BASE}`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
