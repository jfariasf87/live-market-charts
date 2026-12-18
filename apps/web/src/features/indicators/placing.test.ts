// Where a tap on the chart lands, what counts as a tap, and the requests to place a script's
// confirm inputs.
import { HOUR, series, testEngine } from '@md/chart/testing';
import { describe, expect, it } from 'vitest';
import { isTap, pointAt, TAP_MS, TAP_SLOP, usePlacingStore } from './placing.ts';

function chartWith(count: number) {
  const chart = testEngine();
  chart.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
  chart.setBars(series(count));
  return chart;
}

describe('placing on the chart', () => {
  it('a tap slides at most TAP_SLOP pixels and lasts at most TAP_MS', () => {
    const down = { x: 100, y: 100, at: 1000 };
    expect(isTap(down, { x: 100, y: 100, at: 1000 })).toBe(true);
    expect(isTap(down, { x: 100 + TAP_SLOP, y: 100, at: 1000 + TAP_MS })).toBe(true);
    expect(isTap(down, { x: 106, y: 108, at: 1000 })).toBe(true);
    expect(isTap(down, { x: 108, y: 108, at: 1000 })).toBe(false);
    expect(isTap(down, { x: 100, y: 100, at: 1001 + TAP_MS })).toBe(false);
  });

  it('a point over a bar’s slot is that bar’s open time, and the price under it', () => {
    const chart = chartWith(40);
    const frame = chart.frame();
    const { plot, projection } = frame;
    const x = projection.x(30) + 2;
    const y = plot.y + plot.height / 2;
    const point = pointAt(frame, x, y);
    expect(point?.time).toBe(30 * HOUR);
    expect(point?.price).toBeCloseTo(projection.priceAt(y), 9);
    // Either side of a slot's middle is still that bar.
    expect(pointAt(frame, projection.x(30) - 2, y)?.time).toBe(30 * HOUR);
    expect(pointAt(frame, projection.x(31), y)?.time).toBe(31 * HOUR);
  });

  it('past either end it is the nearest bar held; off the plot, or with no bars, nothing', () => {
    const chart = chartWith(40);
    const frame = chart.frame();
    const { plot } = frame;
    const y = plot.y + 10;
    expect(pointAt(frame, plot.x + plot.width, y)?.time).toBe(39 * HOUR);
    chart.scrollToTime(0);
    const early = chart.frame();
    expect(pointAt(early, early.plot.x, y)?.time).toBe(0);
    expect(pointAt(frame, plot.x - 1, y)).toBeNull();
    expect(pointAt(frame, plot.x + plot.width + 1, y)).toBeNull();
    expect(pointAt(frame, plot.x + 50, plot.y - 1)).toBeNull();
    expect(pointAt(frame, plot.x + 50, plot.y + plot.height + 1)).toBeNull();
    const empty = testEngine();
    expect(pointAt(empty.frame(), plot.x + 50, y)).toBeNull();
  });

  it('over a script pane a point has its time and no price; below the panes, nothing', () => {
    const frame = chartWith(40).frame();
    const { plot } = frame;
    const pane = { x: plot.x, y: plot.y + plot.height + 4, width: plot.width, height: 80 };
    const withPane = {
      ...frame,
      panes: [{ ...frame.panes[0], rect: pane } as (typeof frame.panes)[number]],
    };
    const x = frame.projection.x(20);
    expect(pointAt(withPane, x, pane.y + 40)).toEqual({ time: 20 * HOUR, price: null });
    expect(pointAt(withPane, x, pane.y + pane.height + 1)).toBeNull();
  });

  it('a newer request for an instance replaces the older; finishing drops it', () => {
    const store = usePlacingStore.getState();
    store.request({ instanceId: 'a', origin: 'add', only: null });
    store.request({ instanceId: 'b', origin: 'settings', only: null });
    store.request({ instanceId: 'a', origin: 'settings', only: 'start' });
    expect(usePlacingStore.getState().requests).toEqual([
      { instanceId: 'b', origin: 'settings', only: null },
      { instanceId: 'a', origin: 'settings', only: 'start' },
    ]);
    store.finish('b');
    store.finish('missing');
    expect(usePlacingStore.getState().requests).toEqual([
      { instanceId: 'a', origin: 'settings', only: 'start' },
    ]);
    store.finish('a');
    expect(usePlacingStore.getState().requests).toEqual([]);
  });
});
