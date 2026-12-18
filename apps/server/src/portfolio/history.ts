// Ported from DegenView src/service/portfolio/history.rs (`HistoryRebuilder`, `rebuild`,
// `daily_bars`, `intraday_bars`, `in_currency`) and src/host/portfolio/mod.rs (`drive_history`,
// `accept_rebuilt`) (GPL-3.0-only).
// Each portfolio's daily value history, kept up to date on the server: one point per local
// midnight, built from the ledger and daily candles by `@md/core/portfolio/history`, rebuilt from
// where a ledger edit invalidated it, and stored with `saveHistory` only while the ledger is still
// the one it was built from. And the 1D chart's points, from the last day's 15-minute candles.

import { marketKey } from '@md/core/market/instrument';
import { holdings, uniqueAssets } from '@md/core/portfolio/accounting';
import {
  buildSnapshots,
  DAY_MS,
  INTRADAY_WINDOW_MS,
  type IntradayBars,
  intradaySnapshots,
  LOOKBACK_MS,
  rebuildStart,
  startOfDay,
  transactionsFingerprint,
} from '@md/core/portfolio/history';
import { toProtocolValuationSnapshot } from '@md/core/portfolio/types';
import { convertTransactions } from '@md/core/portfolio/valuation';
import type { ZoneOffsetAt } from '@md/core/portfolio/zone';
import type { Candle, EntityId, EpochMs, Timeframe } from '@md/protocol/base';
import { MAX_CANDLE_LIMIT } from '@md/protocol/market';
import type {
  Portfolio,
  PortfolioAsset,
  PortfolioCurrency,
  PortfolioTransaction,
  ValuationSnapshot,
} from '@md/protocol/portfolio';
import type { Clock } from '../contracts/clock.ts';
import type { Logger } from '../contracts/logger.ts';
import type { CandleService } from '../contracts/market.ts';
import type { PortfolioRepository } from '../contracts/repositories/portfolio.ts';
import type { ExchangeRates } from './rates.ts';

/** Providers are asked about this many assets at once (`PARALLEL_FETCHES`). */
export const PARALLEL_FETCHES = 6;
/** A rebuild that priced nothing waits this long before the next attempt (`RETRY_MS`). */
export const RETRY_MS = 60_000;
/** A rebuild that priced only some assets is stored, and tried again after this long. */
export const PARTIAL_RETRY_MS = 10 * 60_000;
/** Fresh enough that a 1D chart reuses the candles it already has (`INTRADAY_FRESH_MS`). */
export const INTRADAY_FRESH_MS = 5 * 60_000;

export interface HistoryKeeperOptions {
  readonly portfolios: PortfolioRepository;
  readonly candles: CandleService;
  readonly rates: ExchangeRates;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** The daily histories and the 1D chart's points. */
export interface HistoryKeeper {
  /**
   * Starts rebuilding `portfolio`'s history in `zone` where it is missing days or a ledger edit
   * invalidated it, unless a rebuild runs or waits after a failure. Says whether one runs now.
   */
  refresh(portfolio: Portfolio, zone: ZoneOffsetAt): boolean;
  /** Whether `portfolioId`'s history is being rebuilt. */
  isRebuilding(portfolioId: EntityId): boolean;
  /**
   * The last day of `portfolio`'s value every 30 minutes, in its own currency: each close priced
   * at the rate of the slot it is valued at.
   */
  intraday(
    portfolio: Portfolio,
    transactions: readonly PortfolioTransaction[],
  ): Promise<ValuationSnapshot[]>;
  /** Waits for the rebuilds in flight, having asked their candle requests to stop. */
  stop(): Promise<void>;
}

/** The candles of `asset` at `timeframe` from `from` up to `to`, oldest first; none on a failure. */
async function fetchCandles(
  candles: CandleService,
  asset: PortfolioAsset,
  timeframe: Timeframe,
  range: { readonly from: EpochMs; readonly to: EpochMs } | undefined,
  limit: number,
  signal: AbortSignal,
): Promise<Candle[]> {
  const answer = await candles.candles(
    {
      source: asset.market.source,
      symbol: asset.market.symbol,
      timeframe,
      limit,
      ...(range === undefined ? {} : range),
    },
    { lane: 'background', signal },
  );
  return answer.ok ? answer.value.candles.toSorted((a, b) => a.openTime - b.openTime) : [];
}

/** Whether `transaction`'s price or fee is in another currency than `base`: it needs a rate. */
function pricedElsewhere(transaction: PortfolioTransaction, base: PortfolioCurrency): boolean {
  return (
    (transaction.price !== undefined && transaction.priceCurrency !== base) ||
    (transaction.fee !== 0 && transaction.feeCurrency !== base)
  );
}

/** Runs `fetch` for every asset, a few at a time, keeping what came back non-empty by key. */
async function fetchAll<T>(
  assets: readonly PortfolioAsset[],
  fetch: (asset: PortfolioAsset) => Promise<T | undefined>,
): Promise<Map<string, T>> {
  const fetched = new Map<string, T>();
  for (let start = 0; start < assets.length; start += PARALLEL_FETCHES) {
    const chunk = assets.slice(start, start + PARALLEL_FETCHES);
    const answers = await Promise.all(chunk.map(fetch));
    chunk.forEach((asset, index) => {
      const answer = answers[index];
      if (answer !== undefined) fetched.set(marketKey(asset.market), answer);
    });
  }
  return fetched;
}

/** Creates the history keeper; its rebuilds run in the background until `stop`. */
export function createHistoryKeeper(options: HistoryKeeperOptions): HistoryKeeper {
  const { portfolios, candles, rates, clock } = options;
  const log = options.logger.child({ module: 'portfolio-history' });
  const inFlight = new Map<EntityId, Promise<void>>();
  const retryAfter = new Map<EntityId, EpochMs>();
  const intradayCache = new Map<string, { readonly at: EpochMs; readonly bars: IntradayBars }>();
  const abort = new AbortController();

  /**
   * `series` priced in the portfolio's currency, each candle at its own day's rate
   * (`in_currency`). A day with no rate has no candle: unpriced, not priced wrongly.
   */
  function inCurrency(series: readonly Candle[], asset: PortfolioAsset, portfolio: Portfolio) {
    if (asset.quoteCurrency === portfolio.baseCurrency) return [...series];
    const converted: Candle[] = [];
    for (const candle of series) {
      const rate = rates.rate(asset.quoteCurrency, portfolio.baseCurrency, candle.openTime);
      if (rate === undefined) continue;
      converted.push({
        ...candle,
        open: candle.open * rate,
        high: candle.high * rate,
        low: candle.low * rate,
        close: candle.close * rate,
      });
    }
    return converted;
  }

  /**
   * Warms the rates `portfolio`'s history needs from `first` to `now`: its markets' quote
   * currencies, and the price and fee of each transaction in another currency, at its own date
   * however long before `first` it was.
   */
  async function ensureRates(
    portfolio: Portfolio,
    transactions: readonly PortfolioTransaction[],
    first: EpochMs,
    now: EpochMs,
  ): Promise<void> {
    const base = portfolio.baseCurrency;
    const assets = uniqueAssets(transactions);
    const foreign = transactions.filter((transaction) => pricedElsewhere(transaction, base));
    if (foreign.length === 0 && assets.every((asset) => asset.quoteCurrency === base)) return;
    const involvesBtc =
      base === 'btc' ||
      assets.some((asset) => asset.quoteCurrency === 'btc') ||
      foreign.some((each) => each.priceCurrency === 'btc' || each.feeCurrency === 'btc');
    const earliest = Math.min(first, ...foreign.map((transaction) => transaction.time));
    await rates.ensureRange?.(earliest - DAY_MS, now + DAY_MS, involvesBtc);
  }

  /**
   * `transactions` with every price and fee in `portfolio`'s currency, each at its own date's rate
   * (`convertTransactions`, as the holdings are valued); `undefined` when one cannot be converted.
   */
  function inOwnCurrency(
    transactions: readonly PortfolioTransaction[],
    portfolio: Portfolio,
  ): PortfolioTransaction[] | undefined {
    const converted = convertTransactions(transactions, portfolio.baseCurrency, rates);
    return converted.ok ? converted.value : undefined;
  }

  async function rebuild(
    portfolio: Portfolio,
    transactions: readonly PortfolioTransaction[],
    from: EpochMs,
    replaceFrom: EpochMs,
    zone: ZoneOffsetAt,
  ): Promise<void> {
    const now = clock.now();
    const basis = transactionsFingerprint(transactions);
    const assets = uniqueAssets(transactions);
    const first = from - LOOKBACK_MS;
    await ensureRates(portfolio, transactions, first, now);
    const ledger = inOwnCurrency(transactions, portfolio);
    if (ledger === undefined) {
      // A price that cannot be converted would cost every point after it in the wrong unit: the
      // history is kept as it is until the rate is known.
      retryAfter.set(portfolio.id, clock.now() + RETRY_MS);
      return;
    }
    const bars = await fetchAll(assets, async (asset) => {
      const series = await fetchCandles(
        candles,
        asset,
        '1D',
        { from: first - DAY_MS, to: now + DAY_MS },
        MAX_CANDLE_LIMIT,
        abort.signal,
      );
      const priced = inCurrency(series, asset, portfolio);
      return priced.length === 0 ? undefined : priced;
    });
    if (abort.signal.aborted) return;
    if (bars.size === 0) {
      // Nothing could be priced: the history is kept as it is, not stored as a column of zeros.
      retryAfter.set(portfolio.id, clock.now() + RETRY_MS);
      return;
    }
    // Where an asset's candles begin later than its first transaction needs, the days before are
    // unpriced, not worth nothing: no point is made for them.
    let coveredFrom: EpochMs | undefined;
    for (const asset of assets) {
      const key = marketKey(asset.market);
      const firstBar = bars.get(key)?.[0]?.openTime;
      const held = transactions
        .filter((transaction) => marketKey(transaction.asset.market) === key)
        .map((transaction) => transaction.time);
      if (firstBar === undefined || held.length === 0) continue;
      if (firstBar > Math.min(...held) + LOOKBACK_MS + DAY_MS) {
        coveredFrom = Math.max(coveredFrom ?? firstBar + DAY_MS, firstBar + DAY_MS);
      }
    }
    const built = buildSnapshots(portfolio.id, ledger, assets, bars, from, now, zone);
    const points = built
      .filter((point) => coveredFrom === undefined || point.time >= coveredFrom)
      .map(toProtocolValuationSnapshot);
    // Stored only while the portfolio still has exactly the transactions it was built from.
    const current = portfolios.ledger(portfolio.id);
    if (!current.ok || transactionsFingerprint(current.value) !== basis) return;
    const incomplete = bars.size < assets.length;
    const saved = portfolios.saveHistory(
      portfolio.id,
      replaceFrom,
      points,
      incomplete ? from : undefined,
    );
    if (!saved.ok) {
      log.warn({ portfolioId: portfolio.id, code: saved.error.code }, 'History not saved');
      retryAfter.set(portfolio.id, clock.now() + RETRY_MS);
    } else if (incomplete) {
      retryAfter.set(portfolio.id, clock.now() + PARTIAL_RETRY_MS);
    } else {
      retryAfter.delete(portfolio.id);
    }
  }

  return {
    refresh(portfolio, zone) {
      if (inFlight.has(portfolio.id)) return true;
      const now = clock.now();
      if (now < (retryAfter.get(portfolio.id) ?? Number.NEGATIVE_INFINITY)) return false;
      const ledger = portfolios.ledger(portfolio.id);
      const history = portfolios.history(portfolio.id);
      if (!ledger.ok || !history.ok) return false;
      // A ledger that cannot be replayed would come out as zeros: kept as it is until fixed.
      if (!holdings(ledger.value, new Set([portfolio.id]), undefined, new Map(), 0).ok) {
        return false;
      }
      const { points, staleFrom } = history.value;
      // Points stamped at another zone's midnights are rebuilt whole in this one.
      const misaligned = points.some((point) => startOfDay(point.time, zone) !== point.time);
      const kept = misaligned ? [] : points;
      const from = rebuildStart(
        portfolio.id,
        {
          portfolios: [portfolio],
          transactions: ledger.value,
          historicalSnapshots: kept.map((point) => ({ ...point, portfolioId: portfolio.id })),
          selectedPortfolioId: null,
          invalidatedAfter:
            misaligned || staleFrom === undefined ? {} : { [portfolio.id]: staleFrom },
        },
        now,
        zone,
      );
      if (from === undefined) return false;
      const firstPoint = points[0]?.time;
      const replaceFrom =
        misaligned && firstPoint !== undefined ? Math.min(firstPoint, from) : from;
      const running = rebuild(portfolio, ledger.value, from, replaceFrom, zone)
        .catch((error: unknown) => {
          log.error(
            {
              portfolioId: portfolio.id,
              err: error instanceof Error ? error.message : String(error),
            },
            'History rebuild failed',
          );
          retryAfter.set(portfolio.id, clock.now() + RETRY_MS);
        })
        .finally(() => inFlight.delete(portfolio.id));
      inFlight.set(portfolio.id, running);
      return true;
    },

    isRebuilding(portfolioId) {
      return inFlight.has(portfolioId);
    },

    async intraday(portfolio, transactions) {
      const now = clock.now();
      await ensureRates(portfolio, transactions, now - INTRADAY_WINDOW_MS - LOOKBACK_MS, now);
      const ledger = inOwnCurrency(transactions, portfolio);
      // A price that cannot be converted costs no point in the wrong unit: the day is left out.
      if (ledger === undefined) return [];
      const assets = uniqueAssets(ledger);
      const bars = await fetchAll(assets, async (asset) => {
        const key = marketKey(asset.market);
        const cached = intradayCache.get(key);
        if (cached !== undefined && now - cached.at < INTRADAY_FRESH_MS) return cached.bars;
        // Alpaca has no 15-minute candle, so its last day is sampled hourly.
        const hourly = asset.market.source === 'alpaca';
        const series = await fetchCandles(
          candles,
          asset,
          hourly ? '1h' : '15m',
          undefined,
          hourly ? 48 : 120,
          abort.signal,
        );
        if (series.length === 0) return undefined;
        const fetched: IntradayBars = { bars: series, spanMs: hourly ? 3_600_000 : 900_000 };
        intradayCache.set(key, { at: now, bars: fetched });
        return fetched;
      });
      // The cache keeps each market's own units, which portfolios of every currency share: each
      // close is priced in this portfolio's currency at its slot's own rate before the slot is
      // added up. Where a rate is not known the asset is unpriced and the point says so, never
      // valued at a guess.
      const rate = (asset: PortfolioAsset, at: EpochMs) =>
        rates.rate(asset.quoteCurrency, portfolio.baseCurrency, at);
      return intradaySnapshots(ledger, portfolio.id, bars, rate, now).map(
        toProtocolValuationSnapshot,
      );
    },

    async stop() {
      abort.abort();
      await Promise.all(inFlight.values());
    },
  };
}
