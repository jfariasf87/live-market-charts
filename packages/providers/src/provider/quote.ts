// Ported from DegenView src/service/watchlist_quotes/provider.rs, src/service/watchlist_quotes/
// engine.rs (`Outcome`) and src/model/watchlist/quote.rs (`SourceQuote`) (GPL-3.0-only).
// A provider's prices, before the quotes service turns them into `Quote`s.
import type { EpochMs } from '@md/protocol/base';
import type { VolumeUnit } from '@md/protocol/market';
import type { ProviderError } from './error.ts';
import type { FetchOptions, ProviderResult } from './request.ts';

/**
 * One market's price as its provider gives it (DegenView's `SourceQuote`): only what the quote
 * endpoints really return. A value the provider did not supply is absent, never zero. What the
 * change is measured against follows the source (`ChangeBasis::for_source`: the last 24 hours for
 * crypto exchanges and aggregators, the previous close for stocks).
 */
export interface SourceQuote {
  /** The last price, positive. */
  readonly price: number;
  /** The price the change is measured from (`previous_day_price`): 24 hours ago, or the close. */
  readonly referencePrice?: number;
  readonly volume24h?: number;
  /** What `volume24h` counts (`VolumeKind`); present with it. */
  readonly volumeUnit?: VolumeUnit;
  /** The provider's timestamp for the price (`timestamp_ms`). */
  readonly time?: EpochMs;
}

/**
 * Symbols one request carried that failed for a reason that is not theirs, and why (one entry of
 * DegenView's `Outcome::failed`).
 */
export interface FailedQuotes {
  readonly symbols: readonly string[];
  readonly error: ProviderError;
}

/**
 * What a batch of quotes brought back (DegenView's `Outcome`): prices by the symbol as asked, the
 * symbols the provider refused by name, and the requests that failed for another reason with the
 * symbols they carried. A batch can hold all three, so one bad page never costs the good ones. A
 * symbol in none of them was not answered.
 */
export interface QuoteOutcome {
  readonly quotes: ReadonlyMap<string, SourceQuote>;
  /**
   * Refused by name (Binance and Alpaca 400, Coinbase 404, `classify_status`'s `Rejected`): the
   * quotes service isolates the bad symbol and reports it unsupported.
   */
  readonly rejected: readonly string[];
  /**
   * Network trouble, a rate limit or a missing key: the quotes service marks only these rows stale
   * and backs off the source by the worst failure (a rate limit, then a failure, then a key).
   */
  readonly failed: readonly FailedQuotes[];
}

/** A provider's REST quotes (DegenView's `QuoteProvider` for one source). */
export interface QuoteSource {
  /** The most symbols one `fetch` carries (`provider::chunk_size`): Binance 100, Coinbase 20. */
  readonly maxSymbols: number;
  /**
   * Prices of `symbols` (the provider's API spelling, at most `maxSymbols`), keyed as asked. A
   * call that failed as a whole is an error; one that failed in part says so in its outcome.
   */
  fetch(symbols: readonly string[], options: FetchOptions): Promise<ProviderResult<QuoteOutcome>>;
}
