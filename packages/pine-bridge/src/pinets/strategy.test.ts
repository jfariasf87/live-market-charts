import { scan } from '@md/pine-lang/scan';
import type { Candle } from '@md/protocol/base';
import { type Declaration, StrategyReport } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import type { PineTsClosedTrade, PineTsOpenTrade, PineTsStrategy } from './strategy.ts';
import { strategyReport } from './strategy.ts';
import {
  degenViewRun,
  dumpBars,
  finalStrategy,
  fixtureSource,
  SPIKE_SYMBOL,
} from './test/alerts/fixtures.ts';

const declaration = scan(fixtureSource('strategy')).declaration;
const pinets = finalStrategy('strategy');
const degenView = degenViewRun('strategy').snapshot.strategy;

function fixtureReport(): StrategyReport {
  const report = strategyReport({
    strategy: pinets,
    declaration,
    bars: dumpBars(),
    symbol: SPIKE_SYMBOL,
  });
  if (report === null) throw new Error('the fixture script is a strategy');
  return report;
}

/** Relative closeness, for values both engines derive from their own quantity. */
function expectSameRatio(ours: number, theirs: number): void {
  expect(Math.abs(ours - theirs)).toBeLessThanOrEqual(1e-12 * Math.abs(theirs));
}

describe('strategyReport against DegenView (strategy.json)', () => {
  const report = fixtureReport();
  if (degenView === null) throw new Error('DegenView ran the fixture as a strategy');

  it('parses as the protocol report', () => {
    expect(StrategyReport.parse(report)).toEqual(report);
  });

  it('takes the settings from the declaration, as DegenView has them', () => {
    expect(report.settings).toEqual(degenView.settings);
    expect(report.settings).toBe(declaration.strategy);
  });

  it('takes the chart kind from the feed', () => {
    expect(report.chart).toBe(degenView.chart);
    const heikinAshi = strategyReport({
      strategy: pinets,
      declaration,
      bars: dumpBars(),
      symbol: { ...SPIKE_SYMBOL, chart: 'heikin_ashi' },
    });
    expect(heikinAshi?.chart).toBe('heikin_ashi');
  });

  it('closes the same trades, numbered from 1, with the same entries and exits', () => {
    expect(report.trades).toHaveLength(degenView.trades.length);
    for (const [j, ours] of report.trades.entries()) {
      const theirs = degenView.trades[j];
      expect({
        ...ours,
        quantity: 0,
        commission: 0,
        profit: 0,
        maxRunup: 0,
        maxDrawdown: 0,
      }).toEqual({ ...theirs, quantity: 0, commission: 0, profit: 0, maxRunup: 0, maxDrawdown: 0 });
      expect(ours.id).toBe(j + 1);
    }
  });

  // docs/pine-ts.md §5, "Strategy quantities": PineTS sizes a percent-of-equity order as
  // TradingView does (the percentage covers price and commission, floored to 1e-6). Commission and
  // profit follow the quantity: per unit traded they are DegenView's.
  it('differs in quantity, and so in commission and profit (§5)', () => {
    const quantities = [
      [9.818132, 9.823041681791645],
      [9.898828999999997, 9.903283460048751],
      [9.58311, 9.58738873232935],
      [9.674100000000001, 9.67843530622592],
      [9.467569, 9.471787831163587],
      [9.810947, 9.815328773655041],
    ];
    const commissions = [
      [0.9949502934475483, 0.9954478309973929],
      [1.0134035336405336, 1.0138595638996548],
      [0.9902187312790238, 0.9906608508934966],
      [1.0041137868463736, 1.0045637657334685],
      [0.9729910328814579, 0.9734246061558025],
      [1.0026154403818923, 1.003063229359124],
    ];
    const profits = [
      [-10.094737834154285, -10.09978583621168],
      [-30.739111970437886, -30.752944530451447],
      [-11.493281391883992, -11.498412990567696],
      [-20.59309541001996, -20.602323904116773],
      [-39.515910208698216, -39.53351884228155],
      [-29.613693075056865, -29.626919168332545],
    ];
    for (const [j, ours] of report.trades.entries()) {
      const theirs = degenView.trades[j];
      if (theirs === undefined) throw new Error(`DegenView has trade ${j}`);
      expect([ours.quantity, theirs.quantity]).toEqual(quantities[j]);
      expect([ours.commission, theirs.commission]).toEqual(commissions[j]);
      expect([ours.profit, theirs.profit]).toEqual(profits[j]);
      expectSameRatio(ours.commission / ours.quantity, theirs.commission / theirs.quantity);
      expectSameRatio(ours.profit / ours.quantity, theirs.profit / theirs.quantity);
    }
  });

  // §5, "Strategy run-up and drawdown": PineTS's own excursions, positive as DegenView's.
  it('differs in run-up and drawdown (§5)', () => {
    const runups = [
      [41.03949142335232, 41.560013743054235],
      [0.07978974177154835, 0.5793206577587381],
      [1.1926127569810772, 1.6911026063425567],
      [8.07123339127785, 8.572232839141162],
      [31.453055927739715, 31.96342400990354],
      [22.374846452936847, 22.879215176953032],
    ];
    const drawdowns = [
      [33.34698904366344, 32.86366462970301],
      [36.40451749843733, 35.92140447278929],
      [15.52000143995699, 15.028973552596614],
      [28.324123178400775, 27.83943377652945],
      [39.07989666214665, 38.600958677661126],
      [46.70092431988745, 46.22740627650118],
    ];
    for (const [j, ours] of report.trades.entries()) {
      const theirs = degenView.trades[j];
      expect([ours.maxRunup, theirs?.maxRunup]).toEqual(runups[j]);
      expect([ours.maxDrawdown, theirs?.maxDrawdown]).toEqual(drawdowns[j]);
    }
  });

  // §5, "Strategy equity": PineTS keeps no equity per bar.
  it('differs in equity: none, against one value per bar (§5)', () => {
    expect(report.equity).toEqual([]);
    expect(degenView.equity).toHaveLength(152);
  });

  it('holds the same open trade, its quantity and entry commission differing (§5)', () => {
    expect(report.openTrades).toHaveLength(1);
    const [ours] = report.openTrades;
    const [theirs] = degenView.openTrades;
    if (ours === undefined || theirs === undefined) throw new Error('one open trade each');
    expect({ ...ours, quantity: 0, entryCommission: 0 }).toEqual({
      ...theirs,
      quantity: 0,
      entryCommission: 0,
    });
    expect([ours.quantity, theirs.quantity]).toEqual([9.506390000000001, 9.51059128346155]);
    expect([ours.entryCommission, theirs.entryCommission]).toEqual([
      0.4926765697261318, 0.492894304736402,
    ]);
    expectSameRatio(ours.entryCommission / ours.quantity, theirs.entryCommission / theirs.quantity);
  });

  it("takes the open trade's highest high and lowest low from its entry bar to the last bar", () => {
    const [ours] = report.openTrades;
    expect(ours?.highestPrice).toBe(110.2717539079548);
    expect(ours?.lowestPrice).toBe(103.24626992854596);
  });

  it('nets the open profit of the open trades’ commission, differing by quantity (§5)', () => {
    expect(report.openProfit).toBe(32.13647049114238 - 0.4926765697261318);
    expect([report.openProfit, degenView.openProfit]).toEqual([
      31.64379392141625, 31.657778677781458,
    ]);
    const quantity = (open: { quantity: number }[]) => open[0]?.quantity ?? Number.NaN;
    expectSameRatio(
      report.openProfit / quantity(report.openTrades),
      degenView.openProfit / quantity(degenView.openTrades),
    );
  });
});

const BARS: readonly Candle[] = [
  { openTime: 0, closeTime: 999, open: 10, high: 12, low: 9, close: 11, volume: 1 },
  { openTime: 1000, closeTime: 1999, open: 11, high: 15, low: 10, close: 14, volume: 1 },
  { openTime: 2000, closeTime: 2999, open: 14, high: 14.5, low: 8, close: 9, volume: 1 },
  { openTime: 3000, closeTime: 3999, open: 9, high: 13, low: 8.5, close: 12, volume: 1 },
];

function openTrade(overrides: Partial<PineTsOpenTrade> = {}): PineTsOpenTrade {
  return {
    entry_id: 'L',
    entry_price: 11,
    entry_bar_index: 1,
    entry_time: 1000,
    size: 2,
    commission: 0.25,
    ...overrides,
  };
}

function closedTrade(overrides: Partial<PineTsClosedTrade> = {}): PineTsClosedTrade {
  return {
    ...openTrade(),
    exit_price: 9,
    exit_bar_index: 2,
    exit_time: 2000,
    profit: -4.5,
    max_runup: 8,
    max_drawdown: 6,
    ...overrides,
  };
}

function strategyOf(state: Partial<PineTsStrategy>): PineTsStrategy {
  return { closedtrades: [], opentrades: [], openprofit: 0, ...state };
}

describe('strategyReport', () => {
  const strategy = declaration;
  const report = (state: PineTsStrategy, bars: readonly Candle[] = BARS) =>
    strategyReport({ strategy: state, declaration: strategy, bars, symbol: SPIKE_SYMBOL });

  it('is null for an indicator', () => {
    const indicator: Declaration = scan('//@version=6\nindicator("I")\nplot(close)\n').declaration;
    expect(indicator.strategy).toBeNull();
    expect(
      strategyReport({
        strategy: strategyOf({}),
        declaration: indicator,
        bars: BARS,
        symbol: SPIKE_SYMBOL,
      }),
    ).toBeNull();
  });

  it('is null when PineTS made no strategy state', () => {
    for (const missing of [null, undefined]) {
      expect(
        strategyReport({
          strategy: missing,
          declaration: strategy,
          bars: BARS,
          symbol: SPIKE_SYMBOL,
        }),
      ).toBeNull();
    }
  });

  it('maps a short closed trade: direction from the signed size, quantity and excursions positive', () => {
    const short = closedTrade({
      entry_id: 'S',
      entry_comment: 'in',
      exit_id: 'X',
      exit_comment: 'out',
      size: -3,
      commission: 0.5,
      max_runup: -1.5,
      max_drawdown: -2.5,
    });
    expect(report(strategyOf({ closedtrades: [closedTrade(), short] }))?.trades).toEqual([
      {
        id: 1,
        entryId: 'L',
        entryComment: '',
        exitId: '',
        exitComment: '',
        isLong: true,
        quantity: 2,
        entryBar: 1,
        entryTime: 1000,
        entryPrice: 11,
        exitBar: 2,
        exitTime: 2000,
        exitPrice: 9,
        commission: 0.25,
        profit: -4.5,
        maxRunup: 8,
        maxDrawdown: 6,
      },
      {
        id: 2,
        entryId: 'S',
        entryComment: 'in',
        exitId: 'X',
        exitComment: 'out',
        isLong: false,
        quantity: 3,
        entryBar: 1,
        entryTime: 1000,
        entryPrice: 11,
        exitBar: 2,
        exitTime: 2000,
        exitPrice: 9,
        commission: 0.5,
        profit: -4.5,
        maxRunup: 1.5,
        maxDrawdown: 2.5,
      },
    ]);
  });

  it('maps an open trade, its prices the highs and lows from its entry bar on', () => {
    const short = openTrade({ size: -1.5, entry_comment: 'short', commission: 0.125 });
    expect(report(strategyOf({ opentrades: [short], openprofit: 3 }))).toMatchObject({
      openTrades: [
        {
          entryId: 'L',
          entryComment: 'short',
          isLong: false,
          quantity: 1.5,
          entryBar: 1,
          entryTime: 1000,
          entryPrice: 11,
          entryCommission: 0.125,
          highestPrice: 15,
          lowestPrice: 8,
        },
      ],
      openProfit: 2.875,
      equity: [],
    });
  });

  it("starts an open trade's prices at its entry price, as DegenView's broker does", () => {
    // A fill outside the bars' range (a gap) is a price the trade has seen.
    const gapped = openTrade({ entry_price: 20, entry_bar_index: 3 });
    const [open] = report(strategyOf({ opentrades: [gapped] }))?.openTrades ?? [];
    expect(open?.highestPrice).toBe(20);
    expect(open?.lowestPrice).toBe(8.5);
    const low = openTrade({ entry_price: 1, entry_bar_index: 3 });
    const [below] = report(strategyOf({ opentrades: [low] }))?.openTrades ?? [];
    expect(below?.highestPrice).toBe(13);
    expect(below?.lowestPrice).toBe(1);
  });

  it('nets the open profit of every open trade’s commission', () => {
    const trades = [openTrade({ commission: 0.5 }), openTrade({ commission: 0.75 })];
    expect(report(strategyOf({ opentrades: trades, openprofit: 10 }))?.openProfit).toBe(8.75);
    expect(report(strategyOf({ openprofit: -4 }))?.openProfit).toBe(-4);
  });
});
