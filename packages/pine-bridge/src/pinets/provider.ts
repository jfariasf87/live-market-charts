// Chart `IProvider` for one PineTS instance run over a feed (`docs/pine-ts.md` §4.j "Chart
// provider"): serves the chart's own series from the live feed (hiding an unclosed forming bar for
// `calcOnEveryTick: false` strategies), the chart's own market at a coarser timeframe folded from
// it (the source's bars only for what lies before the feed), and delegates all other requests to
// the secondary provider.
import { sourceFromWatchlistSlug } from '@md/core/market/instrument';
import { UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import type { SecurityDataSource, SecurityRequest, SymbolInfo } from '@md/protocol/pine';
import type { IProvider, ISymbolInfo, Kline } from 'pinets';
import { decodeBarBlock, type FeedEntry, type PineKline } from './feeds.ts';
import {
  chartSpanOf,
  createSecondaryProvider,
  exchangePrefixOf,
  filterKlines,
  ownMarketBars,
  type SecondaryProvider,
  type SecondaryWatch,
} from './security.ts';
import { feedTimeframe } from './timeframes.ts';

/**
 * Strictly typed PineTS `ISymbolInfo` shape. Mirrors `pinets`'s `ISymbolInfo` so every field of
 * §4.j's table is type-checked even under TypeScript `nodenext` (where `pinets`'s extensionless
 * `.d.ts` imports resolve to `any`).
 */
export interface PineSymbolInfo {
  current_contract: string;
  description: string;
  isin: string;
  main_tickerid: string;
  prefix: string;
  root: string;
  ticker: string;
  tickerid: string;
  type: string;
  basecurrency: string;
  country: string;
  currency: string;
  timezone: string;
  employees: number;
  industry: string;
  sector: string;
  shareholders: number;
  shares_outstanding_float: number;
  shares_outstanding_total: number;
  expiration_date: number;
  session: string;
  volumetype: string;
  mincontract: number;
  minmove: number;
  mintick: number;
  pointvalue: number;
  pricescale: number;
  recommendations_buy: number;
  recommendations_buy_strong: number;
  recommendations_date: number;
  recommendations_hold: number;
  recommendations_sell: number;
  recommendations_sell_strong: number;
  recommendations_total: number;
  target_price_average: number;
  target_price_date: number;
  target_price_estimates: number;
  target_price_high: number;
  target_price_low: number;
  target_price_median: number;
}

/** Configuration for `createChartProvider`. */
export interface ChartProviderOptions {
  /** Feed whose bars are read at call time so `updateTail` sees spliced bars. */
  readonly feed: FeedEntry;
  /** Run clock in epoch milliseconds (or getter for live ticks). */
  readonly nowMs: number | (() => number);
  /**
   * When `false` (strategies with `calc_on_every_tick = false`), omits a trailing bar that has not
   * closed by `nowMs`. Defaults to `true`.
   */
  readonly calcOnEveryTick?: boolean;
  /**
   * Secondary provider for `request.security` calls: either a `SecondaryProvider` function from
   * `createSecondaryProvider`, a `SecurityDataSource` (wrapped automatically over the feed's
   * exchange and span), or omitted / `null` for no secondary data.
   */
  readonly secondary?: SecondaryProvider | SecurityDataSource | null;
  /** Observer called when a `SecurityDataSource` passed in `secondary` throws or returns bad bars. */
  readonly onSecurityError?: (error: unknown, request: SecurityRequest) => void;
  /** Explicit feed timeframe string; defaults to `feedTimeframe(feed.bars, feed.barSeconds)`. */
  readonly timeframe?: string;
  /** Where the run records the series of its own market it folded from the feed (R15). */
  readonly watch?: SecondaryWatch;
}

/** PineTS `IProvider` for one instance run, exposing the feed's PineTS timeframe string. */
export interface ChartProvider extends IProvider {
  readonly timeframe: string;
  getMarketData(
    tickerId: string,
    timeframe: string,
    limit?: number,
    sDate?: number,
    eDate?: number,
  ): Promise<(PineKline & Kline)[]>;
  getSymbolInfo(tickerId: string): Promise<PineSymbolInfo & ISymbolInfo>;
  configure(config: unknown): void;
}

function isSecurityDataSource(
  value: SecondaryProvider | SecurityDataSource,
): value is SecurityDataSource {
  return typeof value === 'object' && value !== null && 'candles' in value;
}

/** Builds PineTS's `ISymbolInfo` from the chart's `SymbolInfo` and a requested `tickerId`. */
export function buildSymbolInfo(
  chartSymbol: SymbolInfo,
  requestedTickerId: string,
): PineSymbolInfo & ISymbolInfo {
  const chartPrefix = exchangePrefixOf(chartSymbol.tickerId);
  const isChart = requestedTickerId === chartSymbol.tickerId;

  let prefix: string;
  let ticker: string;
  let tickerid: string;

  if (isChart) {
    prefix = chartPrefix;
    ticker = chartSymbol.ticker;
    tickerid = chartSymbol.tickerId;
  } else {
    const colon = requestedTickerId.indexOf(':');
    if (colon > 0 && sourceFromWatchlistSlug(requestedTickerId.slice(0, colon)) !== undefined) {
      prefix = requestedTickerId.slice(0, colon);
      ticker = requestedTickerId.slice(colon + 1);
      tickerid = requestedTickerId;
    } else {
      prefix = chartPrefix;
      ticker = requestedTickerId;
      tickerid = chartPrefix.length > 0 ? `${chartPrefix}:${requestedTickerId}` : requestedTickerId;
    }
  }

  const isStock = chartSymbol.kind === 'stock';

  return {
    current_contract: '',
    description: ticker,
    isin: '',
    main_tickerid: chartSymbol.tickerId,
    prefix,
    root: ticker,
    ticker,
    tickerid,
    type: chartSymbol.kind,
    basecurrency: chartSymbol.baseCurrency ?? '',
    country: '',
    currency: chartSymbol.currency,
    timezone: isStock ? 'America/New_York' : 'Etc/UTC',
    employees: Number.NaN,
    industry: '',
    sector: '',
    shareholders: Number.NaN,
    shares_outstanding_float: Number.NaN,
    shares_outstanding_total: Number.NaN,
    expiration_date: Number.NaN,
    session: isStock ? '0930-1600' : '24x7',
    volumetype: '',
    mincontract: 0,
    minmove: 1,
    mintick: 0.01,
    pointvalue: 1,
    pricescale: 100,
    recommendations_buy: Number.NaN,
    recommendations_buy_strong: Number.NaN,
    recommendations_date: Number.NaN,
    recommendations_hold: Number.NaN,
    recommendations_sell: Number.NaN,
    recommendations_sell_strong: Number.NaN,
    recommendations_total: Number.NaN,
    target_price_average: Number.NaN,
    target_price_date: Number.NaN,
    target_price_estimates: Number.NaN,
    target_price_high: Number.NaN,
    target_price_low: Number.NaN,
    target_price_median: Number.NaN,
  };
}

/**
 * Creates a PineTS `IProvider` for one instance run over `options.feed`.
 * Reads `options.feed.bars` at call time so `updateTail` sees spliced bars.
 */
export function createChartProvider(options: ChartProviderOptions): ChartProvider {
  const { feed, calcOnEveryTick = true } = options;
  const rawNowMs = options.nowMs;
  const readNowMs = typeof rawNowMs === 'function' ? rawNowMs : () => rawNowMs;

  function visibleChartBars(): readonly (PineKline & Kline)[] {
    const bars = feed.bars;
    if (calcOnEveryTick || bars.length === 0) {
      return bars;
    }
    const last = bars[bars.length - 1];
    if (last === undefined) return bars;
    const nowMs = readNowMs();
    if (last.closeTime === UNCONFIRMED_CLOSE_TIME || last.closeTime > nowMs) {
      return bars.slice(0, bars.length - 1);
    }
    return bars;
  }

  function currentTimeframe(): string {
    return options.timeframe ?? feedTimeframe(feed.bars, feed.barSeconds);
  }

  /**
   * The chart's own market at a coarser timeframe: the feed folded, which moves with every tick,
   * after the source's bars that close before the first folded one, asked for only when the call
   * reaches back that far. A source whose bars are cut elsewhere (a day from another hour) leaves
   * a gap at the seam, never two bars over one time.
   */
  async function ownMarket(
    tickerId: string,
    timeframe: string,
    own: Float64Array,
    limit?: number,
    sDate?: number,
    eDate?: number,
  ): Promise<(PineKline & Kline)[]> {
    const decoded = decodeBarBlock(own);
    const folded = decoded.ok ? decoded.value : [];
    if (options.watch !== undefined && !options.watch.comparing) {
      options.watch.folds.set(`${tickerId}\u0000${timeframe}`, { tickerId, timeframe, bars: own });
    }
    const first = folded[0]?.openTime;
    const older =
      secondaryProvider !== null && (first === undefined || sDate === undefined || sDate < first)
        ? (await secondaryProvider(tickerId, timeframe)).filter(
            (bar) => first === undefined || bar.closeTime < first,
          )
        : [];
    return filterKlines([...older, ...folded], limit, sDate, eDate);
  }

  let secondaryProvider: SecondaryProvider | null = null;
  if (options.secondary !== undefined && options.secondary !== null) {
    if (isSecurityDataSource(options.secondary)) {
      secondaryProvider = createSecondaryProvider({
        source: options.secondary,
        exchange: exchangePrefixOf(feed.symbol.tickerId),
        chartSpan: () => chartSpanOf(visibleChartBars(), feed.barSeconds),
        onError: options.onSecurityError,
      });
    } else {
      secondaryProvider = options.secondary;
    }
  }

  return {
    get timeframe(): string {
      return currentTimeframe();
    },

    async getMarketData(
      tickerId: string,
      timeframe: string,
      limit?: number,
      sDate?: number,
      eDate?: number,
    ): Promise<(PineKline & Kline)[]> {
      if (tickerId === feed.symbol.tickerId && timeframe === currentTimeframe()) {
        return filterKlines(visibleChartBars(), limit, sDate, eDate);
      }
      const own = ownMarketBars({ ...feed, bars: visibleChartBars() }, tickerId, timeframe);
      if (own !== null) return ownMarket(tickerId, timeframe, own, limit, sDate, eDate);
      if (secondaryProvider === null) {
        return [];
      }
      return secondaryProvider(tickerId, timeframe, limit, sDate, eDate);
    },

    async getSymbolInfo(tickerId: string): Promise<PineSymbolInfo & ISymbolInfo> {
      return buildSymbolInfo(feed.symbol, tickerId);
    },

    configure(): void {},
  };
}
