// E2E flow: create a saved layout with a 2x2 chart grid and verify it survives a reload (Q-02).
import { expect, test, waitForChartReady } from '../fixtures/app.ts';

test('saves a 2x2 grid layout and restores all four charts after reload', async ({
  authedPage,
}) => {
  await waitForChartReady(authedPage);

  // Create a named layout from the toolbar layout menu.
  await authedPage.getByRole('button', { name: /^Layout:/ }).click();
  await authedPage.getByRole('menuitem', { name: 'New layout…' }).click();
  const dialog = authedPage.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Layout name').fill('E2E 2x2');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toBeHidden();
  await expect(authedPage.getByRole('button', { name: 'Layout: E2E 2x2' })).toBeVisible();

  // Switch the grid preset to 2x2.
  // The toolbar puts the tools it has no room for in its More menu, the grid among the first.
  const grid = authedPage.getByRole('button', { name: /^Chart grid:/ });
  if (!(await grid.isVisible())) {
    await authedPage.getByRole('button', { name: 'More tools' }).click();
  }
  await grid.click();
  await authedPage.getByRole('menuitemradio', { name: /2×2 grid/ }).click();

  await expect(authedPage.getByRole('application')).toHaveCount(4);
  await expect(authedPage.getByRole('button', { name: 'Chart grid: 4 charts' })).toBeVisible();

  // Allow layout autosave to persist the 2x2 grid before reloading.
  await authedPage.waitForTimeout(1_200);
  await authedPage.reload();
  await waitForChartReady(authedPage);

  await expect(authedPage.getByRole('button', { name: 'Layout: E2E 2x2' })).toBeVisible();
  await expect(authedPage.getByRole('application')).toHaveCount(4);
});
