// StreamManager & in-process MarketBus: shares one upstream WebSocket per exchange topic set,
// folds live base klines into every subscribed timeframe with `@md/core/market/live`, polls
// non-streamed sources over `CandleService`, and publishes bar, reset and quote events. A line of
// points (a prediction market's) is polled a point apart, since each poll downloads the whole line,
// and its newest point follows the market's quotes in between (the second charts review's R9).
import type { FoldPlan } from '@md/core/market/bucket';
import { marketKey } from '@md/core/market/instrument';
import { lineRefreshMs } from '@md/core/market/line';
import { LiveFold } from '@md/core/market/live';
import { timeframeLabel } from '@md/core/market/timeframe';
import {
  type Candle,
  type EpochMs,
  type MarketRef,
  SOURCE_DISPLAY_NAMES,
  type SourceId,
  type Timeframe,
  UNCONFIRMED_CLOSE_TIME,
} from '@md/protocol/base';
import { isPredictionSource, type Quote, type QuoteReferenceKind } from '@md/protocol/market';
import type { SubscriptionErrorCode } from '@md/protocol/ws';
import type {
  CandleSubscription,
  MarketProvider,
  QuoteSubscription,
  SourceQuote,
  StreamKline,
  StreamQuote,
} from '@md/providers/provider';
import type { Clock, Timer } from '../../contracts/clock.ts';
import type { Logger } from '../../contracts/logger.ts';
import type {
  BarEvent,
  CandleService,
  Lease,
  MarketBus,
  QuoteEvent,
  QuotesService,
  Series,
  SeriesResetEvent,
} from '../../contracts/market.ts';
import {
  buildProviderMap,
  foldPlanFor,
  isPointLine,
  type ProviderSourceInput,
} from '../candles/providers.ts';
import type { RandomIntSource } from './backoff.ts';
import { TopicPool, type TopicPoolStats } from './pool.ts';
import {
  createNodeWebSocketFactory,
  providerSocketFactory,
  type UpstreamSocketFactory,
} from './socket.ts';

/** Default REST polling interval for sources without a kline socket (e.g. Coinbase: 5 s). */
export const DEFAULT_REST_POLL_MS = 5_000;

export interface StreamManagerOptions {
  readonly providers: ProviderSourceInput;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Optional `CandleService` used to poll non-streamed sources (such as Coinbase). */
  readonly candles?: CandleService;
  /** Optional `QuotesService` (D-12) to delegate quote demand to when wired. */
  readonly quotesService?: QuotesService;
  /** Custom upstream WebSocket factory (defaults to `ws`, or fixture adapter for FixtureProvider). */
  readonly socketFactory?: UpstreamSocketFactory;
  readonly randomInt?: RandomIntSource;
  /**
   * REST refresh interval for sources without `candleStream`. Default 5,000 ms. A line of points
   * is polled no faster than its point spacing (`lineRefreshMs`).
   */
  readonly restPollIntervalMs?: number;
  /** Whether a connector is currently enabled in Settings. */
  readonly isEnabled?: (source: SourceId) => boolean;
}

export type BarSubscriptionValidation =
  | { readonly ok: true; readonly plan: FoldPlan }
  | { readonly ok: false; readonly code: SubscriptionErrorCode; readonly message: string };

/** `MarketBus` backed by live upstream streams, with inspection and lifecycle controls. */
export interface StreamManager extends MarketBus {
  /** Validates whether `series` can be streamed or polled by its configured provider. */
  validateBars(series: Series): BarSubscriptionValidation;
  /** Publishes a `Quote` (for example from D-12's `QuotesService` REST refresh) onto the bus. */
  publishQuote(quote: Quote): void;
  /** Turns `source` on or off live, closing sockets/pollers immediately when turned off. */
  setSourceEnabled(source: SourceId, enabled: boolean): void;
  /** Returns active topic and connection counts for `source`'s candle or quote pool. */
  poolStats(source: SourceId, kind: 'candles' | 'quotes'): TopicPoolStats | undefined;
  /** Stops every upstream connection and REST poll timer cleanly. */
  close(): void;
}

interface BarListenerEntry {
  readonly listener: (event: BarEvent | SeriesResetEvent) => void;
}

interface ActiveBarSeries {
  readonly key: string;
  readonly market: MarketRef;
  readonly canonicalMarketKey: string;
  readonly timeframe: Timeframe;
  readonly base: Timeframe;
  readonly fold: LiveFold;
  readonly candles: Candle[];
  readonly listeners: Set<BarListenerEntry>;
  finalizedOpenTime: EpochMs | null;
  upstreamLease: Lease | null;
  pollTimer: Timer | null;
  /** A line's quotes, which move its newest point between polls. */
  quoteLease: Lease | null;
  polling: boolean;
}

interface QuoteListenerEntry {
  readonly markets: readonly MarketRef[];
  readonly marketKeys: ReadonlySet<string>;
  readonly listener: (event: QuoteEvent) => void;
  readonly upstreamLeases: Lease[];
}

function referenceKindForSource(source: SourceId): QuoteReferenceKind {
  if (source === 'alpaca') return 'previous_close';
  if (isPredictionSource(source) || source === 'coin_market_cap') return 'window';
  return 'rolling_24h';
}

/** Converts a provider `SourceQuote` tick into a protocol-valid `Quote`. */
export function sourceQuoteToProtocolQuote(
  market: MarketRef,
  sourceQuote: SourceQuote,
  nowMs: EpochMs,
): Quote {
  const price = sourceQuote.price;
  const ref = sourceQuote.referencePrice;
  const hasValidRef =
    ref !== undefined &&
    Number.isFinite(ref) &&
    (ref > 0 || (ref === 0 && isPredictionSource(market.source)));

  let change: number | undefined;
  let changePercent: number | undefined;
  let reference: Quote['reference'];
  if (hasValidRef) {
    change = price - ref;
    changePercent = isPredictionSource(market.source) ? change * 100 : (change / ref) * 100;
    reference = {
      kind: referenceKindForSource(market.source),
      price: ref,
    };
  }

  const hasVolume =
    sourceQuote.volume24h !== undefined &&
    Number.isFinite(sourceQuote.volume24h) &&
    sourceQuote.volume24h >= 0;

  return {
    market: { source: market.source, symbol: market.symbol },
    freshness: 'live',
    last: price,
    ...(change === undefined ? {} : { change }),
    ...(changePercent === undefined ? {} : { changePercent }),
    ...(reference === undefined ? {} : { reference }),
    ...(hasVolume ? { volume24h: sourceQuote.volume24h } : {}),
    ...(hasVolume && sourceQuote.volumeUnit !== undefined
      ? { volumeUnit: sourceQuote.volumeUnit }
      : {}),
    time: sourceQuote.time ?? nowMs,
  };
}

function seriesId(market: MarketRef, timeframe: Timeframe): string {
  return `${marketKey(market)}\u0000${timeframeLabel(timeframe)}`;
}

function candleTopicKey(source: SourceId, sub: CandleSubscription): string {
  return `${marketKey({ source, symbol: sub.symbol })}\u0000${timeframeLabel(sub.base)}`;
}

function quoteTopicKey(source: SourceId, sub: QuoteSubscription): string {
  return marketKey({ source, symbol: sub.symbol });
}

/**
 * Creates the server's `StreamManager` and `MarketBus` over the configured `MarketProvider`s.
 */
export function createStreamManager(options: StreamManagerOptions): StreamManager {
  const providers = buildProviderMap(options.providers);
  const clock = options.clock;
  const log = options.logger.child({ module: 'stream-manager' });
  const candleService = options.candles;
  const quotesService = options.quotesService;
  const defaultSocketFactory = options.socketFactory ?? createNodeWebSocketFactory();
  const restPollIntervalMs = Math.max(100, options.restPollIntervalMs ?? DEFAULT_REST_POLL_MS);
  const isEnabled = (source: SourceId): boolean =>
    options.isEnabled === undefined ? true : options.isEnabled(source);

  const candlePools = new Map<SourceId, TopicPool<CandleSubscription, StreamKline>>();
  const quotePools = new Map<SourceId, TopicPool<QuoteSubscription, StreamQuote>>();
  const activeBarSeries = new Map<string, ActiveBarSeries>();
  /** Index from candle topic key (`marketKey + base`) -> active series fed by that base topic. */
  const seriesByBaseTopic = new Map<string, Set<ActiveBarSeries>>();
  const quoteSubscribers = new Set<QuoteListenerEntry>();
  /** Remembers the caller's MarketRef spelling per canonical market key for quote delivery. */
  const quoteMarketRefs = new Map<string, MarketRef>();
  let closed = false;

  function socketFactoryFor(
    provider: MarketProvider,
    kind: 'kline' | 'quote',
  ): UpstreamSocketFactory {
    return providerSocketFactory(provider, kind, options.socketFactory ?? defaultSocketFactory);
  }

  function getCandlePool(
    provider: MarketProvider,
  ): TopicPool<CandleSubscription, StreamKline> | undefined {
    const spec = provider.candleStream;
    if (spec === undefined) return undefined;
    let pool = candlePools.get(provider.source);
    if (pool === undefined) {
      pool = new TopicPool<CandleSubscription, StreamKline>({
        spec,
        keyOf: (sub) => candleTopicKey(provider.source, sub),
        clock,
        socketFactory: socketFactoryFor(provider, 'kline'),
        logger: log.child({ source: provider.source, stream: 'candles' }),
        randomInt: options.randomInt,
        onMessage: (kline) => {
          handleIncomingKline(provider.source, kline);
        },
        onLinkChange: (subs, up, reconnected) => {
          if (up && reconnected) {
            handleUpstreamReconnect(provider.source, subs);
          }
        },
        onError: (error) => {
          log.warn({ source: provider.source, err: String(error) }, 'Candle stream error');
        },
      });
      candlePools.set(provider.source, pool);
    }
    return pool;
  }

  function getQuotePool(
    provider: MarketProvider,
  ): TopicPool<QuoteSubscription, StreamQuote> | undefined {
    const spec = provider.quoteStream;
    if (spec === undefined) return undefined;
    let pool = quotePools.get(provider.source);
    if (pool === undefined) {
      pool = new TopicPool<QuoteSubscription, StreamQuote>({
        spec,
        keyOf: (sub) => quoteTopicKey(provider.source, sub),
        clock,
        socketFactory: socketFactoryFor(provider, 'quote'),
        logger: log.child({ source: provider.source, stream: 'quotes' }),
        randomInt: options.randomInt,
        onMessage: (tick) => {
          handleIncomingQuote(provider.source, tick);
        },
        onError: (error) => {
          log.warn({ source: provider.source, err: String(error) }, 'Quote stream error');
        },
      });
      quotePools.set(provider.source, pool);
    }
    return pool;
  }

  function emitBarEvent(series: ActiveBarSeries, event: BarEvent | SeriesResetEvent): void {
    for (const entry of [...series.listeners]) {
      if (!series.listeners.has(entry)) continue;
      try {
        entry.listener(event);
      } catch (error) {
        log.error(
          { series: series.key, err: error instanceof Error ? error.message : String(error) },
          'MarketBus bar listener threw',
        );
      }
    }
  }

  function applyKlineToSeries(series: ActiveBarSeries, kline: Candle): void {
    const result = series.fold.apply(
      series.timeframe,
      series.base,
      series.candles,
      kline,
      clock.now(),
    );
    if (result === null) return;

    // Keep bounded history in the fold series (only the newest 2 bars are needed for rollover).
    if (series.candles.length > 2) {
      series.candles.splice(0, series.candles.length - 2);
    }

    // If this kline rolled over from an earlier bucket that was not yet emitted as final, emit the
    // final state of the closed bucket first so listeners observe its closure in order.
    if (
      result.closed !== null &&
      result.closed.closeTime !== UNCONFIRMED_CLOSE_TIME &&
      series.finalizedOpenTime !== result.closed.openTime
    ) {
      series.finalizedOpenTime = result.closed.openTime;
      emitBarEvent(series, {
        type: 'bar',
        market: series.market,
        timeframe: series.timeframe,
        candle: { ...result.closed },
        final: true,
      });
    }

    const isFinal = result.final && result.candle.closeTime !== UNCONFIRMED_CLOSE_TIME;
    if (isFinal) {
      series.finalizedOpenTime = result.candle.openTime;
    }
    emitBarEvent(series, {
      type: 'bar',
      market: series.market,
      timeframe: series.timeframe,
      candle: { ...result.candle },
      final: isFinal,
    });
  }

  function handleIncomingKline(source: SourceId, kline: StreamKline): void {
    const topicKey = candleTopicKey(source, { symbol: kline.symbol, base: kline.base });
    const subscribers = seriesByBaseTopic.get(topicKey);
    if (subscribers === undefined || subscribers.size === 0) return;

    for (const series of [...subscribers]) {
      if (!activeBarSeries.has(series.key)) continue;
      applyKlineToSeries(series, kline.candle);
    }
  }

  function handleUpstreamReconnect(source: SourceId, subs: readonly CandleSubscription[]): void {
    for (const sub of subs) {
      const topicKey = candleTopicKey(source, sub);
      const subscribers = seriesByBaseTopic.get(topicKey);
      if (subscribers === undefined) continue;
      for (const series of [...subscribers]) {
        if (!activeBarSeries.has(series.key)) continue;
        const lastOpen = series.candles.at(-1)?.openTime;
        series.fold.reset();
        emitBarEvent(series, {
          type: 'reset',
          market: series.market,
          timeframe: series.timeframe,
          reason: 'upstream_gap',
          ...(lastOpen === undefined ? {} : { since: lastOpen }),
        });
      }
    }
  }

  function handleIncomingQuote(source: SourceId, tick: StreamQuote): void {
    const key = marketKey({ source, symbol: tick.symbol });
    const market = quoteMarketRefs.get(key) ?? { source, symbol: tick.symbol };
    const quote = sourceQuoteToProtocolQuote(market, tick.quote, clock.now());
    publishQuote(quote);
  }

  function publishQuote(quote: Quote): void {
    const key = marketKey(quote.market);
    const event: QuoteEvent = { type: 'quote', quote };
    for (const entry of [...quoteSubscribers]) {
      if (!quoteSubscribers.has(entry)) continue;
      if (!entry.marketKeys.has(key)) continue;
      try {
        entry.listener(event);
      } catch (error) {
        log.error(
          { market: key, err: error instanceof Error ? error.message : String(error) },
          'MarketBus quote listener threw',
        );
      }
    }
  }

  /**
   * A quote of a line's market: its newest point at the quoted price, as each poll's own newest
   * point is (the provider's `replaceLastPrice`). A quote older than the point is not newer news.
   */
  function applyLineQuote(series: ActiveBarSeries, quote: Quote): void {
    const last = series.candles.at(-1);
    const price = quote.last;
    if (last === undefined || price === undefined || quote.freshness !== 'live') return;
    if ((quote.time ?? clock.now()) < last.openTime || price === last.close) return;
    applyKlineToSeries(series, { ...last, open: price, high: price, low: price, close: price });
  }

  function startRestPoll(series: ActiveBarSeries): void {
    if (candleService === undefined) return;
    const line = isPointLine(series.market.source);
    const pollOnce = async (): Promise<void> => {
      if (closed || !activeBarSeries.has(series.key) || series.polling) return;
      series.polling = true;
      try {
        const result = await candleService.candles(
          {
            source: series.market.source,
            symbol: series.market.symbol,
            timeframe: series.timeframe,
            limit: 2,
          },
          { lane: 'background' },
        );
        if (!result.ok || closed || !activeBarSeries.has(series.key)) return;
        for (const candle of result.value.candles) {
          applyKlineToSeries(series, candle);
        }
      } catch (error) {
        log.warn({ series: series.key, err: String(error) }, 'REST candle poll failed');
      } finally {
        series.polling = false;
      }
    };

    const interval = line
      ? Math.max(restPollIntervalMs, lineRefreshMs(series.timeframe))
      : restPollIntervalMs;
    series.pollTimer = clock.every(interval, () => {
      void pollOnce();
    });
    if (!line) return;
    // A line's poll comes an hour apart on an hourly line: its newest point is known at once, and
    // follows the quotes from then on.
    void pollOnce();
    series.quoteLease = quotes([series.market], (event) => applyLineQuote(series, event.quote));
  }

  /** Stops what feeds `series` from upstream: its socket topic, its poll and its quotes. */
  function detachSeriesUpstream(series: ActiveBarSeries): void {
    series.pollTimer?.cancel();
    series.pollTimer = null;
    series.quoteLease?.release();
    series.quoteLease = null;
    const topicKey = candleTopicKey(series.market.source, {
      symbol: series.market.symbol,
      base: series.base,
    });
    const group = seriesByBaseTopic.get(topicKey);
    if (group !== undefined) {
      group.delete(series);
      if (group.size === 0) seriesByBaseTopic.delete(topicKey);
    }
    series.upstreamLease?.release();
    series.upstreamLease = null;
  }

  function validateBars(series: Series): BarSubscriptionValidation {
    if (!isEnabled(series.market.source)) {
      const name = SOURCE_DISPLAY_NAMES[series.market.source];
      return {
        ok: false,
        code: 'unknown_market',
        message: `${name} is turned off in Settings.`,
      };
    }
    const provider = providers.get(series.market.source);
    if (provider === undefined) {
      const name = SOURCE_DISPLAY_NAMES[series.market.source];
      return {
        ok: false,
        code: 'unknown_market',
        message: `${name} is not available.`,
      };
    }
    const plan = foldPlanFor(provider, series.timeframe);
    if (plan === null) {
      const name = SOURCE_DISPLAY_NAMES[series.market.source];
      return {
        ok: false,
        code: 'unsupported_timeframe',
        message: `${name} has no ${timeframeLabel(series.timeframe)} history.`,
      };
    }
    return { ok: true, plan };
  }

  function bars(series: Series, listener: (event: BarEvent | SeriesResetEvent) => void): Lease {
    if (closed) {
      return { release: () => {} };
    }
    const canonicalTf = timeframeLabel(series.timeframe);
    const market: MarketRef = {
      source: series.market.source,
      symbol: series.market.symbol.trim(),
    };
    const key = seriesId(market, canonicalTf);

    let active = activeBarSeries.get(key);
    if (active === undefined) {
      const provider = providers.get(market.source);
      const plan = provider === undefined ? null : foldPlanFor(provider, canonicalTf);
      const base = plan?.base ?? canonicalTf;
      active = {
        key,
        market,
        canonicalMarketKey: marketKey(market),
        timeframe: canonicalTf,
        base,
        fold: new LiveFold(),
        candles: [],
        listeners: new Set(),
        finalizedOpenTime: null,
        upstreamLease: null,
        pollTimer: null,
        quoteLease: null,
        polling: false,
      };
      activeBarSeries.set(key, active);

      if (provider !== undefined && plan !== null && isEnabled(market.source)) {
        attachSeriesUpstream(active, provider, plan);
      }
    }

    const entry: BarListenerEntry = { listener };
    active.listeners.add(entry);

    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        const current = activeBarSeries.get(key);
        if (current === undefined) return;
        current.listeners.delete(entry);
        if (current.listeners.size > 0) return;

        // Last subscriber for this series released: clean up fold state, timers, and upstream lease.
        activeBarSeries.delete(key);
        detachSeriesUpstream(current);
      },
    };
  }

  function quotes(markets: readonly MarketRef[], listener: (event: QuoteEvent) => void): Lease {
    if (closed || markets.length === 0) {
      return { release: () => {} };
    }
    const normalizedMarkets = markets.map((market) => ({
      source: market.source,
      symbol: market.symbol.trim(),
    }));
    const marketKeys = new Set<string>();
    for (const market of normalizedMarkets) {
      const key = marketKey(market);
      marketKeys.add(key);
      if (!quoteMarketRefs.has(key)) {
        quoteMarketRefs.set(key, market);
      }
    }

    const upstreamLeases: Lease[] = [];
    if (quotesService !== undefined) {
      upstreamLeases.push(quotesService.lease(normalizedMarkets));
    } else {
      for (const market of normalizedMarkets) {
        const provider = providers.get(market.source);
        if (provider === undefined) continue;
        const pool = getQuotePool(provider);
        if (pool !== undefined) {
          upstreamLeases.push(pool.acquire({ symbol: market.symbol }));
        }
      }
    }

    const entry: QuoteListenerEntry = {
      markets: normalizedMarkets,
      marketKeys,
      listener,
      upstreamLeases,
    };
    quoteSubscribers.add(entry);

    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        quoteSubscribers.delete(entry);
        for (const lease of entry.upstreamLeases) {
          lease.release();
        }
        // Prune cached MarketRef spellings that no subscriber watches any longer.
        for (const key of entry.marketKeys) {
          let stillWatched = false;
          for (const sub of quoteSubscribers) {
            if (sub.marketKeys.has(key)) {
              stillWatched = true;
              break;
            }
          }
          if (!stillWatched) {
            quoteMarketRefs.delete(key);
          }
        }
      },
    };
  }

  function attachSeriesUpstream(
    active: ActiveBarSeries,
    provider: MarketProvider,
    plan: FoldPlan,
  ): void {
    const pool = getCandlePool(provider);
    if (pool !== undefined) {
      const topicKey = candleTopicKey(active.market.source, {
        symbol: active.market.symbol,
        base: plan.base,
      });
      let group = seriesByBaseTopic.get(topicKey);
      if (group === undefined) {
        group = new Set();
        seriesByBaseTopic.set(topicKey, group);
      }
      group.add(active);
      active.upstreamLease = pool.acquire({ symbol: active.market.symbol, base: plan.base });
    } else {
      startRestPoll(active);
    }
  }

  function setSourceEnabled(source: SourceId, enabled: boolean): void {
    if (closed) return;
    if (!enabled) {
      for (const series of activeBarSeries.values()) {
        if (series.market.source === source) detachSeriesUpstream(series);
      }
      const candlePool = candlePools.get(source);
      if (candlePool !== undefined) {
        candlePool.close();
        candlePools.delete(source);
      }
      const quotePool = quotePools.get(source);
      if (quotePool !== undefined) {
        quotePool.close();
        quotePools.delete(source);
      }
      return;
    }

    const provider = providers.get(source);
    if (provider === undefined) return;
    for (const series of activeBarSeries.values()) {
      if (series.market.source !== source) continue;
      if (series.upstreamLease !== null || series.pollTimer !== null) continue;
      const plan = foldPlanFor(provider, series.timeframe);
      if (plan === null) continue;
      attachSeriesUpstream(series, provider, plan);
      const lastOpen = series.candles.at(-1)?.openTime;
      series.fold.reset();
      emitBarEvent(series, {
        type: 'reset',
        market: series.market,
        timeframe: series.timeframe,
        reason: 'upstream_gap',
        ...(lastOpen === undefined ? {} : { since: lastOpen }),
      });
    }
  }

  function poolStats(source: SourceId, kind: 'candles' | 'quotes'): TopicPoolStats | undefined {
    const pool = kind === 'candles' ? candlePools.get(source) : quotePools.get(source);
    return pool?.stats();
  }

  function close(): void {
    if (closed) return;
    closed = true;
    for (const series of activeBarSeries.values()) {
      series.pollTimer?.cancel();
      series.quoteLease?.release();
      series.upstreamLease?.release();
    }
    activeBarSeries.clear();
    seriesByBaseTopic.clear();
    for (const sub of quoteSubscribers) {
      for (const lease of sub.upstreamLeases) {
        lease.release();
      }
    }
    quoteSubscribers.clear();
    quoteMarketRefs.clear();
    for (const pool of candlePools.values()) {
      pool.close();
    }
    candlePools.clear();
    for (const pool of quotePools.values()) {
      pool.close();
    }
    quotePools.clear();
  }

  return {
    bars,
    quotes,
    validateBars,
    publishQuote,
    setSourceEnabled,
    poolStats,
    close,
  };
}
