// Tests for the Share layout image feature: safe file names in the user's time zone, 1 / 2 / 2x2
// grid composition (headers, separators, footer, themes, pixel ratio), Web Share detection,
// busy/failure states, and the toolbar/More/phone Share menu inside `ChartPage`.
import type { ChartOptions } from '@md/chart/api';
import { RecordingContext } from '@md/chart/api';
import type { ChartEngine } from '@md/chart/engine';
import { testEngine } from '@md/chart/testing';
import {
  type ChartConfig,
  type ChartId,
  DEFAULT_LAYOUT_LINKING,
  DEFAULT_TIME_SYNC,
  type Layout,
  type PineInstanceConfig,
} from '@md/protocol/layout';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../app/store.ts';
import {
  button,
  byText,
  cleanup,
  click,
  FakeTimers,
  FakeWebSocket,
  hasText,
  renderApp,
  settle,
  viewport,
} from '../../app/testing.tsx';
import { CHART_FONT } from '../../app/theme.ts';
import { chartFeature } from '../chart/feature.tsx';
import { bars, ChartServer, openMenu, pageOf } from '../chart/testing.tsx';
import { createChartConfig } from '../layout/grid.ts';
import {
  APP_NAME,
  canShareImageFile,
  chartHeaderInfo,
  exportPixelRatio,
  FOOTER_HEIGHT,
  footerTimestamp,
  HEADER_HEIGHT,
  paintLayoutImage,
  planLayoutImage,
  runShareAction,
  SEPARATOR_WIDTH,
  type ShareCanvas2D,
  type ShareSeams,
  sanitizeFileNamePart,
  shareErrorMessage,
  shareFileName,
  sharePalette,
  truncateText,
} from './index.ts';

vi.setConfig({ testTimeout: 30_000 });

const BTC = { source: 'binance', symbol: 'BTCUSDT' } as const;
const ETH = { source: 'coinbase', symbol: 'ETH-USD' } as const;
const SOL = { source: 'binance', symbol: 'SOLUSDT' } as const;
const ADA = { source: 'binance', symbol: 'ADAUSDT' } as const;

/** A `RecordingContext` extended with recorded `drawImage` calls for testing layout composition. */
class RecordingShareContext extends RecordingContext implements ShareCanvas2D {
  readonly drawnImages: {
    readonly image: CanvasImageSource;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }[] = [];

  drawImage(image: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): void {
    this.drawnImages.push({ image, x: dx, y: dy, width: dw, height: dh });
  }
}

function drawnTexts(
  ctx: RecordingContext,
): { readonly text: string; readonly x: number; readonly y: number }[] {
  return ctx
    .displayList()
    .flatMap((entry) =>
      entry.op === 'fillText'
        ? [{ text: String(entry.args[0]), x: Number(entry.args[1]), y: Number(entry.args[2]) }]
        : [],
    );
}

function drawnRects(ctx: RecordingContext): {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fill: unknown;
}[] {
  const rects: { x: number; y: number; width: number; height: number; fill: unknown }[] = [];
  let fill: unknown = '#000000';
  const stack: unknown[] = [];
  for (const entry of ctx.displayList()) {
    if (entry.op === 'set' && entry.prop === 'fillStyle') fill = entry.value;
    if (entry.op === 'save') stack.push(fill);
    if (entry.op === 'restore') fill = stack.pop() ?? fill;
    if (entry.op === 'fillRect') {
      rects.push({
        x: Number(entry.args[0]),
        y: Number(entry.args[1]),
        width: Number(entry.args[2]),
        height: Number(entry.args[3]),
        fill,
      });
    }
  }
  return rects;
}

function script(id: string, name: string, visible = true): PineInstanceConfig {
  return {
    id,
    name,
    source: '//@version=6\nindicator("S", overlay = true)\nplot(close)\n',
    inputs: {},
    styleOverrides: {},
    visible,
    visualOrder: 'script',
    paneCollapsed: false,
  };
}

function chartConfig(
  id: ChartId,
  market: { readonly source: ChartConfig['market']['source']; readonly symbol: string },
  extra: Partial<ChartConfig> = {},
): ChartConfig {
  return {
    ...createChartConfig(id, { market, timeframe: '1h', chartType: 'candles' }),
    ...extra,
  };
}

function savedLayout(
  name: string,
  columns: readonly (readonly ChartId[])[],
  charts: readonly ChartConfig[],
): Layout {
  return {
    id: 'layout-1',
    name,
    revision: 0,
    createdAt: 1_000,
    updatedAt: 1_000,
    grid: { columns: columns.map((col) => [...col]) },
    charts: [...charts],
    linking: { ...DEFAULT_LAYOUT_LINKING },
    timeSync: { ...DEFAULT_TIME_SYNC },
    autosave: true,
  };
}

// MARK: File name and time zone

describe('shareFileName and footerTimestamp', () => {
  // 2026-11-24 23:45 UTC -> 2026-11-24 18:45 in America/New_York, 2026-11-25 08:45 in Asia/Tokyo
  const instant = Date.UTC(2026, 10, 24, 23, 45);

  it('formats <layout name> <YYYY-MM-DD HHmm>.png in the user time zone', () => {
    expect(shareFileName('Swing Watch', instant, 'UTC')).toBe('Swing Watch 2026-11-24 2345.png');
    expect(shareFileName('Swing Watch', instant, 'America/New_York')).toBe(
      'Swing Watch 2026-11-24 1845.png',
    );
    expect(shareFileName('Swing Watch', instant, 'Asia/Tokyo')).toBe(
      'Swing Watch 2026-11-25 0845.png',
    );
  });

  it('sanitizes characters forbidden on Windows, macOS and Linux file systems', () => {
    expect(sanitizeFileNamePart('BTC/USD: 4h? <test> | * "a\\b"')).toBe('BTC USD 4h test a b');
    expect(sanitizeFileNamePart('  ...My Layout...  ')).toBe('My Layout');
    expect(sanitizeFileNamePart('a\u0000b\u001fc\u007fd')).toBe('a b c d');
    expect(sanitizeFileNamePart('///...   ')).toBe('Layout');
    expect(sanitizeFileNamePart('')).toBe('Layout');
    expect(shareFileName('BTC/USDT: 1D*', instant, 'UTC')).toBe('BTC USDT 1D 2026-11-24 2345.png');
  });

  it('formats the footer timestamp through zonedTimestamp with the zone short name', () => {
    expect(footerTimestamp(instant, 'UTC')).toBe('2026-11-24 23:45 UTC');
    expect(footerTimestamp(instant, 'America/New_York')).toMatch(/^2026-11-24 18:45 /);
    expect(footerTimestamp(instant, 'Asia/Tokyo')).toMatch(/^2026-11-25 08:45 /);
  });
});

// MARK: Layout composition

describe('layout image composition', () => {
  const instant = Date.UTC(2026, 10, 24, 15, 30);

  it('uses the screen pixel ratio, at least 2', () => {
    expect(exportPixelRatio(1)).toBe(2);
    expect(exportPixelRatio(1.5)).toBe(2);
    expect(exportPixelRatio(2)).toBe(2);
    expect(exportPixelRatio(3)).toBe(3);
    expect(exportPixelRatio(0)).toBe(2);
    expect(exportPixelRatio(Number.NaN)).toBe(2);
  });

  it('places a 1-chart grid header, chart, footer separator and footer where they belong', () => {
    const c1 = chartConfig('c1', BTC, {
      timeframe: '4h',
      chartType: 'heikin_ashi',
      pineInstances: [
        script('p1', 'EMA 20'),
        script('p2', 'Hidden', false),
        script('p3', 'RSI 14'),
      ],
    });
    const plan = planLayoutImage([[{ config: c1, width: 800, height: 500 }]]);

    expect(plan.width).toBe(800);
    expect(plan.gridHeight).toBe(HEADER_HEIGHT + 500);
    expect(plan.height).toBe(HEADER_HEIGHT + 500 + SEPARATOR_WIDTH + FOOTER_HEIGHT);
    expect(plan.cells).toHaveLength(1);
    expect(plan.cells[0]?.headerRect).toEqual({ x: 0, y: 0, width: 800, height: HEADER_HEIGHT });
    expect(plan.cells[0]?.chartRect).toEqual({
      x: 0,
      y: HEADER_HEIGHT,
      width: 800,
      height: 500,
    });
    expect(plan.separators).toEqual([
      { x: 0, y: HEADER_HEIGHT + 500, width: 800, height: SEPARATOR_WIDTH },
    ]);
    expect(plan.footerRect).toEqual({
      x: 0,
      y: HEADER_HEIGHT + 500 + SEPARATOR_WIDTH,
      width: 800,
      height: FOOTER_HEIGHT,
    });

    const ctx = new RecordingShareContext();
    const img1 = { id: 'img1' } as unknown as CanvasImageSource;
    paintLayoutImage(ctx, {
      plan,
      images: new Map([['c1', img1]]),
      theme: 'dark',
      nowMs: instant,
      timeZone: 'UTC',
    });

    expect(ctx.drawnImages).toEqual([
      { image: img1, x: 0, y: HEADER_HEIGHT, width: 800, height: 500 },
    ]);
    const texts = drawnTexts(ctx);
    expect(texts.some((t) => t.text === 'BTCUSDT' && t.y < HEADER_HEIGHT)).toBe(true);
    expect(texts.some((t) => t.text === 'Binance · 4h · Heikin Ashi' && t.y < HEADER_HEIGHT)).toBe(
      true,
    );
    expect(texts.some((t) => t.text === '· EMA 20, RSI 14' && t.y < HEADER_HEIGHT)).toBe(true);
    expect(texts.some((t) => t.text.includes('Hidden'))).toBe(false);
    expect(texts.some((t) => t.text === APP_NAME && t.y > plan.footerRect.y)).toBe(true);
    expect(texts.some((t) => t.text === '2026-11-24 15:30 UTC' && t.y > plan.footerRect.y)).toBe(
      true,
    );

    const palette = sharePalette('dark');
    const rects = drawnRects(ctx);
    expect(rects[0]).toEqual({
      x: 0,
      y: 0,
      width: plan.width,
      height: plan.height,
      fill: palette.background,
    });
  });

  it('paints a VHS image’s frame in the tape’s colours, and keeps Dark’s and Light’s', () => {
    expect(sharePalette('dark')).toEqual({
      background: 'rgb(18, 22, 25)',
      chrome: 'rgb(24, 29, 32)',
      surface: 'rgb(20, 26, 28)',
      separator: 'rgb(44, 53, 57)',
      text: 'rgb(235, 235, 240)',
      textSecondary: 'rgb(152, 152, 157)',
      textTertiary: 'rgb(98, 98, 102)',
      fontFamily: CHART_FONT,
    });
    expect(sharePalette('light')).toEqual({
      background: 'rgb(246, 246, 247)',
      chrome: 'rgb(236, 236, 238)',
      surface: 'rgb(255, 255, 255)',
      separator: 'rgb(218, 219, 222)',
      text: 'rgb(29, 29, 31)',
      textSecondary: 'rgb(110, 110, 115)',
      textTertiary: 'rgb(170, 170, 175)',
      fontFamily: CHART_FONT,
    });
    const tape = sharePalette('vhs');
    expect(tape.background).toBe('rgb(12, 10, 6)');
    expect(tape.text).toBe('rgb(241, 236, 212)');
    const plan = planLayoutImage([
      [{ config: chartConfig('c1', BTC), width: 400, height: 300 }],
      [{ config: chartConfig('c2', BTC), width: 400, height: 300 }],
    ]);
    const ctx = new RecordingShareContext();
    paintLayoutImage(ctx, {
      plan,
      images: new Map(),
      theme: 'vhs',
      nowMs: instant,
      timeZone: 'UTC',
    });
    const rects = drawnRects(ctx);
    expect(rects[0]?.fill).toBe(tape.background);
    const separators = rects.filter((rect) => rect.fill === tape.separator);
    expect(separators.length).toBeGreaterThanOrEqual(plan.separators.length);
    const inks = ctx
      .displayList()
      .flatMap((entry) => (entry.op === 'set' && entry.prop === 'fillStyle' ? [entry.value] : []));
    expect(inks).toContain(tape.text);
    expect(inks).not.toContain(sharePalette('dark').text);
  });

  it('places a 2-column and a 2-row grid with exact separators', () => {
    const c1 = chartConfig('c1', BTC);
    const c2 = chartConfig('c2', ETH);

    // 2 columns
    const cols = planLayoutImage([
      [{ config: c1, width: 500, height: 400 }],
      [{ config: c2, width: 500, height: 400 }],
    ]);
    expect(cols.width).toBe(1000 + SEPARATOR_WIDTH);
    expect(cols.gridHeight).toBe(HEADER_HEIGHT + 400);
    expect(cols.cells[0]?.chartRect).toEqual({ x: 0, y: HEADER_HEIGHT, width: 500, height: 400 });
    expect(cols.cells[1]?.chartRect).toEqual({
      x: 500 + SEPARATOR_WIDTH,
      y: HEADER_HEIGHT,
      width: 500,
      height: 400,
    });
    expect(cols.separators).toContainEqual({
      x: 500,
      y: 0,
      width: SEPARATOR_WIDTH,
      height: HEADER_HEIGHT + 400,
    });

    // 2 rows
    const rows = planLayoutImage([
      [
        { config: c1, width: 600, height: 250 },
        { config: c2, width: 600, height: 250 },
      ],
    ]);
    const firstCellHeight = HEADER_HEIGHT + 250;
    expect(rows.width).toBe(600);
    expect(rows.gridHeight).toBe(firstCellHeight * 2 + SEPARATOR_WIDTH);
    expect(rows.cells[1]?.headerRect).toEqual({
      x: 0,
      y: firstCellHeight + SEPARATOR_WIDTH,
      width: 600,
      height: HEADER_HEIGHT,
    });
    expect(rows.cells[1]?.chartRect).toEqual({
      x: 0,
      y: firstCellHeight + SEPARATOR_WIDTH + HEADER_HEIGHT,
      width: 600,
      height: 250,
    });
    expect(rows.separators).toContainEqual({
      x: 0,
      y: firstCellHeight,
      width: 600,
      height: SEPARATOR_WIDTH,
    });
  });

  it('places a 2x2 grid with all four charts, headers, compared markets, separators and light theme footer', () => {
    const c1 = chartConfig('c1', BTC, {
      timeframe: '1h',
      overlays: [
        {
          id: 'ov1',
          market: ETH,
          color: 0xff9f0aff,
          width: 1.5,
          dash: 'solid',
          showLabel: true,
          visible: true,
          source: 'close',
          scale: { kind: 'own', group: 'eth' },
        },
        {
          id: 'ov-hidden',
          market: SOL,
          color: 0x00ff00ff,
          width: 1.5,
          dash: 'solid',
          showLabel: true,
          visible: false,
          source: 'close',
          scale: { kind: 'own', group: 'sol' },
        },
      ],
    });
    const c2 = chartConfig('c2', ETH, { timeframe: '15m', chartType: 'area' });
    const c3 = chartConfig('c3', SOL, { timeframe: '4h', chartType: 'bars' });
    const c4 = chartConfig('c4', ADA, {
      timeframe: '1D',
      chartType: 'line',
      pineInstances: [script('s1', 'MACD')],
    });

    const plan = planLayoutImage([
      [
        { config: c1, width: 520, height: 300 },
        { config: c2, width: 520, height: 300 },
      ],
      [
        { config: c3, width: 520, height: 300 },
        { config: c4, width: 520, height: 300 },
      ],
    ]);

    const cellH = HEADER_HEIGHT + 300;
    const expectedGridH = cellH * 2 + SEPARATOR_WIDTH;
    expect(plan.width).toBe(520 * 2 + SEPARATOR_WIDTH);
    expect(plan.gridHeight).toBe(expectedGridH);
    expect(plan.height).toBe(expectedGridH + SEPARATOR_WIDTH + FOOTER_HEIGHT);
    expect(plan.cells.map((c) => [c.config.id, c.chartRect])).toEqual([
      ['c1', { x: 0, y: HEADER_HEIGHT, width: 520, height: 300 }],
      ['c2', { x: 0, y: cellH + SEPARATOR_WIDTH + HEADER_HEIGHT, width: 520, height: 300 }],
      ['c3', { x: 520 + SEPARATOR_WIDTH, y: HEADER_HEIGHT, width: 520, height: 300 }],
      [
        'c4',
        {
          x: 520 + SEPARATOR_WIDTH,
          y: cellH + SEPARATOR_WIDTH + HEADER_HEIGHT,
          width: 520,
          height: 300,
        },
      ],
    ]);

    const ctx = new RecordingShareContext();
    const images = new Map<ChartId, CanvasImageSource>([
      ['c1', { id: 'i1' } as unknown as CanvasImageSource],
      ['c2', { id: 'i2' } as unknown as CanvasImageSource],
      ['c3', { id: 'i3' } as unknown as CanvasImageSource],
      ['c4', { id: 'i4' } as unknown as CanvasImageSource],
    ]);
    paintLayoutImage(ctx, {
      plan,
      images,
      theme: 'light',
      nowMs: instant,
      timeZone: 'America/New_York',
    });

    expect(ctx.drawnImages.map((entry) => [entry.x, entry.y, entry.width, entry.height])).toEqual([
      [0, HEADER_HEIGHT, 520, 300],
      [0, cellH + SEPARATOR_WIDTH + HEADER_HEIGHT, 520, 300],
      [520 + SEPARATOR_WIDTH, HEADER_HEIGHT, 520, 300],
      [520 + SEPARATOR_WIDTH, cellH + SEPARATOR_WIDTH + HEADER_HEIGHT, 520, 300],
    ]);

    const texts = drawnTexts(ctx).map((t) => t.text);
    expect(texts).toContain('BTCUSDT');
    expect(texts).toContain('Binance · 1h · Candles');
    expect(texts).toContain('ETH-USD');
    expect(texts).toContain('Coinbase · 15m · Area');
    expect(texts).toContain('SOLUSDT');
    expect(texts).toContain('Binance · 4h · Bars');
    expect(texts).toContain('ADAUSDT');
    expect(texts).toContain('Binance · 1D · Line');
    expect(texts).toContain('· MACD');
    expect(texts).toContain(APP_NAME);
    expect(texts.some((t) => t.startsWith('2026-11-24 10:30'))).toBe(true);

    const light = sharePalette('light');
    // The light theme's own colours, as app.css writes them: not read back from the dark ones.
    expect(light.background).toBe('rgb(246, 246, 247)');
    expect(light.separator).toBe('rgb(218, 219, 222)');
    const rects = drawnRects(ctx);
    expect(rects[0]?.fill).toBe('rgb(246, 246, 247)');
    // All four separators (1 column, 2 row, 1 footer) painted in light separator colour.
    for (const sep of plan.separators) {
      expect(
        rects.some(
          (r) =>
            r.x === sep.x &&
            r.y === sep.y &&
            r.width === sep.width &&
            r.height === sep.height &&
            r.fill === light.separator,
        ),
      ).toBe(true);
    }
  });

  it('uses Line chart type in header for line-only sources and truncates narrow headers', () => {
    const poly = chartConfig(
      'p',
      { source: 'polymarket', symbol: 'election-yes' },
      { title: 'Will it rain?', chartType: 'candles' },
    );
    const header = chartHeaderInfo(poly);
    expect(header.symbol).toBe('Will it rain?');
    expect(header.chartType).toBe('Line');

    const ctx = new RecordingContext();
    ctx.font = '11px Inter';
    const cut = truncateText(ctx, 'Very Long Indicator Name Here', 60);
    expect(cut.endsWith('…')).toBe(true);
    expect(ctx.measureText(cut).width).toBeLessThanOrEqual(60);
    expect(truncateText(ctx, 'Short', 200)).toBe('Short');
    expect(truncateText(ctx, 'Any', 0)).toBe('');
  });
});

// MARK: Export & Web Share helpers

describe('canShareImageFile and runShareAction', () => {
  const layout = savedLayout('Alpha', [['c1']], [chartConfig('c1', BTC)]);
  const instant = Date.UTC(2026, 10, 24, 15, 30);

  it('detects whether the device can share PNG files', () => {
    expect(canShareImageFile(undefined)).toBe(false);
    expect(canShareImageFile({})).toBe(false);
    expect(
      canShareImageFile({
        share: vi.fn(),
        canShare: () => false,
      }),
    ).toBe(false);
    expect(
      canShareImageFile({
        share: vi.fn(),
        canShare: () => {
          throw new TypeError('unsupported');
        },
      }),
    ).toBe(false);
    expect(
      canShareImageFile({
        share: vi.fn(),
        canShare: (data) => Array.isArray(data?.files) && data.files[0]?.type === 'image/png',
      }),
    ).toBe(true);
  });

  it('reports no_charts when no chart engine is mounted', async () => {
    const result = await runShareAction({
      action: 'download',
      layout,
      charts: new Map(),
      theme: 'dark',
      nowMs: instant,
      timeZone: 'UTC',
      devicePixelRatio: 1,
      seams: { yieldFrame: async () => {} },
    });
    expect(result).toEqual({
      ok: false,
      kind: 'no_charts',
      message: shareErrorMessage('no_charts'),
    });
  });

  it('downloads or shares via seams and treats AbortError as a clean cancel', async () => {
    const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    const downloaded: { blob: Blob; fileName: string }[] = [];

    const dl = await runShareAction({
      action: 'download',
      layout,
      charts: new Map(),
      theme: 'dark',
      nowMs: instant,
      timeZone: 'UTC',
      devicePixelRatio: 1,
      seams: {
        yieldFrame: async () => {},
        createPng: async () => blob,
        download: (b, name) => downloaded.push({ blob: b, fileName: name }),
      },
    });
    expect(dl).toEqual({ ok: true, fileName: 'Alpha 2026-11-24 1530.png' });
    expect(downloaded).toEqual([{ blob, fileName: 'Alpha 2026-11-24 1530.png' }]);

    const cancelled = await runShareAction({
      action: 'share',
      layout,
      charts: new Map(),
      theme: 'dark',
      nowMs: instant,
      timeZone: 'UTC',
      devicePixelRatio: 1,
      seams: {
        yieldFrame: async () => {},
        createPng: async () => blob,
        share: async () => 'cancelled',
      },
    });
    expect(cancelled).toEqual({ ok: true, fileName: 'Alpha 2026-11-24 1530.png', cancelled: true });

    const shareFailed = await runShareAction({
      action: 'share',
      layout,
      charts: new Map(),
      theme: 'dark',
      nowMs: instant,
      timeZone: 'UTC',
      devicePixelRatio: 1,
      seams: {
        yieldFrame: async () => {},
        createPng: async () => blob,
        share: async () => {
          throw new Error('disk full');
        },
      },
    });
    expect(shareFailed).toEqual({
      ok: false,
      kind: 'share_failed',
      message: shareErrorMessage('share_failed'),
    });
  });
});

// MARK: ShareMenu UI in ChartPage (busy state, failure banner, Web Share row, phone menu)

describe('ShareMenu in ChartPage', () => {
  beforeEach(() => {
    viewport(1280);
    FakeWebSocket.reset();
    localStorage.clear();
    useAppStore.getState().setTheme('dark');
  });
  afterEach(cleanup);

  async function renderSharePage(options: {
    readonly share: ShareSeams;
    readonly timeZone?: string;
    readonly layoutName?: string;
    readonly width?: number;
  }) {
    if (options.width !== undefined) viewport(options.width);
    const server = new ChartServer();
    if (options.timeZone !== undefined) {
      server.settings = { ...server.settings, timeZone: options.timeZone };
    }
    if (options.layoutName !== undefined) {
      server.layouts = [savedLayout(options.layoutName, [['c1']], [chartConfig('c1', BTC)])];
    }
    const timers = new FakeTimers();
    // 2026-11-24 20:15 UTC -> 15:15 in America/New_York
    const nowMs = Date.UTC(2026, 10, 24, 20, 15);
    const engines: ChartEngine[] = [];

    const app = renderApp({
      server,
      path: '/chart',
      timers,
      features: [
        chartFeature({
          createChart: (_host: HTMLElement, made: ChartOptions) => {
            const engine = testEngine({ palette: made.palette });
            engines.push(engine);
            return engine;
          },
          now: () => nowMs,
          timer: timers.timer,
          share: options.share,
        }),
      ],
    });

    const deadline = Date.now() + 10_000;
    while (engines.length === 0 || FakeWebSocket.made.length === 0) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for chart page.');
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
    }
    await act(async () => FakeWebSocket.last().open());
    for (const req of server.waiting()) req.answer(pageOf(bars(0, 60)));
    await settle();
    return { app, server, engines };
  }

  it('shows a busy state while making the image and downloads with the zoned file name', async () => {
    let release!: (blob: Blob) => void;
    const pending = new Promise<Blob>((resolve) => {
      release = resolve;
    });
    const downloaded: string[] = [];

    await renderSharePage({
      layoutName: 'My Desk',
      timeZone: 'America/New_York',
      share: {
        canShare: () => false,
        yieldFrame: async () => {},
        createPng: () => pending,
        download: (_blob, fileName) => downloaded.push(fileName),
      },
    });

    const trigger = button('Share');
    await openMenu(trigger);
    expect(hasText('Download image')).toBe(true);
    expect(hasText('Share image…')).toBe(false);

    await click(byText('Download image'));

    // Busy while the PNG is being made.
    const busyTrigger = document.querySelector<HTMLButtonElement>('button[aria-busy="true"]');
    expect(busyTrigger).not.toBeNull();
    expect(busyTrigger?.disabled).toBe(true);
    expect(busyTrigger?.getAttribute('aria-label')).toBe('Creating image');

    await act(async () => {
      release(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
    });
    await settle();

    expect(document.querySelector('button[aria-busy="true"]')).toBeNull();
    expect(downloaded).toEqual(['My Desk 2026-11-24 1515.png']);
  });

  it('shows Share image… when the device can share files, and reports failures in plain words', async () => {
    const shared: { fileName: string; title: string }[] = [];
    let shouldFail = false;

    await renderSharePage({
      layoutName: 'Daily View',
      timeZone: 'UTC',
      share: {
        canShare: () => true,
        yieldFrame: async () => {},
        createPng: async () => {
          if (shouldFail) throw new Error('canvas failed');
          return new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
        },
        share: async (_blob, fileName, title) => {
          shared.push({ fileName, title });
          return 'shared';
        },
      },
    });

    await openMenu(button('Share'));
    expect(hasText('Share image…')).toBe(true);
    await click(byText('Share image…'));
    await settle();

    expect(shared).toEqual([{ fileName: 'Daily View 2026-11-24 2015.png', title: 'Daily View' }]);

    // Now simulate a failure and verify the user-facing error banner appears and can be dismissed.
    shouldFail = true;
    await openMenu(button('Share'));
    await click(byText('Download image'));
    await settle();

    expect(hasText(shareErrorMessage('render_failed'))).toBe(true);
    await click(button('Dismiss'));
    await settle();
    expect(hasText(shareErrorMessage('render_failed'))).toBe(false);
  });

  it('places Share inside the phone More menu so it works by tap on a phone', async () => {
    const downloaded: string[] = [];

    await renderSharePage({
      width: 390,
      layoutName: 'Phone Layout',
      timeZone: 'UTC',
      share: {
        canShare: () => false,
        yieldFrame: async () => {},
        createPng: async () => new Blob([new Uint8Array([1])], { type: 'image/png' }),
        download: (_blob, fileName) => downloaded.push(fileName),
      },
    });

    await click(button('More tools'));
    await settle();
    await openMenu(button('Share'));
    await click(byText('Download image'));
    await settle();

    expect(downloaded).toEqual(['Phone Layout 2026-11-24 2015.png']);
  });
});
