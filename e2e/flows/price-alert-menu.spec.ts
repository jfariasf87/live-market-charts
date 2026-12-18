// E2E: the chart's right-click menu for a price alert, through the browser's own event sequence
// (the Astra review's fifth finding). The page tests emit the chart's menu event directly, which
// skips what a real secondary press does: the chart opens the menu from its own listener while
// the same press goes on up to the window, where the menu's dismiss listener used to hear it.
import { expect, test } from '../fixtures/app.ts';

test('a right-click on the plot opens the price alert menu, and its item opens the composer', async ({
  authedPage,
}) => {
  const chart = authedPage.getByRole('application').first();
  const box = await chart.boundingBox();
  if (box === null) throw new Error('The chart has no box.');
  // The middle of the chart is its plot.
  await authedPage.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });

  const item = authedPage.getByRole('menuitem', { name: /^Create price alert at / });
  await expect(item).toBeVisible();
  // Still there once the press is over: nothing closed it on the way.
  await authedPage.waitForTimeout(300);
  await expect(item).toBeVisible();
  const label = (await item.textContent()) ?? '';
  const price = label.replace(/^Create price alert at \$/, '').replaceAll(',', '');
  expect(Number(price)).toBeGreaterThan(0);

  await item.click();
  const composer = authedPage.getByRole('dialog');
  await expect(composer).toBeVisible();
  await expect(composer.getByLabel(/Target price/)).toHaveValue(
    new RegExp(`^${price.replace('.', '\\.')}`),
  );
  await expect(item).toBeHidden();
});

test('a press outside the open menu closes it', async ({ authedPage }) => {
  const chart = authedPage.getByRole('application').first();
  const box = await chart.boundingBox();
  if (box === null) throw new Error('The chart has no box.');
  await authedPage.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
  const item = authedPage.getByRole('menuitem', { name: /^Create price alert at / });
  await expect(item).toBeVisible();
  await authedPage.mouse.click(box.x + box.width / 4, box.y + box.height / 3);
  await expect(item).toBeHidden();
});
