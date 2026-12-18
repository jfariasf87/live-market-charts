// E2E flow: place drawings on a chart, undo one, wait for persistence, and verify after reload (Q-02).
import { expect, test, waitForChartReady } from '../fixtures/app.ts';

interface DrawingsResponse {
  readonly drawings: readonly { readonly id: string }[];
}

async function armTrendLine(page: import('@playwright/test').Page): Promise<void> {
  const directTile = page.getByRole('button', { name: 'Trend line', exact: true });
  if (await directTile.isVisible()) {
    // Keep drawing is on by default, so the tool is still armed after a line; a press would put
    // it down.
    if ((await directTile.getAttribute('aria-pressed')) !== 'true') await directTile.click();
    return;
  }
  // On coarse pointers (tablet), tapping the lines menu tile opens its dropdown.
  await page
    .getByRole('button', { name: 'More lines, channels and pitchforks', exact: true })
    .click();
  await page.getByRole('menuitem', { name: 'Trend line', exact: true }).click();
}

async function drawLineOnChart(
  page: import('@playwright/test').Page,
  fromFrac: readonly [number, number],
  toFrac: readonly [number, number],
): Promise<void> {
  const chart = page.getByRole('application').first();
  const box = await chart.boundingBox();
  if (box === null) throw new Error('Chart bounding box unavailable');
  const x1 = box.x + box.width * fromFrac[0];
  const y1 = box.y + box.height * fromFrac[1];
  const x2 = box.x + box.width * toFrac[0];
  const y2 = box.y + box.height * toFrac[1];
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.mouse.move(x2, y2, { steps: 6 });
  await page.mouse.up();
}

test('drawing with undo survives a full page reload', async ({ authedPage, appServer }) => {
  await waitForChartReady(authedPage);

  // Place first trend line.
  await armTrendLine(authedPage);
  await drawLineOnChart(authedPage, [0.25, 0.55], [0.45, 0.35]);

  // Place second trend line.
  await armTrendLine(authedPage);
  await drawLineOnChart(authedPage, [0.5, 0.6], [0.7, 0.4]);

  // Wait for the debounced PUT /api/drawings to persist both drawings.
  await expect
    .poll(async () => {
      const res = await appServer.apiRequest<DrawingsResponse>(
        'GET',
        '/api/drawings?source=binance&symbol=BTCUSDT',
      );
      return res.body.drawings.length;
    })
    .toBe(2);

  // Undo the second drawing via keyboard shortcut (Ctrl+Z on Linux/Win, Meta+Z on macOS).
  await authedPage.getByRole('application').first().focus();
  await authedPage.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');

  // Wait for the debounced save to persist exactly 1 drawing.
  await expect
    .poll(async () => {
      const res = await appServer.apiRequest<DrawingsResponse>(
        'GET',
        '/api/drawings?source=binance&symbol=BTCUSDT',
      );
      return res.body.drawings.length;
    })
    .toBe(1);

  // Reload the browser and verify the remaining drawing still loads from the server.
  await authedPage.reload();
  await waitForChartReady(authedPage);

  const removeAll = authedPage.getByRole('button', { name: 'Remove all drawings' });
  if (await removeAll.isVisible()) {
    await expect(removeAll).toBeEnabled();
  }
  const afterReload = await appServer.apiRequest<DrawingsResponse>(
    'GET',
    '/api/drawings?source=binance&symbol=BTCUSDT',
  );
  expect(afterReload.body.drawings).toHaveLength(1);
});
