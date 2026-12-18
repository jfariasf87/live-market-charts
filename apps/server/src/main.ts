// Server composition root: real system clock, config loading, SQLite store, daily backups,
// secrets vault, the market services (`compose/`), Fastify app startup, and graceful SIGINT/SIGTERM
// shutdown.
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { scheduleBackups } from './backup/index.ts';
import { composeMarket, createProviderRegistry, type MarketComposition } from './compose/index.ts';
import { DEFAULT_MARKET_CONFIG, loadConfig, type ServerConfig } from './config.ts';
import type { Clock } from './contracts/clock.ts';
import type { Logger } from './contracts/logger.ts';
import { createSystemClock, MAX_TIMEOUT_MS } from './contracts/system-clock.ts';
import { type DataStore, dataFiles, openDataStore } from './db/index.ts';
import { buildApp } from './http/app.ts';
import { createLogger } from './http/logger.ts';
import { createProviderKeyService } from './market/connectors/index.ts';
import { createOutboundSend } from './outbound/index.ts';
import { createPaperRoutes, createPaperService } from './paper/index.ts';
import { createPortfolioRoutes, createPortfolioService } from './portfolio/index.ts';
import { createFxRateService, type FxTransport } from './portfolio/rates.ts';
import { createPushRoutes, createPushService } from './push/index.ts';
import { moveSavedPine, PINE_MIGRATION, seedDemoScripts } from './scripts/index.ts';
import { openSecretVault, type Redactor, type SecretVault } from './secrets/index.ts';
import { createTestHooks, isTestHooksEnabled } from './testhooks/index.ts';
import {
  createHttpWebhookTransport,
  createWebhookRoutes,
  createWebhookService,
} from './webhooks/index.ts';

export { createSystemClock, MAX_TIMEOUT_MS };

/** The exchange-rate transport in fixture mode: every request fails at once, offline. */
const OFFLINE_FX_TRANSPORT: FxTransport = {
  async get() {
    return {
      ok: false,
      error: { kind: 'fatal', message: 'Exchange rates are off with the fixture market.' },
    };
  },
};

export interface RunningServer {
  readonly config: ServerConfig;
  readonly app: FastifyInstance;
  readonly store: DataStore;
  readonly vault: SecretVault;
  readonly market: MarketComposition;
  readonly address: string;
  stop(): Promise<void>;
}

export interface StartServerOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
  readonly clock?: Clock;
  readonly logger?: Logger;
  readonly installSignalHandlers?: boolean;
  readonly onFatal?: (code: number) => void;
}

/**
 * Boots the server: validates config, opens SQLite and schedules daily backups, loads the secrets
 * vault, composes the market services over the candle cache, builds Fastify, listens, arms the
 * price and Pine alerts, and wires graceful shutdown on SIGINT/SIGTERM (which ends the Pine
 * engine's child process before the data store closes).
 */
export async function startServer(
  options?: StartServerOptions,
): Promise<RunningServer | undefined> {
  const env = options?.env ?? process.env;
  const cwd = options?.cwd ?? process.cwd();
  const baseClock = options?.clock ?? createSystemClock();
  const testHooks = isTestHooksEnabled(env) ? createTestHooks(baseClock) : undefined;
  const clock = testHooks?.clock ?? baseClock;
  const onFatal = options?.onFatal ?? ((code: number) => process.exit(code));

  let activeRedactor: Redactor | undefined;
  const configResult = loadConfig(env, cwd);
  const logger =
    options?.logger ??
    createLogger({
      level: configResult.ok ? configResult.config.logLevel : 'info',
      getRedactor: () => activeRedactor,
    });

  if (!configResult.ok) {
    logger.fatal(
      { kind: configResult.error.kind, issues: configResult.error.issues },
      configResult.error.message,
    );
    onFatal(1);
    return undefined;
  }

  const { config } = configResult;
  const files = dataFiles(config.dataDir);

  const opened = openDataStore(files.data, logger);
  if (!opened.ok) {
    logger.fatal({ ...opened.error, path: files.data }, 'Failed to open data store');
    onFatal(1);
    return undefined;
  }

  const { store } = opened;
  const backupTimer = scheduleBackups({
    database: store.database,
    directory: files.backups,
    clock,
    logger,
  });

  const vaultResult = openSecretVault({
    dataDir: config.dataDir,
    env,
    logger,
  });
  if (!vaultResult.ok) {
    backupTimer.cancel();
    store.close();
    logger.fatal(
      { kind: vaultResult.error.kind, message: vaultResult.error.message },
      'Failed to open secrets vault',
    );
    onFatal(1);
    return undefined;
  }

  const { vault } = vaultResult;
  activeRedactor = vault.redactor();
  // The demo scripts, once: a failure is logged and the server starts without them.
  seedDemoScripts(store.scripts, clock, logger);
  // Saved DegenView scripts and style ids move to PineTS before an alert is armed (F-01).
  moveSavedPine(
    { scripts: store.scripts, pineAlerts: store.alerts.pine, layouts: store.layouts },
    PINE_MIGRATION,
    logger,
  );

  const marketConfig = config.market ?? DEFAULT_MARKET_CONFIG;
  let onKalshiCredentialsChanged: (() => void) | undefined;
  const providerKeys = createProviderKeyService({
    settings: store.settings,
    vault,
    clock,
    onKalshiChanged: () => onKalshiCredentialsChanged?.(),
  });
  const providers = createProviderRegistry({
    clock,
    fixture: marketConfig.fixture,
    disabled: marketConfig.disabledProviders,
    getKalshiCredentials: () => providerKeys.getKalshiCredentials(),
  });
  const composed = composeMarket({
    providers,
    cacheFile: files.candles,
    store,
    clock,
    logger,
    vault,
    providerKeys,
    disabledProviders: marketConfig.disabledProviders,
  });
  if (!composed.ok) {
    backupTimer.cancel();
    store.close();
    logger.fatal({ ...composed.error, path: files.candles }, 'Failed to open candle cache');
    onFatal(1);
    return undefined;
  }
  const { market } = composed;
  onKalshiCredentialsChanged = () => {
    const quotesHandle = market.deps.quotes as { refreshCapabilities?: (source: 'kalshi') => void };
    quotesHandle.refreshCapabilities?.('kalshi');
  };

  const webhookService = createWebhookService({
    webhooks: store.webhooks,
    alertEvents: store.alertEvents,
    vault,
    clock,
    logger,
    transport: createHttpWebhookTransport({
      clock,
      send: createOutboundSend({ allowed: config.webhookPrivateAddresses }),
    }),
  });
  const pushService = createPushService({
    push: store.push,
    alertEvents: store.alertEvents,
    settings: store.settings,
    vault,
    clock,
    logger,
  });
  market.sink.addChannel(webhookService.channel);
  market.sink.addChannel(pushService.channel);
  testHooks?.attach({ providers, market, store });
  // Paper trading and the portfolios work from the market's quotes around the clock (F-05).
  const paperService = createPaperService({
    paper: store.paper,
    quotes: market.deps.quotes,
    marketBus: market.deps.marketBus,
    clock,
    logger,
  });
  const fxRates = createFxRateService({
    directory: join(config.dataDir, 'fx'),
    // The fixture market reaches no exchange, and no rates service either.
    ...(marketConfig.fixture ? { transport: OFFLINE_FX_TRANSPORT } : {}),
    now: () => clock.now(),
    btcSpot: async () => {
      const current = market.deps.quotes.current([{ source: 'binance', symbol: 'BTCUSDT' }])[0];
      if (current?.last !== undefined && current.last > 0) return current.last;
      const bars = await market.deps.candles.candles(
        { source: 'binance', symbol: 'BTCUSDT', timeframe: '1h', limit: 1 },
        { lane: 'background' },
      );
      return bars.ok ? bars.value.candles.at(-1)?.close : undefined;
    },
  });
  const portfolioService = createPortfolioService({
    portfolios: store.portfolio,
    quotes: market.deps.quotes,
    candles: market.deps.candles,
    rates: fxRates,
    clock,
    logger,
  });

  let app: FastifyInstance;
  let address: string;
  try {
    app = await buildApp({
      config,
      clock,
      logger,
      auth: store.auth,
      vault,
      // The documents kept in the data store. The Pine compiler is wired with P-05.
      settings: store.settings,
      watchlists: store.watchlists,
      layouts: store.layouts,
      drawings: store.drawings,
      scripts: store.scripts,
      ...market.deps,
      push: store.push,
      webhookService,
      pushService,
      extraModules: [
        createWebhookRoutes(webhookService),
        createPushRoutes(pushService),
        createPaperRoutes(paperService),
        createPortfolioRoutes(portfolioService),
        ...(testHooks === undefined ? [] : [testHooks.routes]),
      ],
    });
    address = await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    backupTimer.cancel();
    await market.close();
    store.close();
    const message = error instanceof Error ? error.message : String(error);
    logger.fatal({ err: activeRedactor(message) }, 'Failed to start HTTP server');
    onFatal(1);
    return undefined;
  }

  market.start();
  paperService.start();
  portfolioService.start();
  logger.info(
    {
      address,
      host: config.host,
      port: config.port,
      trustProxy: config.trustProxy,
      fixtureMarket: marketConfig.fixture,
      providers: providers.map((provider) => provider.source),
    },
    'Server listening',
  );

  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    if (stopping !== undefined) return stopping;
    stopping = (async () => {
      logger.info('Shutting down server');
      backupTimer.cancel();
      // HTTP first, so requests in flight finish against open services; then the market services
      // and the cache; the data store last, since the alert sink writes to it until the runner stops.
      try {
        await app.close();
      } finally {
        try {
          // Before the market services: they hold leases on its quotes and read its candles.
          paperService.stop();
          await portfolioService.stop();
          await market.close();
        } finally {
          store.close();
        }
      }
    })();
    return stopping;
  };

  if (options?.installSignalHandlers !== false) {
    const onSignal = (signal: NodeJS.Signals): void => {
      logger.info({ signal }, 'Received shutdown signal');
      void stop().then(
        () => process.exit(0),
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          logger.fatal(
            { err: activeRedactor ? activeRedactor(message) : message },
            'Shutdown failed',
          );
          process.exit(1);
        },
      );
    };
    process.once('SIGINT', () => onSignal('SIGINT'));
    process.once('SIGTERM', () => onSignal('SIGTERM'));
  }

  return { config, app, store, vault, market, address, stop };
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (isEntryPoint()) {
  void startServer();
}
