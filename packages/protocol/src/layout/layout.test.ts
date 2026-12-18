import { describe, expect, it } from 'vitest';
import {
  type ChartConfig,
  CompareOverlay,
  CreateLayoutBody,
  DEFAULT_LAYOUT_LINKING,
  DEFAULT_TIME_SYNC,
  DuplicateLayoutBody,
  Layout,
  LayoutContent,
  LayoutName,
  LayoutSummary,
  MAX_CHARTS_PER_LAYOUT,
  PineInstanceConfig,
  UpdateLayoutBody,
} from './index.ts';

const roundTrip = <T>(value: T): unknown => JSON.parse(JSON.stringify(value));

const rsi = {
  id: 'rsi-1',
  script: { kind: 'bundled', id: 'relative-strength-index' },
  name: 'Relative Strength Index',
  source: '//@version=6\nindicator("RSI")\nplot(ta.rsi(close, input.int(14, "Length")))\n',
  inputs: { length: { kind: 'int', value: 21 } },
  visible: true,
  styleOverrides: { 'plot.0.color': 'FF9800FF', 'plot.0.width': '2' },
  visualOrder: 'script',
  paneCollapsed: false,
} satisfies PineInstanceConfig;

const bands = {
  id: 'bands-2',
  script: { kind: 'library', id: 'scr_8f3a' },
  name: 'My bands',
  source: '//@version=6\nindicator("Bands", overlay = true)\nplot(ta.sma(close, 20))\n',
  inputs: {
    mult: { kind: 'float', value: 2.5 },
    filled: { kind: 'bool', value: false },
    tint: { kind: 'color', value: 0x2962ff80 },
    src: { kind: 'source', value: 'hlc3' },
    mode: { kind: 'string', value: 'EMA' },
  },
  visible: false,
  styleOverrides: { 'fill.0.visible': 'false' },
  visualOrder: 'behind',
  paneCollapsed: true,
} satisfies PineInstanceConfig;

const ethOverlay = {
  id: 'o1',
  market: { source: 'binance', symbol: 'ETHUSDT' },
  visible: true,
  color: 0x2962ffff,
  width: 1.5,
  dash: 'solid',
  source: 'close',
  scale: { kind: 'main' },
  showLabel: true,
} satisfies CompareOverlay;

const pepeOverlay = {
  id: 'o2',
  market: { source: 'dex_screener', symbol: 'eth:0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640' },
  title: 'PEPE/WETH',
  visible: false,
  color: 0xff9800ff,
  width: 2,
  dash: 'dashed',
  source: 'hlc3',
  // Its own scale, as the group it started.
  scale: { kind: 'own', group: 'o2' },
  showLabel: false,
} satisfies CompareOverlay;

const btc = {
  id: 'c1',
  market: { source: 'binance', symbol: 'BTCUSDT' },
  timeframe: '1h',
  chartType: 'candles',
  style: { bullish: 0x26a69aff, candles: { wick: false } },
  canvas: { watermark: { mode: 'symbol' }, margins: { right: 4 } },
  // Percent: the axis compares the chart with its overlay.
  scaleMode: 'percent',
  viewport: {
    visibleBars: 200,
    rightOffset: 35.25,
    priceRange: { minimum: 60_000, maximum: 70_000 },
  },
  pineInstances: [rsi, bands],
  overlays: [ethOverlay, pepeOverlay],
} satisfies ChartConfig;

const eth = {
  id: 'c2',
  market: { source: 'coinbase', symbol: 'ETH-USD' },
  title: 'Ether',
  timeframe: '1h',
  chartType: 'heikin_ashi',
  scaleMode: 'logarithmic',
  viewport: { visibleBars: 300 },
  pineInstances: [],
  overlays: [],
} satisfies ChartConfig;

const twoCharts = {
  id: 'lay_01',
  name: 'BTC and ETH',
  revision: 3,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_360_000,
  grid: { columns: [['c1'], ['c2']] },
  charts: [btc, eth],
  linking: DEFAULT_LAYOUT_LINKING,
  timeSync: DEFAULT_TIME_SYNC,
  autosave: true,
} satisfies Layout;

/** `twoCharts`' content with some parts replaced. */
const content = (parts: Partial<LayoutContent> = {}): LayoutContent => ({
  grid: twoCharts.grid,
  charts: twoCharts.charts,
  linking: twoCharts.linking,
  timeSync: twoCharts.timeSync,
  autosave: twoCharts.autosave,
  ...parts,
});

const refused = (parts: Partial<LayoutContent>): boolean =>
  !LayoutContent.safeParse(content(parts)).success;

describe('layout', () => {
  it('round-trips two charts with scripts, compared markets and a manual price range', () => {
    expect(Layout.parse(roundTrip(twoCharts))).toEqual(twoCharts);
    expect(LayoutContent.parse(roundTrip(content()))).toEqual(content());
  });

  it('holds no chart at all, as a blank tab does', () => {
    const blank = content({ grid: { columns: [] }, charts: [] });
    expect(LayoutContent.parse(blank)).toEqual(blank);
  });

  it('lays charts out as stacks in columns, listed column by column', () => {
    const third: ChartConfig = {
      ...eth,
      id: 'c3',
      market: { source: 'kraken', symbol: 'XBT/USD' },
    };
    const stacked = content({
      grid: { columns: [['c1', 'c2'], ['c3']] },
      charts: [btc, eth, third],
    });
    expect(LayoutContent.safeParse(stacked).success).toBe(true);
    // The same charts, listed out of grid order.
    expect(refused({ grid: { columns: [['c1'], ['c2', 'c3']] }, charts: [btc, third, eth] })).toBe(
      true,
    );
  });

  it('refuses a grid that does not place every chart exactly once', () => {
    expect(refused({ grid: { columns: [['c1']] } })).toBe(true);
    expect(refused({ grid: { columns: [['c1'], ['c2'], ['c1']] } })).toBe(true);
    expect(refused({ grid: { columns: [['c1'], ['c2', 'c9']] } })).toBe(true);
    expect(refused({ grid: { columns: [['c1'], [], ['c2']] } })).toBe(true);
    expect(refused({ grid: { columns: [['c2'], ['c1']] } })).toBe(true);
  });

  it('refuses two charts with one id', () => {
    expect(
      refused({ grid: { columns: [['c1'], ['c1']] }, charts: [btc, { ...eth, id: 'c1' }] }),
    ).toBe(true);
  });

  it('accepts charts out of step while linked: bringing them in step is the app’s job', () => {
    const daily = { ...eth, timeframe: '1D' };
    expect(refused({ charts: [btc, daily] })).toBe(false);
    const symbolLinked = { ...DEFAULT_LAYOUT_LINKING, symbol: true };
    expect(refused({ linking: symbolLinked })).toBe(false);
  });

  it(`holds at most ${MAX_CHARTS_PER_LAYOUT} charts`, () => {
    const charts = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ ...eth, id: `c${index}` }));
    const grid = (count: number) => ({ columns: charts(count).map((chart) => [chart.id]) });
    expect(refused({ charts: charts(16), grid: grid(16) })).toBe(false);
    expect(refused({ charts: charts(17), grid: grid(17) })).toBe(true);
  });

  it('names a layout with 1 to 48 characters, trimmed, without control characters', () => {
    expect(LayoutName.parse('  Majors  ')).toBe('Majors');
    expect(LayoutName.safeParse('x'.repeat(48)).success).toBe(true);
    for (const name of ['', '   ', 'x'.repeat(49), 'tab\there', 'bell\u0007']) {
      expect(LayoutName.safeParse(name).success, JSON.stringify(name)).toBe(false);
    }
  });

  it('sends a name to create, a revision to update, and an optional name to duplicate', () => {
    const create = { name: 'Majors', ...content() };
    expect(CreateLayoutBody.parse(roundTrip(create))).toEqual(create);
    expect(CreateLayoutBody.safeParse(content()).success).toBe(false);
    const update = { revision: 3, ...content() };
    expect(UpdateLayoutBody.parse(roundTrip(update))).toEqual(update);
    expect(UpdateLayoutBody.safeParse(content()).success).toBe(false);
    expect(UpdateLayoutBody.safeParse({ ...update, grid: { columns: [['c1']] } }).success).toBe(
      false,
    );
    expect(DuplicateLayoutBody.parse({})).toEqual({});
    expect(DuplicateLayoutBody.parse({ name: 'Majors copy' })).toEqual({ name: 'Majors copy' });
  });

  it('summarises a layout for the list', () => {
    const summary = {
      id: twoCharts.id,
      name: twoCharts.name,
      revision: twoCharts.revision,
      createdAt: twoCharts.createdAt,
      updatedAt: twoCharts.updatedAt,
      chartCount: 2,
    };
    expect(LayoutSummary.parse(roundTrip(summary))).toEqual(summary);
  });
});

describe('fields a newer version wrote', () => {
  /** `value` with a field this version does not know. */
  const newer = <T extends object>(value: T) => ({ ...value, newerField: { kept: true } });

  const newerRsi = newer({ ...rsi, script: newer(rsi.script) });
  const newerOverlay = newer({
    ...ethOverlay,
    market: newer(ethOverlay.market),
    scale: newer(ethOverlay.scale),
  });
  const newerBtc = newer({
    ...btc,
    market: newer(btc.market),
    style: newer({
      ...btc.style,
      candles: newer(btc.style.candles),
      renko: newer({ size: newer({ amount: 25 }) }),
    }),
    canvas: newer({
      background: newer({ mode: 'gradient' }),
      crosshair: newer({ width: 2 }),
      watermark: newer(btc.canvas.watermark),
      scales: newer({ textSize: 12 }),
      buttons: newer({ pane: 'always' }),
      margins: newer(btc.canvas.margins),
    }),
    viewport: newer({ ...btc.viewport, priceRange: newer(btc.viewport.priceRange) }),
    pineInstances: [newerRsi, bands],
    overlays: [newerOverlay, pepeOverlay],
  });
  const newerLayout = newer({
    ...twoCharts,
    grid: newer(twoCharts.grid),
    linking: newer(twoCharts.linking),
    timeSync: newer(twoCharts.timeSync),
    charts: [newerBtc, eth],
  });

  it('survive a parse and a write at every level of a layout', () => {
    expect(roundTrip(Layout.parse(roundTrip(newerLayout)))).toEqual(newerLayout);
  });

  it('survive the save of a client that does not know them', () => {
    const update = newer({
      revision: newerLayout.revision,
      grid: newerLayout.grid,
      charts: newerLayout.charts,
      linking: newerLayout.linking,
      timeSync: newerLayout.timeSync,
      autosave: newerLayout.autosave,
    });
    expect(roundTrip(UpdateLayoutBody.parse(roundTrip(update)))).toEqual(update);
    const create = { ...update, name: newerLayout.name };
    expect(roundTrip(CreateLayoutBody.parse(roundTrip(create)))).toEqual(create);
  });

  it('still check the fields this version knows', () => {
    const badRenko = { ...newerBtc, style: { renko: { size: { amount: -1 }, newerField: 1 } } };
    expect(Layout.safeParse({ ...newerLayout, charts: [badRenko, eth] }).success).toBe(false);
    expect(Layout.safeParse({ ...newerLayout, autosave: 'yes' }).success).toBe(false);
  });

  it('are not part of the types, so a misspelt field does not compile', () => {
    const linking: Layout['linking'] = {
      symbol: false,
      interval: true,
      crosshair: true,
      // @ts-expect-error `crosshairs` is not a linking switch.
      crosshairs: true,
    };
    const chart: ChartConfig = {
      ...eth,
      // @ts-expect-error `chart_type` is spelt `chartType`.
      chart_type: 'renko',
    };
    const style: ChartConfig['style'] = {
      // @ts-expect-error `wicks` is spelt `wick` on candles.
      candles: { wicks: false },
    };
    const overlay: CompareOverlay = {
      ...ethOverlay,
      // @ts-expect-error `colour` is spelt `color`.
      colour: 0xff0000ff,
    };
    expect([linking, chart, style, overlay]).toHaveLength(4);
  });
});

describe('chart config', () => {
  const chart = (parts: Partial<ChartConfig>) => content({ charts: [{ ...btc, ...parts }, eth] });

  it('refuses two scripts or two compared markets with one id', () => {
    const twin = { ...bands, id: rsi.id };
    expect(LayoutContent.safeParse(chart({ pineInstances: [rsi, twin] })).success).toBe(false);
    const overlays = [ethOverlay, { ...pepeOverlay, id: ethOverlay.id }];
    expect(LayoutContent.safeParse(chart({ overlays })).success).toBe(false);
  });

  it('runs one script twice with different settings', () => {
    const again: PineInstanceConfig = {
      ...rsi,
      id: 'rsi-2',
      inputs: { length: { kind: 'int', value: 7 } },
    };
    expect(LayoutContent.safeParse(chart({ pineInstances: [rsi, again] })).success).toBe(true);
  });

  it('refuses a chart type or scale mode it does not know', () => {
    expect(LayoutContent.safeParse(chart({ chartType: 'renko_v2' as never })).success).toBe(false);
    expect(LayoutContent.safeParse(chart({ scaleMode: 'log' as never })).success).toBe(false);
  });

  it('keeps a compared market that is the chart’s own: it stays configured and is not drawn', () => {
    const own = { ...ethOverlay, market: btc.market };
    expect(CompareOverlay.parse(own)).toEqual(own);
  });

  it('refuses a compared line too thin or too thick', () => {
    expect(CompareOverlay.safeParse({ ...ethOverlay, width: 0.4 }).success).toBe(false);
    expect(CompareOverlay.safeParse({ ...ethOverlay, width: 6.5 }).success).toBe(false);
    expect(CompareOverlay.safeParse({ ...ethOverlay, scale: { kind: 'own' } }).success).toBe(false);
  });
});

describe('pine instance', () => {
  it('names where it came from, or nothing for a script applied from its source alone', () => {
    const { script, ...fromSource } = rsi;
    expect(script.kind).toBe('bundled');
    expect(PineInstanceConfig.parse(fromSource)).toEqual(fromSource);
    expect(
      PineInstanceConfig.safeParse({ ...rsi, script: { kind: 'bundled', id: 'RSI' } }).success,
    ).toBe(false);
    expect(
      PineInstanceConfig.safeParse({ ...rsi, script: { kind: 'gist', id: 'x' } }).success,
    ).toBe(false);
  });

  it('refuses an empty source, a bad input or a bad visual order', () => {
    expect(PineInstanceConfig.safeParse({ ...rsi, source: '' }).success).toBe(false);
    expect(
      PineInstanceConfig.safeParse({ ...rsi, inputs: { length: { kind: 'int', value: 1.5 } } })
        .success,
    ).toBe(false);
    expect(PineInstanceConfig.safeParse({ ...rsi, visualOrder: 'top' }).success).toBe(false);
    expect(PineInstanceConfig.safeParse({ ...rsi, id: 'has space' }).success).toBe(false);
  });
});
