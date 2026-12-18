// Every market service of the personal server: the market data services (`data.ts`: candles,
// quotes and the stream manager's bus, the browser socket hub, search), the price alert runner
// with its sink and in-app banner (S-05), and the Pine alert runner with the server's Pine engine
// (S-06). `main.ts` hands `deps` to `buildApp`, calls `start` once the server listens and `close`
// after the HTTP server has closed.
import type { SourceId } from '@md/protocol/base';
import type { MarketProvider } from '@md/providers/provider';
import type { FetchLike } from '@md/providers/shared';
import {
  type AlertSinkHandle,
  createAlertSink,
  createBannerChannel,
} from '../alerts/events/index.ts';
import { createPineAlertRunner, createServerPineEngine } from '../alerts/pine/index.ts';
import { createPriceAlertRunner } from '../alerts/price/index.ts';
import type { Clock } from '../contracts/clock.ts';
import type { Logger } from '../contracts/logger.ts';
import type { Database, OpenFailure, Repositories } from '../db/index.ts';
import type { AppDeps } from '../http/route.ts';
import {
  type ConnectorController,
  createProviderKeyService,
  type ProviderKeyService,
} from '../market/connectors/index.ts';
import type { SecretVault } from '../secrets/index.ts';
import { composeMarketData, type MarketData } from './data.ts';

/** What the market services add to `buildApp`'s dependencies. */
export type MarketDeps = Required<
  Pick<
    AppDeps,
    | 'candles'
    | 'quotes'
    | 'search'
    | 'marketBus'
    | 'streams'
    | 'ws'
    | 'alerts'
    | 'alertEvents'
    | 'webhooks'
    | 'priceAlertRunner'
    | 'pineAlertRunner'
    | 'onSessionRevoked'
    | 'connectors'
  >
> &
  Pick<AppDeps, 'providerKeys'>;

export interface MarketCompositionOptions {
  /** One instance per source (`createProviderRegistry`), shared by every service. */
  readonly providers: readonly MarketProvider[];
  /** `dataFiles(dir).candles`: the candle tables and the market catalogs. */
  readonly cacheFile: string;
  /**
   * The data store's repositories the alert routes, the runners and the sink use; the scripts are
   * the libraries a Pine alert's script imports.
   */
  readonly store: Pick<
    Repositories,
    'alerts' | 'alertEvents' | 'settings' | 'webhooks' | 'scripts'
  >;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Optional secrets vault for sealing write-only provider API keys. */
  readonly vault?: Pick<SecretVault, 'seal' | 'open'>;
  /** Optional pre-built provider key service (shared with `createProviderRegistry` for Kalshi WS). */
  readonly providerKeys?: ProviderKeyService;
  /** Sources disabled at boot via environment (`MD_DISABLED_PROVIDERS`). */
  readonly disabledProviders?: readonly SourceId[];
  /** Optional fetch override for provider key connection tests. */
  readonly fetch?: FetchLike;
  /** Series the in-memory candle cache holds. Default `MAX_LRU_ENTRIES` (64). */
  readonly candleCacheSeries?: number;
}

export interface MarketComposition {
  readonly deps: MarketDeps;
  readonly providers: readonly MarketProvider[];
  readonly connectors: ConnectorController;
  readonly providerKeys?: ProviderKeyService;
  /** The open `cache/candles.sqlite`, closed by `close`. */
  readonly cache: Database;
  readonly sink: AlertSinkHandle;
  /** Arms the saved price and Pine alerts: their markets are leased from here on. */
  start(): void;
  /**
   * Stops everything the services keep running, newest holder first: the alert runners and their
   * leases (the Pine runner's engine thread ended), the deliveries in flight, the browser sockets,
   * the upstream sockets and REST polls, the quote loop and its ticker sockets, and last the cache.
   * Calling it again waits for the first.
   */
  close(): Promise<void>;
}

export type MarketCompositionResult =
  | { readonly ok: true; readonly market: MarketComposition }
  | { readonly ok: false; readonly error: OpenFailure };

/**
 * Composes the market services. Fails only when the cache cannot be opened at all: a damaged or
 * newer cache is started again empty (`openCandleCache`). Nothing connects or fetches until a
 * request, a browser subscription or an armed alert asks for it.
 */
export function composeMarket(options: MarketCompositionOptions): MarketCompositionResult {
  const { store, clock, logger } = options;

  let data: MarketData | undefined;
  const providerKeys =
    options.providerKeys ??
    (options.vault !== undefined
      ? createProviderKeyService({
          settings: store.settings,
          vault: options.vault,
          clock,
          ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
          onKalshiChanged: () => data?.quotes.refreshCapabilities('kalshi'),
        })
      : undefined);

  const composed = composeMarketData({
    providers: options.providers,
    cacheFile: options.cacheFile,
    clock,
    logger,
    settings: store.settings,
    ...(providerKeys !== undefined ? { providerKeys } : {}),
    ...(options.disabledProviders !== undefined
      ? { disabledProviders: options.disabledProviders }
      : {}),
    ...(options.candleCacheSeries !== undefined
      ? { candleLimits: { maxLruEntries: options.candleCacheSeries } }
      : {}),
  });
  if (!composed.ok) return composed;
  data = composed.data;
  const { candles, quotes, streams, hub, search, connectors, cache } = data;

  const banner = createBannerChannel({ hub, settings: store.settings, logger });
  const sink = createAlertSink({
    alertEvents: store.alertEvents,
    settings: store.settings,
    channels: [banner],
    logger,
  });
  const priceAlertRunner = createPriceAlertRunner({
    alerts: store.alerts,
    sink,
    quotes,
    marketBus: streams,
    clock,
    logger,
  });
  // The engine's worker thread starts with the first Pine alert or script check, not before.
  const pineAlertRunner = createPineAlertRunner({
    alerts: store.alerts,
    sink,
    candles,
    marketBus: streams,
    clock,
    logger,
    createEngine: () => createServerPineEngine({ candles, scripts: store.scripts, clock, logger }),
  });

  const marketData = data;
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= (async () => {
      priceAlertRunner.stop();
      try {
        // Before the sink flushes: a run in flight may still hand it a firing.
        await pineAlertRunner.stop();
        await sink.flush();
      } finally {
        marketData.close();
      }
    })();
    return closing;
  };

  return {
    ok: true,
    market: {
      deps: {
        candles,
        quotes,
        search,
        marketBus: streams,
        streams,
        ws: hub,
        alerts: store.alerts,
        alertEvents: store.alertEvents,
        webhooks: store.webhooks,
        priceAlertRunner,
        pineAlertRunner,
        onSessionRevoked: (sessionId) => hub.closeSession(sessionId),
        connectors,
        ...(providerKeys !== undefined ? { providerKeys } : {}),
      },
      providers: options.providers,
      connectors,
      ...(providerKeys !== undefined ? { providerKeys } : {}),
      cache,
      sink,
      start: () => {
        priceAlertRunner.start();
        pineAlertRunner.start();
      },
      close,
    },
  };
}
