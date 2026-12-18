// @md/providers/coingecko: CoinGecko MarketProvider, sample tiers and pure REST parsers.
export {
  COINGECKO_MAX_SEARCH_RESULTS,
  COINGECKO_REST_BASE_URL,
  type CoinGeckoPriceSample,
  coingeckoMarketChartUrl,
  coingeckoSearchUrl,
  foldCoinGeckoPrices,
  parseCoinGeckoPrices,
  parseCoinGeckoSearch,
} from './parse.ts';
export {
  COINGECKO_LIMITS,
  COINGECKO_NATIVES,
  COINGECKO_RATE_GAP_MS,
  CoinGeckoProvider,
  type CoinGeckoProviderOptions,
  createCoinGeckoProvider,
} from './provider.ts';
export {
  COINGECKO_MAX_HISTORY_DAYS,
  COINGECKO_SAMPLE_SPACINGS_MS,
  COINGECKO_SAMPLE_TIERS,
  type CoinGeckoSampleTier,
  chartDays,
} from './samples.ts';
