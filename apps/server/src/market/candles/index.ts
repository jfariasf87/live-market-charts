// Server candle service, SQLite cache schema, LRU/tail-patch helpers, and HTTP route module.
export {
  type CachePolicy,
  cachePolicy,
  InMemoryCandleCache,
  type InMemoryCandleCacheOptions,
  LruCache,
  MAX_LRU_ENTRIES,
  MAX_PATCH_AGE_MS,
  newestCandles,
  patched,
  seriesKey,
  TAIL_LIMIT,
} from './lru.ts';
export { candlesRoutes, createCandlesRoutes, problemFromProviderError } from './routes.ts';
export {
  CANDLE_MIGRATIONS,
  CandleSqliteStore,
  type SeriesMeta,
  type SeriesMetaUpdate,
} from './schema.ts';
export {
  type CandleServiceLimits,
  type CandleServiceOptions,
  createCandleService,
  DEFAULT_CANDLE_SERVICE_LIMITS,
  DEFAULT_EXCHANGE_FRESH_MS,
  DEFAULT_MAX_LRU_CANDLES,
  type ManagedCandleService,
  type ProviderSourceInput,
} from './service.ts';
