// Visual regression suite (Q-03).
// Pixel snapshots run ONLY inside the pinned Playwright Docker image so font rendering, hinting,
// and anti-aliasing match across machines. Outside Docker, every test skips with instructions.
import { existsSync } from 'node:fs';
import { expect, signIn, test, waitForChartReady } from '../fixtures/app.ts';

const VISUAL_DOCKER_HINT =
  'Visual regression snapshots run only inside the pinned Playwright Docker image ' +
  '(mcr.microsoft.com/playwright:v1.65.1-noble) so fonts and anti-aliasing match. ' +
  'Run: pnpm --filter @md/e2e run test:visual (or test:visual:update to refresh baselines).';

/** Deterministic wall-clock timestamp so fixture candles and axis labels never drift. */
const SNAPSHOT_NOW_MS = Date.UTC(2025, 0, 15, 12, 0, 0);

function isInsideVisualDocker(): boolean {
  return process.env.MD_VISUAL_IN_DOCKER === '1' || existsSync('/.dockerenv');
}

async function settleVisualPage(page: import('@playwright/test').Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

test.describe('visual regression (Docker only)', () => {
  test.skip(!isInsideVisualDocker(), VISUAL_DOCKER_HINT);

  test.beforeEach(async ({ appServer }) => {
    await appServer.setClock(SNAPSHOT_NOW_MS);
  });

  test('login page matches snapshot', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await settleVisualPage(page);
    await expect(page).toHaveScreenshot('login.png', {
      animations: 'disabled',
      maxDiffPixelRatio: 0.01,
    });
  });

  test('chart page matches snapshot', async ({ page, appServer }) => {
    await signIn(page, appServer.password);
    await waitForChartReady(page);
    await settleVisualPage(page);
    await expect(page).toHaveScreenshot('chart.png', {
      animations: 'disabled',
      maxDiffPixelRatio: 0.01,
    });
  });

  test('watchlist page matches snapshot', async ({ page, appServer }) => {
    await signIn(page, appServer.password);
    await page.goto('/watchlist');
    await expect(page.getByRole('heading', { name: /Watchlist|Favorites/i }).first()).toBeVisible();
    await settleVisualPage(page);
    await expect(page).toHaveScreenshot('watchlist.png', {
      animations: 'disabled',
      maxDiffPixelRatio: 0.01,
    });
  });

  test('Pine editor page matches snapshot', async ({ page, appServer }) => {
    await signIn(page, appServer.password);
    await page.goto('/pine');
    await expect(page.getByRole('complementary', { name: 'Script library' })).toBeVisible();
    await settleVisualPage(page);
    await expect(page).toHaveScreenshot('pine-editor.png', {
      animations: 'disabled',
      maxDiffPixelRatio: 0.01,
    });
  });

  test('alerts page matches snapshot', async ({ page, appServer }) => {
    await signIn(page, appServer.password);
    await page.goto('/alerts');
    await expect(page.getByRole('heading', { name: 'Alerts' })).toBeVisible();
    await settleVisualPage(page);
    await expect(page).toHaveScreenshot('alerts.png', {
      animations: 'disabled',
      maxDiffPixelRatio: 0.01,
    });
  });

  test('portfolio page matches snapshot', async ({ page, appServer }) => {
    await signIn(page, appServer.password);
    await page.goto('/portfolio');
    await expect(page.getByText(/No portfolios yet|Portfolio/)).toBeVisible();
    await settleVisualPage(page);
    await expect(page).toHaveScreenshot('portfolio.png', {
      animations: 'disabled',
      maxDiffPixelRatio: 0.01,
    });
  });
});
