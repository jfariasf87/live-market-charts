// A drawing's price tag steps off the chart's last-price tag and countdown, so the line's price,
// the last price and the time left all stay readable (a horizontal line's
// tag hid both).
import { describe, expect, it } from 'vitest';
import { clearOfBand } from './paint.ts';

const plot = { x: 0, y: 0, width: 600, height: 400 };
const half = 9;
// The last price at 200: its tag from 191 to 209, the countdown under it to 226.
const band = { y: 200, top: 191, bottom: 226 };

describe('a drawing’s price tag beside the last price', () => {
  it('stays at its price when clear of the tag and the countdown, or when they do not show', () => {
    expect(clearOfBand(150, half, band, plot)).toBe(150);
    expect(clearOfBand(181, half, band, plot), 'touching above is clear').toBe(181);
    expect(clearOfBand(236, half, band, plot), 'touching below is clear').toBe(236);
    expect(clearOfBand(200, half, null, plot)).toBe(200);
  });

  it('steps just above them from above the last price, just under the countdown from below', () => {
    expect(clearOfBand(195, half, band, plot)).toBe(191 - 1 - half);
    expect(clearOfBand(182, half, band, plot), 'one pixel into the tag').toBe(181);
    expect(clearOfBand(215, half, band, plot)).toBe(226 + 1 + half);
    expect(clearOfBand(235, half, band, plot), 'one pixel into the countdown').toBe(236);
  });

  it('goes under the countdown for a line at the last price itself', () => {
    expect(clearOfBand(200, half, band, plot)).toBe(236);
  });

  it('takes the other side when its own would leave the plot', () => {
    const top = { y: 8, top: -1, bottom: 34 };
    expect(clearOfBand(5, half, top, plot), 'no room above the top').toBe(34 + 1 + half);
    const bottom = { y: 380, top: 371, bottom: 398 };
    expect(clearOfBand(385, half, bottom, plot), 'no room under the foot').toBe(371 - 1 - half);
    // No room on either side: its own side, as near as it gets.
    const tall = { y: 200, top: 5, bottom: 395 };
    expect(clearOfBand(150, half, tall, plot)).toBe(5 - 1 - half);
    expect(clearOfBand(250, half, tall, plot)).toBe(395 + 1 + half);
  });
});
