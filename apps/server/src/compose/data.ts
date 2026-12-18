// The market data services, composed once over one provider list and one candle cache: the
// connector switches, candles (D-10), quotes and the stream manager's bus (D-11, D-12), the browser
// socket hub and search. Nothing of a person's: no alerts, no documents. The personal server adds
// its alerts on top (`composeMarket`); the online site uses this as it is.
import type { SourceId } from '@md/protocol/base';
import type { MarketProvider } from '@md/providers/provider';
import type { Clock } from '../contracts/clock.ts';
import type { Logger } from '../contracts/logger.ts';
import type { SettingsRepository } from '../contracts/repositories/settings.ts';
import { type Database, type OpenFailure, openCandleCache } from '../db/index.ts';
import {
  type CandleServiceLimits,
  createCandleService,
  type ManagedCandleService,
} from '../market/candles/index.ts';
import {
  type ConnectorController,
  createConnectorController,
  type ProviderKeyService,
} from '../market/connectors/index.ts';
import { createQuotesService, type QuotesServiceHandle } from '../market/quotes/index.ts';
import {
  CACHE_MIGRATIONS,
  createSearchService,
  type SearchService,
  SqliteCatalogStore,
} from '../market/search/index.ts';
import { createStreamManager, type StreamManager } from '../market/stream/index.ts';
import { createWsHub, type WsExtension, type WsHub, type WsLimits } from '../ws/index.ts';

/** The services an extension of the socket hub may use. */
export interface MarketServices {
  readonly candles: ManagedCandleService;
  readonly quotes: QuotesServiceHandle;
  readonly streams: StreamManager;
}

export interface MarketDataOptions {
  /** One instance per source (`createProviderRegistry`), shared by every service. */
  readonly providers: readonly MarketProvider[];
  /** `dataFiles(dir).candles` (`candleCacheFile`): the candle tables and the market catalogs. */
  readonly cacheFile: string;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Where the connector switches are kept; absent, they are fixed at `disabledProviders`. */
  readonly settings?: Pick<SettingsRepository, 'read' | 'save'>;
  /** Which keyed sources have their keys (the connector status reads it). */
  readonly providerKeys?: ProviderKeyService;
  /** Sources disabled at boot via environment (`MD_DISABLED_PROVIDERS`). */
  readonly disabledProviders?: readonly SourceId[];
  /** Overrides of the candle service's limits: the in-memory cache's size, above all. */
  readonly candleLimits?: Partial<CandleServiceLimits>;
  /** The socket hub's limits (S7), over `DEFAULT_WS_LIMITS`. */
  readonly socketLimits?: Partial<WsLimits>;
  /** Messages of the socket beyond the personal app's (the online site's rooms). */
  readonly socketExtension?: (services: MarketServices) => WsExtension;
}

export interface MarketData extends MarketServices {
  readonly providers: readonly MarketProvider[];
  readonly connectors: ConnectorController;
  readonly hub: WsHub;
  readonly search: SearchService;
  /** The open `cache/candles.sqlite`, closed by `close`. */
  readonly cache: Database;
  /**
   * Stops what the services keep running, newest holder first: the browser sockets, the upstream
   * sockets and REST polls, the quote loop and its ticker sockets, and last the cache.
   */
  close(): void;
}

export type MarketDataResult =
  | { readonly ok: true; readonly data: MarketData }
  | { readonly ok: false; readonly error: OpenFailure };

/**
 * Composes the market data services. Fails only when the cache cannot be opened at all: a damaged
 * or newer cache is started again empty (`openCandleCache`). Nothing connects or fetches until a
 * request or a browser subscription asks for it.
 */
export function composeMarketData(options: MarketDataOptions): MarketDataResult {
  const { providers, clock, logger } = options;
  // One migration list for the file: the candle tables, then `market_catalog` (D-12 wiring note).
  const opened = openCandleCache(options.cacheFile, CACHE_MIGRATIONS, logger);
  if (!opened.ok) return opened;
  const cache = opened.database;
  const providerKeys = options.providerKeys;

  let quotesHandle: QuotesServiceHandle | undefined;
  const connectors = createConnectorController({
    providers,
    ...(options.settings !== undefined ? { settings: options.settings } : {}),
    clock,
    ...(options.disabledProviders !== undefined
      ? { initialDisabled: options.disabledProviders }
      : {}),
    quoteHealth: () => quotesHandle?.providerHealth() ?? [],
    ...(providerKeys !== undefined
      ? { hasKey: (source) => providerKeys.isConfigured(source) }
      : {}),
  });

  const candles = createCandleService({
    providers,
    cache,
    clock,
    logger,
    isEnabled: (source) => connectors.isEnabled(source),
    onProviderOutcome: (source, error) => connectors.recordOutcome(source, error),
    ...(options.candleLimits !== undefined ? { limits: options.candleLimits } : {}),
  });
  // The quotes service comes first and publishes through the manager; the manager then leases
  // quote demand from the service instead of opening ticker sockets of its own (D-12 wiring note).
  const quotes = createQuotesService({
    providers,
    clock,
    logger,
    isEnabled: (source) => connectors.isEnabled(source),
    publish: (quote) => streams.publishQuote(quote),
  });
  quotesHandle = quotes;
  const streams = createStreamManager({
    providers,
    clock,
    logger,
    candles,
    quotesService: quotes,
    isEnabled: (source) => connectors.isEnabled(source),
  });
  connectors.onChange((source, enabled) => {
    streams.setSourceEnabled(source, enabled);
    quotes.setSourceEnabled(source, enabled);
  });
  const extension = options.socketExtension?.({ candles, quotes, streams });
  const hub = createWsHub({
    marketBus: streams,
    streams,
    quotes,
    clock,
    logger,
    ...(options.socketLimits !== undefined ? { limits: options.socketLimits } : {}),
    ...(extension !== undefined ? { extension } : {}),
  });
  const search = createSearchService({
    providers,
    clock,
    logger,
    catalogStore: new SqliteCatalogStore(cache),
    isEnabled: (source) => connectors.isEnabled(source),
    onProviderOutcome: (source, error) => connectors.recordOutcome(source, error),
  });

  let closed = false;
  return {
    ok: true,
    data: {
      providers,
      connectors,
      candles,
      quotes,
      streams,
      hub,
      search,
      cache,
      close: () => {
        if (closed) return;
        closed = true;
        hub.closeAll();
        streams.close();
        quotes.close();
        cache.close();
      },
    },
  };
}
