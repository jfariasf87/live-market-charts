// E2E flow: create a portfolio, record a transaction, inspect holdings, and verify reload (Q-02).
import { expect, test } from '../fixtures/app.ts';

test('creates a portfolio, adds a BTC transaction, shows holdings, and survives reload', async ({
  authedPage,
}) => {
  await authedPage.goto('/portfolio');
  await expect(authedPage.getByText('No portfolios yet')).toBeVisible();

  await authedPage.getByRole('button', { name: 'Create Portfolio' }).click();
  const createDialog = authedPage.getByRole('dialog');
  await expect(createDialog).toBeVisible();
  await createDialog.getByLabel('Name').fill('E2E Holdings');
  await createDialog.getByRole('button', { name: 'Create Portfolio' }).click();
  await expect(createDialog).toBeHidden();
  await expect(authedPage.getByRole('button', { name: 'Portfolio' })).toContainText('E2E Holdings');

  await authedPage.getByRole('button', { name: 'Add Transaction' }).first().click();
  const txDialog = authedPage.getByRole('dialog');
  await expect(txDialog).toBeVisible();
  await txDialog.getByLabel('Symbol').fill('BTCUSDT');
  await txDialog.getByLabel('Quantity').fill('2');
  await txDialog.getByLabel('Price').fill('50');
  await txDialog.getByRole('button', { name: 'Add Transaction' }).click();
  await expect(txDialog).toBeHidden();

  // Holdings tab lists the new BTC/USDT position.
  await authedPage.getByRole('radio', { name: 'Holdings' }).click();
  await expect(authedPage.getByText(/BTC\/USDT/)).toBeVisible();

  // Transactions tab lists the recorded buy.
  await authedPage.getByRole('radio', { name: 'Transactions' }).click();
  await expect(authedPage.getByText(/BTC\/USDT/)).toBeVisible();

  // Reloading keeps the portfolio and its transactions.
  await authedPage.reload();
  await expect(authedPage.getByRole('button', { name: 'Portfolio' })).toContainText('E2E Holdings');
  await expect(authedPage.getByText(/BTC\/USDT/)).toBeVisible();
});
