// The candle border colours in the chart settings dialog: the body's colours by default in Dark,
// Light and VHS, the rows hidden while Borders is off (but not on hollow candles, whose outline
// stays), picking and restoring colours in candle, Renko and Line Break groups, following changes
// to the body colour, and translated labels in another language.
import type { PackedColor } from '@md/protocol/base';
import { type ChartType, DEFAULT_LAYOUT_LINKING, DEFAULT_TIME_SYNC } from '@md/protocol/layout';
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
import type { ResolvedTheme } from '../../app/theme.ts';
import { es } from '../../i18n/es.ts';
import { createChartConfig } from '../layout/grid.ts';
import { LAYOUT_SAVE_DELAY } from '../layout/session.ts';
import { loadChartPage } from './feature.tsx';
import { bars, pageOf, renderChart } from './testing.tsx';

const LINK = '/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles';
/** The candles' up and down colours in Dark and Light, and the tape's in VHS. */
const UP = 0x30d158ff;
const DOWN = 0xff453aff;
const TAPE_UP = 0xfadc64ff;
const TAPE_DOWN = 0xff6040ff;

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

async function openSettings(): Promise<void> {
  await click(button('Chart settings'));
  await settle();
}

function savedLayoutWith(chartType: ChartType, style?: object) {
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
    charts: [style === undefined ? chart : { ...chart, style }],
    linking: { ...DEFAULT_LAYOUT_LINKING },
    timeSync: { ...DEFAULT_TIME_SYNC },
    autosave: true,
  };
}

describe('candle border colours in chart settings', () => {
  it('shows the body’s colours by default in Dark, Light and VHS, and hides both rows while Borders is off', async () => {
    const page = await loaded();
    await openSettings();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    if (dialog === null) throw new Error('Chart settings dialog did not open.');
    expect(swatchStyle('Up border color')).toMatch(colorMatcher(UP));
    expect(swatchStyle('Down border color')).toMatch(colorMatcher(DOWN));
    expect(hasText('Default', dialog)).toBe(false);
    // Nothing is set: the chart draws an unset border in the body's colour.
    expect(page.engine().frame().style.candles?.upBorder).toBeUndefined();
    expect(page.engine().frame().style.candles?.downBorder).toBeUndefined();

    await show('light');
    expect(swatchStyle('Up border color')).toMatch(colorMatcher(UP));
    expect(swatchStyle('Down border color')).toMatch(colorMatcher(DOWN));

    await show('vhs');
    expect(swatchStyle('Up border color')).toMatch(colorMatcher(TAPE_UP));
    expect(swatchStyle('Down border color')).toMatch(colorMatcher(TAPE_DOWN));

    await click(switchControl('Borders'));
    await settle();
    expect(hasText('Up border color')).toBe(false);
    expect(hasText('Down border color')).toBe(false);
    // The wick's colours are their own: they stay.
    expect(hasText('Up wick color')).toBe(true);

    await click(switchControl('Borders'));
    await settle();
    expect(hasText('Up border color')).toBe(true);
    expect(hasText('Down border color')).toBe(true);
  });

  it('saves picked border colours in candles and clears them back to the body’s', async () => {
    const page = await loaded('/chart', {
      server: (server) => {
        server.layouts = [savedLayoutWith('candles')];
      },
    });
    await openSettings();

    await pickSwatch('Up border color', '#ff9800');
    expect(swatchStyle('Up border color')).toMatch(colorMatcher(0xff9800ff));
    expect(page.engine().frame().style.candles?.upBorder).toBe(0xff9800ff);
    expect(page.engine().frame().style.candles?.downBorder).toBeUndefined();

    await pickSwatch('Down border color', '#00bcd4');
    expect(swatchStyle('Down border color')).toMatch(colorMatcher(0x00bcd4ff));
    expect(page.engine().frame().style.candles).toMatchObject({
      upBorder: 0xff9800ff,
      downBorder: 0x00bcd4ff,
    });

    await act(async () => page.timers.advance(LAYOUT_SAVE_DELAY));
    await settle();
    expect(page.server.layouts[0]?.charts[0]?.style).toEqual({
      candles: { upBorder: 0xff9800ff, downBorder: 0x00bcd4ff },
    });

    await click(button('Restore the default up border color'));
    await settle();
    expect(swatchStyle('Up border color')).toMatch(colorMatcher(UP));
    expect(page.engine().frame().style.candles?.upBorder).toBeUndefined();

    await click(button('Restore the default down border color'));
    await settle();
    expect(swatchStyle('Down border color')).toMatch(colorMatcher(DOWN));
    expect(page.engine().frame().style.candles?.downBorder).toBeUndefined();
    await act(async () => page.timers.advance(LAYOUT_SAVE_DELAY));
    await settle();
    expect(page.server.layouts[0]?.charts[0]?.style).toBeUndefined();
  });

  it('saves border colours inside renko.candle and lineBreak.candle', async () => {
    const renkoPage = await loaded('/chart', {
      server: (server) => {
        server.layouts = [savedLayoutWith('renko')];
      },
    });
    await openSettings();
    await pickSwatch('Up border color', '#ff9800');
    expect(renkoPage.engine().frame().style.renko?.candle?.upBorder).toBe(0xff9800ff);
    await act(async () => renkoPage.timers.advance(LAYOUT_SAVE_DELAY));
    await settle();
    expect(renkoPage.server.layouts[0]?.charts[0]?.style).toEqual({
      renko: { candle: { upBorder: 0xff9800ff } },
    });

    cleanup();
    FakeWebSocket.reset();

    const lineBreakPage = await loaded('/chart', {
      server: (server) => {
        server.layouts = [savedLayoutWith('line_break')];
      },
    });
    await openSettings();
    await pickSwatch('Down border color', '#9c27b0');
    expect(lineBreakPage.engine().frame().style.lineBreak?.candle?.downBorder).toBe(0x9c27b0ff);
    await act(async () => lineBreakPage.timers.advance(LAYOUT_SAVE_DELAY));
    await settle();
    expect(lineBreakPage.server.layouts[0]?.charts[0]?.style).toEqual({
      lineBreak: { candle: { downBorder: 0x9c27b0ff } },
    });
  });

  it('keeps both rows on hollow candles with Borders off: their outline stays', async () => {
    const page = await loaded('/chart', {
      server: (server) => {
        server.layouts = [savedLayoutWith('hollow_candles')];
      },
    });
    await openSettings();
    await click(switchControl('Borders'));
    await settle();
    expect(page.engine().frame().style.hollow?.border).toBe(false);
    expect(hasText('Up border color')).toBe(true);
    await pickSwatch('Down border color', '#9c27b0');
    expect(page.engine().frame().style.hollow?.downBorder).toBe(0x9c27b0ff);
  });

  it('moves the default border swatch when the up or down body colour changes', async () => {
    await loaded('/chart', {
      server: (server) => {
        server.layouts = [savedLayoutWith('candles')];
      },
    });
    await openSettings();

    await pickSwatch('Up color', '#4caf50');
    expect(swatchStyle('Up border color')).toMatch(colorMatcher(0x4caf50ff));
    await pickSwatch('Down color', '#f23645');
    expect(swatchStyle('Down border color')).toMatch(colorMatcher(0xf23645ff));
  });

  it('shows a candle group’s own body colours where it has them', async () => {
    await loaded('/chart', {
      server: (server) => {
        server.layouts = [
          savedLayoutWith('candles', { candles: { upBody: 0x104080ff, downBody: 0x806010ff } }),
        ];
      },
    });
    await openSettings();
    expect(swatchStyle('Up border color')).toMatch(colorMatcher(0x104080ff));
    expect(swatchStyle('Down border color')).toMatch(colorMatcher(0x806010ff));
  });

  it('reads the border row labels from the active language catalog', async () => {
    await loaded();
    await act(async () => useAppStore.getState().setLanguage('es'));
    await settle();

    await click(button(es.chart.settings.buttonLabel));
    await settle();

    expect(button(es.chart.settings.upBorderColor)).toBeDefined();
    expect(button(es.chart.settings.downBorderColor)).toBeDefined();
  });
});
