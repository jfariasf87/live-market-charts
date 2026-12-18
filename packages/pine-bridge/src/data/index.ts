// Public entry point for `@md/pine-bridge/data`: real `SecurityDataSource` and `LibrarySource`
// factories over injected `CandleFetcher` and `ScriptLookup` backends.
export {
  createLibrarySource,
  type LibraryScriptEntry,
  type LibrarySourceOptions,
  libraryNameOfPath,
  resolveLibrarySource,
  type ScriptLookup,
  titleOf,
} from './library.ts';
export {
  type CandleFetcher,
  candlesToBarBlock,
  createSecurityDataSource,
  DEFAULT_SECURITY_LIMIT,
  INTRABAR_BASES,
  IncompleteCoverageError,
  type LatestCandlesRequest,
  LIVE_SECURITY_IDLE_MS,
  type LiveBarHandlers,
  type LiveBars,
  MAX_INTRABAR_CANDLES,
  MAX_SECURITY_LIMIT,
  type ManagedSecurityDataSource,
  MIN_SECURITY_LIMIT,
  type RangeCandlesRequest,
  resolveSecuritySymbol,
  SECURITY_CACHE_TTL_MS,
  SECURITY_LOOKBACK_BARS,
  type SecurityDataSourceOptions,
  securitySeriesLimit,
} from './security.ts';
