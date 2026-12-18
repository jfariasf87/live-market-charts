// E2E: the portfolio value chart in a real browser (the Astra review's eighth and ninth
// findings). The browser draws the chart's 640 × 200 view box keeping its proportions, so a wide
// chart has margins at its sides: the pointer is read through the drawing's own transform. Its
// dates are written in the zone the history was asked for, not the device's. The history is the
// review's 21 daily points, $100 up to $120, answered in place of the server's.
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/app.ts';

test.use({ timezoneId: 'America/Los_Angeles' });

const DAYS = Array.from({ length: 21 }, (_, n) => ({
  time: Date.UTC(2026, 10, 1 + n),
  value: 100 + n,
  netContributions: 100,
  realizedPnl: 0,
  unrealizedPnl: n,
  complete: true,
}));

/** A portfolio with one buy, whose history the page is answered with `DAYS`; the zones asked. */
async function chartedPortfolio(page: Page): Promise<string[]> {
  const zones: string[] = [];
  await page.route('**/api/portfolio/history?*', async (route) => {
    const query = new URL(route.request().url()).searchParams;
    zones.push(query.get('timeZone') ?? '');
    await route.fulfill({
      json: { currency: 'usd', range: query.get('range'), points: DAYS, rebuilding: false },
    });
  });
  await page.goto('/portfolio');
  await page.getByRole('button', { name: 'Create Portfolio' }).click();
  const createDialog = page.getByRole('dialog');
  await createDialog.getByLabel('Name').fill('E2E Chart');
  await createDialog.getByRole('button', { name: 'Create Portfolio' }).click();
  await expect(createDialog).toBeHidden();
  await page.getByRole('button', { name: 'Add Transaction' }).first().click();
  const txDialog = page.getByRole('dialog');
  await txDialog.getByLabel('Symbol').fill('BTCUSDT');
  await txDialog.getByLabel('Quantity').fill('1');
  await txDialog.getByLabel('Price').fill('100');
  await txDialog.getByRole('button', { name: 'Add Transaction' }).click();
  await expect(txDialog).toBeHidden();
  await expect(page.getByRole('img', { name: 'Portfolio value over time' })).toBeVisible();
  return zones;
}

/** Where the view box's `x`, half way down, is on the page, through the chart's own transform. */
async function onPage(page: Page, x: number): Promise<{ x: number; y: number }> {
  return page.getByRole('img', { name: 'Portfolio value over time' }).evaluate((svg, unitsIn) => {
    const matrix = (svg as SVGSVGElement).getScreenCTM();
    if (matrix === null) throw new Error('The chart is drawn nowhere.');
    const point = new DOMPoint(unitsIn, 100).matrixTransform(matrix);
    return { x: point.x, y: point.y };
  }, x);
}

for (const [label, size] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`the pointer picks the first, middle and last points on a ${label}-wide chart`, async ({
    authedPage,
  }) => {
    await authedPage.setViewportSize(size);
    await chartedPortfolio(authedPage);
    const caption = authedPage.locator('figure figcaption');
    // The line's first point is 8 units in, its last 56 before the right edge.
    for (const [index, unitsIn] of [
      [0, 8],
      [10, 8 + 576 / 2],
      [20, 640 - 56],
    ] as const) {
      const at = await onPage(authedPage, unitsIn);
      await authedPage.mouse.move(at.x, at.y);
      // The point's own value (its date is Los Angeles', the zone the device and so the history use).
      await expect(caption).toHaveText(new RegExp(`, 2026: \\$${100 + index}\\.00$`));
    }
  });
}

test('dates are written in the zone the history used, not the device’s', async ({
  authedPage,
  appServer,
}) => {
  // The device is in Los Angeles; the dashboard shows times in UTC.
  const set = await appServer.apiRequest('PATCH', '/api/settings', { body: { timeZone: 'UTC' } });
  expect(set.status).toBe(200);
  await authedPage.reload();
  const zones = await chartedPortfolio(authedPage);
  expect(zones.at(-1)).toBe('UTC');
  await expect(authedPage.locator('figure figcaption')).toHaveText('Nov 1, 2026 – Nov 21, 2026');
  await expect(authedPage.locator('figure table th').first()).toHaveText('Nov 1, 2026', {
    useInnerText: false,
  });
});
