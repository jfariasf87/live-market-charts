// E2E flow: first-run setup, sign-in (including invalid password handling), symbol search, and
// opening a chart (Q-02).
import { E2E_TEST_PASSWORD, expect, test, waitForChartReady } from '../fixtures/app.ts';

test.describe('first-run setup', () => {
  test.use({ autoSetup: false });

  test('redirects to /setup, sets the password, and opens the chart', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/setup/);
    await expect(page.getByRole('heading', { name: 'Set a password' })).toBeVisible();

    await page.getByLabel('Password', { exact: true }).fill(E2E_TEST_PASSWORD);
    await page.getByLabel('Password again', { exact: true }).fill(E2E_TEST_PASSWORD);
    await page.getByRole('button', { name: 'Set password and sign in' }).click();

    await expect(page).toHaveURL(/\/chart/);
    await waitForChartReady(page);
  });
});

test.describe('sign-in, search, and chart', () => {
  test('rejects a wrong password, signs in, searches ETHUSDT, and opens its chart', async ({
    page,
    appServer,
  }) => {
    await page.goto('/chart');
    await expect(page).toHaveURL(/\/login/);

    await page.getByLabel('Password').fill('wrong-password-attempt');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('That password isn’t right.')).toBeVisible();

    await page.getByLabel('Password').fill(appServer.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/chart/);
    await waitForChartReady(page);
    await expect(page.getByRole('application').first()).toHaveAttribute('aria-label', /BTCUSDT/);

    // Open the symbol picker from the market button in the toolbar so it works on both desktop and touch.
    await page
      .getByRole('button', { name: /BTCUSDT|BTC\/USDT/i })
      .first()
      .click();
    const searchInput = page.getByRole('combobox', { name: 'Search markets' });
    await expect(searchInput).toBeVisible();
    await searchInput.fill('ETHUSDT');

    const ethOption = page.getByRole('option', { name: /ETHUSDT|ETH/i }).first();
    await expect(ethOption).toBeVisible();
    await ethOption.click();

    await expect(page).toHaveURL(/symbol=ETHUSDT/);
    await waitForChartReady(page);
    await expect(page.getByRole('application').first()).toHaveAttribute('aria-label', /ETHUSDT/);
  });
});
