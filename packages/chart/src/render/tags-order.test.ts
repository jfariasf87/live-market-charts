// The live price stays readable over the drawings' tags (a horizontal line's
// price tag hid both the last price and the time left to the candle's close). Every painter of the
// chart's own value tags on the price axis paints after the drawings' axis tags, and before the
// script panes, which cover what reaches into them.
import { describe, expect, it } from 'vitest';
import { LAYERS } from '../api/index.ts';
import { compareTagsLayer } from '../overlay/paint.ts';
import { lastPriceLayer } from '../series/paint.ts';
import { countdownLayer } from './countdown.ts';

describe('the value tags over the drawings’ tags', () => {
  it('paints the last price, the countdown and the compared markets’ tags after the drawings’ tags', () => {
    for (const layer of [lastPriceLayer, countdownLayer, compareTagsLayer]) {
      expect(layer.canvas, layer.id).toBe(LAYERS.drawingTags.canvas);
      expect(layer.order, layer.id).toBeGreaterThan(LAYERS.drawingTags.order);
      expect(layer.order, layer.id).toBeLessThan(LAYERS.panes.order);
    }
  });
});
