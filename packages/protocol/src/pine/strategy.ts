// Ported from DegenView src/pine/strategy/{mod.rs,broker.rs} (GPL-3.0-only).
// A strategy's settings, its trades and the backtest report the broker emulator keeps.
import { z } from 'zod';
import { EpochMs } from '../base/index.ts';
import { ChartKind } from './symbol.ts';

/** `QuantityType`: what `default_qty_value` counts. */
export const QUANTITY_TYPES = ['fixed', 'cash', 'percent_of_equity'] as const;
export const QuantityType = z.enum(QUANTITY_TYPES);
export type QuantityType = z.infer<typeof QuantityType>;

/** `CommissionType`: what `commission_value` counts. */
export const COMMISSION_TYPES = ['percent', 'cash_per_order', 'cash_per_contract'] as const;
export const CommissionType = z.enum(COMMISSION_TYPES);
export type CommissionType = z.infer<typeof CommissionType>;

/** The `strategy()` declaration arguments the broker emulator honours (`StrategySettings`). */
export const StrategySettings = z.object({
  /** `StrategySettings::initial_capital`; the compiler keeps only a positive value. */
  initialCapital: z.number().positive(),
  /** `StrategySettings::quantity_type` (`default_qty_type`). */
  quantityType: QuantityType,
  /** `StrategySettings::quantity_value` (`default_qty_value`). */
  quantityValue: z.number().min(0),
  /** `StrategySettings::commission_type`. */
  commissionType: CommissionType,
  /** `StrategySettings::commission_value`. */
  commissionValue: z.number().min(0),
  /** `StrategySettings::slippage`: adverse slippage in ticks on market and stop fills. */
  slippage: z.int().min(0),
  /** `StrategySettings::pyramiding`: entries allowed in one direction. */
  pyramiding: z.int().min(0),
  /** `StrategySettings::currency`: the argument's text (`currency.EUR`); `null`: the symbol's. */
  currency: z.string().nullable(),
  /** `StrategySettings::process_orders_on_close`. */
  processOrdersOnClose: z.boolean(),
  /** `StrategySettings::calc_on_every_tick`: off, the script skips unconfirmed realtime ticks. */
  calcOnEveryTick: z.boolean(),
});
export type StrategySettings = z.infer<typeof StrategySettings>;

/** A position the broker still holds (`OpenTrade`). Money is in the strategy's currency. */
export const OpenTrade = z.object({
  /** `OpenTrade::entry_id`: the `strategy.entry` id that opened it. */
  entryId: z.string(),
  /** `OpenTrade::entry_comment`: the `comment` of the order that opened it; empty when none. */
  entryComment: z.string(),
  /** `OpenTrade::is_long`. */
  isLong: z.boolean(),
  /** `OpenTrade::quantity`. */
  quantity: z.number(),
  /** `OpenTrade::entry_bar`: the chart bar index it filled on. */
  entryBar: z.int().min(0),
  /** `OpenTrade::entry_time`: that bar's open time. */
  entryTime: EpochMs,
  /** `OpenTrade::entry_price`. */
  entryPrice: z.number(),
  /** `OpenTrade::entry_commission`. */
  entryCommission: z.number(),
  /** `OpenTrade::highest_price`: the highest price since it opened (its run-up follows). */
  highestPrice: z.number(),
  /** `OpenTrade::lowest_price`: the lowest price since it opened (its drawdown follows). */
  lowestPrice: z.number(),
});
export type OpenTrade = z.infer<typeof OpenTrade>;

/** A closed round trip (`Trade`). `profit` is net of both commissions. */
export const Trade = z.object({
  /** `Trade::id`: the broker's number for the trade. */
  id: z.int().min(0),
  /** `Trade::entry_id`. */
  entryId: z.string(),
  /** `Trade::entry_comment`: empty when the order gave none. */
  entryComment: z.string(),
  /** `Trade::exit_comment`: `comment_profit` or `comment_loss` replace `comment` on those fills. */
  exitComment: z.string(),
  /** `Trade::exit_id`. */
  exitId: z.string(),
  /** `Trade::is_long`. */
  isLong: z.boolean(),
  /** `Trade::quantity`. */
  quantity: z.number(),
  /** `Trade::entry_bar`. */
  entryBar: z.int().min(0),
  /** `Trade::entry_time`. */
  entryTime: EpochMs,
  /** `Trade::entry_price`. */
  entryPrice: z.number(),
  /** `Trade::exit_bar`. */
  exitBar: z.int().min(0),
  /** `Trade::exit_time`. */
  exitTime: EpochMs,
  /** `Trade::exit_price`. */
  exitPrice: z.number(),
  /** `Trade::commission`: both orders' commission. */
  commission: z.number(),
  /** `Trade::profit`, net of commission. */
  profit: z.number(),
  /** `Trade::max_runup`: how far in profit it was at best, positive, before commission. */
  maxRunup: z.number(),
  /** `Trade::max_drawdown`: how far in loss it was at worst, positive, before commission. */
  maxDrawdown: z.number(),
});
export type Trade = z.infer<typeof Trade>;

/** One equity value per bar; `null` stands for NaN. */
const EquityCurve = z.array(z.number().nullable());

/** The backtest result of a `strategy()` script (`StrategyReport`). */
export const StrategyReport = z.object({
  /** `StrategyReport::settings`. */
  settings: StrategySettings,
  /** `StrategyReport::trades`: closed trades in the order they closed. */
  trades: z.array(Trade),
  /** `StrategyReport::open_trades`. */
  openTrades: z.array(OpenTrade),
  /** `StrategyReport::equity`: mark-to-market equity after each bar, parallel to the bars. */
  equity: EquityCurve,
  /** `StrategyReport::open_profit`: the open position's P&L at the last bar, net of entry fees. */
  openProfit: z.number(),
  /**
   * `StrategyReport::chart`. On a price-based chart the orders filled at constructed prices,
   * which nobody traded at, and the report says so.
   */
  chart: ChartKind,
});
export type StrategyReport = z.infer<typeof StrategyReport>;

/**
 * What changed in a strategy's report since the base output (ours: DegenView hands the whole
 * report over each time). The settings and chart kind never change for an instance, so they
 * travel only in a full snapshot.
 */
export const StrategyDelta = z.object({
  /** Ours: index of the first closed trade that changed; `trades` replaces the list from there. */
  tradesFrom: z.int().min(0),
  /** `StrategyReport::trades` from `tradesFrom` on. */
  trades: z.array(Trade),
  /** `StrategyReport::open_trades`, the whole list. */
  openTrades: z.array(OpenTrade),
  /** Ours: index of the first bar whose equity changed; `equity` replaces the curve from there. */
  equityFrom: z.int().min(0),
  /** `StrategyReport::equity` from `equityFrom` on. */
  equity: EquityCurve,
  /** `StrategyReport::open_profit`. */
  openProfit: z.number(),
});
export type StrategyDelta = z.infer<typeof StrategyDelta>;
