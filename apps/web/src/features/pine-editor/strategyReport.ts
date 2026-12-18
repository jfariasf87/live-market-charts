// Ported from DegenView src/pine/strategy/mod.rs, src/ui/pine/report.rs,
// src/pine_studio/drawer/trades.rs, and src/pine_studio/drawer/figures.rs (GPL-3.0-only).
// Strategy report calculations and plain-text formatting, using `@md/core/format`'s round-half-to-
// even `fixed`, `groupThousands`, and UTC `timestamp` (never `toFixed`).
import { fixed, groupThousands, timestamp } from '@md/core/format';
import type { ChartKind, OpenTrade, StrategyReport, Trade } from '@md/protocol/pine';
import { en, type Messages } from '../../i18n/en.ts';

/** Maximum number of closed trades listed in the report card (`drawer/trades.rs::TRADE_LIMIT`). */
export const TRADE_LIMIT = 100;

/** Fixed-decimal, thousands-grouped number formatting matching `PineReportFormat::grouped`. */
function grouped(value: number, decimals: number): string {
  const abs = Math.abs(value);
  const text = fixed(abs, decimals);
  const formatted = groupThousands(text);
  const roundsToZero = !/[1-9]/.test(formatted);
  return value < 0 && !roundsToZero ? `-${formatted}` : formatted;
}

/** `1,234.50` — two decimals, grouped. */
export function formatMoney(value: number): string {
  return grouped(value, 2);
}

/** `+1,234.50` / `-1,234.50`, always signed. */
export function formatSignedMoney(value: number): string {
  const body = grouped(Math.abs(value), 2);
  return value >= 0 ? `+${body}` : `-${body}`;
}

/** A fraction as `12.34%`; with `signed`, `+12.34%` / `-12.34%`. */
export function formatPercent(fraction: number, signed: boolean): string {
  const body = `${fixed(Math.abs(fraction * 100), 2)}%`;
  if (!signed) return body;
  return fraction >= 0 ? `+${body}` : `-${body}`;
}

/** A plain ratio with two decimals: `1.23`. */
export function formatRatio(value: number): string {
  return fixed(value, 2);
}

/** A price with up to seven significant digits, grouped: `67,432.1`, `0.00000278`. */
export function formatReportPrice(value: number): string {
  const abs = Math.abs(value);
  if (!Number.isFinite(abs) || abs === 0) return '0';
  const exponent = Math.floor(Math.log10(abs));
  const decimals = Math.min(12, Math.max(0, 6 - exponent));
  const raw = fixed(abs, decimals);
  const trimmed = raw.includes('.') ? raw.replace(/0+$/, '').replace(/\.$/, '') : raw;
  const formatted = groupThousands(trimmed);
  return value < 0 ? `-${formatted}` : formatted;
}

/** A count, grouped: `1,000`. */
export function formatCount(value: number): string {
  return groupThousands(String(Math.trunc(value)));
}

/** `"0 bars"`, `"1 bar"`, `"12 bars"`: how long a closed trade was held. */
export function heldBars(trade: Trade, m: Messages = en): string {
  const bars = Math.max(0, trade.exitBar - trade.entryBar);
  return m.pineEditor.report.heldBars(bars);
}

/** Entry and exit order comments of a closed trade, one per line, or empty when none exist. */
export function tradeComments(trade: Trade, m: Messages = en): string {
  const lines: string[] = [];
  if (trade.entryComment !== '') lines.push(m.pineEditor.report.entryComment(trade.entryComment));
  if (trade.exitComment !== '') lines.push(m.pineEditor.report.exitComment(trade.exitComment));
  return lines.join('\n');
}

/** Order ids, quantity, and comments of a closed trade (`ui/pine/report.rs::trade_summary`). */
export function tradeSummary(trade: Trade, m: Messages = en): string {
  const base = m.pineEditor.report.tradeSummary(
    trade.entryId,
    trade.exitId,
    formatReportPrice(trade.quantity),
  );
  const comments = tradeComments(trade, m);
  return comments === '' ? base : `${base}\n${comments}`;
}

/** Full detail text for a closed trade: timestamps (when present), orders, size and comments. */
export function tradeDetails(trade: Trade, m: Messages = en): string {
  const summary = tradeSummary(trade, m);
  if (trade.entryTime > 0 && trade.exitTime > 0) {
    return `${timestamp(trade.entryTime)} \u2192 ${timestamp(trade.exitTime)}\n${summary}`;
  }
  return summary;
}

/**
 * `(runUp, drawdown)` of an open trade at the best and worst price seen since entry, as positive
 * amounts before commission (`strategy/mod.rs::excursions`).
 */
export function openTradeExcursions(trade: OpenTrade): {
  readonly runUp: number;
  readonly drawdown: number;
} {
  const favourable = trade.isLong
    ? trade.highestPrice - trade.entryPrice
    : trade.entryPrice - trade.lowestPrice;
  const adverse = trade.isLong
    ? trade.entryPrice - trade.lowestPrice
    : trade.highestPrice - trade.entryPrice;
  return {
    runUp: Math.max(0, favourable) * trade.quantity,
    drawdown: Math.max(0, adverse) * trade.quantity,
  };
}

/** Warning shown when a strategy ran on a price-based constructed chart (`synthetic_fill_notice`). */
export function syntheticFillNotice(chart: ChartKind, m: Messages = en): string | null {
  if (chart === 'standard') return null;
  return m.pineEditor.report.syntheticFillNotice(m.pineEditor.report.chartKindNames[chart]);
}

/** Derived summary statistics for a `StrategyReport`. */
export interface StrategySummary {
  readonly netProfit: number;
  readonly grossProfit: number;
  readonly grossLoss: number;
  readonly closedTrades: number;
  readonly openTrades: number;
  readonly winCount: number;
  readonly winRate: number | null;
  readonly profitFactor: number | null;
  readonly averageTrade: number | null;
  readonly openProfit: number;
  readonly finalEquity: number;
  readonly returnFraction: number;
  readonly maxDrawdown: number;
  readonly maxDrawdownFraction: number;
}

/**
 * Computes summary metrics from `report`. PineTS provides no per-bar `equity` array
 * (`docs/pine-ts.md` §5), so when `report.equity` is empty, final equity and max drawdown are
 * derived from `initialCapital`, closed-trade profits in close order, and `openProfit`.
 */
export function computeStrategySummary(report: StrategyReport): StrategySummary {
  const initialCapital = report.settings.initialCapital;
  let netProfit = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let winCount = 0;

  for (const trade of report.trades) {
    netProfit += trade.profit;
    if (trade.profit > 0) {
      grossProfit += trade.profit;
      winCount += 1;
    } else if (trade.profit < 0) {
      grossLoss += -trade.profit;
    }
  }

  const closedTrades = report.trades.length;
  const winRate = closedTrades === 0 ? null : winCount / closedTrades;
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : null;
  const averageTrade = closedTrades === 0 ? null : netProfit / closedTrades;

  const equityPoints = report.equity.filter((point): point is number => point !== null);
  let finalEquity: number;
  let maxDrawdown = 0;
  let maxDrawdownFraction = 0;

  if (equityPoints.length > 0) {
    finalEquity = equityPoints[equityPoints.length - 1] ?? initialCapital;
    let peak = initialCapital;
    for (const value of equityPoints) {
      if (value > peak) peak = value;
      const drop = peak - value;
      if (drop > maxDrawdown) {
        maxDrawdown = drop;
        maxDrawdownFraction = peak > 0 ? drop / peak : 0;
      }
    }
  } else {
    let running = initialCapital;
    let peak = initialCapital;
    for (const trade of report.trades) {
      running += trade.profit;
      if (running > peak) peak = running;
      const drop = peak - running;
      if (drop > maxDrawdown) {
        maxDrawdown = drop;
        maxDrawdownFraction = peak > 0 ? drop / peak : 0;
      }
    }
    finalEquity = running + report.openProfit;
    const endDrop = peak - finalEquity;
    if (endDrop > maxDrawdown) {
      maxDrawdown = endDrop;
      maxDrawdownFraction = peak > 0 ? endDrop / peak : 0;
    }
  }

  const returnFraction = initialCapital > 0 ? (finalEquity - initialCapital) / initialCapital : 0;

  return {
    netProfit,
    grossProfit,
    grossLoss,
    closedTrades,
    openTrades: report.openTrades.length,
    winCount,
    winRate,
    profitFactor,
    averageTrade,
    openProfit: report.openProfit,
    finalEquity,
    returnFraction,
    maxDrawdown,
    maxDrawdownFraction,
  };
}

/** Closed trades in display order (newest first), capped at `TRADE_LIMIT`. */
export function visibleClosedTrades(trades: readonly Trade[]): {
  readonly shown: readonly Trade[];
  readonly total: number;
  readonly truncated: boolean;
} {
  const reversed = [...trades].reverse();
  const shown = reversed.slice(0, TRADE_LIMIT);
  return {
    shown,
    total: trades.length,
    truncated: trades.length > TRADE_LIMIT,
  };
}
