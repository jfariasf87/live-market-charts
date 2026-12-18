// Playwright configuration for Live Market Charts end-to-end flows, visual regression, and
// performance budgets (Q-01, Q-02, Q-03, K-09).
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const isCi = process.env.CI === '1' || process.env.CI === 'true';

/** Falls back to `os.tmpdir()` when the checkout directory is read-only (for example in a sandbox). */
function resolveOutputDir(): string {
  const preferred = join(import.meta.dirname, 'test-results');
  try {
    mkdirSync(preferred, { recursive: true });
    return preferred;
  } catch {
    return join(tmpdir(), 'md-e2e-test-results');
  }
}

export default defineConfig({
  testDir: '.',
  outputDir: resolveOutputDir(),
  testMatch: ['flows/**/*.spec.ts', 'visual/**/*.spec.ts', 'perf/**/*.spec.ts'],
  fullyParallel: true,
  forbidOnly: isCi,
  retries: isCi ? 1 : 0,
  workers: isCi ? 2 : undefined,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  reporter: isCi
    ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]]
    : [['list']],
  use: {
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 800 },
      },
      testMatch: ['flows/**/*.spec.ts', 'visual/**/*.spec.ts', 'perf/**/*.spec.ts'],
      testIgnore: ['**/phone.spec.ts'],
    },
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        viewport: { width: 1280, height: 800 },
      },
      testMatch: ['flows/**/*.spec.ts'],
      testIgnore: ['**/phone.spec.ts'],
    },
    {
      name: 'webkit',
      use: {
        ...devices['Desktop Safari'],
        viewport: { width: 1280, height: 800 },
      },
      testMatch: ['flows/**/*.spec.ts'],
      testIgnore: ['**/phone.spec.ts'],
    },
    {
      name: 'ipad',
      use: {
        ...devices['iPad Pro 11'],
      },
      testMatch: ['flows/auth-chart.spec.ts', 'flows/drawings.spec.ts', 'flows/phone.spec.ts'],
    },
    {
      name: 'iphone',
      use: {
        ...devices['iPhone 14'],
      },
      testMatch: ['flows/auth-chart.spec.ts', 'flows/phone.spec.ts'],
    },
    {
      name: 'pixel',
      use: {
        ...devices['Pixel 7'],
      },
      testMatch: ['flows/auth-chart.spec.ts', 'flows/phone.spec.ts'],
    },
  ],
});
