// E2E flow: add a bundled indicator from the picker, change its inputs, and verify persistence (Q-02).
import { expect, test, waitForChartReady } from '../fixtures/app.ts';

test('adds RSI indicator, edits its length input, and keeps the setting after reload', async ({
  authedPage,
}) => {
  await waitForChartReady(authedPage);

  await authedPage.getByRole('button', { name: 'Indicators' }).click();
  const search = authedPage.getByRole('searchbox', { name: 'Search indicators' });
  await expect(search).toBeVisible();
  await search.fill('Relative Strength Index');

  await authedPage.getByRole('button', { name: 'Add RSI' }).click();

  const strip = authedPage.getByRole('toolbar', { name: 'Indicators on the chart' });
  await expect(strip).toBeVisible();
  const rsiChip = strip.getByRole('button', { name: /^RSI/ }).first();
  await expect(rsiChip).toBeVisible();
  // Ensure the Pine worker completed without flagging a failure on the chip.
  await expect(strip.getByLabel('The script failed')).toHaveCount(0);

  // Open the chip menu and open Settings….
  await rsiChip.click();
  await authedPage.getByRole('menuitem', { name: 'Settings…' }).click();

  const dialog = authedPage.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const lengthInput = dialog
    .getByRole('textbox', { name: /Length/i })
    .or(dialog.getByRole('spinbutton', { name: /Length/i }));
  await expect(lengthInput.first()).toBeVisible();
  await lengthInput.first().fill('21');
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(dialog).toBeHidden();

  // Wait for layout autosave before reloading.
  await authedPage.waitForTimeout(1_200);
  await authedPage.reload();
  await waitForChartReady(authedPage);

  const stripAfter = authedPage.getByRole('toolbar', { name: 'Indicators on the chart' });
  const chipAfter = stripAfter.getByRole('button', { name: /^RSI/ }).first();
  await expect(chipAfter).toBeVisible();

  await chipAfter.click();
  await authedPage.getByRole('menuitem', { name: 'Settings…' }).click();
  const dialogAfter = authedPage.getByRole('dialog');
  await expect(dialogAfter).toBeVisible();
  const persistedLength = dialogAfter
    .getByRole('textbox', { name: /Length/i })
    .or(dialogAfter.getByRole('spinbutton', { name: /Length/i }));
  await expect(persistedLength.first()).toHaveValue('21');
});
