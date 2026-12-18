// Playwright test fixtures for Live Market Charts (Q-01).
// Every test gets its own server instance in fixture mode (`MD_MARKET_FIXTURE=1`,
// `MD_TEST_HOOKS=1`) backed by a fresh temporary data directory, a local webhook receiver, and
// a helper to sign in through `/login`.
import { test as base, expect, type Page } from '@playwright/test';
import { type AppServerHandle, E2E_TEST_PASSWORD, startAppServer } from '../support/server.ts';
import { startWebhookReceiver, type WebhookReceiver } from '../support/webhook-receiver.ts';

export { E2E_TEST_PASSWORD, expect };

export interface AppFixtures {
  /** Whether the `appServer` fixture automatically completes first-run setup. Default `true`. */
  autoSetup: boolean;
  /** Fresh server instance per test, running in fixture mode with test hooks enabled. */
  appServer: AppServerHandle;
  /** Local HTTP webhook receiver recording every request sent to it. */
  webhookReceiver: WebhookReceiver;
  /** Browser page already signed into `appServer` and settled on `/chart`. */
  authedPage: Page;
}

/** Signs into the app through the `/login` page and waits until the signed-in shell loads. */
export async function signIn(page: Page, password: string = E2E_TEST_PASSWORD): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page).not.toHaveURL(/\/setup/);
}

/** Waits until a chart canvas is mounted and every chart's loading overlay has cleared. */
export async function waitForChartReady(page: Page): Promise<void> {
  const chart = page.getByRole('application').first();
  await expect(chart).toBeVisible();
  await expect(chart.locator('canvas').first()).toBeVisible();
  await expect(page.getByLabel('Loading the chart')).toHaveCount(0);
}

export const test = base.extend<AppFixtures>({
  autoSetup: [true, { option: true }],

  appServer: async ({ autoSetup }, use) => {
    const server = await startAppServer({ autoSetup });
    try {
      await use(server);
    } finally {
      await server.stop();
    }
  },

  baseURL: async ({ appServer }, use) => {
    await use(appServer.baseUrl);
  },

  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture definitions require object destructuring as the first argument.
  webhookReceiver: async ({}, use) => {
    const receiver = await startWebhookReceiver();
    try {
      await use(receiver);
    } finally {
      await receiver.close();
    }
  },

  authedPage: async ({ page, appServer }, use) => {
    await signIn(page, appServer.password);
    await waitForChartReady(page);
    await use(page);
  },
});
