// Ported from DegenView src/ui/pine/chart_render.rs (`strategy_trades_draw_connectors_arrows_and_dots`)
// (GPL-3.0-only).
// A strategy's trades on the chart: DegenView's test on its test layer, what each mark puts on the
// canvas, and where the marks paint in the per-script pass, through `testEngine`.
import type { PackedColor } from '@md/protocol/base';
import type { Decoded, OpenTrade, StrategyReport, Trade } from '@md/protocol/pine';
import { DISPLAY } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import type { DecodedPineOutput, DisplayOp } from '../../api/index.ts';
import { gather, paintAll, testEngine } from '../../engine/testing.ts';
import { attachSeries } from '../../series/index.ts';
import { packedCss, withOpacity } from '../../theme/index.ts';
import { candles, empty, filledPaths, layer, record, shapesDrawn } from '../drawings/testing.ts';
import { attachPineSeries } from '../series/index.ts';
import {
  decodeNumberChannel,
  emptyPineOutput,
  toPineOutputView,
} from '../store-adapter/testing.ts';
import { entryArrow, LOSS_COLOR, paintStrategyTrades, WIN_COLOR } from './paint.ts';

function trade(overrides: Partial<Trade> = {}): Trade {
  return {
    id: 1,
    entryId: 'L',
    entryComment: '',
    exitComment: '',
    exitId: 'X',
    isLong: true,
    quantity: 1,
    entryBar: 1,
    entryTime: 0,
    entryPrice: 100,
    exitBar: 3,
    exitTime: 0,
    exitPrice: 110,
    commission: 0,
    profit: 10,
    maxRunup: 0,
    maxDrawdown: 0,
    ...overrides,
  };
}

function openTrade(overrides: Partial<OpenTrade> = {}): OpenTrade {
  return {
    entryId: 'S',
    entryComment: '',
    isLong: false,
    quantity: 1,
    entryBar: 4,
    entryTime: 0,
    entryPrice: 108,
    entryCommission: 0,
    highestPrice: 108,
    lowestPrice: 108,
    ...overrides,
  };
}

function report(trades: Trade[], openTrades: OpenTrade[] = []): Decoded<StrategyReport> {
  return {
    settings: {
      initialCapital: 1_000_000,
      quantityType: 'fixed',
      quantityValue: 1,
      commissionType: 'percent',
      commissionValue: 0,
      slippage: 0,
      pyramiding: 1,
      currency: null,
      processOrdersOnClose: false,
      calcOnEveryTick: false,
    },
    trades,
    openTrades,
    equity: new Float64Array(0),
    openProfit: 0,
    chart: 'standard',
  };
}

const WIN = packedCss(WIN_COLOR);
const LOSS = packedCss(LOSS_COLOR);

describe('Strategy trades (DegenView src/ui/pine/chart_render.rs)', () => {
  it('strategy_trades_draw_connectors_arrows_and_dots', () => {
    const bars = candles(5);
    const output = emptyPineOutput({ ...empty(), strategy: report([trade()], [openTrade()]) });
    // A dashed connector (several dashes), the entry arrow, the exit dot and the open trade's arrow.
    expect(
      shapesDrawn((ctx) => paintStrategyTrades(ctx, layer(output, bars))),
    ).toBeGreaterThanOrEqual(4);
    // Chart-only.
    expect(
      shapesDrawn((ctx) => paintStrategyTrades(ctx, layer(output, bars, { inPane: true }))),
    ).toBe(0);
  });
});

describe('What the trade marks put on the canvas', () => {
  const bars = candles(5);
  const marks = (pine: DecodedPineOutput) => {
    const list = record((ctx) => paintStrategyTrades(ctx, layer(pine, bars)));
    return { drawn: gather(list), fills: filledPaths(list) };
  };

  it('a winning long: a faint dashed connector, an up arrow at the entry and a dot at the exit', () => {
    const { drawn, fills } = marks(emptyPineOutput({ ...empty(), strategy: report([trade()]) }));
    // Entry at bar 1, 100 (30, 100); exit at bar 3, 110 (70, 90).
    expect(drawn.segments).toEqual([
      { from: [30, 100], to: [70, 90], color: withOpacity(WIN, 0.7), width: 1, dash: [3, 3] },
    ]);
    expect(fills).toEqual([
      expect.objectContaining({
        points: [
          [30, 100],
          [25, 108],
          [35, 108],
        ],
        fill: WIN,
      }),
      expect.objectContaining({
        points: [],
        arcs: [[70, 90, 3, 0, expect.closeTo(Math.PI * 2, 3)]],
        fill: WIN,
      }),
    ]);
  });

  it('a losing short: a down arrow in the loss colour and the loss colour on its connector and dot', () => {
    const losing = trade({ isLong: false, entryPrice: 110, exitPrice: 120, profit: -10 });
    const { drawn, fills } = marks(emptyPineOutput({ ...empty(), strategy: report([losing]) }));
    expect(drawn.segments[0]?.color).toBe(withOpacity(LOSS, 0.7));
    // The arrow's tip at the entry (30, 90), its base 8 px above.
    expect(fills[0]).toMatchObject({
      points: [
        [30, 90],
        [25, 82],
        [35, 82],
      ],
      fill: LOSS,
    });
    expect(fills[1]?.fill).toBe(LOSS);
  });

  it("an arrow takes its side's colour and the dot the result's: a losing long", () => {
    const { fills } = marks(
      emptyPineOutput({ ...empty(), strategy: report([trade({ exitPrice: 95, profit: -5 })]) }),
    );
    expect(fills.map((fill) => fill.fill)).toEqual([WIN, LOSS]);
    // A trade that broke even counts as a win.
    const even = marks(
      emptyPineOutput({ ...empty(), strategy: report([trade({ exitPrice: 100, profit: 0 })]) }),
    );
    expect(even.fills.map((fill) => fill.fill)).toEqual([WIN, WIN]);
  });

  it('an open position shows only its entry arrow', () => {
    const { drawn, fills } = marks(
      emptyPineOutput({
        ...empty(),
        strategy: report([], [openTrade(), openTrade({ isLong: true, entryBar: 2 })]),
      }),
    );
    expect(drawn.segments).toEqual([]);
    expect(fills.map((fill) => [fill.points[0], fill.fill])).toEqual([
      [[90, 92], LOSS],
      [[50, 92], WIN],
    ]);
  });

  it('a trade shows while its entry or its exit is in view; one wholly out of view does not', () => {
    // Five bars in view of ten: bars 5 to 9.
    const pine = emptyPineOutput({
      ...empty(10),
      strategy: report(
        [
          trade({ entryBar: 1, exitBar: 3 }),
          trade({ entryBar: 3, exitBar: 6 }),
          trade({ entryBar: 8, exitBar: 12 }),
        ],
        [openTrade({ entryBar: 2 }), openTrade({ entryBar: 9 })],
      ),
    });
    const target = layer(pine, candles(10), { start: 5, end: 10 });
    const list = record((ctx) => paintStrategyTrades(ctx, target));
    // Entries are drawn where they are, in view or not: bar 3 is slot -2.
    expect(
      filledPaths(list)
        .filter((fill) => fill.points.length === 3)
        .map((fill) => fill.points[0]?.[0]),
    ).toEqual([-30, 70, 90]);
    expect(gather(list).segments).toHaveLength(2);
  });

  it('scrolled back, a trade sits on its own bars', () => {
    const pine = emptyPineOutput({
      ...empty(10),
      strategy: report([
        trade({ entryBar: 6, exitBar: 7 }),
        trade({ entryBar: 4, exitBar: 5 }),
        trade({ entryBar: 8, exitBar: 9 }),
      ]),
    });
    // Bars 4 to 7 in view, two bars after them: the trade on bars 8 and 9 is out of view.
    const target = layer(pine, candles(10), { start: 4, end: 8, tail: 2 });
    const arrows = filledPaths(record((ctx) => paintStrategyTrades(ctx, target))).filter(
      (fill) => fill.points.length === 3,
    );
    expect(arrows.map((arrow) => arrow.points[0])).toEqual([
      [2 * 20 + 10, 100],
      [0 * 20 + 10, 100],
    ]);
  });

  it('the entry arrow is 10 px wide and 8 deep, pointing away from the side it trades', () => {
    expect(entryArrow({ x: 0, y: 0 }, true)).toEqual([
      { x: 0, y: 0 },
      { x: -5, y: 8 },
      { x: 5, y: 8 },
    ]);
    expect(entryArrow({ x: 0, y: 0 }, false)[1]).toEqual({ x: -5, y: -8 });
  });
});

describe('Strategy trades on the chart', () => {
  function chart(output: DecodedPineOutput, visualOrder: 'script' | 'behind' | 'front' = 'script') {
    const engine = testEngine({ size: { cssWidth: 400, cssHeight: 400, dpr: 1 } });
    attachSeries(engine);
    attachPineSeries(engine);
    engine.setStyle({ bullish: 0x11aa11ff, bearish: 0xaa1111ff });
    engine.setBars(candles(10));
    engine.setPine('strategy', toPineOutputView(output), {
      name: 'Strategy',
      visible: true,
      visualOrder,
      paneCollapsed: false,
      order: 0,
    });
    return engine;
  }

  const plot = {
    id: 0,
    title: null,
    color: 0x123456ff as PackedColor,
    lineWidth: 1,
    style: 'line' as const,
    display: DISPLAY.all,
    histBase: 0,
    forceOverlay: false,
    values: decodeNumberChannel(Array.from({ length: 10 }, () => 104)),
    colors: decodeNumberChannel(Array.from({ length: 10 }, () => 0x123456ff)),
  };

  const strategy = (overlay: boolean) =>
    emptyPineOutput({
      overlay,
      barCount: 10,
      plots: [plot],
      strategy: report([trade({ entryBar: 6, exitBar: 8 })], [openTrade({ entryBar: 9 })]),
    });

  /** Where `color` is first set as a fill or stroke. */
  const firstUse = (list: readonly DisplayOp[], color: string) =>
    list.findIndex(
      (op) =>
        op.op === 'set' &&
        (op.prop === 'fillStyle' || op.prop === 'strokeStyle') &&
        op.value === color,
    );

  it("a strategy's trades paint in front of the candles, after its own visuals", () => {
    const list = paintAll(chart(strategy(true))).scene.displayList();
    const candle = firstUse(list, '#11aa11');
    const own = firstUse(list, '#123456');
    const trades = firstUse(list, WIN);
    expect(candle).toBeGreaterThanOrEqual(0);
    expect(own).toBeGreaterThan(candle);
    expect(trades).toBeGreaterThan(own);
  });

  it('a strategy sent behind the chart keeps its trades in front of the candles', () => {
    const list = paintAll(chart(strategy(true), 'behind')).scene.displayList();
    const own = firstUse(list, '#123456');
    // Every test bar closes above its open: the candles are all the up colour.
    const candle = firstUse(list, '#11aa11');
    const trades = firstUse(list, WIN);
    expect(own).toBeGreaterThanOrEqual(0);
    expect(candle).toBeGreaterThan(own);
    expect(trades).toBeGreaterThan(candle);
    // Its own visuals are not painted again in front.
    expect(firstUse(list.slice(candle), '#123456')).toBe(-1);
  });

  it('a strategy in its own pane draws no trades: their prices belong to the price chart', () => {
    const engine = chart(strategy(false));
    expect(engine.frame().panes).toHaveLength(1);
    const list = paintAll(engine).scene.displayList();
    expect(firstUse(list, '#123456')).toBeGreaterThanOrEqual(0);
    expect(firstUse(list, WIN)).toBe(-1);
    expect(firstUse(list, LOSS)).toBe(-1);
  });
});
