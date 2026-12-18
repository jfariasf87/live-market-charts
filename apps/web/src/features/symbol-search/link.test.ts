// Ported from DegenView src/workspace/chart/symbol_picker.rs (`a_pick_replaces_the_focused_chart_alone`,
// `a_pick_with_no_chart_adds_one`) (GPL-3.0-only).
// The chart a pick opens. DegenView replaces the focused chart's market and leaves the rest of the
// chart as it was; here the chart is its link, so a pick changes the link's market and keeps its
// timeframe, type and scale. With no chart open, it opens one.
import { describe, expect, it } from 'vitest';
import { chartLinkFor, chartMarketOf } from './link.ts';

const CHART = {
  pathname: '/chart',
  search: '?source=binance&symbol=BTCUSDT&timeframe=4h&type=bars&scale=percent',
};

describe('the chart link', () => {
  it('a_pick_replaces_the_focused_chart_alone', () => {
    expect(chartLinkFor(CHART, { source: 'coinbase', symbol: 'SOL-USD' })).toBe(
      '/chart?source=coinbase&symbol=SOL-USD&timeframe=4h&type=bars&scale=percent',
    );
  });

  it('a_pick_with_no_chart_adds_one', () => {
    const elsewhere = { pathname: '/alerts', search: '?timeframe=1D' };
    expect(chartLinkFor(elsewhere, { source: 'binance', symbol: 'BTCUSDT' })).toBe(
      '/chart?source=binance&symbol=BTCUSDT',
    );
  });

  it('reads the chart’s market, the page’s own default, or none', () => {
    expect(chartMarketOf(CHART)).toEqual({ source: 'binance', symbol: 'BTCUSDT' });
    expect(chartMarketOf({ pathname: '/chart', search: '?timeframe=1h' })).toEqual({
      source: 'binance',
      symbol: 'BTCUSDT',
    });
    expect(chartMarketOf({ pathname: '/chart', search: '?source=nowhere&symbol=X' })).toBeNull();
    expect(chartMarketOf({ pathname: '/alerts', search: CHART.search })).toBeNull();
  });
});
