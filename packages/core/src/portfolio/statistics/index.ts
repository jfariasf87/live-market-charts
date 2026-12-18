// Ported from DegenView src/model/portfolio/statistics.rs (GPL-3.0-only).
// Figures the Statistics and Overview tabs show, derived from the reporting-currency
// holdings, the value history and the (converted) transactions. Pure value types: no
// store, no formatting.

import type { EpochMs } from '@md/protocol/base';
import {
  type AssetResult,
  type PortfolioClosedPosition,
  type PortfolioCurrency,
  PortfolioHistoryRange,
  type PortfolioHolding,
  type PortfolioStatistics,
  type PortfolioTransaction,
  type ValuationSnapshot,
  type ValueChange,
} from '@md/protocol/portfolio';
import { DAY_MS } from '../history/index.ts';
import { holdingPnlPercent, holdingTotalPnl } from '../types/index.ts';

/** Every history range in UI order (`PortfolioHistoryRange::ALL`). */
export const PORTFOLIO_HISTORY_RANGES: readonly PortfolioHistoryRange[] =
  PortfolioHistoryRange.options;

/** Default Overview value-chart range (`PortfolioHistoryRange::OneMonth`). */
export const DEFAULT_HISTORY_RANGE: PortfolioHistoryRange = '1m';

/** The highest or lowest point of the value history (protocol's `PortfolioStatistics['high']`). */
export type Extreme = NonNullable<PortfolioStatistics['high']>;

/**
 * Profit or loss over a stretch of history, separate from money moved in or out.
 *
 * A value change alone would call a deposit a gain, so this follows `value − netContributions`:
 * the P&L at the end minus the P&L at the start. The percentage is against the capital in play —
 * the starting value plus anything contributed since.
 */
export interface PortfolioPeriodChange {
  readonly profit: number;
  readonly percentage: number | undefined;
}

/** Geometry of one P&L bar around the zero line: gains grow right, losses left. */
export interface PnlBar {
  /** Left edge as a fraction of the track width. */
  readonly start: number;
  /** Length as a fraction of the track width. */
  readonly length: number;
  readonly isGain: boolean;
}

/** Bars for `AssetResult[]`, relative to the widest reach on each side, plus where zero sits. */
export interface PnlBarsLayout {
  readonly bars: PnlBar[];
  readonly zero: number;
}

const CMP_F64 = new Float64Array(1);
const CMP_I64 = new BigInt64Array(CMP_F64.buffer);

/** IEEE 754 `totalOrder`, matching Rust's `f64::total_cmp`. */
function totalCmp(a: number, b: number): number {
  CMP_F64[0] = a;
  let left = CMP_I64[0] ?? 0n;
  if (left < 0n) {
    left ^= 0x7fff_ffff_ffff_ffffn;
  }
  CMP_F64[0] = b;
  let right = CMP_I64[0] ?? 0n;
  if (right < 0n) {
    right ^= 0x7fff_ffff_ffff_ffffn;
  }
  return left < right ? -1 : left > right ? 1 : 0;
}

/** How a value moved between two points (`PortfolioValueChange::new`). */
export function valueChange(from: number, to: number): ValueChange {
  const amount = to - from;
  if (from === 0) {
    return { amount };
  }
  return { amount, percentage: amount / from };
}

/** Short range label (`1D`, `1W`, `1M`, `1Y`, `ALL`). */
export function historyRangeTitle(range: PortfolioHistoryRange): string {
  switch (range) {
    case '1d':
      return '1D';
    case '1w':
      return '1W';
    case '1m':
      return '1M';
    case '1y':
      return '1Y';
    case 'all':
      return 'ALL';
  }
}

/** Milliseconds back from now, or `undefined` for everything (`all`). */
export function historyRangeDurationMs(range: PortfolioHistoryRange): number | undefined {
  switch (range) {
    case '1d':
      return DAY_MS;
    case '1w':
      return 7 * DAY_MS;
    case '1m':
      return 31 * DAY_MS;
    case '1y':
      return 365 * DAY_MS;
    case 'all':
      return undefined;
  }
}

/** The span in words, for captions beside a change figure. */
export function historyRangePeriodName(range: PortfolioHistoryRange): string {
  switch (range) {
    case '1d':
      return '24h';
    case '1w':
      return '7 days';
    case '1m':
      return '30 days';
    case '1y':
      return '1 year';
    case 'all':
      return 'all time';
  }
}

/** Keep snapshots inside `range` ending at `nowMs` (inclusive of the cutoff instant). */
export function filterHistoryRange<T extends ValuationSnapshot>(
  range: PortfolioHistoryRange,
  snapshots: readonly T[],
  nowMs: EpochMs,
): T[] {
  const duration = historyRangeDurationMs(range);
  if (duration === undefined) {
    return [...snapshots];
  }
  const cutoff = nowMs - duration;
  return snapshots.filter((snapshot) => snapshot.time >= cutoff);
}

/**
 * `snapshots` are the history inside the range, oldest first. `currentValue` and
 * `currentNetContributions` are today's, taken from the ledger: they stand in for the
 * end of the range, so money moved after the last stored point is not read as profit.
 */
export function periodChange(
  snapshots: readonly ValuationSnapshot[],
  currentValue: number,
  currentNetContributions: number,
): PortfolioPeriodChange | undefined {
  const first = snapshots[0];
  if (first === undefined) {
    return undefined;
  }
  const startProfit = first.value - first.netContributions;
  const endProfit = currentValue - currentNetContributions;
  const profit = endProfit - startProfit;
  const deposited = Math.max(currentNetContributions - first.netContributions, 0);
  const capital = first.value + deposited;
  return {
    profit,
    percentage: capital > 0 ? profit / capital : undefined,
  };
}

/** Realized plus unrealized P&L (`PortfolioStatistics::total_pnl`). */
export function totalPnl(
  stats: Pick<PortfolioStatistics, 'realizedPnl' | 'unrealizedPnl'>,
): number {
  return stats.realizedPnl + stats.unrealizedPnl;
}

/**
 * Statistics derived from open holdings, value history and transactions
 * (`PortfolioStatistics::new`). Pass `currency` to stamp the protocol's `PortfolioStatistics`
 * wire shape directly.
 */
export function portfolioStatistics(
  currency: PortfolioCurrency,
  holdings: readonly PortfolioHolding[],
  history: readonly ValuationSnapshot[],
  transactions: readonly PortfolioTransaction[],
): PortfolioStatistics {
  return portfolioStatisticsWithClosed(currency, holdings, [], history, transactions);
}

/**
 * Statistics that also count the positions closed completely: their realized profit is
 * part of the total, and each is a win or a loss in the results
 * (`PortfolioStatistics::with_closed`).
 */
export function portfolioStatisticsWithClosed(
  currency: PortfolioCurrency,
  holdings: readonly PortfolioHolding[],
  closed: readonly PortfolioClosedPosition[],
  history: readonly ValuationSnapshot[],
  transactions: readonly PortfolioTransaction[],
): PortfolioStatistics {
  let totalValue = 0;
  let costBasis = 0;
  let realizedPnl = 0;
  let unrealizedPnl = 0;
  let pricedCost = 0;
  let previousDayValue = 0;
  let currentDayValue = 0;

  for (const holding of holdings) {
    if (holding.value !== undefined) {
      totalValue += holding.value;
    }
    costBasis += holding.costBasis;
    realizedPnl += holding.realizedPnl;
    if (holding.unrealizedPnl !== undefined) {
      unrealizedPnl += holding.unrealizedPnl;
      pricedCost += holding.costBasis;
    }
    if (holding.price !== undefined && holding.previousDayPrice !== undefined) {
      previousDayValue += holding.quantity * holding.previousDayPrice;
      currentDayValue += holding.quantity * holding.price;
    }
  }
  for (const position of closed) {
    realizedPnl += position.realizedPnl;
  }

  const assetResults: AssetResult[] = [];
  for (const holding of holdings) {
    const pnl = holdingTotalPnl(holding);
    if (pnl === undefined) {
      continue;
    }
    const percent = holdingPnlPercent(holding);
    assetResults.push(
      percent !== undefined
        ? { asset: holding.asset, totalPnl: pnl, pnlPercent: percent }
        : { asset: holding.asset, totalPnl: pnl },
    );
  }
  for (const position of closed) {
    assetResults.push({
      asset: position.asset,
      totalPnl: position.realizedPnl,
    });
  }
  assetResults.sort((a, b) => totalCmp(b.totalPnl, a.totalPnl));

  let best: AssetResult | undefined;
  let worst: AssetResult | undefined;
  let winners = 0;
  let losers = 0;
  for (const result of assetResults) {
    if (result.totalPnl > 0) {
      winners += 1;
    } else if (result.totalPnl < 0) {
      losers += 1;
    }
    if (result.pnlPercent !== undefined) {
      // Match Rust's `max_by` (last maximum wins) and `min_by` (first minimum wins).
      if (best === undefined || totalCmp(result.pnlPercent, best.pnlPercent ?? 0) >= 0) {
        best = result;
      }
      if (worst === undefined || totalCmp(result.pnlPercent, worst.pnlPercent ?? 0) < 0) {
        worst = result;
      }
    }
  }

  // Days before the first purchase are an empty portfolio, not a low of zero.
  let high: Extreme | undefined;
  let low: Extreme | undefined;
  for (const point of history) {
    if (point.value === 0 && point.netContributions === 0) {
      continue;
    }
    if (high === undefined || totalCmp(point.value, high.value) >= 0) {
      high = { value: point.value, time: point.time };
    }
    if (low === undefined || totalCmp(point.value, low.value) < 0) {
      low = { value: point.value, time: point.time };
    }
  }

  let buyCount = 0;
  let sellCount = 0;
  let firstTransactionAt: EpochMs | undefined;
  let feesPaid = 0;
  for (const tx of transactions) {
    if (tx.type === 'buy') {
      buyCount += 1;
    } else if (tx.type === 'sell') {
      sellCount += 1;
    }
    if (firstTransactionAt === undefined || tx.time < firstTransactionAt) {
      firstTransactionAt = tx.time;
    }
    feesPaid += tx.fee;
  }

  const unrealizedPercent = pricedCost !== 0 ? unrealizedPnl / pricedCost : undefined;
  const dayChange =
    previousDayValue > 0 ? valueChange(previousDayValue, currentDayValue) : undefined;

  return {
    currency,
    totalValue,
    costBasis,
    realizedPnl,
    unrealizedPnl,
    ...(unrealizedPercent !== undefined ? { unrealizedPercent } : {}),
    ...(dayChange !== undefined ? { dayChange } : {}),
    ...(best !== undefined ? { best } : {}),
    ...(worst !== undefined ? { worst } : {}),
    assetResults,
    winners,
    losers,
    ...(high !== undefined ? { high } : {}),
    ...(low !== undefined ? { low } : {}),
    assetCount: holdings.length,
    transactionCount: transactions.length,
    buyCount,
    sellCount,
    ...(firstTransactionAt !== undefined ? { firstTransactionAt } : {}),
    feesPaid,
  };
}

/** Bars for `results`, relative to the widest reach on each side, plus where zero sits. */
export function pnlBars(results: readonly AssetResult[]): PnlBarsLayout {
  let negativeReach = 0;
  let positiveReach = 0;
  for (const result of results) {
    const neg = Math.max(-result.totalPnl, 0);
    const pos = Math.max(result.totalPnl, 0);
    if (neg > negativeReach) {
      negativeReach = neg;
    }
    if (pos > positiveReach) {
      positiveReach = pos;
    }
  }
  const span = Math.max(negativeReach + positiveReach, 1e-8);
  const zero = negativeReach / span;
  const bars: PnlBar[] = results.map((result) => {
    const length = Math.max(Math.abs(result.totalPnl) / span, 0);
    const isGain = result.totalPnl >= 0;
    return {
      start: isGain ? zero : zero - length,
      length,
      isGain,
    };
  });
  return { bars, zero };
}
