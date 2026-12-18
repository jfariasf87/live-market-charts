// Ported from DegenView src/service/watchlist_quotes/engine.rs (`Engine`, `Config`, `Outcome`)
// (GPL-3.0-only).
// The quote state machine, with no timers or clock of its own, so every rule is testable with a
// fake provider and explicit times. Holders (a browser's subscription, a price alert, a paper
// order, a portfolio) say which markets they need; needs are merged by market, so one held twice
// is requested once. Prices come from one batched request per source per round, plus one shared
// ticker socket per streamed source. A source that fails or is rate limited backs off alone,
// keeping its last prices marked stale; a symbol the provider refuses is found by halving the
// batch and then left out for ten minutes. A market nobody has asked for in ten minutes is
// forgotten, so it shows no old price when it returns.
//
// DegenView's sidebar leases that lapse when a window stops drawing have no place on a server:
// every holder here holds until it releases (`set_demand`). Its DEX network lookups are left out
// too: GeckoTerminal's symbols carry their network.
import { apiSymbol, marketKey } from '@md/core/market/instrument';
import {
  evaluateFreshness,
  isFreshnessCurrent,
  quoteFromSource,
  refreshIntervalSecs,
  unavailableQuote,
  unsupportedQuote,
  withQuoteFreshness,
} from '@md/core/watchlist';
import {
  type EpochMs,
  type MarketRef,
  SOURCE_DISPLAY_NAMES,
  SOURCE_IDS,
  type SourceId,
} from '@md/protocol/base';
import type { ProviderErrorKind, Quote } from '@md/protocol/market';
import type { ProviderError, SourceQuote } from '@md/providers/provider';
import type { QuoteBook } from './book.ts';

/** How the engine paces and forgets (`Config`). */
export interface QuoteEngineConfig {
  /** How often the loop plans a round; each source is refreshed at its own interval. */
  readonly pollIntervalMs: number;
  /** A source that fails is tried again after this long (seconds), doubling up to the cap. */
  readonly failureBackoffSecs: readonly [low: number, high: number];
  /** A rate limit backs off further. */
  readonly rateLimitBackoffSecs: readonly [low: number, high: number];
  /** A symbol the provider refused is left out this long. */
  readonly rejectedRetryMs: number;
  /** What the engine remembers of a market nobody asks for is dropped after this long. */
  readonly idleGraceMs: number;
  /** A streamed market the socket has not answered is filled from REST after this long... */
  readonly streamFallbackDelayMs: number;
  /** ...and one the socket has been quiet about is refreshed from REST this often. */
  readonly streamRefreshMs: number;
  /**
   * A REST refresh of a streamed market that gives no price a day ago borrows the one its last tick
   * gave, for this long: a quiet market keeps its change instead of losing it every refresh.
   */
  readonly streamReferenceMs: number;
}

export const QUOTE_ENGINE_DEFAULTS: QuoteEngineConfig = Object.freeze({
  pollIntervalMs: 5_000,
  failureBackoffSecs: [5, 30] as const,
  rateLimitBackoffSecs: [15, 60] as const,
  rejectedRetryMs: 600_000,
  idleGraceMs: 600_000,
  streamFallbackDelayMs: 6_000,
  streamRefreshMs: 30_000,
  streamReferenceMs: 600_000,
});

/** The least time between two passes that forget idle markets. */
const PRUNE_EVERY_MS = 5_000;
/** A source missing its key is asked again after a minute. */
const MISSING_KEY_RETRY_MS = 60_000;

/** What a source can do for quotes: REST prices, a ticker socket, disabled, or neither. */
export interface QuoteCapabilities {
  readonly rest: boolean;
  readonly stream: boolean;
  readonly disabled?: boolean;
}

/** One market a round asks a source for: its key and the symbol the provider's API takes. */
export interface PlannedRequest {
  readonly key: string;
  readonly market: MarketRef;
  readonly symbol: string;
}

/** What a round decided to ask one source (`Planned`). */
export interface Planned {
  readonly source: SourceId;
  readonly requests: readonly PlannedRequest[];
}

/** Symbols one request carried that failed for a reason that is not theirs, and why. */
export interface FailedSymbols {
  readonly symbols: readonly string[];
  readonly error: ProviderError;
}

/**
 * What a fetch brought back (`Outcome`): prices by the symbol asked, the symbols the provider
 * refused by name, and the requests that failed for another reason. A batch can hold all three, so
 * one bad page never costs the good ones.
 */
export interface QuotesOutcome {
  readonly quotes: ReadonlyMap<string, SourceQuote>;
  readonly rejected: ReadonlySet<string>;
  readonly failed: readonly FailedSymbols[];
}

/** One tick of a ticker socket (`StreamTick`): the product as the socket names it. */
export interface QuoteTick {
  readonly source: SourceId;
  readonly symbol: string;
  readonly quote: SourceQuote;
}

/** How a source is doing, as an alert's provider status shows it (`AlertProviderHealth`). */
export interface QuoteProviderHealth {
  readonly source: SourceId;
  readonly lastSuccessfulQuoteMs: EpochMs | null;
  readonly lastError: string | null;
  readonly lastErrorKind?: ProviderErrorKind | null;
  /** When it may be asked again while it backs off; `null` when it is not backing off. */
  readonly retryAtMs: EpochMs | null;
  /** A wanted market of it has no current price. */
  readonly hasDataGap: boolean;
}

/** How a source stands: its backoff and its last answer (`SourceState`). */
export interface SourceStanding {
  readonly backoffSecs: number;
  readonly nextAllowedMs: number;
  readonly lastPollMs: number;
  readonly lastSuccessfulQuoteMs: EpochMs | null;
  readonly lastError: string | null;
  readonly lastErrorKind?: ProviderErrorKind | null;
}

const UNPOLLED: SourceStanding = {
  backoffSecs: 0,
  nextAllowedMs: Number.NEGATIVE_INFINITY,
  lastPollMs: Number.NEGATIVE_INFINITY,
  lastSuccessfulQuoteMs: null,
  lastError: null,
  lastErrorKind: null,
};

/** The failure that decides a source's backoff ranks a rate limit over a failure over a missing key. */
function severity(error: ProviderError): number {
  if (error.kind === 'rate_limited') return 3;
  if (error.kind === 'missing_key') return 1;
  return 2;
}

/** What a row says of a failure (`QuoteFailure::message`). */
export function failureMessage(error: ProviderError): string {
  return error.kind === 'rate_limited' ? 'Rate limited by the provider' : error.message;
}

/** A provider's price in the form core's quote rules read. */
function corePrice(quote: SourceQuote) {
  return {
    price: quote.price,
    previousDayPrice: quote.referencePrice,
    volume24h: quote.volume24h,
    volumeUnit: quote.volumeUnit,
    timestampMs: quote.time,
  };
}

/** A stable order of sources, so rounds are deterministic (`source_order`). */
function sourceOrder(source: SourceId): number {
  const index = SOURCE_IDS.indexOf(source);
  return index === -1 ? SOURCE_IDS.length : index;
}

/** The note of a market a source cannot price (disabled connectors, index charts, portfolio cards). */
function unquotedNote(market: MarketRef, disabled = false): string {
  if (disabled) {
    return `${SOURCE_DISPLAY_NAMES[market.source]} is turned off in Settings.`;
  }
  if (market.source === 'coin_market_cap') {
    return market.symbol.startsWith('portfolio:')
      ? 'Portfolio cards have no market quote'
      : 'Index charts have no market quote';
  }
  return 'This provider has no quotes';
}

/** The quote state of one server (`Engine`). */
export class QuoteEngine {
  readonly #book: QuoteBook;
  readonly #config: QuoteEngineConfig;
  readonly #capabilities: (source: SourceId) => QuoteCapabilities;
  readonly #holders = new Map<number, Map<string, MarketRef>>();
  readonly #known = new Map<string, Quote>();
  /** When each price was last confirmed by its provider: what freshness is judged by. */
  readonly #received = new Map<string, EpochMs>();
  readonly #sources = new Map<SourceId, SourceStanding>();
  /** Symbols the provider refused, left out until then. */
  readonly #rejected = new Map<string, EpochMs>();
  /** Per streamed source: upper-case product id → market key. */
  #streamProducts = new Map<SourceId, Map<string, string>>();
  /** When each streamed market was first asked for. */
  readonly #streamSubscribedAt = new Map<string, EpochMs>();
  /** The price a day ago the last tick of each streamed market gave, and when. */
  readonly #streamReferences = new Map<string, { readonly price: number; readonly at: EpochMs }>();
  /** When each remembered market stopped being asked for. */
  readonly #idleSince = new Map<string, EpochMs>();
  /** The market each wanted key names, as its first holder spelled it. */
  #markets = new Map<string, MarketRef>();
  #lastPruneMs = Number.NEGATIVE_INFINITY;

  constructor(
    book: QuoteBook,
    capabilities: (source: SourceId) => QuoteCapabilities,
    config: Partial<QuoteEngineConfig> = {},
  ) {
    this.#book = book;
    this.#capabilities = capabilities;
    this.#config = { ...QUOTE_ENGINE_DEFAULTS, ...config };
  }

  get pollIntervalMs(): number {
    return this.#config.pollIntervalMs;
  }

  // MARK: Holders

  /** What `holder` needs now; an unchanged set changes nothing (`update`). */
  update(holder: number, markets: readonly MarketRef[], now: EpochMs): void {
    const keyed = new Map<string, MarketRef>();
    for (const market of markets) {
      const key = marketKey(market);
      if (!keyed.has(key)) keyed.set(key, market);
    }
    const held = this.#holders.get(holder);
    if (
      held !== undefined &&
      held.size === keyed.size &&
      [...keyed.keys()].every((key) => held.has(key))
    ) {
      return;
    }
    this.#holders.set(holder, keyed);
    this.#reconcile(now);
  }

  release(holder: number, now: EpochMs): void {
    if (!this.#holders.delete(holder)) return;
    this.#reconcile(now);
  }

  /** Every market a holder needs, once each, by key. */
  wanted(): Map<string, MarketRef> {
    const wanted = new Map<string, MarketRef>();
    for (const markets of this.#holders.values()) {
      for (const [key, market] of markets) if (!wanted.has(key)) wanted.set(key, market);
    }
    return wanted;
  }

  hasSubscriptions(): boolean {
    return [...this.#holders.values()].some((markets) => markets.size > 0);
  }

  /** How many holders need `market`. */
  subscriberCount(market: MarketRef): number {
    const key = marketKey(market);
    return [...this.#holders.values()].filter((markets) => markets.has(key)).length;
  }

  /** Whether the provider refused the market of `key` by name, and it is still left out at `now`. */
  isRejected(key: string, now: EpochMs): boolean {
    const until = this.#rejected.get(key);
    return until !== undefined && until > now;
  }

  /** How `source` stands now. */
  standing(source: SourceId): SourceStanding {
    return this.#sources.get(source) ?? UNPOLLED;
  }

  /**
   * How every source with a wanted market is doing (`provider_health`), in source order: when it
   * last priced something, its last error, when it may be asked again while it backs off, and
   * whether any of its wanted markets has no current price.
   */
  providerHealth(): QuoteProviderHealth[] {
    const wanted = this.wanted();
    const sources = [...new Set([...wanted.values()].map((market) => market.source))].sort(
      (a, b) => sourceOrder(a) - sourceOrder(b),
    );
    return sources.map((source) => {
      const state = this.standing(source);
      const hasDataGap = [...wanted].some(([key, market]) => {
        if (market.source !== source) return false;
        const quote = this.#known.get(key);
        return quote === undefined || !isFreshnessCurrent(quote.freshness);
      });
      return {
        source,
        lastSuccessfulQuoteMs: state.lastSuccessfulQuoteMs,
        lastError: state.lastError,
        lastErrorKind: state.lastErrorKind ?? null,
        retryAtMs:
          Number.isFinite(state.nextAllowedMs) && state.nextAllowedMs > 0
            ? state.nextAllowedMs
            : null,
        hasDataGap,
      };
    });
  }

  /** The products the shared socket of `source` should carry, sorted (`stream_products`). */
  streamProducts(source: SourceId): string[] {
    return [...(this.#streamProducts.get(source)?.keys() ?? [])].sort();
  }

  /** How much the engine remembers, for the tests that it stays bounded (`remembered_markets`). */
  rememberedMarkets(): number {
    return (
      this.#known.size +
      this.#received.size +
      this.#rejected.size +
      this.#streamSubscribedAt.size +
      this.#streamReferences.size +
      this.#idleSince.size
    );
  }

  /**
   * The loop's every tick, with or without holders: the moment to forget markets nobody has asked
   * for in a while (`expire_leases`, whose lease lapsing has no place here).
   */
  expire(now: EpochMs): void {
    this.#prune(this.wanted(), now);
  }

  /** Updates state immediately when a connector is enabled/disabled or changes stream capability. */
  onSourceStateChanged(source: SourceId, enabled: boolean, now: EpochMs): void {
    const wanted = this.wanted();
    this.#markets = wanted;
    const updates = new Map<string, Quote>();
    if (!enabled) {
      this.#streamProducts.delete(source);
      for (const [key, market] of wanted) {
        if (market.source !== source) continue;
        this.#received.delete(key);
        this.#streamSubscribedAt.delete(key);
        this.#streamReferences.delete(key);
        const off = unsupportedQuote(market, unquotedNote(market, true));
        this.#known.set(key, off);
        updates.set(key, off);
      }
      if (updates.size > 0) this.#book.apply(updates);
      return;
    }

    // Re-enabled: clear disabled markers, reset backoff/poll timer so it refreshes right away.
    this.#sources.delete(source);
    for (const [key, market] of wanted) {
      if (market.source !== source) continue;
      this.#known.delete(key);
      this.#received.delete(key);
      this.#rejected.delete(key);
      this.#streamSubscribedAt.delete(key);
    }
    this.#reconcile(now);
  }

  /** Re-evaluates stream/REST capabilities (for example when Kalshi credentials change). */
  refreshCapabilities(now: EpochMs): void {
    this.#reconcile(now);
  }

  #reconcile(now: EpochMs): void {
    const wanted = this.wanted();
    this.#markets = wanted;
    this.#prune(wanted, now);
    if (wanted.size === 0) {
      this.#streamProducts.clear();
      return;
    }
    for (const [key, market] of wanted) {
      const can = this.#capabilities(market.source);
      if (can.disabled) {
        this.#publish(key, unsupportedQuote(market, unquotedNote(market, true)));
      } else if (!can.rest && !can.stream && !this.#known.has(key)) {
        this.#publish(key, unsupportedQuote(market, unquotedNote(market)));
      }
    }
    // Prices that aged while nothing was polling must not read as live on return.
    this.ageQuotes(now);
    this.#syncStreams(wanted, now);
  }

  /**
   * Forgets markets nobody has asked for during the grace period: their prices, the moments they
   * were confirmed, their refusals and socket bookkeeping (`prune`). Without this a long-running
   * server that sees many markets only ever grows, and a market that returns hours later would show
   * an hours-old price at once.
   */
  #prune(wanted: ReadonlyMap<string, MarketRef>, now: EpochMs): void {
    // Reconciling and planning are frequent; forgetting is not urgent.
    if (now - this.#lastPruneMs < PRUNE_EVERY_MS) return;
    this.#lastPruneMs = now;
    const remembered = new Set([
      ...this.#known.keys(),
      ...this.#received.keys(),
      ...this.#rejected.keys(),
      ...this.#streamSubscribedAt.keys(),
      ...this.#streamReferences.keys(),
    ]);
    for (const key of remembered) {
      if (wanted.has(key)) this.#idleSince.delete(key);
      else if (!this.#idleSince.has(key)) this.#idleSince.set(key, now);
    }
    const expired = [...this.#idleSince]
      .filter(([, since]) => now - since > this.#config.idleGraceMs)
      .map(([key]) => key);
    if (expired.length === 0) return;
    for (const key of expired) {
      this.#idleSince.delete(key);
      this.#known.delete(key);
      this.#received.delete(key);
      this.#rejected.delete(key);
      this.#streamSubscribedAt.delete(key);
      this.#streamReferences.delete(key);
    }
    this.#book.remove(expired);
  }

  #syncStreams(wanted: ReadonlyMap<string, MarketRef>, now: EpochMs): void {
    const streams = new Map<SourceId, Map<string, string>>();
    for (const [key, market] of wanted) {
      if (!this.#capabilities(market.source).stream) continue;
      let products = streams.get(market.source);
      if (products === undefined) {
        products = new Map();
        streams.set(market.source, products);
      }
      products.set(apiSymbol(market).toUpperCase(), key);
      if (!this.#streamSubscribedAt.has(key)) this.#streamSubscribedAt.set(key, now);
    }
    this.#streamProducts = streams;
  }

  // MARK: Planning a round

  /** The source to poll `market` through now, or `null` when it should not be (`polled`). */
  #polled(key: string, market: MarketRef, now: EpochMs): SourceId | null {
    if (this.isRejected(key, now)) return null;
    const can = this.#capabilities(market.source);
    if (!can.rest) return null;
    if (can.stream) {
      // The socket supplies prices; REST fills a product it has not answered, and refreshes one it
      // has gone quiet on, so a thin market's price never ages.
      const last = this.#received.get(key);
      if (last !== undefined)
        return now - last >= this.#config.streamRefreshMs ? market.source : null;
      const since = this.#streamSubscribedAt.get(key);
      if (since === undefined) return null;
      return now - since >= this.#config.streamFallbackDelayMs ? market.source : null;
    }
    return market.source;
  }

  #isDue(source: SourceId, now: EpochMs): boolean {
    const state = this.standing(source);
    if (now < state.nextAllowedMs) return false;
    // A second of slack: rounds drift a little late.
    return now - state.lastPollMs >= refreshIntervalSecs(source) * 1_000 - 1_000;
  }

  /** One round: every due source gets one batched request (`plan`). */
  plan(now: EpochMs): Planned[] {
    const wanted = this.wanted();
    this.#prune(wanted, now);
    this.ageQuotes(now);
    const bySource = new Map<SourceId, PlannedRequest[]>();
    for (const key of [...wanted.keys()].sort()) {
      const market = wanted.get(key);
      if (market === undefined) continue;
      const source = this.#polled(key, market, now);
      if (source === null) continue;
      let requests = bySource.get(source);
      if (requests === undefined) {
        requests = [];
        bySource.set(source, requests);
      }
      requests.push({ key, market, symbol: apiSymbol(market) });
    }
    const plan = [...bySource]
      .sort(([a], [b]) => sourceOrder(a) - sourceOrder(b))
      .filter(([source]) => this.#isDue(source, now))
      .map(([source, requests]) => ({ source, requests }));
    for (const planned of plan) {
      this.#sources.set(planned.source, { ...this.standing(planned.source), lastPollMs: now });
    }
    return plan;
  }

  // MARK: Applying results

  /** Applies what one source answered (`apply`). */
  apply(planned: Planned, outcome: QuotesOutcome, now: EpochMs): void {
    const { source } = planned;
    let state = this.standing(source);
    // Why each failed symbol failed; the first reason wins.
    const failed = new Map<string, ProviderError>();
    for (const { symbols, error } of outcome.failed) {
      for (const symbol of symbols) if (!failed.has(symbol)) failed.set(symbol, error);
    }
    const answered = outcome.quotes.size > 0;
    const worst = outcome.failed.reduce<ProviderError | null>(
      (held, { error }) => (held === null || severity(error) > severity(held) ? error : held),
      null,
    );
    if (worst?.kind === 'missing_key') {
      state = {
        ...state,
        nextAllowedMs: now + MISSING_KEY_RETRY_MS,
        lastError: failureMessage(worst),
        lastErrorKind: 'missing_key',
      };
    } else if (worst !== null) {
      const [low, high] =
        worst.kind === 'rate_limited'
          ? this.#config.rateLimitBackoffSecs
          : this.#config.failureBackoffSecs;
      const backoffSecs = Math.min(Math.max(state.backoffSecs * 2, low), high);
      state = {
        ...state,
        backoffSecs,
        nextAllowedMs: now + Math.trunc(backoffSecs * 1_000),
        lastError: failureMessage(worst),
        lastErrorKind: worst.kind,
      };
    } else {
      // A symbol is only called bad when its neighbours answered; if nothing did, the source is down.
      state = {
        ...state,
        backoffSecs: 0,
        nextAllowedMs: Number.NEGATIVE_INFINITY,
        lastError: answered ? null : 'The provider returned no quote',
        lastErrorKind: answered ? null : 'other',
      };
    }
    if (answered) state = { ...state, lastSuccessfulQuoteMs: now };

    const updates = new Map<string, Quote>();
    for (const { key, market, symbol } of planned.requests) {
      const priced = outcome.quotes.get(symbol);
      const failure = failed.get(symbol);
      if (priced !== undefined) {
        const quote = this.#withStreamReference(source, key, priced, now);
        updates.set(key, quoteFromSource(market, corePrice(quote), now));
        this.#received.set(key, now);
        this.#rejected.delete(key);
      } else if (failure !== undefined) {
        updates.set(
          key,
          failure.kind === 'missing_key'
            ? unsupportedQuote(market, failureMessage(failure))
            : this.#fallback(key, market, failureMessage(failure)),
        );
      } else if (answered && outcome.rejected.has(symbol)) {
        this.#rejected.set(key, now + this.#config.rejectedRetryMs);
        updates.set(key, unavailableQuote(market, "The provider doesn't know this market"));
      } else {
        updates.set(key, this.#fallback(key, market, 'The provider returned no quote'));
      }
    }
    this.#sources.set(source, state);
    for (const [key, quote] of updates) this.#known.set(key, quote);
    this.#book.apply(updates);
  }

  /**
   * `quote` of a streamed market with the price a day ago its last tick gave, when REST gives none
   * and that tick is recent enough to still say what a day ago was (`with_stream_reference`).
   */
  #withStreamReference(
    source: SourceId,
    key: string,
    quote: SourceQuote,
    now: EpochMs,
  ): SourceQuote {
    if (quote.referencePrice !== undefined || !this.#capabilities(source).stream) return quote;
    const held = this.#streamReferences.get(key);
    if (held === undefined || now - held.at > this.#config.streamReferenceMs) return quote;
    return { ...quote, referencePrice: held.price };
  }

  /** The last known price, marked stale; or an unavailable quote if there never was one. */
  #fallback(key: string, market: MarketRef, note: string): Quote {
    const last = this.#known.get(key);
    if (last?.last !== undefined) return withQuoteFreshness(last, 'stale');
    return unavailableQuote(market, note);
  }

  #publish(key: string, quote: Quote): void {
    this.#known.set(key, quote);
    this.#book.apply(new Map([[key, quote]]));
  }

  /** Downgrades prices whose window has passed since they were confirmed (`age_quotes`). */
  ageQuotes(now: EpochMs): void {
    const updates = new Map<string, Quote>();
    for (const [key, quote] of this.#known) {
      if (!isFreshnessCurrent(quote.freshness)) continue;
      const confirmed = this.#received.get(key);
      if (confirmed === undefined) continue;
      if (evaluateFreshness(quote.market.source, confirmed, now) === 'stale') {
        updates.set(key, withQuoteFreshness(quote, 'stale'));
      }
    }
    if (updates.size === 0) return;
    for (const [key, quote] of updates) this.#known.set(key, quote);
    this.#book.apply(updates);
  }

  // MARK: Ticks

  /** Publishes the latest tick of each product (`receive_ticks`). */
  receiveTicks(ticks: readonly QuoteTick[], now: EpochMs): void {
    const latest = new Map<string, Quote>();
    const heard = new Set<SourceId>();
    for (const tick of ticks) {
      const key = this.#streamProducts.get(tick.source)?.get(tick.symbol.toUpperCase());
      const market = key === undefined ? undefined : this.#markets.get(key);
      if (key === undefined || market === undefined) continue;
      if (tick.quote.referencePrice !== undefined) {
        this.#streamReferences.set(key, { price: tick.quote.referencePrice, at: now });
      }
      latest.set(key, quoteFromSource(market, corePrice(tick.quote), now));
      heard.add(tick.source);
    }
    if (latest.size === 0) return;
    for (const [key, quote] of latest) {
      this.#received.set(key, now);
      this.#known.set(key, quote);
    }
    for (const source of heard) {
      this.#sources.set(source, {
        ...this.standing(source),
        lastSuccessfulQuoteMs: now,
        lastError: null,
        lastErrorKind: null,
        nextAllowedMs: Number.NEGATIVE_INFINITY,
      });
    }
    this.#book.apply(latest);
  }
}
