// E2E flow: Pine editor from a compile error, through a fix, to saving and adding to the chart (Q-02).
import { expect, test, waitForChartReady } from '../fixtures/app.ts';

async function replaceEditorText(
  page: import('@playwright/test').Page,
  text: string,
): Promise<void> {
  const editor = page.locator('[aria-label="Pine Script editor"]');
  await editor.click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText(text);
}

test('Pine editor shows an error, clears it after a fix, saves, and adds the script to the chart', async ({
  authedPage,
}) => {
  await authedPage.goto('/pine');
  await expect(authedPage.getByRole('complementary', { name: 'Script library' })).toBeVisible();

  await authedPage.getByRole('button', { name: 'New script' }).click();
  const dialog = authedPage.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Script name').fill('E2E Signal');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toBeHidden();
  await expect(authedPage.getByRole('heading', { name: 'E2E Signal' })).toBeVisible();

  // Introduce a syntax error and verify the Problems panel reports it.
  await replaceEditorText(
    authedPage,
    ['//@version=6', 'indicator("E2E Signal", overlay = true)', 'plot(close + )'].join('\n'),
  );
  const problemsList = authedPage.getByRole('list', { name: 'Problems list' });
  await expect(problemsList).toBeVisible();
  await expect(problemsList.locator('li').first()).toBeVisible();

  // Fix the script and verify diagnostics clear.
  await replaceEditorText(
    authedPage,
    [
      '//@version=6',
      'indicator("E2E Signal", overlay = true)',
      'plot(ta.sma(close, 10), "E2E SMA")',
    ].join('\n'),
  );
  await expect(authedPage.getByText('No problems found.')).toBeVisible();

  // Save the fixed script and add it to the active chart.
  const saveButton = authedPage.getByRole('button', { name: 'Save', exact: true });
  await expect(saveButton).toBeEnabled();
  await saveButton.click();
  await expect(saveButton).toBeDisabled();

  await authedPage.getByRole('button', { name: 'Add to chart' }).click();
  await expect(authedPage.getByText(/Added “E2E Signal” to/)).toBeVisible();

  await authedPage.getByRole('link', { name: 'Open chart' }).click();
  await expect(authedPage).toHaveURL(/\/chart/);
  await waitForChartReady(authedPage);

  const strip = authedPage.getByRole('toolbar', { name: 'Indicators on the chart' });
  await expect(strip.getByRole('button', { name: /E2E Signal/i })).toBeVisible();
  await expect(strip.getByLabel('The script failed')).toHaveCount(0);
});
