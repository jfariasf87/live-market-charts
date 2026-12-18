// The exchanges this server reads market data from: one `MarketProvider` per source, built once and
// handed to every market service, so each provider's single rate limiter (made from its own
// `limits.rate` on the server's clock) is shared by every request to it, with the lanes in priority
// order (design §2, `@md/providers/provider` lanes). In fixture mode the deterministic fixture
// provider stands in for all of them.
import type { SourceId } from '@md/protocol/base';
import { createBinanceProvider } from '@md/providers/binance';
import { createBinanceFuturesProvider } from '@md/providers/binance-futures';
import { createBybitProvider } from '@md/providers/bybit';
import { createBybitPerpProvider } from '@md/providers/bybit-perp';
import { createCoinbaseProvider } from '@md/providers/coinbase';
import { createCoinGeckoProvider } from '@md/providers/coingecko';
import { createFixtureProvider } from '@md/providers/fixture';
import { createFrankfurterProvider } from '@md/providers/frankfurter';
import { createGateProvider } from '@md/providers/gateio';
import { createGeckoTerminalProvider } from '@md/providers/geckoterminal';
import { createHyperliquidProvider } from '@md/providers/hyperliquid';
import { createKalshiProvider, type KalshiCredentials } from '@md/providers/kalshi';
import { createKrakenProvider } from '@md/providers/kraken';
import { createMexcProvider } from '@md/providers/mexc';
import { createOkxProvider } from '@md/providers/okx';
import { createPolymarketProvider } from '@md/providers/polymarket';
import type { MarketProvider } from '@md/providers/provider';
import type { FetchLike, ProviderClock } from '@md/providers/shared';

/** The sources the server composes, in the order search asks them (design §2's provider table). */
export const MARKET_SOURCES = [
  'binance',
  'binance_futures',
  'coinbase',
  'okx',
  'kraken',
  'bybit',
  'bybit_perp',
  'hyperliquid',
  'gate',
  'mexc',
  'dex_screener',
  'coin_gecko',
  'frankfurter',
  'polymarket',
  'kalshi',
] as const satisfies readonly SourceId[];
export type MarketSource = (typeof MARKET_SOURCES)[number];

/** The source the fixture provider answers for in fixture mode: the app's default exchange. */
export const FIXTURE_SOURCE: SourceId = 'binance';

/** What every provider is built with. */
interface ProviderSeams {
  readonly clock: ProviderClock;
  readonly fetch?: FetchLike;
  readonly getKalshiCredentials?: () => KalshiCredentials | undefined;
}

const FACTORIES: Readonly<Record<MarketSource, (seams: ProviderSeams) => MarketProvider>> = {
  binance: (seams) => createBinanceProvider(seams),
  binance_futures: (seams) => createBinanceFuturesProvider(seams),
  coinbase: (seams) => createCoinbaseProvider(seams),
  okx: (seams) => createOkxProvider(seams),
  kraken: (seams) => createKrakenProvider(seams),
  bybit: (seams) => createBybitProvider(seams),
  bybit_perp: (seams) => createBybitPerpProvider(seams),
  hyperliquid: (seams) => createHyperliquidProvider(seams),
  gate: (seams) => createGateProvider(seams),
  mexc: (seams) => createMexcProvider(seams),
  dex_screener: (seams) => createGeckoTerminalProvider(seams),
  coin_gecko: (seams) => createCoinGeckoProvider(seams),
  frankfurter: (seams) => createFrankfurterProvider(seams),
  polymarket: (seams) => createPolymarketProvider(seams),
  kalshi: (seams) => createKalshiProvider(seams),
};

export interface ProviderRegistryOptions {
  readonly clock: ProviderClock;
  /** The HTTP transport; Node's global `fetch` when absent. Tests pass a fake. */
  readonly fetch?: FetchLike;
  /** Use the fixture provider instead of the exchanges (`MD_MARKET_FIXTURE`). */
  readonly fixture?: boolean;
  /** Sources left out (`MD_DISABLED_PROVIDERS`); ignored in fixture mode. */
  readonly disabled?: readonly MarketSource[];
  /** Optional dynamic Kalshi credentials getter for authenticated WebSocket ticks. */
  readonly getKalshiCredentials?: () => KalshiCredentials | undefined;
}

/**
 * The providers, one instance per source. Every market service gets this same list: two instances
 * of one exchange would each keep their own limiter and together ask it twice as fast as it allows.
 */
export function createProviderRegistry(options: ProviderRegistryOptions): MarketProvider[] {
  if (options.fixture === true) {
    return [createFixtureProvider({ source: FIXTURE_SOURCE, clock: options.clock })];
  }
  const disabled = new Set<MarketSource>(options.disabled ?? []);
  const seams: ProviderSeams = {
    clock: options.clock,
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    ...(options.getKalshiCredentials !== undefined
      ? { getKalshiCredentials: options.getKalshiCredentials }
      : {}),
  };
  return MARKET_SOURCES.filter((source) => !disabled.has(source)).map((source) =>
    FACTORIES[source](seams),
  );
}
