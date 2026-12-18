// Ported from DegenView src/service/market/search_rank.rs (GPL-3.0-only).
// Public entry point for `@md/core/market/search`: query normalisation, dollar-quote recognition,
// `SearchResult` accessors, and single- or multi-provider search ranking.
export {
  DOLLAR_QUOTES,
  homeDollarQuote,
  isDollarQuote,
  mergeRanked,
  NAME_SEPARATOR,
  normalizeSearchText,
  rankResults,
  type SearchTier,
  searchResultAssetClass,
  searchResultBaseAsset,
  searchResultCompany,
  searchResultPairLabel,
  searchResultTicker,
} from './rank.ts';
