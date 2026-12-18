// E2E flow: switch to a 2x2 grid layout (with indicators, drawings and a compared market), click
// Share -> Download image, and verify crisp PNG downloads of the expected dimensions arrive (F-15).
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, waitForChartReady } from '../fixtures/app.ts';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** Reads width and height from a PNG IHDR chunk (bytes 16..23, big-endian uint32). */
function pngDimensions(bytes: Buffer): { readonly width: number; readonly height: number } {
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Downloaded file is not a valid PNG.');
  }
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

async function clickToolbarTool(
  page: import('@playwright/test').Page,
  name: RegExp | string,
): Promise<void> {
  const button = page.getByRole('button', { name });
  if (!(await button.isVisible())) {
    await page.getByRole('button', { name: 'More tools' }).click();
  }
  await button.click();
}

async function downloadLayoutPng(
  page: import('@playwright/test').Page,
): Promise<{ readonly fileName: string; readonly bytes: Buffer; readonly filePath: string }> {
  const downloadPromise = page.waitForEvent('download');
  await clickToolbarTool(page, 'Share');
  await page.getByRole('menuitem', { name: 'Download image' }).click();
  const download = await downloadPromise;
  const filePath = await download.path();
  expect(filePath).not.toBeNull();
  return {
    fileName: download.suggestedFilename(),
    bytes: readFileSync(filePath as string),
    filePath: filePath as string,
  };
}

test('downloads a composed PNG of a 2x2 layout with indicators, drawings and compared market', async ({
  authedPage,
  appServer,
}) => {
  await waitForChartReady(authedPage);

  // Switch to a 2x2 grid so four charts are on screen.
  await clickToolbarTool(authedPage, /^Chart grid:/);
  await authedPage.getByRole('menuitemradio', { name: /2×2 grid/ }).click();
  await expect(authedPage.getByRole('application')).toHaveCount(4);
  await expect(authedPage.getByLabel('Loading the chart')).toHaveCount(0);

  // Add an indicator (RSI) to the active chart.
  await clickToolbarTool(authedPage, 'Indicators');
  const search = authedPage.getByRole('searchbox', { name: 'Search indicators' });
  await expect(search).toBeVisible();
  await search.fill('Relative Strength Index');
  await authedPage.getByRole('button', { name: 'Add RSI' }).click();
  await authedPage.keyboard.press('Escape');
  await expect(authedPage.getByRole('toolbar', { name: 'Indicators on the chart' })).toBeVisible();

  // Add a compared market (ETHUSDT) to the active chart.
  await clickToolbarTool(authedPage, 'Compare markets');
  const symbolInput = authedPage.getByRole('textbox', { name: 'Compare symbol' });
  await expect(symbolInput).toBeVisible();
  await symbolInput.fill('ETHUSDT');
  await authedPage.getByRole('button', { name: 'Add', exact: true }).click();
  await authedPage.keyboard.press('Escape');

  // Draw a trend line inside the upper price plot of the active chart (above the RSI pane) and
  // leave it selected to verify the drawing renders while its selection handles are omitted.
  const directTile = authedPage.getByRole('button', { name: 'Trend line', exact: true });
  if ((await directTile.getAttribute('aria-pressed')) !== 'true') {
    await directTile.click();
  }
  const chart = authedPage.getByRole('application').first();
  const box = await chart.boundingBox();
  if (box === null) throw new Error('Chart bounding box unavailable');
  await authedPage.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.42);
  await authedPage.mouse.down();
  await authedPage.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.16, { steps: 6 });
  await authedPage.mouse.up();

  // Wait for the drawing to persist so it is present on both themes and after reload.
  await expect
    .poll(async () => {
      const res = await appServer.apiRequest<{ readonly drawings: readonly unknown[] }>(
        'GET',
        '/api/drawings?source=binance&symbol=BTCUSDT',
      );
      return res.body.drawings.length;
    })
    .toBe(1);
  // Let indicator worker and overlay bars finish settling.
  await authedPage.waitForTimeout(800);

  // Measure the 4 chart boxes in CSS pixels to compute the expected composed PNG dimensions.
  const boxes = await authedPage.getByRole('application').evaluateAll((elements) =>
    elements.map((el) => {
      const rect = el.getBoundingClientRect();
      return { width: Math.round(rect.width), height: Math.round(rect.height) };
    }),
  );
  const dpr = await authedPage.evaluate(() => Math.max(window.devicePixelRatio || 1, 2));
  expect(boxes).toHaveLength(4);
  const col0W = Math.max(boxes[0]?.width ?? 0, boxes[1]?.width ?? 0);
  const col1W = Math.max(boxes[2]?.width ?? 0, boxes[3]?.width ?? 0);
  const col0H = (boxes[0]?.height ?? 0) + (boxes[1]?.height ?? 0) + 28 * 2 + 1;
  const col1H = (boxes[2]?.height ?? 0) + (boxes[3]?.height ?? 0) + 28 * 2 + 1;
  const expectedCssWidth = col0W + col1W + 1;
  const expectedCssHeight = Math.max(col0H, col1H) + 1 + 28;

  // Trigger Share -> Download image in dark theme and verify filename + PNG dimensions.
  const dark = await downloadLayoutPng(authedPage);
  expect(dark.fileName).toMatch(/^.+ \d{4}-\d{2}-\d{2} \d{4}\.png$/);
  const darkSize = pngDimensions(dark.bytes);
  expect(Math.abs(darkSize.width - Math.round(expectedCssWidth * dpr))).toBeLessThanOrEqual(4);
  expect(Math.abs(darkSize.height - Math.round(expectedCssHeight * dpr))).toBeLessThanOrEqual(4);
  expect(dark.bytes.length).toBeGreaterThan(5_000);

  const inspectDir = process.env.MD_SHARE_INSPECT_DIR;
  if (inspectDir !== undefined && inspectDir !== '') {
    copyFileSync(dark.filePath, join(inspectDir, 'share-dark.png'));

    // Also capture light theme for visual inspection.
    await appServer.apiRequest('PATCH', '/api/settings', { body: { theme: 'light' } });
    await authedPage.reload();
    await waitForChartReady(authedPage);
    await expect(authedPage.getByRole('application')).toHaveCount(4);
    await authedPage.waitForTimeout(1_200);
    const light = await downloadLayoutPng(authedPage);
    const lightSize = pngDimensions(light.bytes);
    expect(Math.abs(lightSize.width - Math.round(expectedCssWidth * dpr))).toBeLessThanOrEqual(4);
    expect(Math.abs(lightSize.height - Math.round(expectedCssHeight * dpr))).toBeLessThanOrEqual(4);
    copyFileSync(light.filePath, join(inspectDir, 'share-light.png'));
  }
});
