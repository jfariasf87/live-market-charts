// @md/providers/coinbase: Coinbase Exchange MarketProvider, parsers and quote WebSocket spec.
export {
  coinbaseProductId,
  coinbaseVolume,
  mapCoinbaseProductStatus,
  parseCoinbasePage,
  parseCoinbaseProducts,
  parseCoinbaseStats,
  parseCoinbaseTicker,
} from './parsers.ts';
export {
  COINBASE_CONSECUTIVE_QUOTE_FAILURES,
  COINBASE_LIMITS,
  COINBASE_MAX_CANDLES,
  COINBASE_MAX_PAGES,
  COINBASE_MAX_QUOTE_SYMBOLS,
  COINBASE_NATIVES,
  COINBASE_PAGE_BUCKETS,
  COINBASE_RATE_GAP_MS,
  COINBASE_REST_URL,
  type CoinbaseCandleRequestPlan,
  CoinbaseProvider,
  type CoinbaseProviderOptions,
  coinbaseRequest,
  createCoinbaseProvider,
} from './provider.ts';
export {
  COINBASE_WS_MAX_SILENCE_MS,
  COINBASE_WS_MAX_TOPICS,
  COINBASE_WS_URL,
  createCoinbaseQuoteStreamSpec,
} from './stream.ts';
