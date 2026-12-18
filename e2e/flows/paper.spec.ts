// E2E flow: paper trading account creation, working limit order, and live quote fill (Q-02).
import { expect, test, waitForChartReady } from '../fixtures/app.ts';

test('creates a paper account, places a limit buy, and fills it when price drops', async ({
  authedPage,
  appServer,
}) => {
  await waitForChartReady(authedPage);

  // Open the Paper Trading panel from the chart toolbar.
  await authedPage.getByRole('button', { name: 'Show paper trading' }).click();
  const panel = authedPage.getByRole('complementary', { name: 'Paper trading' });
  await expect(panel).toBeVisible();

  await panel.getByRole('button', { name: 'Create Account' }).click();
  const dialog = authedPage.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Name').fill('E2E Paper');
  await dialog.getByLabel('Starting balance').fill('10000');
  await dialog.getByRole('button', { name: 'Create Account' }).click();
  await expect(dialog).toBeHidden();

  // Push a starting market quote at 100 so the order ticket shows a live mark. A quote pushed
  // before the ticket's live subscription is open never reaches it, so push until it shows.
  await expect(async () => {
    await appServer.pushQuote({ symbol: 'BTCUSDT', price: 100 });
    // The ticket writes the price at the market's own precision: `100`, not `100.00`.
    await expect(panel.getByText(/(^|\s)100(\.0+)?$/)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });

  // Place a Limit Buy at 90 for quantity 1 (stays working while market is 100).
  const ticket = panel.getByRole('form', { name: 'Order ticket' });
  await ticket.getByRole('radio', { name: 'Limit', exact: true }).click();
  await ticket.getByLabel('Quantity').fill('1');
  await ticket.getByLabel('Limit price').fill('90');
  await ticket.getByRole('button', { name: /^Buy/ }).click();
  await expect(ticket.getByText(/Order placed:/)).toBeVisible();
  await expect(panel.getByRole('radio', { name: 'Orders 1' })).toBeVisible();

  // Push a quote below 90 so the server fills the working limit order: again until it lands,
  // since the order's own hold on the market's quotes opens when the order is placed. The panel
  // polls every 2 seconds.
  await expect(async () => {
    await appServer.pushQuote({ symbol: 'BTCUSDT', price: 85 });
    await expect(panel.getByRole('radio', { name: 'Positions 1' })).toBeVisible({
      timeout: 3_000,
    });
  }).toPass({ timeout: 20_000 });
  await expect(panel.getByRole('radio', { name: 'Orders 0' })).toBeVisible();

  await panel.getByRole('radio', { name: 'Fills' }).click();
  await expect(panel.getByRole('list', { name: 'Fills' }).getByText('BTCUSDT')).toBeVisible();
});
