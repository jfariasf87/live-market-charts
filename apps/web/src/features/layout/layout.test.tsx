// End-to-end tests of layouts, multi-chart grids, debounced saves with conflict reload, undo/redo
// (one order with the drawings'), linked charts (symbol, timeframe, crosshair, and unlinked charts),
// compare overlays, single-time localStorage Pine handoff, and phone chart switching — all over
// `FakeServer` with real chart engines painting nowhere.
import type { ChartOptions, Point } from '@md/chart/api';
import type { ChartEngine } from '@md/chart/engine';
import { Rig, testEngine } from '@md/chart/testing';
import { formatPrice, PRICE_FORMAT_AUTO } from '@md/core/chart/format';
import { addOverlay } from '@md/core/chart/overlay';
import {
  type ChartStyle,
  DEFAULT_LAYOUT_LINKING,
  DEFAULT_TIME_SYNC,
  type Layout,
  MAX_CHARTS_PER_LAYOUT,
  type PineInstanceConfig,
} from '@md/protocol/layout';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../app/store.ts';
import {
  button,
  byLabel,
  byText,
  cleanup,
  click,
  FakeTimers,
  FakeWebSocket,
  hasText,
  renderApp,
  settle,
  submit,
  type,
  viewport,
} from '../../app/testing.tsx';
import { themedStyle } from '../../app/theme.ts';
import { es } from '../../i18n/es.ts';
import { chartFeature } from '../chart/feature.tsx';
import { bars, ChartServer, HOUR, openMenu, pageOf } from '../chart/testing.tsx';
import { DrawingServer, POINTS } from '../drawing-ui/testing.tsx';
import { INSTANCES_STORAGE_KEY, useIndicatorsStore } from '../indicators/store.ts';
import { IndicatorServer, reloadIndicators, SAMPLE_SCRIPTS } from '../indicators/testing.tsx';
import { testEngine as pineTestEngine } from '../pine-runtime/testing.ts';
import { createChartConfig, createDefaultLayoutContent } from './grid.ts';
import { ACTIVE_LAYOUT_STORAGE_KEY, LAYOUT_SAVE_DELAY, VIEW_SAVE_DELAY } from './session.ts';

vi.setConfig({ testTimeout: 60_000 });

const START = 1_699_999_200_000;
const BTC = { source: 'binance', symbol: 'BTCUSDT' } as const;
const ETH = { source: 'binance', symbol: 'ETHUSDT' } as const;
const SOL = { source: 'binance', symbol: 'SOLUSDT' } as const;
const ADA = { source: 'binance', symbol: 'ADAUSDT' } as const;
const XRP = { source: 'binance', symbol: 'XRPUSDT' } as const;

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
  localStorage.clear();
  reloadIndicators();
  useAppStore.getState().setTheme('dark');
  useAppStore.getState().setLanguage('auto');
});
afterEach(cleanup);

function savedLayout(
  id: string,
  name: string,
  charts = [createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' })],
  extra: Partial<Layout> = {},
): Layout {
  return {
    id,
    name,
    revision: 0,
    createdAt: 1_000,
    updatedAt: 1_000,
    grid: { columns: charts.map((c) => [c.id]) },
    charts,
    linking: { ...DEFAULT_LAYOUT_LINKING },
    timeSync: { ...DEFAULT_TIME_SYNC },
    autosave: true,
    ...extra,
  };
}

function sampleScript(id: string, name: string): PineInstanceConfig {
  return {
    id,
    name,
    source: '//@version=6\nindicator("Plain", overlay = true)\nplot(close)\n',
    inputs: {},
    styleOverrides: {},
    visible: true,
    visualOrder: 'script',
    paneCollapsed: false,
  };
}

async function until(done: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error('Timed out waiting for page state.');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  await settle();
}

async function renderLayoutPage(
  options: {
    readonly server?: ChartServer;
    readonly path?: string;
    readonly useRigs?: boolean;
    readonly withPine?: boolean;
    readonly answerCandles?: boolean;
  } = {},
) {
  const server = options.server ?? new ChartServer();
  const timers = new FakeTimers();
  const clock = { now: START + 300 * HOUR };
  const engines: ChartEngine[] = [];
  const rigs: Rig[] = [];
  /** Where each rig's chart was made: its cell's element holds it. */
  const rigHosts = new Map<Rig, HTMLElement>();
  const pine = options.withPine ? await pineTestEngine() : null;

  const seams = {
    createChart: (host: HTMLElement, chartOptions: ChartOptions): ChartEngine => {
      if (options.useRigs) {
        const rig = new Rig(
          chartOptions.drawings === undefined ? {} : { port: chartOptions.drawings },
        );
        rig.engine.setPalette(chartOptions.palette);
        rigs.push(rig);
        rigHosts.set(rig, host);
        engines.push(rig.engine);
        return rig.engine;
      }
      const engine = testEngine({ palette: chartOptions.palette });
      engines.push(engine);
      return engine;
    },
    now: () => clock.now,
    timer: timers.timer,
    ...(pine === null ? {} : { pine: { engine: () => pine.engine, timer: timers.timer } }),
  };

  const app = renderApp({
    server,
    path: options.path ?? '/chart',
    features: [chartFeature(seams)],
    timers,
  });

  await until(() => engines.length > 0 && FakeWebSocket.made.length > 0);
  await act(async () => FakeWebSocket.last().open());
  await settle();

  const answerAllCandles = async (count = 200) => {
    for (const req of server.waiting()) {
      req.answer(pageOf(bars(0, count), true));
    }
    await settle();
  };

  if (options.answerCandles !== false) {
    await answerAllCandles();
  }

  return { ...app, server, timers, clock, engines, rigs, rigHosts, pine, answerAllCandles };
}

/** `style` as the chart draws it in Dark, the theme these tests run in: its wicks filled. */
function drawn(style: ChartStyle): ChartStyle {
  return themedStyle(style, 'dark');
}

function switchControl(label: string): HTMLElement {
  const el = [...document.querySelectorAll('label')].find(
    (each) => (each.textContent ?? '').replace(/\s+/g, ' ').trim() === label,
  );
  const target = el?.htmlFor ? document.getElementById(el.htmlFor) : null;
  if (target === null) throw new Error(`No switch is labelled ${label}.`);
  return target;
}

function menuRow(label: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((el) =>
    (el.textContent ?? '').replace(/\s+/g, ' ').trim().startsWith(label),
  );
  if (found === undefined) throw new Error(`No menu item reads ${label}.`);
  return found;
}

/** The select whose `aria-label` is `label`. */
function selectLabelled(label: string): HTMLSelectElement {
  const found = document.querySelector(`select[aria-label="${label}"]`);
  if (!(found instanceof HTMLSelectElement)) throw new Error(`No select is labelled ${label}.`);
  return found;
}

/** Picks `value` in `select`, as a tap on its option does. */
async function choose(select: HTMLSelectElement, value: string): Promise<void> {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
}

async function flushSave(timers: FakeTimers): Promise<void> {
  await act(async () => timers.advance(LAYOUT_SAVE_DELAY));
  await settle();
}

async function pressKey(
  init: KeyboardEventInit,
  target: EventTarget = document.body,
): Promise<void> {
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
    );
  });
  await settle(2);
}

describe('layout lifecycle: load, create, rename, duplicate, switch, delete', () => {
  it('loads saved layouts and creates, renames, duplicates, switches, and deletes them', async () => {
    const server = new ChartServer();
    server.layouts = [
      savedLayout('l-1', 'Swing', [
        createChartConfig('c1', { market: BTC, timeframe: '4h', chartType: 'candles' }),
      ]),
      savedLayout('l-2', 'Scalp', [
        createChartConfig('c2', { market: ETH, timeframe: '15m', chartType: 'bars' }),
      ]),
    ];
    // Make Swing newer so it opens first.
    server.layouts[0] = { ...(server.layouts[0] as Layout), updatedAt: 2_000 };

    const page = await renderLayoutPage({ server });
    expect(button('Layout: Swing')).toBeDefined();
    expect(page.engines[0]?.frame().market).toEqual({ market: BTC, timeframe: '4h' });

    // Switch to Scalp.
    await openMenu(button('Layout: Swing'));
    await click(menuRow('Scalp'));
    await settle();
    expect(button('Layout: Scalp')).toBeDefined();
    expect(page.engines.at(-1)?.frame().market).toEqual({ market: ETH, timeframe: '15m' });

    // Create a new layout.
    await openMenu(button('Layout: Scalp'));
    await click(menuRow('New layout…'));
    await settle();
    const nameField = byLabel('Layout name');
    await type(nameField, 'Macro Desk');
    await submit(nameField);
    await settle();
    expect(button('Layout: Macro Desk')).toBeDefined();
    expect(server.layouts.map((l) => l.name)).toContain('Macro Desk');

    // Rename Macro Desk -> Macro Watch.
    await openMenu(button('Layout: Macro Desk'));
    await click(menuRow('Rename layout…'));
    await settle();
    const renameField = byLabel('Layout name');
    await type(renameField, 'Macro Watch');
    await submit(renameField);
    await settle();
    expect(button('Layout: Macro Watch')).toBeDefined();

    // Duplicate Macro Watch -> Macro Watch copy.
    await openMenu(button('Layout: Macro Watch'));
    await click(menuRow('Duplicate layout'));
    await settle();
    expect(button('Layout: Macro Watch copy')).toBeDefined();

    // Delete Macro Watch copy (destructive confirm dialog).
    await openMenu(button('Layout: Macro Watch copy'));
    await click(menuRow('Delete layout…'));
    await settle();
    expect(hasText('Delete layout?')).toBe(true);
    await click(button('Delete'));
    await settle();
    expect(server.layouts.some((l) => l.name === 'Macro Watch copy')).toBe(false);
    expect(button('Layout: Macro Watch')).toBeDefined();
  });
});

describe('debounced saving and revision conflict recovery', () => {
  it('saves once changes stop with the server revision, and reloads on 409 without losing the chart', async () => {
    const server = new ChartServer();
    server.layouts = [
      savedLayout('l-1', 'Main', [
        createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
      ]),
    ];
    const page = await renderLayoutPage({ server });

    // Make two rapid changes: neither saves before the debounce completes.
    await click(button('Timeframe: One-hour candles'));
    await click(button('4h'));
    await act(async () => page.timers.advance(LAYOUT_SAVE_DELAY - 1));
    expect(server.layoutPuts).toHaveLength(0);

    await openMenu(button('Chart type: Candles'));
    await click(menuRow('Area'));
    await act(async () => page.timers.advance(LAYOUT_SAVE_DELAY - 1));
    expect(server.layoutPuts).toHaveLength(0);

    await act(async () => page.timers.advance(1));
    await settle();
    expect(server.layoutPuts).toHaveLength(1);
    expect(server.layoutPuts[0]?.body.revision).toBe(0);
    expect(server.layoutPuts[0]?.body.charts[0]?.timeframe).toBe('4h');
    expect(server.layoutPuts[0]?.body.charts[0]?.chartType).toBe('area');
    expect(server.layouts[0]?.revision).toBe(1);

    // Another tab updates the layout on the server to revision 2 (SOLUSDT, 1D).
    server.writeLayoutElsewhere('l-1', (layout) => ({
      ...layout,
      charts: layout.charts.map((c) => ({ ...c, market: SOL, timeframe: '1D', chartType: 'bars' })),
    }));

    // User edits here: PUT sends stale revision 1 -> 409 -> reloads layout without unmounting the chart.
    await click(
      document.querySelector<HTMLButtonElement>(
        'button[aria-label^="Timeframe:"]',
      ) as HTMLButtonElement,
    );
    await click(button('15m'));
    await flushSave(page.timers);

    expect(server.layoutPuts).toHaveLength(2);
    expect(server.layoutPuts[1]?.body.revision).toBe(1);
    expect(hasText(/changed elsewhere, so it was reloaded/i)).toBe(true);
    // Chart is still rendered and now shows the reloaded server layout (SOLUSDT 1D).
    expect(document.querySelectorAll('[aria-roledescription="chart"]')).toHaveLength(1);
    expect(page.engines.at(-1)?.frame().market).toEqual({ market: SOL, timeframe: '1D' });
  });
});

describe('saving by hand, and on leaving the page', () => {
  /** A page over one saved layout, with a change made that waits for its save. */
  async function edited() {
    const server = new ChartServer();
    server.layouts = [savedLayout('l-1', 'Main')];
    const page = await renderLayoutPage({ server });
    expect(button('Layout saved').disabled).toBe(true);
    await click(button('Timeframe: One-hour candles'));
    await click(button('4h'));
    await settle();
    return { server, page };
  }

  /** Whether leaving the page now would ask first. */
  function leavingAsks(): boolean {
    const event = new Event('beforeunload', { cancelable: true });
    globalThis.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it('says Saved, Unsaved changes and Saving…, and saves at once when tapped', async () => {
    const { server, page } = await edited();
    expect(hasText('Unsaved changes')).toBe(true);
    expect(server.layoutPuts).toHaveLength(0);
    let release: () => void = () => undefined;
    server.layoutPutsHeld = new Promise<void>((resolve) => {
      release = resolve;
    });
    await click(button('Save the layout: unsaved changes'));
    await settle();
    expect(server.layoutPuts, 'without waiting for the delay').toHaveLength(1);
    expect(server.layoutPuts[0]?.keepalive).toBe(false);
    expect(hasText('Saving…')).toBe(true);
    server.layoutPutsHeld = undefined;
    await act(async () => release());
    await settle();
    expect(button('Layout saved').disabled).toBe(true);
    await act(async () => page.timers.advance(LAYOUT_SAVE_DELAY * 2));
    expect(server.layoutPuts, 'once').toHaveLength(1);
  });

  it('keeps saying Unsaved changes after a failed save, and a tap tries again', async () => {
    const { server, page } = await edited();
    server.failLayouts.update = 'storage_unavailable';
    await flushSave(page.timers);
    expect(hasText('Unsaved changes')).toBe(true);
    server.failLayouts.update = undefined;
    await click(button('Save the layout: unsaved changes'));
    await settle();
    expect(server.layoutPuts).toHaveLength(2);
    expect(button('Layout saved').disabled).toBe(true);
  });

  it('saves at once with Ctrl+S, and keeps the browser’s Save Page away', async () => {
    const { server } = await edited();
    const press = new KeyboardEvent('keydown', {
      key: 's',
      code: 'KeyS',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      document.body.dispatchEvent(press);
    });
    await settle();
    expect(press.defaultPrevented).toBe(true);
    expect(server.layoutPuts).toHaveLength(1);
    expect(server.layoutPuts[0]?.body.charts[0]?.timeframe).toBe('4h');
  });

  it('sends the save of a page being left with keepalive', async () => {
    const { server } = await edited();
    await act(async () => {
      globalThis.dispatchEvent(new Event('pagehide'));
    });
    await settle();
    expect(server.layoutPuts.map((put) => put.keepalive)).toEqual([true]);
  });

  it('saves with keepalive when the page is hidden, which phones send instead of pagehide', async () => {
    const { server } = await edited();
    const own = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    try {
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await settle();
      expect(server.layoutPuts, 'still visible: nothing sent').toEqual([]);
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await settle();
      expect(server.layoutPuts.map((put) => put.keepalive)).toEqual([true]);
    } finally {
      // Back to the environment's own visibilityState for the tests that follow.
      if (own === undefined) delete (document as { visibilityState?: unknown }).visibilityState;
      else Object.defineProperty(document, 'visibilityState', own);
    }
  });

  it('asks before leaving only while a change is not saved', async () => {
    const server = new ChartServer();
    server.layouts = [savedLayout('l-1', 'Main')];
    const page = await renderLayoutPage({ server });
    expect(leavingAsks(), 'nothing to lose').toBe(false);
    await click(button('Timeframe: One-hour candles'));
    await click(button('4h'));
    await settle();
    expect(leavingAsks(), 'waiting for its save').toBe(true);
    await flushSave(page.timers);
    expect(leavingAsks(), 'saved').toBe(false);
  });
});

describe('multi-chart grids and link market routing', () => {
  it('renders grids of 1, 2, 3, 4 and MAX_CHARTS_PER_LAYOUT (16) charts, each with its own market and timeframe', async () => {
    const server = new ChartServer();
    server.layouts = [
      savedLayout(
        'l-grid',
        'Multi',
        [
          createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
          createChartConfig('c2', { market: ETH, timeframe: '4h', chartType: 'candles' }),
          createChartConfig('c3', { market: SOL, timeframe: '15m', chartType: 'candles' }),
          createChartConfig('c4', { market: ADA, timeframe: '1D', chartType: 'candles' }),
        ],
        {
          grid: {
            columns: [
              ['c1', 'c2'],
              ['c3', 'c4'],
            ],
          },
          linking: { symbol: false, interval: false, crosshair: true },
        },
      ),
    ];
    const page = await renderLayoutPage({ server });
    expect(document.querySelectorAll('[aria-roledescription="chart"]')).toHaveLength(4);
    expect(page.engines.slice(-4).map((e) => e.frame().market)).toEqual([
      { market: BTC, timeframe: '1h' },
      { market: ETH, timeframe: '4h' },
      { market: SOL, timeframe: '15m' },
      { market: ADA, timeframe: '1D' },
    ]);

    // Switch through 1, 2, 3, and 16 (MAX_CHARTS_PER_LAYOUT) presets via the Grid picker.
    for (const [label, expected] of [
      ['Single chart', 1],
      ['2 columns', 2],
      ['3 columns', 3],
      ['4×4 grid (16)', MAX_CHARTS_PER_LAYOUT],
    ] as const) {
      const trigger = document.querySelector<HTMLButtonElement>(
        'button[aria-label^="Chart grid:"]',
      ) as HTMLButtonElement;
      await openMenu(trigger);
      await click(menuRow(label));
      await settle();
      expect(document.querySelectorAll('[aria-roledescription="chart"]')).toHaveLength(expected);
    }
  });

  it('opens a link’s market in the active chart only when unlinked', async () => {
    const server = new ChartServer();
    server.layouts = [
      savedLayout(
        'l-link',
        'Two',
        [
          createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
          createChartConfig('c2', { market: ETH, timeframe: '4h', chartType: 'candles' }),
        ],
        { linking: { symbol: false, interval: false, crosshair: true } },
      ),
    ];
    const page = await renderLayoutPage({ server, path: '/chart' });

    // Activate chart 2 (ETHUSDT).
    const chart2Header = document.querySelector<HTMLElement>(
      '[data-chart-id="c2"] button',
    ) as HTMLElement;
    await click(chart2Header);
    await settle();

    // Navigate via a market link (as W-03 symbol picker does): active chart (c2) takes SOLUSDT; c1 stays BTCUSDT.
    await act(async () => {
      await page.router.navigate('/chart?source=binance&symbol=SOLUSDT&timeframe=4h&type=candles');
    });
    await settle();
    await page.answerAllCandles();

    expect(page.engines[0]?.frame().market?.market).toEqual(BTC);
    expect(page.engines[1]?.frame().market?.market).toEqual(SOL);
  });
});

describe('undo and redo', () => {
  it('walks back and forth through market, timeframe, grid, and Pine instance edits, and drawings in the same order', async () => {
    const indicatorsServer = new IndicatorServer();
    class CombinedServer extends DrawingServer {
      readonly #drawingFetch: typeof fetch = (this as DrawingServer).fetch;
      override readonly fetch: typeof fetch = (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname.startsWith('/api/scripts')) return indicatorsServer.fetch(input, init);
        return this.#drawingFetch(input, init);
      };
    }
    const combined = new CombinedServer();
    combined.layouts = [
      savedLayout(
        'l-undo',
        'Undo Test',
        [createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' })],
        { linking: { symbol: false, interval: false, crosshair: true } },
      ),
    ];

    const page = await renderLayoutPage({ server: combined, useRigs: true, withPine: true });

    // 1) Layout step 1: market change via link navigation.
    await act(async () => {
      await page.router.navigate('/chart?source=binance&symbol=ETHUSDT&timeframe=1h&type=candles');
    });
    await settle();
    await page.answerAllCandles();
    expect(page.engines[0]?.frame().market?.market).toEqual(ETH);

    // 2) Layout step 2: timeframe change to 4h.
    await click(
      document.querySelector<HTMLButtonElement>(
        'button[aria-label^="Timeframe:"]',
      ) as HTMLButtonElement,
    );
    await click(button('4h'));
    await settle();
    await page.answerAllCandles();
    expect(page.engines[0]?.frame().market?.timeframe).toBe('4h');

    // 3) Layout step 3: grid change to 2 columns.
    const gridTrigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label^="Chart grid:"]',
    ) as HTMLButtonElement;
    await openMenu(gridTrigger);
    await click(menuRow('2 columns'));
    await settle();
    await page.answerAllCandles();
    expect(document.querySelectorAll('[aria-roledescription="chart"]')).toHaveLength(2);

    // 4) Layout step 4: add a Pine indicator (Alpha Script).
    await click(button('Indicators'));
    await settle();
    const search = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search indicators"]',
    ) as HTMLInputElement;
    await type(search, 'alpha');
    await pressKey({ key: 'Enter' }, search);
    await settle();
    expect(SAMPLE_SCRIPTS[0]?.name).toBe('Alpha Script');
    expect(useIndicatorsStore.getState().instances).toHaveLength(1);

    // Undo all 4 layout steps via Ctrl+Z and Undo button.
    await pressKey({ key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(useIndicatorsStore.getState().instances).toHaveLength(0);

    await click(button('Undo'));
    await settle();
    expect(document.querySelectorAll('[aria-roledescription="chart"]')).toHaveLength(1);

    await pressKey({ key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(page.engines[0]?.frame().market?.timeframe).toBe('1h');

    await click(button('Undo'));
    await settle();
    await page.answerAllCandles();
    expect(page.engines[0]?.frame().market?.market).toEqual(BTC);
    expect(button('Undo').disabled).toBe(true);

    // Redo forward via Ctrl+Y and Redo button.
    await pressKey({ key: 'y', code: 'KeyY', ctrlKey: true });
    expect(page.engines[0]?.frame().market?.market).toEqual(ETH);

    await click(button('Redo'));
    await settle();
    expect(page.engines[0]?.frame().market?.timeframe).toBe('4h');

    await pressKey({ key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true });
    expect(document.querySelectorAll('[aria-roledescription="chart"]')).toHaveLength(2);

    await click(button('Redo'));
    await settle();
    expect(useIndicatorsStore.getState().instances).toHaveLength(1);

    // Return to 1 chart on BTCUSDT, then mix a drawing with a layout change: one order for both.
    for (let i = 0; i < 4; i += 1) {
      await click(button('Undo'));
      await settle();
    }
    await page.answerAllCandles();
    expect(button('Undo').disabled).toBe(true);

    // Draw a trend line on BTCUSDT (drawing stack = 1), then change timeframe (layout stack = 1).
    await click(button('Trend line'));
    const p0 = POINTS[0] as Point;
    const p1 = POINTS[1] as Point;
    await act(async () => {
      page.rigs[0]?.press(p0);
      page.rigs[0]?.release(p0);
      page.rigs[0]?.press(p1);
      page.rigs[0]?.release(p1);
    });
    await settle(2);
    expect(page.rigs[0]?.frame().drawings.list).toHaveLength(1);

    await click(
      document.querySelector<HTMLButtonElement>(
        'button[aria-label^="Timeframe:"]',
      ) as HTMLButtonElement,
    );
    await click(button('4h'));
    await settle();
    await page.answerAllCandles();
    expect(page.engines[0]?.frame().market?.timeframe).toBe('4h');

    // Undo takes the newest change first: the timeframe, and the trend line stays.
    expect(button('Undo').title).toBe('Undo Change timeframe (Ctrl+Z)');
    await click(button('Undo'));
    await settle();
    await page.answerAllCandles();
    expect(page.engines[0]?.frame().market?.timeframe).toBe('1h');
    expect(page.rigs[0]?.frame().drawings.list).toHaveLength(1);

    // Then the line, by the button as by the keys.
    expect(button('Undo').title).toBe('Undo Edit drawings (Ctrl+Z)');
    await pressKey({ key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(page.rigs[0]?.frame().drawings.list).toHaveLength(0);
    expect(page.engines[0]?.frame().market?.timeframe).toBe('1h');
    expect(button('Undo').disabled).toBe(true);

    // Redo puts back the one undone last first: the line, then the timeframe.
    expect(button('Redo').title).toBe('Redo Edit drawings (Ctrl+Shift+Z)');
    await click(button('Redo'));
    await settle(2);
    expect(page.rigs[0]?.frame().drawings.list).toHaveLength(1);
    expect(page.engines[0]?.frame().market?.timeframe).toBe('1h');
    await pressKey({ key: 'y', code: 'KeyY', ctrlKey: true });
    await page.answerAllCandles();
    expect(page.engines[0]?.frame().market?.timeframe).toBe('4h');
    expect(button('Redo').disabled).toBe(true);
  });
});

describe('linked charts: symbol, timeframe, crosshair, and unlinked charts', () => {
  it('moves the group on symbol and timeframe change, shares crosshair, and leaves unlinked/price-based charts alone', async () => {
    const server = new ChartServer();
    server.layouts = [
      savedLayout(
        'l-sync',
        'Linked',
        [
          createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
          createChartConfig('c2', { market: BTC, timeframe: '1h', chartType: 'candles' }),
          createChartConfig('c3', { market: BTC, timeframe: '1h', chartType: 'renko' }),
        ],
        {
          linking: { symbol: true, interval: true, crosshair: true },
          timeSync: { horizontalPosition: true, horizontalZoom: true },
        },
      ),
    ];

    const page = await renderLayoutPage({ server, useRigs: true });
    const [rig1, rig2, rig3] = page.rigs;
    expect(rig1).toBeDefined();
    expect(rig2).toBeDefined();
    expect(rig3).toBeDefined();

    // Crosshair on chart 1 moves linked crosshair on time-based chart 2, while price-based chart 3 (Renko) stays unlinked!
    await act(async () => {
      rig1?.send('move', { x: 250, y: 150 });
    });
    await settle();
    expect(rig2?.engine.linkedCrosshairTime).not.toBeNull();
    expect(rig3?.engine.linkedCrosshairTime).toBeNull();

    // Symbol change moves the whole group when symbol linking is ON.
    await act(async () => {
      await page.router.navigate('/chart?source=binance&symbol=ETHUSDT&timeframe=1h&type=candles');
    });
    await settle();
    await page.answerAllCandles();
    expect(page.engines.map((e) => e.frame().market?.market)).toEqual([ETH, ETH, ETH]);

    // Timeframe change moves the whole group when interval linking is ON.
    await click(
      document.querySelector<HTMLButtonElement>(
        'button[aria-label^="Timeframe:"]',
      ) as HTMLButtonElement,
    );
    await click(button('4h'));
    await settle();
    await page.answerAllCandles();
    expect(page.engines.map((e) => e.frame().market?.timeframe)).toEqual(['4h', '4h', '4h']);

    // Panning chart 1 moves time-based chart 2 by time, while price-based chart 3 (Renko) stays.
    const beforePan2 = rig2?.engine.getViewport().rightOffset ?? 0;
    const beforePan3 = rig3?.engine.getViewport().rightOffset ?? 0;
    await act(async () => {
      rig1?.drag({ x: 300, y: 150 }, 80, 0);
    });
    await settle();
    expect(rig2?.engine.getViewport().rightOffset ?? 0).not.toBe(beforePan2);
    expect(rig3?.engine.getViewport().rightOffset ?? 0).toBe(beforePan3);

    // Turn off symbol, timeframe, and crosshair linking via the Link charts popover.
    await click(button('Link charts'));
    await settle();
    expect(hasText(/Not linked for time or crosshair: ETHUSDT \(Renko\)/)).toBe(true);
    await click(switchControl('Sync symbol'));
    await click(switchControl('Sync timeframe'));
    await click(switchControl('Sync crosshair'));
    await settle();
    // Close popover.
    await pressKey({ key: 'Escape' });

    // Unlinked: changing chart 1's symbol and timeframe leaves chart 2 and chart 3 unchanged.
    await act(async () => {
      await page.router.navigate('/chart?source=binance&symbol=SOLUSDT&timeframe=4h&type=candles');
    });
    await settle();
    await page.answerAllCandles();
    await click(
      document.querySelector<HTMLButtonElement>(
        'button[aria-label^="Timeframe:"]',
      ) as HTMLButtonElement,
    );
    await click(button('15m'));
    await settle();
    await page.answerAllCandles();

    expect(page.engines[0]?.frame().market).toEqual({ market: SOL, timeframe: '15m' });
    expect(page.engines[1]?.frame().market).toEqual({ market: ETH, timeframe: '4h' });
    expect(page.engines[2]?.frame().market).toEqual({ market: ETH, timeframe: '4h' });

    // With crosshair unlinked, moving pointer on chart 1 leaves chart 2's linked crosshair null.
    await act(async () => {
      rig1?.send('move', { x: 260, y: 160 });
    });
    await settle();
    expect(rig2?.engine.linkedCrosshairTime).toBeNull();

    // Link settings are saved with the layout.
    await flushSave(page.timers);
    expect(server.layouts[0]?.linking).toEqual({
      symbol: false,
      interval: false,
      crosshair: false,
    });
  });
});

describe('compare overlays', () => {
  it('adds a compare overlay, fetches its bars, saves it in ChartConfig, and removes it', async () => {
    const server = new ChartServer();
    server.layouts = [
      savedLayout('l-cmp', 'Compare Desk', [
        createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
      ]),
    ];
    const page = await renderLayoutPage({ server });

    // Open Compare popover and add ETHUSDT.
    await click(button('Compare markets'));
    await settle();
    const symbolInput = document.querySelector<HTMLInputElement>(
      'input[aria-label="Compare symbol"]',
    ) as HTMLInputElement;
    await type(symbolInput, 'ETHUSDT');
    await click(button('Add'));
    await settle();

    // Engine received overlay list and switched Regular -> Percent; feed requested ETHUSDT candles.
    expect(page.engines[0]?.frame().scale?.mode).toBe('percent');
    expect(page.engines[0]?.overlayLegend()).toHaveLength(1);
    const overlayReq = server.waiting().find((req) => req.query.symbol === 'ETHUSDT');
    expect(overlayReq).toBeDefined();
    overlayReq?.answer(pageOf(bars(0, 200), true));
    await settle();
    expect(page.engines[0]?.overlayLegend()[0]?.state).toBe('drawn');

    // Close popover and save to server.
    await pressKey({ key: 'Escape' });
    await flushSave(page.timers);
    expect(server.layouts[0]?.charts[0]?.overlays).toHaveLength(1);
    expect(server.layouts[0]?.charts[0]?.overlays[0]?.market).toEqual(ETH);

    // Remove the overlay from the compact strip over the chart.
    await click(button('Remove compare ETHUSDT'));
    await settle();
    expect(page.engines[0]?.overlayLegend()).toHaveLength(0);
    expect(page.engines[0]?.frame().scale?.mode).toBe('regular');

    await flushSave(page.timers);
    expect(server.layouts[0]?.charts[0]?.overlays).toEqual([]);
  });

  it('gives a market compared in VHS the tape’s colour, and keeps the colours already stored', async () => {
    const server = new ChartServer();
    const stored = addOverlay([], BTC, ETH).overlays;
    expect(stored[0]?.color, 'DegenView’s first colour, saved before').toBe(0x2962ffff);
    server.layouts = [
      savedLayout('l-cmp', 'Compare Desk', [
        {
          ...createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
          overlays: stored,
        },
      ]),
    ];
    server.settings = { theme: 'vhs' };
    const page = await renderLayoutPage({ server });
    expect(document.documentElement.dataset.theme).toBe('vhs');
    const compare = async (symbol: string) => {
      await click(button('Compare markets'));
      await settle();
      const field = document.querySelector<HTMLInputElement>('input[aria-label="Compare symbol"]');
      if (field === null) throw new Error('No compare field.');
      await type(field, symbol);
      await click(button('Add'));
      await settle();
      await pressKey({ key: 'Escape' });
      await flushSave(page.timers);
    };
    const colours = () => server.layouts[0]?.charts[0]?.overlays.map((each) => each.color);
    await compare('SOLUSDT');
    expect(colours()).toEqual([0x2962ffff, 0xe57a9aff]);
    await act(async () => useAppStore.getState().setTheme('dark'));
    await compare('XRPUSDT');
    expect(colours(), 'Dark keeps DegenView’s, the tape’s stays').toEqual([
      0x2962ffff, 0xe57a9aff, 0xff9800ff,
    ]);
  });

  it('the same market on another exchange is compared at its price, named with its exchange', async () => {
    const server = new ChartServer();
    server.layouts = [
      savedLayout('l-cmp', 'Compare Desk', [
        createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
      ]),
    ];
    const page = await renderLayoutPage({ server });

    await click(button('Compare markets'));
    await settle();
    await choose(selectLabelled('Compare exchange'), 'kraken');
    await type(
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Compare symbol"]',
      ) as HTMLInputElement,
      'BTC/USDT',
    );
    await click(button('Add'));
    await settle();

    // BTCUSDT on Kraken prices the chart's asset in dollars: the axis keeps prices.
    expect(page.engines[0]?.frame().scale?.mode).toBe('regular');
    const krakenReq = server.waiting().find((req) => req.query.source === 'kraken');
    expect(krakenReq?.query.symbol).toBe('BTC/USDT');
    krakenReq?.answer(pageOf(bars(0, 200), true));
    await settle();
    const [entry] = page.engines[0]?.overlayLegend() ?? [];
    expect(entry?.state).toBe('drawn');

    // The strip over the chart says which market, on which exchange, at what price.
    const strip = document.querySelector('section[aria-label="Compared markets"]');
    const last = entry?.lastPrice ?? Number.NaN;
    expect(strip?.textContent).toContain('BTC/USDT');
    expect(strip?.textContent).toContain('Kraken');
    expect(strip?.textContent).toContain(formatPrice(PRICE_FORMAT_AUTO, last));

    // Same % rebases it and puts the axis on Percent; Price puts both back.
    await choose(selectLabelled('Scale for BTC/USDT'), 'main');
    expect(page.engines[0]?.frame().scale?.mode).toBe('percent');
    await choose(selectLabelled('Scale for BTC/USDT'), 'price');
    expect(page.engines[0]?.frame().scale?.mode).toBe('regular');
    await choose(selectLabelled('Scale for BTC/USDT'), 'own');
    expect(page.engines[0]?.frame().scale?.mode).toBe('regular');
    await choose(selectLabelled('Scale for BTC/USDT'), 'price');

    await pressKey({ key: 'Escape' });
    await flushSave(page.timers);
    expect(server.layouts[0]?.charts[0]?.overlays[0]?.scale).toEqual({ kind: 'price' });
    expect(server.layouts[0]?.charts[0]?.scaleMode).toBe('regular');
  });

  it('another asset is compared as a change, on a Percent axis', async () => {
    const server = new ChartServer();
    server.layouts = [
      savedLayout('l-cmp', 'Compare Desk', [
        createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
      ]),
    ];
    const page = await renderLayoutPage({ server });
    await click(button('Compare markets'));
    await settle();
    await type(
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Compare symbol"]',
      ) as HTMLInputElement,
      'ETHUSDT',
    );
    await click(button('Add'));
    await settle();
    expect(selectLabelled('Scale for ETHUSDT').value).toBe('main');
    expect(page.engines[0]?.frame().scale?.mode).toBe('percent');
    // Moving the only rebased line to its own scale gives the axis its prices back.
    await choose(selectLabelled('Scale for ETHUSDT'), 'own');
    expect(page.engines[0]?.frame().scale?.mode).toBe('regular');
  });

  it('the Astra review, finding 7: says which compared market failed, has no history or stopped, with a retry', async () => {
    let list = addOverlay([], BTC, ETH).overlays;
    list = addOverlay(list, BTC, SOL).overlays;
    list = addOverlay(list, BTC, ADA).overlays;
    const server = new ChartServer();
    server.layouts = [
      savedLayout('l-cmp', 'Compare Desk', [
        {
          ...createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
          overlays: list,
        },
      ]),
    ];
    const page = await renderLayoutPage({ server, answerCandles: false });
    const asked = (symbol: string) => server.waiting().find((req) => req.query.symbol === symbol);
    asked('BTCUSDT')?.answer(pageOf(bars(0, 200), true));
    asked('ETHUSDT')?.fail('provider_unavailable', 'Binance is down');
    asked('SOLUSDT')?.answer(pageOf([], true));
    asked('ADAUSDT')?.answer(pageOf(bars(0, 200), true));
    await settle();
    const subscription = FakeWebSocket.last().sent.find(
      (message) =>
        (message as { type?: string }).type === 'subscribe_bars' &&
        (message as { market?: { symbol?: string } }).market?.symbol === 'ADAUSDT',
    ) as { id: string } | undefined;
    await act(async () =>
      FakeWebSocket.last().receive({
        type: 'subscription_error',
        id: subscription?.id,
        code: 'provider_region_blocked',
        message: 'Binance refuses this server’s region',
      }),
    );
    await settle();

    /** The strip's chip of `symbol`, in English or in Spanish. */
    const chip = (symbol: string) =>
      [
        ...document.querySelectorAll(
          `section[aria-label="Compared markets"] > div, section[aria-label="${es.layout.compare.stripLabel}"] > div`,
        ),
      ].find((each) => each.textContent?.includes(symbol));
    const ada = page.engines[0]?.overlayLegend()[2]?.lastPrice ?? Number.NaN;
    expect(chip('ETHUSDT')?.textContent).toContain('Didn’t load');
    expect(chip('ETHUSDT')?.textContent).not.toContain('Loading…');
    expect(chip('SOLUSDT')?.textContent).toContain('No history');
    // The price it had is still shown, and said to be no longer live.
    expect(chip('ADAUSDT')?.textContent).toContain(formatPrice(PRICE_FORMAT_AUTO, ada));
    expect(chip('ADAUSDT')?.textContent).toContain('Not live');
    expect(document.querySelector('button[aria-label="Load SOLUSDT again"]')).toBeNull();

    // The Compare menu says the same of each, with the same retry.
    await click(button('Compare markets'));
    await settle();
    const menu = document.querySelector<HTMLElement>('[role="dialog"]');
    if (menu === null) throw new Error('The Compare menu did not open.');
    expect(menu.textContent).toContain('Binance · Didn’t load');
    expect(menu.textContent).toContain('Binance · No history');
    expect(menu.textContent).toContain('Binance · Not live');

    // Each retry is the feed's own: the first page again, or the subscription and the bars missed.
    await click(button('Load ETHUSDT again', menu));
    await pressKey({ key: 'Escape' });
    asked('ETHUSDT')?.answer(pageOf(bars(0, 200), true));
    await settle();
    expect(chip('ETHUSDT')?.textContent).not.toContain('Didn’t load');
    await click(button('Load ADAUSDT again'));
    expect(FakeWebSocket.last().sent.at(-1)).toMatchObject({
      type: 'subscribe_bars',
      market: { symbol: 'ADAUSDT' },
    });
    expect(asked('ADAUSDT')?.query.from).toBe(String(bars(199, 200)[0]?.openTime));
    expect(chip('ADAUSDT')?.textContent).not.toContain('Not live');

    // A market's reasons are in the language the page shows, as the chart's own are.
    await act(async () => useAppStore.getState().setLanguage('es'));
    await until(() => document.documentElement.lang === 'es');
    asked('ADAUSDT')?.fail('provider_unavailable', 'Binance is down');
    await settle();
    const missing = chip('ADAUSDT')?.querySelector('span[title]');
    expect(missing?.textContent).toBe(`· ${es.layout.compare.legend.gap}`);
    expect(missing?.getAttribute('title')).toBe(es.errors.codes.provider_unavailable);
    await act(async () => useAppStore.getState().setLanguage('auto'));
  });
});

describe('chart headers in a grid', () => {
  it('name each chart’s exchange beside its market', async () => {
    const server = new ChartServer();
    const krakenBtc = { source: 'kraken', symbol: 'BTC/USDT' } as const;
    server.layouts = [
      savedLayout(
        'l-two',
        'Two',
        [
          createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
          createChartConfig('c2', { market: krakenBtc, timeframe: '4h', chartType: 'candles' }),
        ],
        { grid: { columns: [['c1'], ['c2']] } },
      ),
    ];
    await renderLayoutPage({ server });
    const first = document.querySelector('section[data-chart-id="c1"]');
    const second = document.querySelector('section[data-chart-id="c2"]');
    expect(first?.getAttribute('aria-label')).toBe('Chart 1: BTCUSDT on Binance, 1h');
    expect(second?.getAttribute('aria-label')).toBe('Chart 2: BTC/USDT on Kraken, 4h');
    const spans = (cell: Element | null) =>
      [
        ...(cell?.querySelector('button[aria-current], button')?.querySelectorAll('span') ?? []),
      ].map((span) => span.textContent);
    expect(spans(first)).toEqual(['BTCUSDT', 'Binance', '1h']);
    expect(spans(second)).toEqual(['BTC/USDT', 'Kraken', '4h']);
  });

  const cell = (id: string) => document.querySelector(`section[data-chart-id="${id}"]`);
  const removeButtons = () => document.querySelectorAll('section button[title="Remove chart"]');
  const framed = () =>
    [...document.querySelectorAll('[data-active-frame]')].map((frame) =>
      frame.closest('section')?.getAttribute('data-chart-id'),
    );
  const menuRow = (role: string, name: string) =>
    [...document.querySelectorAll(`[role="${role}"]`)].find((row) => row.textContent === name);
  const pair = () =>
    savedLayout(
      'l-two',
      'Two',
      [
        createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
        createChartConfig('c2', { market: ETH, timeframe: '4h', chartType: 'candles' }),
      ],
      { grid: { columns: [['c1'], ['c2']] } },
    );

  it('are there by default, and the grid’s menu hides them all, saved, and brings them back', async () => {
    const server = new ChartServer();
    server.layouts = [pair()];
    await renderLayoutPage({ server });
    expect(removeButtons()).toHaveLength(2);
    expect(framed()).toEqual([]);

    await openMenu(button('Chart grid: 2 charts'));
    expect(menuRow('menuitem', 'Remove chart')).toBeUndefined();
    const titles = menuRow('menuitemcheckbox', 'Chart titles');
    expect(titles?.getAttribute('aria-checked')).toBe('true');
    // At once, before the server has answered.
    let answer = () => {};
    server.settingsHeld = new Promise((resolve) => {
      answer = resolve;
    });
    await click(titles as HTMLElement);
    await settle();
    expect(removeButtons()).toHaveLength(0);
    answer();
    await settle();
    expect(server.settings).toEqual({ chartTitles: false });
    expect(removeButtons()).toHaveLength(0);
    // The chart the toolbar acts on still stands out, and each keeps its name for a screen reader.
    expect(framed()).toEqual(['c1']);
    expect(cell('c2')?.getAttribute('aria-label')).toBe('Chart 2: ETHUSDT on Binance, 4h');

    // The menu stays open, as a switch's does.
    await click(menuRow('menuitemcheckbox', 'Chart titles') as HTMLElement);
    await settle();
    expect(server.settings).toEqual({ chartTitles: true });
    expect(removeButtons()).toHaveLength(2);
    expect(framed()).toEqual([]);
  });

  it('once hidden, the grid’s menu removes the active chart, and one chart needs no frame', async () => {
    const server = new ChartServer();
    server.settings = { chartTitles: false };
    server.layouts = [pair()];
    await renderLayoutPage({ server });
    expect(removeButtons()).toHaveLength(0);
    await act(async () => {
      cell('c2')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(framed()).toEqual(['c2']);

    await openMenu(button('Chart grid: 2 charts'));
    await click(menuRow('menuitem', 'Remove chart') as HTMLElement);
    await settle();
    expect(cell('c2')).toBeNull();
    expect(cell('c1')).not.toBeNull();
    expect(framed()).toEqual([]);
    await openMenu(button('Chart grid: 1 chart'));
    expect(menuRow('menuitemcheckbox', 'Chart titles')).toBeUndefined();
    expect(menuRow('menuitem', 'Remove chart')).toBeUndefined();
  });
});

describe('legacy localStorage Pine instance migration', () => {
  it('takes md.chart.pineInstances into the first layout once and never writes it back', async () => {
    const legacy = [sampleScript('leg-1', 'Legacy EMA')];
    localStorage.setItem(INSTANCES_STORAGE_KEY, JSON.stringify(legacy));

    const server = new ChartServer();
    const page = await renderLayoutPage({ server, withPine: true });

    // First layout on the server received the legacy instance.
    expect(server.layouts).toHaveLength(1);
    expect(server.layouts[0]?.charts[0]?.pineInstances.map((p) => p.id)).toEqual(['leg-1']);

    // Remove the indicator, save, and reload against the SAME server: legacy list is NOT re-imported!
    await click(button('Remove Legacy EMA'));
    await settle();
    await flushSave(page.timers);
    expect(server.layouts[0]?.charts[0]?.pineInstances).toEqual([]);
    // localStorage was NOT overwritten by the removal.
    expect(JSON.parse(localStorage.getItem(INSTANCES_STORAGE_KEY) ?? '[]')).toEqual(legacy);

    page.unmount();
    FakeWebSocket.reset();
    reloadIndicators();
    localStorage.removeItem(ACTIVE_LAYOUT_STORAGE_KEY);

    await renderLayoutPage({ server, withPine: true });
    expect(useIndicatorsStore.getState().instances).toEqual([]);
  });
});

describe('drawings in a grid', () => {
  it('shows an inactive cell’s saved drawings once the page loads, without a click', async () => {
    const server = new DrawingServer();
    const level = {
      id: 'level',
      tool: 'horizontal_line',
      anchors: [{ time: START + 5 * HOUR, price: 150 }],
    } as const;
    server.sets.set('BINANCE:ETHUSDT', { market: ETH, revision: 1, drawings: [level] });
    server.layouts = [
      savedLayout(
        'l-grid',
        'Grid',
        [
          createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
          createChartConfig('c2', { market: ETH, timeframe: '1h', chartType: 'candles' }),
          createChartConfig('c3', { market: SOL, timeframe: '1h', chartType: 'candles' }),
          createChartConfig('c4', { market: ADA, timeframe: '1h', chartType: 'candles' }),
        ],
        {
          grid: {
            columns: [
              ['c1', 'c2'],
              ['c3', 'c4'],
            ],
          },
        },
      ),
    ];
    const page = await renderLayoutPage({ server, useRigs: true });
    const of = (market: { readonly symbol: string }) =>
      page.rigs.find((rig) => rig.frame().market?.market.symbol === market.symbol);
    expect(document.querySelector('[data-chart-id="c2"]')?.getAttribute('data-active')).toBe(
      'false',
    );
    await until(() => (of(ETH)?.frame().drawings.list.length ?? 0) > 0);
    expect(
      of(ETH)
        ?.frame()
        .drawings.list.map((each) => each.id),
    ).toEqual(['level']);
    expect(of(SOL)?.frame().drawings.list).toEqual([]);
  });
});

describe('undo and redo in a grid: one order for the layout and the drawings', () => {
  const level = {
    id: 'level',
    tool: 'horizontal_line',
    anchors: [{ time: START + 5 * HOUR, price: 150 }],
  } as const;

  /** A 2×2 grid, BTCUSDT's level saved: c1 BTCUSDT, c2 ETHUSDT, c3 `third`, c4 ADAUSDT. */
  async function gridWithLevel(third: typeof SOL | typeof BTC = SOL) {
    const server = new DrawingServer();
    server.sets.set('BINANCE:BTCUSDT', { market: BTC, revision: 1, drawings: [level] });
    server.layouts = [
      savedLayout(
        'l-grid',
        'Grid',
        [
          createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
          createChartConfig('c2', { market: ETH, timeframe: '1h', chartType: 'candles' }),
          createChartConfig('c3', { market: third, timeframe: '1h', chartType: 'candles' }),
          createChartConfig('c4', { market: ADA, timeframe: '1h', chartType: 'candles' }),
        ],
        {
          grid: {
            columns: [
              ['c1', 'c2'],
              ['c3', 'c4'],
            ],
          },
          linking: { symbol: false, interval: false, crosshair: true },
        },
      ),
    ];
    const page = await renderLayoutPage({ server, useRigs: true });
    const rigOf = (id: string) => {
      const cell = document.querySelector(`section[data-chart-id="${id}"]`);
      const rig = page.rigs.findLast((each) => {
        const host = page.rigHosts.get(each);
        if (host === undefined) return false;
        return host.isConnected && cell?.contains(host) === true;
      });
      if (rig === undefined) throw new Error(`No chart in cell ${id}.`);
      return rig;
    };
    const levels = (id: string) =>
      rigOf(id)
        .frame()
        .drawings.list.map((each) => each.id);
    const marketOf = (id: string) => rigOf(id).frame().market?.market;
    const isActive = (id: string) =>
      document.querySelector(`section[data-chart-id="${id}"]`)?.getAttribute('data-active') ===
      'true';
    const activate = async (id: string) => {
      await click(
        document.querySelector<HTMLElement>(`section[data-chart-id="${id}"] button`) as HTMLElement,
      );
      await settle();
    };
    await until(() => levels('c1').length > 0);
    return { page, server, levels, marketOf, isActive, activate, rigOf };
  }

  /** Changes the active chart's market, as a pick in the symbol picker does. */
  async function chart(page: { readonly router: { navigate(to: string): Promise<void> } }) {
    await act(async () => {
      await page.router.navigate('/chart?source=binance&symbol=XRPUSDT&timeframe=1h&type=candles');
    });
    await settle();
  }

  /** Deletes the level on the active chart: picked, then the Delete key. */
  async function deleteLevel(rig: Rig) {
    await act(async () => rig.engine.selectDrawings(['level']));
    await settle(2);
    await pressKey({ key: 'Delete', code: 'Delete' });
  }

  it('takes back a deleted line before an earlier market change, by tap, and redoes in order', async () => {
    const grid = await gridWithLevel();
    // A chart's market changes (ETHUSDT to XRPUSDT), then the level is deleted on another.
    await grid.activate('c2');
    await chart(grid.page);
    await grid.page.answerAllCandles();
    expect(grid.marketOf('c2')).toEqual(XRP);
    await grid.activate('c1');
    await until(() => grid.levels('c1').length > 0);
    await deleteLevel(grid.rigOf('c1'));
    expect(grid.levels('c1')).toEqual([]);

    // Undo puts the line back; the market change stays.
    expect(button('Undo').title).toBe('Undo Edit drawings (Ctrl+Z)');
    await click(button('Undo'));
    await settle(2);
    expect(grid.levels('c1')).toEqual(['level']);
    expect(grid.marketOf('c2')).toEqual(XRP);

    // The next Undo takes back the market change.
    expect(button('Undo').title).toBe('Undo Change market (Ctrl+Z)');
    await click(button('Undo'));
    await settle();
    await grid.page.answerAllCandles();
    expect(grid.marketOf('c2')).toEqual(ETH);
    expect(grid.levels('c1')).toEqual(['level']);
    expect(button('Undo').disabled).toBe(true);

    // Redo goes forward in the same order: the market, then the deletion.
    await click(button('Redo'));
    await settle();
    await grid.page.answerAllCandles();
    expect(grid.marketOf('c2')).toEqual(XRP);
    expect(grid.levels('c1')).toEqual(['level']);
    await click(button('Redo'));
    await settle(2);
    await until(() => grid.levels('c1').length === 0);
    expect(button('Redo').disabled).toBe(true);

    // A new change after an undo ends the redo line of both.
    await click(button('Undo'));
    await settle(2);
    await click(button('Undo'));
    await settle();
    await grid.page.answerAllCandles();
    expect(grid.levels('c1')).toEqual(['level']);
    expect(grid.marketOf('c2')).toEqual(ETH);
    expect(button('Redo').disabled).toBe(false);
    await click(
      document.querySelector<HTMLButtonElement>(
        'button[aria-label^="Timeframe:"]',
      ) as HTMLButtonElement,
    );
    await click(button('4h'));
    await settle();
    await grid.page.answerAllCandles();
    expect(button('Redo').disabled).toBe(true);
  });

  it('takes back a line deleted on a chart that is no longer active, on that chart', async () => {
    const grid = await gridWithLevel();
    expect(grid.isActive('c1')).toBe(true);
    await deleteLevel(grid.rigOf('c1'));
    expect(grid.levels('c1')).toEqual([]);

    // Another chart is picked: the deletion is still the newest change.
    await grid.activate('c4');
    expect(grid.isActive('c4')).toBe(true);
    expect(button('Undo').title).toBe('Undo Edit drawings (Ctrl+Z)');
    await click(button('Undo'));
    await settle(2);
    expect(grid.isActive('c1')).toBe(true);
    await until(() => grid.levels('c1').length > 0);
    expect(grid.levels('c1')).toEqual(['level']);
    expect(button('Undo').disabled).toBe(true);

    // Redo deletes it again, from the chart it was deleted on.
    await grid.activate('c3');
    await pressKey({ key: 'y', code: 'KeyY', ctrlKey: true });
    expect(grid.isActive('c1')).toBe(true);
    await until(() => grid.levels('c1').length === 0);
    await act(async () => grid.page.timers.advance(1_000));
    await settle(2);
    expect(grid.server.sets.get('BINANCE:BTCUSDT')?.drawings).toEqual([]);
  });

  it('stays on the active chart when another shows the same market too', async () => {
    const grid = await gridWithLevel(BTC);
    await grid.activate('c3');
    await until(() => grid.levels('c3').length > 0);
    await deleteLevel(grid.rigOf('c3'));
    await click(button('Undo'));
    await settle(2);
    expect(grid.isActive('c3')).toBe(true);
    expect(grid.levels('c3')).toEqual(['level']);
  });

  it('drops a drawing step whose market no chart shows any more', async () => {
    const grid = await gridWithLevel();
    await deleteLevel(grid.rigOf('c1'));
    // Another tab charts XRPUSDT in c1; a change here then reloads the layout, its steps gone.
    grid.server.writeLayoutElsewhere('l-grid', (layout) => ({
      ...layout,
      charts: layout.charts.map((c) => (c.id === 'c1' ? { ...c, market: XRP } : c)),
    }));
    await click(
      document.querySelector<HTMLButtonElement>(
        'button[aria-label^="Timeframe:"]',
      ) as HTMLButtonElement,
    );
    await click(button('4h'));
    await flushSave(grid.page.timers);
    await grid.page.answerAllCandles();
    expect(hasText(/changed elsewhere, so it was reloaded/i)).toBe(true);
    expect(grid.marketOf('c1')).toEqual(XRP);

    // The deletion was on BTCUSDT, which no chart shows: Undo drops it and finds nothing else.
    expect(button('Undo').disabled).toBe(false);
    await click(button('Undo'));
    await settle(2);
    expect(button('Undo').disabled).toBe(true);
    expect(grid.marketOf('c1')).toEqual(XRP);
    expect(grid.isActive('c1')).toBe(true);
  });
});

describe('phone viewport', () => {
  it('shows one chart at a time on a phone and switches charts by tap', async () => {
    viewport(390);
    const server = new ChartServer();
    server.layouts = [
      savedLayout(
        'l-phone',
        'Mobile',
        [
          createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
          createChartConfig('c2', { market: ETH, timeframe: '4h', chartType: 'candles' }),
          createChartConfig('c3', { market: SOL, timeframe: '15m', chartType: 'candles' }),
        ],
        {
          grid: { columns: [['c1'], ['c2'], ['c3']] },
          linking: { symbol: false, interval: false, crosshair: true },
        },
      ),
    ];

    const page = await renderLayoutPage({ server });
    // Only 1 chart canvas is mounted at a time on a phone.
    expect(document.querySelectorAll('[aria-roledescription="chart"]')).toHaveLength(1);
    expect(page.engines.at(-1)?.frame().market).toEqual({ market: BTC, timeframe: '1h' });

    // Tap the 2nd chart tab in the phone switcher.
    await click(button('Chart 2: ETHUSDT on Binance, 4h'));
    await settle();
    await page.answerAllCandles();
    expect(document.querySelectorAll('[aria-roledescription="chart"]')).toHaveLength(1);
    expect(page.engines.at(-1)?.frame().market).toEqual({ market: ETH, timeframe: '4h' });

    // Tap the 3rd chart tab.
    await click(button('Chart 3: SOLUSDT on Binance, 15m'));
    await settle();
    await page.answerAllCandles();
    expect(document.querySelectorAll('[aria-roledescription="chart"]')).toHaveLength(1);
    expect(page.engines.at(-1)?.frame().market).toEqual({ market: SOL, timeframe: '15m' });
  });
});

describe('layout load failure recovery', () => {
  it('shows an error state when layouts fail to load and recovers on Try again', async () => {
    const server = new ChartServer();
    server.failLayouts.list = 'storage_unavailable';
    const timers = new FakeTimers();
    const engines: ChartEngine[] = [];
    const seams = {
      createChart: (_host: HTMLElement, options: ChartOptions) => {
        const engine = testEngine({ palette: options.palette });
        engines.push(engine);
        return engine;
      },
      now: () => START,
      timer: timers.timer,
    };
    renderApp({ server, path: '/chart', features: [chartFeature(seams)], timers });
    await until(() => hasText('Your layouts didn’t load'));
    expect(byText('Your layouts didn’t load')).toBeDefined();

    server.failLayouts.list = undefined;
    server.layouts = [
      {
        id: 'l-ok',
        name: 'Recovered',
        revision: 0,
        createdAt: 1,
        updatedAt: 1,
        ...createDefaultLayoutContent('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
      },
    ];
    await click(button('Try again'));
    await until(() => engines.length > 0);
    expect(button('Layout: Recovered')).toBeDefined();
  });
});

describe('the Astra review, finding 2: a failed save keeps the edit across a layout change', () => {
  it('keeps the edited layout open, says why in the banner and the dialog, and goes on after a retry', async () => {
    const server = new ChartServer();
    server.layouts = [
      { ...savedLayout('l-1', 'Main'), updatedAt: 2_000 },
      savedLayout('l-2', 'Other', [
        createChartConfig('c2', { market: ETH, timeframe: '15m', chartType: 'bars' }),
      ]),
    ];
    const page = await renderLayoutPage({ server });
    await click(button('Timeframe: One-hour candles'));
    await click(button('4h'));
    await settle();
    server.failLayouts.update = 'storage_unavailable';
    await flushSave(page.timers);
    expect(hasText(/^Your latest layout changes aren’t saved\./)).toBe(true);

    await openMenu(button('Layout: Main'));
    await click(menuRow('Other'));
    await settle();
    const stays =
      '“Main” stays open because its latest changes aren’t saved. Choose Try again to save them, then switch layouts.';
    expect(hasText(stays)).toBe(true);
    expect(button('Layout: Main')).toBeDefined();
    expect(page.engines.at(-1)?.frame().market).toEqual({ market: BTC, timeframe: '4h' });
    expect(button('Undo').disabled).toBe(false);

    await openMenu(button('Layout: Main'));
    await click(menuRow('New layout…'));
    await settle();
    const nameField = byLabel('Layout name');
    await type(nameField, 'Macro Desk');
    await submit(nameField);
    await settle();
    // Said inside the dialog, which covers the page's banner.
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain(
      'No new layout was made because the latest changes to “Main” aren’t saved.',
    );
    expect(server.layouts.map((layout) => layout.name)).toEqual(['Main', 'Other']);
    await click(button('Cancel'));
    await settle();

    server.failLayouts.update = undefined;
    await click(button('Try again'));
    await settle();
    expect(button('Layout saved').disabled).toBe(true);
    await openMenu(button('Layout: Main'));
    await click(menuRow('Other'));
    await settle();
    expect(button('Layout: Other')).toBeDefined();
    expect(server.layouts.find((layout) => layout.id === 'l-1')?.charts[0]?.timeframe).toBe('4h');
  });
});

describe('the second charts review', () => {
  /** Moves the chart as the person does, by a gesture. */
  async function moveByHand(engine: ChartEngine, visible: number, rightOffset: number) {
    await act(async () => {
      engine.moveViewport({ ...engine.viewport, horizontal: { visible, rightOffset } }, 'user');
    });
  }

  it('the Astra review, finding 6: a view saved further back than the first page is reached as older pages come', async () => {
    const server = new ChartServer();
    const saved = {
      ...createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
      viewport: { visibleBars: 60, rightOffset: 1_500 },
    };
    server.layouts = [savedLayout('l-1', 'Desk', [saved])];
    /** Bars before the first page, with a price and a volume a candle can have. */
    const older = (from: number, to: number) =>
      bars(from, to).map((candle) => ({
        ...candle,
        ...{ open: 100, high: 102, low: 99, close: 101, volume: 10 },
      }));
    const page = await renderLayoutPage({ server, answerCandles: false });
    server.only().answer(pageOf(bars(0, 500), false));
    await settle();
    const engine = page.engines.at(-1) as ChartEngine;
    // As far back as the first page goes (20 bars of history left on screen), and the page before
    // it asked for at once.
    expect(engine.getViewport().rightOffset).toBe(480);
    const first = server.only();
    expect(first.query.before).toBe(String(bars(0, 1)[0]?.openTime));
    first.answer(pageOf(older(-1_000, 0), false));
    await settle();
    // On toward the saved place, still at the oldest bars, so the page before those is asked for.
    expect(engine.getViewport().rightOffset).toBe(1_480);
    const second = server.only();
    expect(second.query.before).toBe(String(bars(-1_000, -999)[0]?.openTime));
    second.answer(pageOf(older(-2_000, -1_000), false));
    await settle();
    expect(engine.getViewport()).toEqual({ visibleBars: 60, rightOffset: 1_500 });
    expect(server.waiting()).toHaveLength(0);
    // The app's move, not the person's: nothing is written.
    await act(async () => page.timers.advance(VIEW_SAVE_DELAY * 2));
    await settle();
    expect(server.layoutPuts).toHaveLength(0);
  });

  it('R12: a layout keeps where its chart looks across a reload, and a move is no edit', async () => {
    const server = new ChartServer();
    server.layouts = [savedLayout('l-1', 'Desk')];
    const page = await renderLayoutPage({ server });
    const engine = page.engines.at(-1) as ChartEngine;
    await moveByHand(engine, 60, 30);

    // Nothing to undo, nothing waiting to be saved, and nothing written before the pause.
    expect(button('Undo').disabled).toBe(true);
    expect(hasText('Unsaved changes')).toBe(false);
    await act(async () => page.timers.advance(VIEW_SAVE_DELAY - 1));
    expect(server.layoutPuts).toHaveLength(0);
    await act(async () => page.timers.advance(1));
    await settle();
    expect(server.layoutPuts).toHaveLength(1);
    expect(server.layouts[0]?.charts[0]?.viewport).toEqual({ visibleBars: 60, rightOffset: 30 });
    expect(button('Undo').disabled).toBe(true);

    cleanup();
    FakeWebSocket.reset();
    const again = await renderLayoutPage({ server });
    expect(again.engines.at(-1)?.getViewport()).toEqual({ visibleBars: 60, rightOffset: 30 });
  });

  it('R12: a chart that loads and ticks writes no view; one moved just before the page goes is', async () => {
    const server = new ChartServer();
    server.layouts = [savedLayout('l-1', 'Desk')];
    const page = await renderLayoutPage({ server });
    await page.answerAllCandles(300);
    await act(async () => page.timers.advance(VIEW_SAVE_DELAY * 3));
    await settle();
    // The data's own moves are not the person's.
    expect(server.layoutPuts).toHaveLength(0);

    await moveByHand(page.engines.at(-1) as ChartEngine, 70, 4);
    cleanup();
    await settle();
    expect(server.layouts[0]?.charts[0]?.viewport).toEqual({ visibleBars: 70, rightOffset: 4 });
  });

  it('R12: a new timeframe keeps the bars across the chart and starts at the newest', async () => {
    const server = new ChartServer();
    server.layouts = [savedLayout('l-1', 'Desk')];
    const page = await renderLayoutPage({ server });
    await moveByHand(page.engines.at(-1) as ChartEngine, 60, 30);

    await click(button('Timeframe: One-hour candles'));
    await click(button('4h'));
    await page.answerAllCandles();
    expect(page.engines.at(-1)?.frame().market?.timeframe).toBe('4h');
    expect(page.engines.at(-1)?.getViewport()).toEqual({ visibleBars: 60 });
    await flushSave(page.timers);
    expect(server.layouts[0]?.charts[0]?.viewport).toEqual({ visibleBars: 60 });
  });

  it('R12: a view moved just before a layout switch is kept', async () => {
    const server = new ChartServer();
    server.layouts = [
      { ...savedLayout('l-1', 'Swing'), updatedAt: 2_000 },
      savedLayout('l-2', 'Scalp', [
        createChartConfig('c2', { market: ETH, timeframe: '15m', chartType: 'candles' }),
      ]),
    ];
    const page = await renderLayoutPage({ server });
    await moveByHand(page.engines.at(-1) as ChartEngine, 80, 12);
    await openMenu(button('Layout: Swing'));
    await click(menuRow('Scalp'));
    await settle();
    expect(server.layouts.find((each) => each.id === 'l-1')?.charts[0]?.viewport).toEqual({
      visibleBars: 80,
      rightOffset: 12,
    });
  });

  it('R12: a view written while another tab saved the layout is written again over it, unsaid', async () => {
    const server = new ChartServer();
    server.layouts = [savedLayout('l-1', 'Desk')];
    const page = await renderLayoutPage({ server });
    // Another tab wrote the layout as it was: the revision moved, nothing else did.
    server.writeLayoutElsewhere('l-1', (layout) => layout);
    await moveByHand(page.engines.at(-1) as ChartEngine, 90, 5);
    await act(async () => page.timers.advance(VIEW_SAVE_DELAY));
    await settle();
    expect(server.layouts[0]?.revision).toBe(2);
    expect(server.layouts[0]?.charts[0]?.viewport).toEqual({ visibleBars: 90, rightOffset: 5 });
    expect(hasText('This layout changed elsewhere, so it was reloaded.')).toBe(false);
  });

  it('R12: the chart settings change the chart at once, save as they change, and undo as one', async () => {
    const server = new ChartServer();
    server.layouts = [savedLayout('l-1', 'Desk')];
    const page = await renderLayoutPage({ server });
    const engine = (): ChartEngine => page.engines.at(-1) as ChartEngine;
    await click(button('Chart settings'));
    await settle();
    expect(hasText('Chart settings')).toBe(true);

    await click(switchControl('Wick'));
    expect(engine().frame().style).toEqual(drawn({ candles: { wick: false } }));
    await click(button('Canvas'));
    await click(switchControl('Vertical lines'));
    expect(engine().frame().theme.verticalGrid).toBeNull();
    await flushSave(page.timers);
    expect(server.layouts[0]?.charts[0]?.style).toEqual({ candles: { wick: false } });
    expect(server.layouts[0]?.charts[0]?.canvas).toEqual({ verticalGrid: { visible: false } });

    // The two changes of one opening are one step back.
    await click(button('Undo'));
    await settle();
    expect(engine().frame().style).toEqual(drawn({}));
    expect(engine().frame().theme.verticalGrid).not.toBeNull();
    expect(button('Undo').disabled).toBe(true);
    await click(button('Redo'));
    await flushSave(page.timers);

    cleanup();
    FakeWebSocket.reset();
    const again = await renderLayoutPage({ server });
    expect(again.engines.at(-1)?.frame().style).toEqual(drawn({ candles: { wick: false } }));
    expect(again.engines.at(-1)?.frame().theme.verticalGrid).toBeNull();
  });

  it('R12: a Renko brick size typed in builds the chart’s bricks from it', async () => {
    const server = new ChartServer();
    server.layouts = [
      savedLayout('l-1', 'Desk', [
        createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'renko' }),
      ]),
    ];
    const page = await renderLayoutPage({ server });
    const engine = (): ChartEngine => page.engines.at(-1) as ChartEngine;
    await click(button('Chart settings'));
    await settle();
    await click(button('Traditional'));
    await type(byLabel('Box size, in price'), '5');
    expect(engine().frame().style).toEqual(
      drawn({ renko: { size: { method: 'traditional', amount: 5 } } }),
    );
    // The bars climb one a bar from 101 to 300: bricks of five from the first close.
    const closes = [
      ...engine()
        .frame()
        .bars.filter((_, at) => at % 7 === 5),
    ];
    expect(closes.slice(0, 3)).toEqual([106, 111, 116]);
    await type(byLabel('Box size, in price'), 'five');
    expect(hasText('Type a price above 0.')).toBe(true);
    expect(engine().frame().style).toEqual(
      drawn({ renko: { size: { method: 'traditional', amount: 5 } } }),
    );
  });
});

describe('the second charts review: R17', () => {
  it('R17: a chart moved to a day’s rate takes its scripts’ outputs and chips off at once', async () => {
    const server = new ChartServer();
    server.layouts = [
      savedLayout('l-1', 'Desk', [
        {
          ...createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
          pineInstances: [sampleScript('p', 'Bands')],
        },
      ]),
    ];
    const page = await renderLayoutPage({ server, withPine: true });
    const engine = (): ChartEngine => page.engines.at(-1) as ChartEngine;
    await until(() => engine().frame().pine.length === 1);
    expect(button('Remove Bands')).toBeDefined();

    await act(async () => {
      await page.router.navigate(
        '/chart?source=frankfurter&symbol=USD%2FCOP&timeframe=1D&type=line',
      );
    });
    await settle();
    // A day's rate takes no scripts: nothing of BTC's runs on it, nor says it does.
    expect(engine().frame().market?.market).toEqual({ source: 'frankfurter', symbol: 'USD/COP' });
    expect(engine().frame().pine).toEqual([]);
    expect(document.querySelector('[aria-label="Indicators on the chart"]')).toBeNull();
    await page.answerAllCandles();
    expect(engine().frame().pine).toEqual([]);
    expect(document.querySelector('[aria-label="Indicators on the chart"]')).toBeNull();
    // The scripts stay the chart's, for a market that takes them.
    await flushSave(page.timers);
    expect(server.layouts[0]?.charts[0]?.pineInstances.map((each) => each.id)).toEqual(['p']);
  });
});
