// Ported from DegenView src/service/watchlist_quotes/mod.rs (`WatchlistQuoteCoordinator`, `run`)
// (GPL-3.0-only).
// The server's `QuotesService`: holders lease markets, the engine merges their needs, and a loop
// every 250 ms forgets idle markets, keeps one ticker socket per streamed source carrying what is
// wanted of it, hands the ticks it heard to the engine (a busy feed becomes a few updates a second),
// and polls each due source once per round. Every quote that changes goes to `publish`: the stream
// manager's bus, which the browser's socket, the alert runners and paper trading listen to.
import { apiSymbol, marketKey } from '@md/core/market/instrument';
import { unavailableQuote, unsupportedQuote } from '@md/core/watchlist';
import { type MarketRef, SOURCE_DISPLAY_NAMES, type SourceId } from '@md/protocol/base';
import type { Quote } from '@md/protocol/market';
import type { FetchOptions, QuoteSubscription, StreamQuote } from '@md/providers/provider';
import type { Clock, Timer } from '../../contracts/clock.ts';
import type { Logger } from '../../contracts/logger.ts';
import type { Lease, QuotesService } from '../../contracts/market.ts';
import { buildProviderMap, type ProviderSourceInput } from '../candles/providers.ts';
import type { RandomIntSource } from '../stream/backoff.ts';
import { TopicPool } from '../stream/pool.ts';
import {
  createNodeWebSocketFactory,
  providerSocketFactory,
  type UpstreamSocketFactory,
} from '../stream/socket.ts';
import { QuoteBook } from './book.ts';
import {
  type QuoteCapabilities,
  QuoteEngine,
  type QuoteEngineConfig,
  type QuoteProviderHealth,
  type QuoteTick,
} from './engine.ts';
import { fetchQuotes, pollRound } from './fetch.ts';

/** How often the loop runs: a busy feed becomes a few updates a second per product (`TICK`). */
export const QUOTE_TICK_MS = 250;

export interface QuotesServiceOptions {
  readonly providers: ProviderSourceInput;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Where each changed quote goes: the stream manager's `publishQuote`. */
  readonly publish?: (quote: Quote) => void;
  /** The ticker sockets' factory; default real WebSockets (the fixture provider uses its own). */
  readonly socketFactory?: UpstreamSocketFactory;
  readonly randomInt?: RandomIntSource;
  readonly config?: Partial<QuoteEngineConfig>;
  readonly isEnabled?: (source: SourceId) => boolean;
}

/**
 * How `request` asks: the provider's options, and the most extra requests it may spend in each
 * source's batch finding symbols the provider refuses (`ISOLATION_BUDGET` when absent; a site whose
 * requests come from strangers keeps it small).
 */
export interface QuoteRequestOptions extends FetchOptions {
  readonly isolationBudget?: number;
}

/** The quotes service, with lifecycle and connector controls. */
export interface QuotesServiceHandle extends QuotesService {
  /**
   * What `request(markets)` would ask each provider now, in requests: one per page of the
   * provider's batch size, for the markets it neither holds fresh nor knows the provider refuses.
   * A page the provider refuses may cost up to the isolation budget more.
   */
  requestPages(markets: readonly MarketRef[]): ReadonlyMap<SourceId, number>;
  request(markets: readonly MarketRef[], options: QuoteRequestOptions): Promise<Quote[]>;
  /** Live health summary per source that has watched markets. */
  providerHealth(): QuoteProviderHealth[];
  /** Turns `source` on or off live, tearing down sockets and marking rows off immediately. */
  setSourceEnabled(source: SourceId, enabled: boolean): void;
  /** Re-syncs a source's stream capability (for example when Kalshi credentials are saved/removed). */
  refreshCapabilities(source: SourceId): void;
  /** Stops the loop and closes every ticker socket. */
  close(): void;
}

/** A quote of `market` as `market` spells it: the held one, or none yet. */
function respelled(quote: Quote | undefined, market: MarketRef): Quote {
  return quote === undefined ? unavailableQuote(market) : { ...quote, market };
}

/** The quotes service over `options.providers`, running until `close`. */
export function createQuotesService(options: QuotesServiceOptions): QuotesServiceHandle {
  const { clock } = options;
  const providers = buildProviderMap(options.providers);
  const log = options.logger.child({ module: 'quotes' });
  const isEnabled = (source: SourceId): boolean =>
    options.isEnabled === undefined ? true : options.isEnabled(source);
  const capabilities = (source: SourceId): QuoteCapabilities => {
    if (!isEnabled(source)) {
      return { rest: false, stream: false, disabled: true };
    }
    const provider = providers.get(source);
    return { rest: provider?.quotes !== undefined, stream: provider?.quoteStream !== undefined };
  };
  const book = new QuoteBook((changed) => {
    for (const quote of changed) options.publish?.(quote);
  });
  const engine = new QuoteEngine(book, capabilities, options.config);
  const otherwise = options.socketFactory ?? createNodeWebSocketFactory();
  const pools = new Map<SourceId, TopicPool<QuoteSubscription, StreamQuote>>();
  /** The products each source's socket carries now, with their leases. */
  const carried = new Map<SourceId, Map<string, Lease>>();
  let heard: QuoteTick[] = [];
  let holders = 0;
  let lastRound = Number.NEGATIVE_INFINITY;
  let polling = false;
  let closed = false;

  const poolOf = (source: SourceId): TopicPool<QuoteSubscription, StreamQuote> | undefined => {
    const provider = providers.get(source);
    if (provider?.quoteStream === undefined) return undefined;
    let pool = pools.get(source);
    if (pool === undefined) {
      pool = new TopicPool<QuoteSubscription, StreamQuote>({
        spec: provider.quoteStream,
        keyOf: (sub) => sub.symbol.toUpperCase(),
        clock,
        socketFactory: providerSocketFactory(provider, 'quote', otherwise),
        logger: log.child({ source, stream: 'quotes' }),
        ...(options.randomInt === undefined ? {} : { randomInt: options.randomInt }),
        onMessage: (tick) => {
          heard.push({ source, symbol: tick.symbol, quote: tick.quote });
        },
        onError: (error) => {
          log.warn({ source, err: String(error) }, 'Quote stream error');
        },
      });
      pools.set(source, pool);
    }
    return pool;
  };

  /** One socket set per streamed source, carrying every product a holder wants of it. */
  const syncSockets = (): void => {
    const sources = new Set<SourceId>([...carried.keys()]);
    for (const [source, provider] of providers)
      if (provider.quoteStream !== undefined) sources.add(source);
    for (const source of sources) {
      const wanted = new Set(engine.streamProducts(source));
      const held = carried.get(source) ?? new Map<string, Lease>();
      for (const [product, lease] of held) {
        if (!wanted.has(product)) {
          lease.release();
          held.delete(product);
        }
      }
      for (const product of wanted) {
        if (held.has(product)) continue;
        const lease = poolOf(source)?.acquire({ symbol: product });
        if (lease !== undefined) held.set(product, lease);
      }
      if (held.size > 0) carried.set(source, held);
      else carried.delete(source);
    }
  };

  const round = (): void => {
    polling = true;
    lastRound = clock.now();
    void pollRound(
      engine,
      (source) => (isEnabled(source) ? providers.get(source)?.quotes : undefined),
      () => clock.now(),
      {
        lane: 'background',
      },
    )
      .catch((error: unknown) => {
        log.error({ err: String(error) }, 'Quote round failed');
      })
      .finally(() => {
        polling = false;
      });
  };

  const tick = (): void => {
    if (closed) return;
    const now = clock.now();
    engine.expire(now);
    syncSockets();
    if (heard.length > 0) {
      const ticks = heard;
      heard = [];
      engine.receiveTicks(ticks, now);
    }
    if (!polling && engine.hasSubscriptions() && now - lastRound >= engine.pollIntervalMs) round();
  };
  const loop: Timer = clock.every(QUOTE_TICK_MS, tick);

  const current = (markets: readonly MarketRef[]): Quote[] =>
    markets.map((market) => respelled(book.get(marketKey(market)), market));

  /**
   * What a request for `markets` asks the providers now, by source: those not held fresh and not
   * refused by the provider within its retry time (they are answered as held). A turned-off source
   * is answered as off.
   */
  const planRequest = (markets: readonly MarketRef[]) => {
    const now = clock.now();
    const due = new Map<SourceId, Map<string, MarketRef>>();
    const unsupported = new Map<string, Quote>();
    for (const market of markets) {
      const key = marketKey(market);
      if (!isEnabled(market.source)) {
        unsupported.set(
          key,
          unsupportedQuote(
            market,
            `${SOURCE_DISPLAY_NAMES[market.source]} is turned off in Settings.`,
          ),
        );
        continue;
      }
      const held = book.get(key);
      if (held !== undefined && (held.freshness === 'live' || held.freshness === 'market_closed')) {
        continue;
      }
      if (engine.isRejected(key, now)) continue;
      let ofSource = due.get(market.source);
      if (ofSource === undefined) {
        ofSource = new Map();
        due.set(market.source, ofSource);
      }
      ofSource.set(key, market);
    }
    return { due, unsupported };
  };

  return {
    lease(markets: readonly MarketRef[]): Lease {
      if (closed || markets.length === 0) return { release: () => {} };
      holders += 1;
      const holder = holders;
      engine.update(holder, markets, clock.now());
      syncSockets();
      let released = false;
      return {
        release: () => {
          if (released || closed) return;
          released = true;
          engine.release(holder, clock.now());
          syncSockets();
        },
      };
    },

    current,

    requestPages(markets: readonly MarketRef[]): ReadonlyMap<SourceId, number> {
      const pages = new Map<SourceId, number>();
      for (const [source, wanted] of planRequest(markets).due) {
        const quotes = providers.get(source)?.quotes;
        if (quotes !== undefined) {
          pages.set(source, Math.ceil(wanted.size / Math.max(quotes.maxSymbols, 1)));
        }
      }
      return pages;
    },

    async request(markets: readonly MarketRef[], options: QuoteRequestOptions): Promise<Quote[]> {
      // Held fresh, or refused by the provider a moment ago: answered at once. The rest are asked
      // now, one batch per source.
      const { isolationBudget, ...fetchOptions } = options;
      const { due, unsupported } = planRequest(markets);
      await Promise.all(
        [...due].map(async ([source, wanted]) => {
          const quotes = providers.get(source)?.quotes;
          if (quotes === undefined) {
            for (const [key, market] of wanted) {
              unsupported.set(key, unsupportedQuote(market, 'This provider has no quotes'));
            }
            return;
          }
          const requests = [...wanted].map(([key, market]) => ({
            key,
            market,
            symbol: apiSymbol(market),
          }));
          const outcome = await fetchQuotes(
            source,
            quotes,
            requests.map((request) => request.symbol),
            fetchOptions,
            isolationBudget,
          );
          // What a request learns serves every holder too; unwanted, it is forgotten in ten minutes.
          engine.apply({ source, requests }, outcome, clock.now());
        }),
      );
      return markets.map((market) => {
        const key = marketKey(market);
        return unsupported.get(key) ?? respelled(book.get(key), market);
      });
    },

    providerHealth(): QuoteProviderHealth[] {
      return engine.providerHealth();
    },

    setSourceEnabled(source: SourceId, enabled: boolean): void {
      if (closed) return;
      if (!enabled) {
        const held = carried.get(source);
        if (held !== undefined) {
          for (const lease of held.values()) lease.release();
          carried.delete(source);
        }
        const pool = pools.get(source);
        if (pool !== undefined) {
          pool.close();
          pools.delete(source);
        }
      }
      engine.onSourceStateChanged(source, enabled, clock.now());
      syncSockets();
    },

    refreshCapabilities(source: SourceId): void {
      if (closed) return;
      const held = carried.get(source);
      if (held !== undefined) {
        for (const lease of held.values()) lease.release();
        carried.delete(source);
      }
      const pool = pools.get(source);
      if (pool !== undefined) {
        pool.close();
        pools.delete(source);
      }
      engine.refreshCapabilities(clock.now());
      syncSockets();
    },

    close(): void {
      if (closed) return;
      closed = true;
      loop.cancel();
      for (const held of carried.values()) for (const lease of held.values()) lease.release();
      carried.clear();
      for (const pool of pools.values()) pool.close();
      pools.clear();
    },
  };
}
