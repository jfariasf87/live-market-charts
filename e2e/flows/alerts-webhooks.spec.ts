// E2E flows: server-side price alert webhook firing with zero browsers open, and a server-side
// Pine alert firing on a live bar (Q-02).
import { expect, test } from '../fixtures/app.ts';

test('fires a price alert webhook when no browser is open', async ({
  authedPage,
  appServer,
  webhookReceiver,
}) => {
  await authedPage.goto('/alerts');
  await expect(authedPage.getByRole('heading', { name: 'Alerts', exact: true })).toBeVisible();

  // Register the local webhook receiver in the Webhooks tab.
  await authedPage.getByRole('radio', { name: 'Webhooks' }).click();
  await authedPage.getByRole('button', { name: 'Add webhook' }).click();
  const hookDialog = authedPage.getByRole('dialog');
  await expect(hookDialog).toBeVisible();
  await hookDialog.getByLabel('Name').fill('Local Receiver');
  await hookDialog.getByLabel('Webhook URL').fill(webhookReceiver.url);
  await hookDialog.getByRole('button', { name: 'Add webhook' }).click();
  await expect(hookDialog).toBeHidden();
  await expect(authedPage.getByText('Local Receiver')).toBeVisible();

  // Create a price alert linked to the webhook.
  await authedPage.getByRole('radio', { name: 'Alerts' }).click();
  await authedPage.getByRole('button', { name: 'New price alert' }).click();
  const alertDialog = authedPage.getByRole('dialog');
  await expect(alertDialog).toBeVisible();
  await alertDialog.getByLabel('Market symbol').fill('BTCUSDT');
  await alertDialog.getByLabel(/Target price/).fill('250');
  await alertDialog.getByLabel('Local Receiver').check();
  await alertDialog.getByRole('button', { name: 'Create alert' }).click();
  await expect(alertDialog).toBeHidden();
  await expect(authedPage.getByText(/BTCUSDT/)).toBeVisible();

  // Close the browser context completely so no browser tab or WebSocket is connected.
  await authedPage.context().close();

  // Arm below 250, wait one quote tick (250 ms), then cross above 250.
  await appServer.pushQuote({ symbol: 'BTCUSDT', price: 200 });
  await new Promise((done) => setTimeout(done, 350));
  await appServer.pushQuote({ symbol: 'BTCUSDT', price: 300 });

  const received = await webhookReceiver.waitForRequest((req) => req.body.includes('BTCUSDT'));
  expect(received.method).toBe('POST');
  expect(received.body).toContain('BTCUSDT');

  await appServer.flush();
  const deliveries = await appServer.deliveries();
  expect(deliveries.events.some((event) => event.kind === 'price')).toBe(true);
  expect(
    deliveries.webhooks.some((hook) =>
      hook.deliveries.some((row) => row.state === 'delivered' && row.statusCode === 200),
    ),
  ).toBe(true);
});

test('fires a Pine alert on a live bar and delivers to the webhook', async ({
  authedPage,
  appServer,
  webhookReceiver,
}) => {
  // Seed a simple indicator script that raises an alert on every realtime bar.
  const pineSource = [
    '//@version=6',
    'indicator("E2E Pine Alert Script", overlay = true)',
    'plot(close)',
    'alert("Pine E2E fired on " + syminfo.ticker, alert.freq_all)',
  ].join('\n');
  const createdScript = await appServer.apiRequest<{ readonly id: string }>(
    'POST',
    '/api/scripts',
    {
      body: { name: 'E2E Pine Alert Script', source: pineSource },
    },
  );
  expect(createdScript.status).toBe(200);

  await authedPage.goto('/alerts');

  // Register the local webhook receiver.
  await authedPage.getByRole('radio', { name: 'Webhooks' }).click();
  await authedPage.getByRole('button', { name: 'Add webhook' }).click();
  const hookDialog = authedPage.getByRole('dialog');
  await hookDialog.getByLabel('Name').fill('Pine Hook');
  await hookDialog.getByLabel('Webhook URL').fill(webhookReceiver.url);
  await hookDialog.getByRole('button', { name: 'Add webhook' }).click();
  await expect(hookDialog).toBeHidden();

  // Arm the Pine alert via the UI.
  await authedPage.getByRole('radio', { name: 'Alerts' }).click();
  await authedPage.getByRole('button', { name: 'New Pine alert' }).click();
  const pineDialog = authedPage.getByRole('dialog');
  await expect(pineDialog).toBeVisible();
  await pineDialog.getByLabel('Library script').selectOption({ label: 'E2E Pine Alert Script' });
  await pineDialog.getByLabel('Market symbol').fill('BTCUSDT');
  await pineDialog.getByLabel('Timeframe').selectOption('1m');
  await pineDialog.getByLabel('Pine Hook').check();
  await pineDialog.getByRole('button', { name: 'Create Pine alert' }).click();
  await expect(pineDialog).toBeHidden();

  // Wait for the initial history replay (silent) to settle.
  await appServer.flush();

  // Advance the fixture clock by one minute and push a new live 1m bar to fire the Pine alert.
  const moved = await appServer.advanceClock(60_000);
  const openTime = Math.floor(moved.nowMs / 60_000) * 60_000;
  await appServer.pushKline({
    symbol: 'BTCUSDT',
    base: '1m',
    candle: {
      openTime,
      closeTime: openTime + 60_000 - 1,
      open: 105,
      high: 112,
      low: 104,
      close: 110,
      volume: 50,
    },
  });

  const received = await webhookReceiver.waitForRequest((req) =>
    req.body.includes('Pine E2E fired'),
  );
  expect(received.body).toContain('Pine E2E fired');

  await appServer.flush();
  const deliveries = await appServer.deliveries();
  expect(deliveries.events.some((event) => event.kind === 'pine')).toBe(true);
});
