// The backtest report of a `strategy()` script, from PineTS's `ctx.strategy` (`docs/pine-ts.md`
// §4.g). PineTS keeps no equity per bar and no highest or lowest price per open trade, so the
// report leaves the curve empty and takes those prices from the bars the run covered.
import type { Candle } from '@md/protocol/base';
import type { Declaration, OpenTrade, StrategyReport, SymbolInfo, Trade } from '@md/protocol/pine';

/**
 * A trade of PineTS's `ctx.strategy.opentrades`: the fields of its `Trade` the report reads (the
 * `.d.ts` is out of TypeScript `nodenext`'s reach). `size` is signed: negative is a short.
 * `commission` is the entry's on an open trade.
 */
export interface PineTsOpenTrade {
  readonly entry_id: string;
  readonly entry_comment?: string;
  readonly entry_price: number;
  readonly entry_bar_index: number;
  readonly entry_time: number;
  readonly size: number;
  readonly commission: number;
}

/**
 * A trade of `ctx.strategy.closedtrades`: PineTS sets the exit, the profit, both orders'
 * commission and the excursions when it closes one.
 */
export interface PineTsClosedTrade extends PineTsOpenTrade {
  readonly exit_id?: string;
  readonly exit_comment?: string;
  readonly exit_price: number;
  readonly exit_bar_index: number;
  readonly exit_time: number;
  readonly profit: number;
  readonly max_runup: number;
  readonly max_drawdown: number;
}

/** The fields of PineTS's `StrategyState` the report reads. */
export interface PineTsStrategy {
  readonly closedtrades: readonly PineTsClosedTrade[];
  readonly opentrades: readonly PineTsOpenTrade[];
  /** Gross: the entries' commission is not taken off. */
  readonly openprofit: number;
}

/** What `strategyReport` reads. */
export interface StrategyInput {
  /** `ctx.strategy`; PineTS leaves it out for an indicator. */
  readonly strategy: PineTsStrategy | null | undefined;
  /** The scanner's declaration, whose `strategy` is the settings (`null` but for a strategy). */
  readonly declaration: Declaration;
  /** The bars the run covered, indexed by bar index. */
  readonly bars: readonly Candle[];
  /** The feed's market. */
  readonly symbol: SymbolInfo;
}

/** The `StrategyReport` of a run, or `null` for a script that is not a `strategy()`. */
export function strategyReport(input: StrategyInput): StrategyReport | null {
  const settings = input.declaration.strategy;
  const s = input.strategy;
  if (settings === null || s === null || s === undefined) return null;
  const openCommission = s.opentrades.reduce((sum, trade) => sum + trade.commission, 0);
  return {
    settings,
    trades: s.closedtrades.map(closedTrade),
    openTrades: s.opentrades.map((trade) => openTrade(trade, input.bars)),
    equity: [],
    // DegenView's open profit is net of the entries' fees; PineTS's is gross.
    openProfit: s.openprofit - openCommission,
    chart: input.symbol.chart,
  };
}

/** The fields a closed and an open trade share. */
function entryOf(t: PineTsOpenTrade) {
  return {
    entryId: t.entry_id,
    entryComment: t.entry_comment ?? '',
    isLong: t.size > 0,
    quantity: Math.abs(t.size),
    entryBar: t.entry_bar_index,
    entryTime: t.entry_time,
    entryPrice: t.entry_price,
  };
}

/** The `index`-th closed trade. PineTS's `trade_N` ids repeat between open and closed trades. */
function closedTrade(t: PineTsClosedTrade, index: number): Trade {
  return {
    id: index + 1,
    ...entryOf(t),
    exitId: t.exit_id ?? '',
    exitComment: t.exit_comment ?? '',
    exitBar: t.exit_bar_index,
    exitTime: t.exit_time,
    exitPrice: t.exit_price,
    commission: t.commission,
    profit: t.profit,
    maxRunup: Math.abs(t.max_runup),
    maxDrawdown: Math.abs(t.max_drawdown),
  };
}

/**
 * An open trade. Its highest and lowest prices are DegenView's: the entry price, widened by the
 * high and low of every bar from the entry bar to the last one the run covered.
 */
function openTrade(t: PineTsOpenTrade, bars: readonly Candle[]): OpenTrade {
  let highestPrice = t.entry_price;
  let lowestPrice = t.entry_price;
  for (const bar of bars.slice(t.entry_bar_index)) {
    highestPrice = Math.max(highestPrice, bar.high);
    lowestPrice = Math.min(lowestPrice, bar.low);
  }
  return {
    ...entryOf(t),
    entryCommission: t.commission,
    highestPrice,
    lowestPrice,
  };
}
