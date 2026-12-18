// The chart page in the app's theme, VHS included: a chart left on its default colours draws in
// the theme's, the tape's in VHS; one whose colours a person chose keeps them, and no theme's
// colours are saved with its layout; the chart's settings offer the theme's as the defaults.
import { DEFAULT_LAYOUT_LINKING, DEFAULT_TIME_SYNC } from '@md/protocol/layout';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useAppStore } from '../../app/store.ts';
import { button, cleanup, click, FakeWebSocket, settle, viewport } from '../../app/testing.tsx';
import { chartPalette } from '../../app/theme.ts';
import { createChartConfig } from '../layout/grid.ts';
import { loadChartPage } from './feature.tsx';
import { bars, pageOf, renderChart } from './testing.tsx';

const LINK = '/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles';

// The page's code loads once, before the first test: its wait is for the page, not the import.
beforeAll(() => loadChartPage(), 60_000);

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
  useAppStore.getState().setTheme('dark');
});
afterEach(cleanup);

/** The chart page at `path` with a few bars loaded. */
async function loaded(path = LINK, options: Parameters<typeof renderChart>[1] = {}) {
  const page = await renderChart(path, options);
  page.server.only().answer(pageOf(bars(0, 5), true));
  await settle();
  return page;
}

async function show(theme: 'dark' | 'vhs'): Promise<void> {
  await act(async () => useAppStore.getState().setTheme(theme));
  await settle();
}

describe('the chart in the theme', () => {
  it('draws a chart on its default colours in the theme’s, the tape’s in VHS', async () => {
    const page = await loaded();
    const drawn = () => {
      const { theme, style } = page.engine().frame();
      return { up: theme.up, down: theme.down, line: style.line?.color };
    };
    expect(drawn()).toEqual({ up: '#30d158', down: '#ff453a', line: undefined });
    await show('vhs');
    expect(page.engine().frame().theme.palette).toBe(chartPalette('vhs'));
    expect(drawn()).toEqual({ up: '#fadc64', down: '#ff6040', line: 0xecdca0ff });
    await show('dark');
    expect(drawn()).toEqual({ up: '#30d158', down: '#ff453a', line: undefined });
  });

  it('offers the theme’s colours as the chart’s defaults in its settings', async () => {
    await loaded();
    await click(button('Chart settings'));
    await settle();
    const swatch = (label: string) => button(label).querySelector('span')?.getAttribute('style');
    expect(swatch('Up color')).toMatch(/#30d158|rgb\(48, 209, 88\)/);
    await show('vhs');
    expect(swatch('Up color')).toMatch(/#fadc64|rgb\(250, 220, 100\)/);
    expect(swatch('Down color')).toMatch(/#ff6040|rgb\(255, 96, 64\)/);
  });

  it('keeps the colours a person chose in every theme, and saves no theme’s with them', async () => {
    const chart = {
      ...createChartConfig('c1', {
        market: { source: 'binance', symbol: 'BTCUSDT' },
        timeframe: '1h',
        chartType: 'candles',
      }),
      style: { bullish: 0x2a9d8fff, line: { width: 3 } },
    };
    const page = await loaded('/chart', {
      server: (server) => {
        server.layouts = [
          {
            id: 'l-1',
            name: 'Main',
            revision: 0,
            createdAt: 1_000,
            updatedAt: 1_000,
            grid: { columns: [[chart.id]] },
            charts: [chart],
            linking: { ...DEFAULT_LAYOUT_LINKING },
            timeSync: { ...DEFAULT_TIME_SYNC },
            autosave: true,
          },
        ];
      },
    });
    await show('vhs');
    const { theme, style } = page.engine().frame();
    expect([theme.up, theme.down]).toEqual(['#2a9d8f', '#ff6040']);
    expect(style.line).toEqual({ width: 3, color: 0xecdca0ff });
    expect(
      page.server.layoutPuts.flatMap((put) => put.body.charts?.map((each) => each.style) ?? []),
      'the theme’s colours are drawn, never saved',
    ).not.toContainEqual(expect.objectContaining({ bearish: 0xff6040ff }));
    expect(page.server.layouts[0]?.charts[0]?.style).toEqual({
      bullish: 0x2a9d8fff,
      line: { width: 3 },
    });
  });
});
