// E2E flow: touch pan and two-finger pinch zoom on the chart in phone/tablet emulation (Q-02).
import { expect, test, waitForChartReady } from '../fixtures/app.ts';

async function sceneImageData(page: import('@playwright/test').Page): Promise<string> {
  return page.evaluate(() => {
    const chart = document.querySelector('[role="application"]');
    const canvas = chart?.querySelector('canvas');
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Scene canvas not found');
    return canvas.toDataURL();
  });
}

test('supports one-finger touch pan and two-finger touch pinch zoom on the chart', async ({
  authedPage,
}) => {
  await waitForChartReady(authedPage);

  // Give the initial animation frame a beat to paint the candles cleanly.
  await authedPage.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  const initialCanvas = await sceneImageData(authedPage);

  // One-finger touch pan to the right (scrolls back into older bars).
  await authedPage.evaluate(async () => {
    const host = document.querySelector('[role="application"]');
    if (!(host instanceof HTMLElement)) throw new Error('Chart host missing');
    const rect = host.getBoundingClientRect();
    const y = rect.top + rect.height * 0.5;
    const startX = rect.left + rect.width * 0.35;
    const endX = rect.left + rect.width * 0.75;

    const fire = (type: string, x: number): void => {
      host.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: 'touch',
          isPrimary: true,
          // A move carries no button change (-1), as the browser's own do; 0 would read as a press.
          button: type === 'pointermove' ? -1 : 0,
          buttons: type === 'pointerup' ? 0 : 1,
          clientX: x,
          clientY: y,
        }),
      );
    };

    fire('pointerdown', startX);
    for (let step = 1; step <= 8; step += 1) {
      fire('pointermove', startX + ((endX - startX) * step) / 8);
      await new Promise<void>((done) => requestAnimationFrame(() => done()));
    }
    fire('pointerup', endX);
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });

  const afterPanCanvas = await sceneImageData(authedPage);
  expect(afterPanCanvas).not.toBe(initialCanvas);

  // Two-finger spread (pinch zoom in) around the centre of the plot.
  await authedPage.evaluate(async () => {
    const host = document.querySelector('[role="application"]');
    if (!(host instanceof HTMLElement)) throw new Error('Chart host missing');
    const rect = host.getBoundingClientRect();
    const midX = rect.left + rect.width * 0.45;
    const midY = rect.top + rect.height * 0.5;

    const fire = (type: string, pointerId: number, x: number, isPrimary: boolean): void => {
      host.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId,
          pointerType: 'touch',
          isPrimary,
          // A move carries no button change (-1), as the browser's own do; 0 would read as a press.
          button: type === 'pointermove' ? -1 : 0,
          buttons: type === 'pointerup' ? 0 : 1,
          clientX: x,
          clientY: midY,
        }),
      );
    };

    fire('pointerdown', 10, midX - 25, true);
    fire('pointerdown', 11, midX + 25, false);
    for (let step = 1; step <= 8; step += 1) {
      const spread = 25 + step * 14;
      fire('pointermove', 10, midX - spread, true);
      fire('pointermove', 11, midX + spread, false);
      await new Promise<void>((done) => requestAnimationFrame(() => done()));
    }
    fire('pointerup', 11, midX + 137, false);
    fire('pointerup', 10, midX - 137, true);
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });

  const afterPinchCanvas = await sceneImageData(authedPage);
  expect(afterPinchCanvas).not.toBe(afterPanCanvas);
});
