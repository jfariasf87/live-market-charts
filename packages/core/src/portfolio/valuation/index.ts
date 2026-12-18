// Ported from DegenView src/service/portfolio/quotes.rs (`build_projection`, `open_assets`,
// `aggregate_history`) and src/ui/portfolio/holdings.rs (the sort orders) (GPL-3.0-only).
// A selection of portfolios valued in one currency, from the ledgers and the current quotes:
// prices and fees converted at each transaction's date, live prices at today's rate and the day's
// change at yesterday's, history points at their own day's rate. Pure: the quotes, the rates and
// the time are given.

import type { EntityId, EpochMs } from '@md/protocol/base';
import type { Quote } from '@md/protocol/market';
import type {
  PortfolioAsset,
  PortfolioClosedPosition,
  PortfolioCurrency,
  PortfolioHolding,
  PortfolioHoldingsSort,
  PortfolioPriceStatus,
  PortfolioTransaction,
  ValuationSnapshot,
} from '@md/protocol/portfolio';
import { marketKey } from '../../market/instrument/index.ts';
import {
  holdingsAndClosed,
  replayPositions,
  uniqueAssets,
  valuePositions,
} from '../accounting/index.ts';
import { DAY_MS, sumIntraday } from '../history/index.ts';
import {
  assetDisplayTicker,
  holdingDayChangePercent,
  holdingPnlPercent,
  holdingTotalPnl,
  type PortfolioQuote,
} from '../types/index.ts';

/** A value, or the currency that could not be converted to the one asked for. */
/** Interface used by portfolio valuation, history and alerts to convert between currencies. */
export interface ExchangeRates {
  /** How many `to` one `from` buys at `at` (now when absent), or `undefined` when not known. */
  rate(from: PortfolioCurrency, to: PortfolioCurrency, at?: EpochMs): number | undefined;
  /** Warms current FX/BTC rates asynchronously when needed. */
  ensureCurrent?(): Promise<void>;
  /** Warms historical FX/BTC rates covering `[fromMs, toMs]` asynchronously. */
  ensureRange?(fromMs: EpochMs, toMs: EpochMs, involvesBtc?: boolean): Promise<void>;
}

export type Converted<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly from: PortfolioCurrency };

/** The holdings of a selection, valued. */
export interface Valuation {
  readonly holdings: PortfolioHolding[];
  readonly closed: PortfolioClosedPosition[];
  readonly priceStatus: PortfolioPriceStatus;
  /** The ledger with every price and fee in the valuation's currency. */
  readonly transactions: PortfolioTransaction[];
}

/**
 * The transactions with their prices and fees in `currency`, each at its own date's rate
 * (`build_projection`). A rate that is not known fails the whole conversion: a cost basis that
 * mixes currencies would be wrong in every figure after it.
 */
export function convertTransactions(
  transactions: readonly PortfolioTransaction[],
  currency: PortfolioCurrency,
  rates: ExchangeRates,
): Converted<PortfolioTransaction[]> {
  const converted: PortfolioTransaction[] = [];
  for (const transaction of transactions) {
    let { price, fee } = transaction;
    if (price !== undefined && transaction.priceCurrency !== currency) {
      const rate = rates.rate(transaction.priceCurrency, currency, transaction.time);
      if (rate === undefined) return { ok: false, from: transaction.priceCurrency };
      price *= rate;
    }
    if (fee !== 0 && transaction.feeCurrency !== currency) {
      const rate = rates.rate(transaction.feeCurrency, currency, transaction.time);
      if (rate === undefined) return { ok: false, from: transaction.feeCurrency };
      fee *= rate;
    }
    converted.push({
      ...transaction,
      ...(price === undefined ? {} : { price }),
      fee,
      priceCurrency: currency,
      feeCurrency: currency,
    });
  }
  return { ok: true, value: converted };
}

/**
 * The assets held now (`open_assets`): a position sold down to nothing needs no price. A ledger
 * that cannot be replayed is reported elsewhere; every asset it mentions is priced.
 */
export function openAssets(
  transactions: readonly PortfolioTransaction[],
  portfolioIds: ReadonlySet<EntityId>,
): PortfolioAsset[] {
  const own = transactions.filter((transaction) => portfolioIds.has(transaction.portfolioId));
  const held = holdingsAndClosed(own, portfolioIds, undefined, new Map(), 0);
  return held.ok ? held.value.holdings.map((holding) => holding.asset) : uniqueAssets(own);
}

/** Whether a quote carries a price (`Freshness::Unavailable | Unsupported` carry none). */
function pricedLast(quote: Quote): number | undefined {
  if (quote.freshness === 'unavailable' || quote.freshness === 'unsupported') return undefined;
  const { last } = quote;
  return last !== undefined && Number.isFinite(last) && last > 0 ? last : undefined;
}

/**
 * The live prices of `assets` in `currency`, by market key: today's price at today's rate, and the
 * price a day ago (`last − change`) at yesterday's rate, or today's when that is not known. A
 * market without a price, or whose currency cannot be converted, is left out: unpriced, never
 * zero. A live or closed market's price is current now; a stale one is as old as its quote.
 */
export function quoteBook(
  assets: readonly PortfolioAsset[],
  quotes: readonly Quote[],
  currency: PortfolioCurrency,
  rates: ExchangeRates,
  now: EpochMs,
): Map<string, PortfolioQuote> {
  const byMarket = new Map(quotes.map((quote) => [marketKey(quote.market), quote]));
  const book = new Map<string, PortfolioQuote>();
  for (const asset of assets) {
    const key = marketKey(asset.market);
    const quote = byMarket.get(key);
    if (quote === undefined) continue;
    const last = pricedLast(quote);
    if (last === undefined) continue;
    const rate = rates.rate(asset.quoteCurrency, currency, now);
    if (rate === undefined) continue;
    const previousRate = rates.rate(asset.quoteCurrency, currency, now - DAY_MS) ?? rate;
    const current = quote.freshness === 'live' || quote.freshness === 'market_closed';
    book.set(key, {
      price: last * rate,
      previousDayPrice:
        quote.change === undefined ? undefined : (last - quote.change) * previousRate,
      timestamp: current ? now : (quote.time ?? 0),
    });
  }
  return book;
}

/** How current the valuation's prices are: none missing, none stale. */
export function priceStatusOf(holdings: readonly PortfolioHolding[]): PortfolioPriceStatus {
  if (holdings.some((holding) => holding.price === undefined)) return 'partial';
  if (holdings.some((holding) => holding.priceStale)) return 'cached';
  return 'live';
}

/** Descending by a figure; holdings without it go last, in their order. */
function descending(figure: (holding: PortfolioHolding) => number | undefined) {
  return (a: PortfolioHolding, b: PortfolioHolding): number => {
    const left = figure(a);
    const right = figure(b);
    if (left === undefined || right === undefined) {
      return (left === undefined ? 1 : 0) - (right === undefined ? 1 : 0);
    }
    return right - left;
  };
}

/** The holdings in the portfolio's sort: the asset A to Z, every figure largest first. */
export function sortHoldings(
  holdings: readonly PortfolioHolding[],
  sort: PortfolioHoldingsSort,
): PortfolioHolding[] {
  switch (sort) {
    case 'asset':
      return holdings.toSorted((a, b) => {
        const left = assetDisplayTicker(a.asset);
        const right = assetDisplayTicker(b.asset);
        return left < right ? -1 : left > right ? 1 : 0;
      });
    case 'current_value':
      return holdings.toSorted(descending((holding) => holding.value));
    case 'allocation':
      return holdings.toSorted(descending((holding) => holding.allocation));
    case 'day_change':
      return holdings.toSorted(descending(holdingDayChangePercent));
    case 'profit_loss':
      return holdings.toSorted(descending(holdingTotalPnl));
    case 'profit_loss_percent':
      return holdings.toSorted(descending(holdingPnlPercent));
  }
}

/**
 * The selection's holdings and closed positions in `currency`, or the currency a transaction is in
 * that cannot be converted; `undefined` when the ledger cannot be replayed.
 */
export function valueSelection(
  transactions: readonly PortfolioTransaction[],
  portfolioIds: ReadonlySet<EntityId>,
  quotes: readonly Quote[],
  currency: PortfolioCurrency,
  sort: PortfolioHoldingsSort,
  rates: ExchangeRates,
  now: EpochMs,
): Converted<Valuation> | undefined {
  const converted = convertTransactions(transactions, currency, rates);
  if (!converted.ok) return converted;
  const positions = replayPositions(converted.value, portfolioIds);
  if (!positions.ok) return undefined;
  const assets = valuePositions(positions.value, new Map(), now).holdings.map(
    (holding) => holding.asset,
  );
  const valued = valuePositions(
    positions.value,
    quoteBook(assets, quotes, currency, rates, now),
    now,
  );
  return {
    ok: true,
    value: {
      holdings: sortHoldings(valued.holdings, sort),
      closed: valued.closed,
      priceStatus: priceStatusOf(valued.holdings),
      transactions: converted.value,
    },
  };
}

/**
 * Stored history of several portfolios in `currency`, each point at its own day's rate, added up
 * point for point (`aggregate_history`). A point that cannot be converted fails it: a sum missing
 * one portfolio would read as a loss.
 */
export function convertHistory(
  series: readonly {
    readonly baseCurrency: PortfolioCurrency;
    readonly points: readonly ValuationSnapshot[];
  }[],
  currency: PortfolioCurrency,
  rates: ExchangeRates,
): Converted<ValuationSnapshot[]> {
  const converted: ValuationSnapshot[][] = [];
  for (const { baseCurrency, points } of series) {
    const list: ValuationSnapshot[] = [];
    for (const point of points) {
      const rate = rates.rate(baseCurrency, currency, point.time);
      if (rate === undefined) return { ok: false, from: baseCurrency };
      list.push({
        ...point,
        value: point.value * rate,
        netContributions: point.netContributions * rate,
        realizedPnl: point.realizedPnl * rate,
        unrealizedPnl: point.unrealizedPnl * rate,
      });
    }
    converted.push(list);
  }
  return {
    ok: true,
    value: converted.length === 1 ? (converted[0] ?? []) : sumIntraday(converted),
  };
}
