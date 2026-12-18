// The candle wick colours in the chart settings dialog: default darker shades in Dark, Light and
// VHS, hiding the rows while Wick is off, picking and restoring colours in candle, Renko and Line
// Break groups, following changes to the body colour, and translated labels in another language.
import type { PackedColor } from '@md/protocol/base';
import { DEFAULT_LAYOUT_LINKING, DEFAULT_TIME_SYNC } from '@md/protocol/layout';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useAppStore } from '../../app/store.ts';
import {
  button,
  cleanup,
  click,
  FakeWebSocket,
  hasText,
  settle,
  viewport,
} from '../../app/testing.tsx';
import { darker, type ResolvedTheme } from '../../app/theme.ts';
import { es } from '../../i18n/es.ts';
import { createChartConfig } from '../layout/grid.ts';
import { LAYOUT_SAVE_DELAY } from '../layout/session.ts';
import { loadChartPage } from './feature.tsx';
import { bars, pageOf, renderChart } from './testing.tsx';

const LINK = '/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles';

beforeAll(() => loadChartPage(), 60_000);

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
  useAppStore.getState().setTheme('dark');
  useAppStore.getState().setLanguage('auto');
});
afterEach(cleanup);

async function loaded(path = LINK, options: Parameters<typeof renderChart>[1] = {}) {
  const page = await renderChart(path, options);
  page.server.only().answer(pageOf(bars(0, 5), true));
  await settle();
  return page;
}

async function show(theme: ResolvedTheme): Promise<void> {
  await act(async () => useAppStore.getState().setTheme(theme));
  await settle();
}

function switchControl(label: string): HTMLElement {
  const element = [...document.querySelectorAll('label')].find(
    (each) => (each.textContent ?? '').replace(/\s+/g, ' ').trim() === label,
  );
  const target = element?.htmlFor ? document.getElementById(element.htmlFor) : null;
  if (target === null) throw new Error(`No switch is labelled ${label}.`);
  return target;
}

function swatchStyle(label: string): string {
  return button(label).querySelector('span')?.getAttribute('style') ?? '';
}

function colorMatcher(packed: PackedColor): RegExp {
  const r = (packed >>> 24) & 0xff;
  const g = (packed >>> 16) & 0xff;
  const b = (packed >>> 8) & 0xff;
  const hex = `#${(packed >>> 8).toString(16).padStart(6, '0')}`;
  return new RegExp(`${hex}|rgb\\(${r}, ${g}, ${b}\\)`, 'i');
}

async function pickSwatch(wellLabel: string, swatchHex: string): Promise<void> {
  await click(button(wellLabel));
  await settle();
  await click(button(swatchHex));
  await settle();
  await click(button(wellLabel));
  await settle();
}

function savedLayoutWith(chartType: 'candles' | 'renko' | 'line_break') {
  const chart = createChartConfig('c1', {
    market: { source: 'binance', symbol: 'BTCUSDT' },
    timeframe: '1h',
    chartType,
  });
  return {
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
  };
}

describe('candle wick colours in chart settings', () => {
  it('shows the default darker wick shades in Dark, Light and VHS, and hides both rows while Wick is off', async () => {
    const page = await loaded();
    await click(button('Chart settings'));
    await settle();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    if (dialog === null) throw new Error('Chart settings dialog did not open.');
    expect(swatchStyle('Up wick color')).toMatch(colorMatcher(0x26a746ff));
    expect(swatchStyle('Down wick color')).toMatch(colorMatcher(0xcc372eff));
    expect(hasText('Default', dialog)).toBe(false);
    expect(page.engine().frame().style.candles).toEqual({
      upWick: 0x26a746ff,
      downWick: 0xcc372eff,
    });

    await show('light');
    expect(swatchStyle('Up wick color')).toMatch(colorMatcher(0x22923eff));
    expect(swatchStyle('Down wick color')).toMatch(colorMatcher(0xb33029ff));

    await show('vhs');
    expect(swatchStyle('Up wick color')).toMatch(colorMatcher(0xc8b050ff));
    expect(swatchStyle('Down wick color')).toMatch(colorMatcher(0xcc4d33ff));
    expect(page.engine().frame().style.candles).toEqual({
      upWick: 0xc8b050ff,
      downWick: 0xcc4d33ff,
    });

    await click(switchControl('Wick'));
    await settle();
    expect(hasText('Up wick color')).toBe(false);
    expect(hasText('Down wick color')).toBe(false);

    await click(switchControl('Wick'));
    await settle();
    expect(hasText('Up wick color')).toBe(true);
    expect(hasText('Down wick color')).toBe(true);
  });

  it('saves picked wick colours in candles and clears them back to the default shade', async () => {
    const page = await loaded('/chart', {
      server: (server) => {
        server.layouts = [savedLayoutWith('candles')];
      },
    });
    await click(button('Chart settings'));
    await settle();

    await pickSwatch('Up wick color', '#ff9800');
    expect(swatchStyle('Up wick color')).toMatch(colorMatcher(0xff9800ff));
    expect(page.engine().frame().style.candles).toEqual({
      upWick: 0xff9800ff,
      downWick: 0xcc372eff,
    });

    await pickSwatch('Down wick color', '#00bcd4');
    expect(swatchStyle('Down wick color')).toMatch(colorMatcher(0x00bcd4ff));
    expect(page.engine().frame().style.candles).toEqual({
      upWick: 0xff9800ff,
      downWick: 0x00bcd4ff,
    });

    await act(async () => page.timers.advance(LAYOUT_SAVE_DELAY));
    await settle();
    expect(page.server.layouts[0]?.charts[0]?.style).toEqual({
      candles: { upWick: 0xff9800ff, downWick: 0x00bcd4ff },
    });

    await click(button('Restore the default up wick color'));
    await settle();
    expect(swatchStyle('Up wick color')).toMatch(colorMatcher(0x26a746ff));
    expect(page.engine().frame().style.candles).toEqual({
      upWick: 0x26a746ff,
      downWick: 0x00bcd4ff,
    });

    await click(button('Restore the default down wick color'));
    await settle();
    expect(swatchStyle('Down wick color')).toMatch(colorMatcher(0xcc372eff));
    expect(page.engine().frame().style.candles).toEqual({
      upWick: 0x26a746ff,
      downWick: 0xcc372eff,
    });
    await act(async () => page.timers.advance(LAYOUT_SAVE_DELAY));
    await settle();
    expect(page.server.layouts[0]?.charts[0]?.style).toBeUndefined();
  });

  it('saves wick colours inside renko.candle and lineBreak.candle', async () => {
    const renkoPage = await loaded('/chart', {
      server: (server) => {
        server.layouts = [savedLayoutWith('renko')];
      },
    });
    await click(button('Chart settings'));
    await settle();
    await pickSwatch('Up wick color', '#ff9800');
    expect(renkoPage.engine().frame().style.renko?.candle).toEqual({
      upWick: 0xff9800ff,
      downWick: 0xcc372eff,
    });
    await act(async () => renkoPage.timers.advance(LAYOUT_SAVE_DELAY));
    await settle();
    expect(renkoPage.server.layouts[0]?.charts[0]?.style).toEqual({
      renko: { candle: { upWick: 0xff9800ff } },
    });

    cleanup();
    FakeWebSocket.reset();

    const lineBreakPage = await loaded('/chart', {
      server: (server) => {
        server.layouts = [savedLayoutWith('line_break')];
      },
    });
    await click(button('Chart settings'));
    await settle();
    await pickSwatch('Down wick color', '#9c27b0');
    expect(lineBreakPage.engine().frame().style.lineBreak?.candle).toEqual({
      upWick: 0x26a746ff,
      downWick: 0x9c27b0ff,
    });
    await act(async () => lineBreakPage.timers.advance(LAYOUT_SAVE_DELAY));
    await settle();
    expect(lineBreakPage.server.layouts[0]?.charts[0]?.style).toEqual({
      lineBreak: { candle: { downWick: 0x9c27b0ff } },
    });
  });

  it('moves the default wick swatch when the up or down body colour changes', async () => {
    const page = await loaded('/chart', {
      server: (server) => {
        server.layouts = [savedLayoutWith('candles')];
      },
    });
    await click(button('Chart settings'));
    await settle();

    await pickSwatch('Up color', '#4caf50');
    const expectedUp = darker(0x4caf50ff, 20);
    expect(swatchStyle('Up wick color')).toMatch(colorMatcher(expectedUp));
    expect(page.engine().frame().style.candles?.upWick).toBe(expectedUp);

    await pickSwatch('Down color', '#f23645');
    const expectedDown = darker(0xf23645ff, 20);
    expect(swatchStyle('Down wick color')).toMatch(colorMatcher(expectedDown));
    expect(page.engine().frame().style.candles?.downWick).toBe(expectedDown);
  });

  it('shows a darker shade of a candle group’s own body colours where it has them', async () => {
    const layout = savedLayoutWith('candles');
    const page = await loaded('/chart', {
      server: (server) => {
        server.layouts = [
          {
            ...layout,
            charts: layout.charts.map((chart) => ({
              ...chart,
              style: { candles: { upBody: 0x104080ff, downBody: 0x806010ff } },
            })),
          },
        ];
      },
    });
    await click(button('Chart settings'));
    await settle();

    const up = darker(0x104080ff, 20);
    const down = darker(0x806010ff, 20);
    expect(swatchStyle('Up wick color')).toMatch(colorMatcher(up));
    expect(swatchStyle('Down wick color')).toMatch(colorMatcher(down));
    expect(page.engine().frame().style.candles).toMatchObject({ upWick: up, downWick: down });
  });

  it('reads the wick row labels from the active language catalog', async () => {
    await loaded();
    await act(async () => useAppStore.getState().setLanguage('es'));
    await settle();

    await click(button(es.chart.settings.buttonLabel));
    await settle();

    expect(hasText(es.chart.settings.upWickColor)).toBe(true);
    expect(hasText(es.chart.settings.downWickColor)).toBe(true);
    expect(button(es.chart.settings.upWickColor)).toBeDefined();
    expect(button(es.chart.settings.downWickColor)).toBeDefined();
  });
});
