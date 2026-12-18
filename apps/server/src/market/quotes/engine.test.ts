// Ported from DegenView src/service/watchlist_quotes/engine.rs (GPL-3.0-only).
//
// Not ported, with the reason:
// - `nothing_is_requested_while_no_sidebar_is_visible` and
//   `a_sidebar_that_stops_drawing_lapses_and_wakes_when_it_draws_again`: a sidebar off screen, or
//   one that stops drawing, has no counterpart on a server, whose holders hold until they release.
//   What remains of the first (nothing is asked while nothing is held) is kept below.
// - `dex_pairs_wait_for_their_network_then_batch_by_it`: GeckoTerminal's symbols carry their
//   network, so the server looks none up.
import { marketKey } from '@md/core/market/instrument';
import type { MarketRef, SourceId } from '@md/protocol/base';
import type {
  ProviderError,
  ProviderResult,
  QuoteOutcome,
  QuoteSource,
  SourceQuote,
} from '@md/providers/provider';
import { describe, expect, it } from 'vitest';
import { QuoteBook } from './book.ts';
import {
  QUOTE_ENGINE_DEFAULTS,
  type QuoteCapabilities,
  QuoteEngine,
  type QuoteTick,
} from './engine.ts';
import { ISOLATION_BUDGET, pollRound } from './fetch.ts';

/** The sources with a ticker socket (`DataSource::QUOTE_STREAMS`). */
const STREAMED: ReadonlySet<SourceId> = new Set(['coinbase', 'okx', 'kraken', 'bybit', 'gate']);
/** How many symbols one request carries (`provider::chunk_size`). */
const CHUNK: Partial<Record<SourceId, number>> = { coinbase: 20 };

const capabilities = (source: SourceId): QuoteCapabilities =>
  source === 'coin_market_cap'
    ? { rest: false, stream: false }
    : { rest: true, stream: STREAMED.has(source) };

type Failure = {
  readonly kind: 'other' | 'rate_limited' | 'missing_key';
  readonly message: string;
};

/** Answers from a table and records every call (`FakeProvider`). */
class FakeProvider {
  readonly prices = new Map<string, number>();
  readonly reject = new Set<string>();
  failure: Failure | null = null;
  /** A request holding any of these symbols fails as a page, not as a symbol. */
  readonly pageFails = new Set<string>();
  /** Every request is refused as if it named an unknown symbol. */
  rejectAll = false;
  /** From this many requests on, the provider answers with a rate limit. */
  limitAfter: number | null = null;
  readonly calls: [SourceId, string[]][] = [];
  /** Answers carry no price a day ago, as Kraken's REST ticker does not. */
  withoutReference = false;

  price(symbol: string, price: number): void {
    this.prices.set(symbol, price);
  }

  quotesOf(source: SourceId): QuoteSource {
    return {
      maxSymbols: CHUNK[source] ?? 100,
      fetch: async (symbols) => this.#answer(source, symbols),
    };
  }

  #answer(source: SourceId, symbols: readonly string[]): ProviderResult<QuoteOutcome> {
    this.calls.push([source, [...symbols].sort()]);
    const made = this.calls.length;
    const refuse = (
      kind: ProviderError['kind'],
      message: string,
    ): ProviderResult<QuoteOutcome> => ({
      ok: false,
      error: { kind, source, message } as ProviderError,
    });
    if (this.failure !== null) return refuse(this.failure.kind, this.failure.message);
    if (this.limitAfter !== null && made > this.limitAfter)
      return refuse('rate_limited', 'HTTP 429');
    if (symbols.some((symbol) => this.pageFails.has(symbol))) return refuse('other', 'page failed');
    if (this.rejectAll) return refuse('unknown_market', 'HTTP 400');
    if (symbols.some((symbol) => this.reject.has(symbol)))
      return refuse('unknown_market', 'unknown symbol');
    const quotes = new Map<string, SourceQuote>();
    for (const symbol of symbols) {
      const price = this.prices.get(symbol);
      if (price === undefined) continue;
      quotes.set(symbol, this.withoutReference ? { price } : { price, referencePrice: price / 2 });
    }
    return { ok: true, value: { quotes, rejected: [], failed: [] } };
  }
}

const T0 = 1_700_000_000_000;
const id = (source: SourceId, symbol: string): MarketRef => ({ source, symbol });

function setup(): { engine: QuoteEngine; book: QuoteBook; provider: FakeProvider } {
  const book = new QuoteBook();
  return { engine: new QuoteEngine(book, capabilities), book, provider: new FakeProvider() };
}

/** One full round at `now` (`round`). */
const round = (engine: QuoteEngine, provider: FakeProvider, now: number): Promise<void> =>
  pollRound(
    engine,
    (source) => provider.quotesOf(source),
    () => now,
    { lane: 'background' },
  );

const quoteOf = (book: QuoteBook, market: MarketRef) => book.get(marketKey(market));
const last = (book: QuoteBook, market: MarketRef) => quoteOf(book, market)?.last;
const healthOf = (engine: QuoteEngine, source: SourceId) =>
  engine.providerHealth().find((health) => health.source === source);

function tick(product: string, price: number, open24h: number | undefined): QuoteTick {
  return {
    source: 'coinbase',
    symbol: product,
    quote: open24h === undefined ? { price } : { price, referencePrice: open24h },
  };
}

/** `count` Binance markets `S000USDT`.., all priced, held by holder 1. */
function manyBinance(engine: QuoteEngine, provider: FakeProvider, count: number): MarketRef[] {
  const markets = Array.from({ length: count }, (_, index) =>
    id('binance', `S${String(index).padStart(3, '0')}USDT`),
  );
  for (const market of markets) provider.price(market.symbol, 10);
  engine.update(1, markets, T0);
  return markets;
}

describe('holders and rounds', () => {
  it('one_batched_request_per_source_merging_every_window_and_list', async () => {
    const { engine, book, provider } = setup();
    provider.price('BTCUSDT', 100);
    provider.price('ETHUSDT', 50);
    provider.price('bitcoin', 7);
    const btc = id('binance', 'BTCUSDT');
    const eth = id('binance', 'ETHUSDT');
    const gecko = id('coin_gecko', 'bitcoin');
    // Two holders both need BTC; one also needs ETH and a CoinGecko coin.
    engine.update(1, [btc, eth], T0);
    engine.update(2, [id('binance', 'btcusdt'), gecko], T0);

    await round(engine, provider, T0);
    const calls = [...provider.calls].sort(([a], [b]) => a.localeCompare(b));
    expect(calls).toEqual([
      ['binance', ['BTCUSDT', 'ETHUSDT']],
      ['coin_gecko', ['bitcoin']],
    ]);
    expect(last(book, btc)).toBe(100);
    expect(last(book, gecko)).toBe(7);
    expect(engine.subscriberCount(btc)).toBe(2);
    const quote = quoteOf(book, btc);
    expect(quote?.freshness).toBe('live');
    expect(quote?.changePercent, 'price/previous-1 with previous = price/2').toBe(100);
  });

  it('nothing is requested while nothing is held, and a release leaves nothing wanted', async () => {
    const { engine, book, provider } = setup();
    provider.price('BTCUSDT', 100);
    const btc = id('binance', 'BTCUSDT');
    await round(engine, provider, T0);
    expect(provider.calls).toEqual([]);
    expect(engine.hasSubscriptions()).toBe(false);
    engine.update(1, [btc], T0);
    await round(engine, provider, T0);
    expect(provider.calls).toHaveLength(1);
    engine.release(1, T0 + 2_000);
    expect(engine.wanted().size).toBe(0);
    expect(last(book, btc), 'the last price stays until it is forgotten').toBe(100);
  });

  it('demand_that_is_not_leased_never_lapses', () => {
    const { engine } = setup();
    engine.update(1, [id('binance', 'BTCUSDT')], T0);
    engine.expire(T0 + 30_000);
    expect(engine.hasSubscriptions()).toBe(true);
  });

  it('each_source_refreshes_at_its_own_interval', async () => {
    const { engine, provider } = setup();
    provider.price('BTCUSDT', 1);
    provider.price('bitcoin', 1);
    engine.update(1, [id('binance', 'BTCUSDT'), id('coin_gecko', 'bitcoin')], T0);
    await round(engine, provider, T0);
    expect(provider.calls).toHaveLength(2);
    // 5 s later Binance is due again (a 5 s source), CoinGecko (30 s) is not.
    await round(engine, provider, T0 + 5_000);
    expect(provider.calls).toHaveLength(3);
    expect(provider.calls[2]?.[0]).toBe('binance');
    await round(engine, provider, T0 + 30_000);
    expect(provider.calls.filter(([source]) => source === 'coin_gecko')).toHaveLength(2);
  });

  it('large_batches_are_split_to_the_providers_limit', async () => {
    const { engine, provider } = setup();
    const markets = Array.from({ length: 45 }, (_, index) => id('coinbase', `A${index}-USD`));
    for (const market of markets) provider.price(market.symbol, 1);
    engine.update(1, markets, T0);
    await round(engine, provider, T0 + 10_000);
    expect(provider.calls.map(([, symbols]) => symbols.length)).toEqual([20, 20, 5]);
  });

  it('index_charts_are_unsupported_not_polled', async () => {
    const { engine, book, provider } = setup();
    const cmc = id('coin_market_cap', 'fear-greed');
    engine.update(1, [cmc], T0);
    await round(engine, provider, T0);
    expect(provider.calls).toEqual([]);
    expect(quoteOf(book, cmc)?.freshness).toBe('unsupported');
    expect(quoteOf(book, cmc)?.note).toBe('Index charts have no market quote');
  });
});

describe('failures and backoff', () => {
  it('a_failed_page_keeps_the_prices_of_the_pages_that_answered', async () => {
    const { engine, book, provider } = setup();
    const markets = manyBinance(engine, provider, 250);
    // Three pages of 100/100/50; the middle one fails.
    provider.pageFails.add('S150USDT');
    await round(engine, provider, T0);
    expect(provider.calls, 'every page is asked').toHaveLength(3);
    expect(quoteOf(book, markets[0] as MarketRef)?.freshness).toBe('live');
    expect(quoteOf(book, markets[249] as MarketRef)?.freshness).toBe('live');
    const failed = quoteOf(book, markets[150] as MarketRef);
    expect(failed?.freshness).toBe('unavailable');
    expect(failed?.note).toBe('page failed');
    const binance = healthOf(engine, 'binance');
    expect(binance?.lastError).toBe('page failed');
    expect(binance?.lastSuccessfulQuoteMs, 'a page answered').toBe(T0);
    expect(binance?.retryAtMs, 'the source still backs off').not.toBeNull();
  });

  it('a_rate_limit_stops_the_rest_of_the_round', async () => {
    const { engine, book, provider } = setup();
    const markets = manyBinance(engine, provider, 250);
    provider.limitAfter = 1;
    await round(engine, provider, T0);
    expect(provider.calls, 'no request after the 429').toHaveLength(2);
    expect(quoteOf(book, markets[0] as MarketRef)?.freshness).toBe('live');
    expect(quoteOf(book, markets[249] as MarketRef)?.note).toBe('Rate limited by the provider');
    expect(healthOf(engine, 'binance')?.retryAtMs, 'rate-limit backoff').toBe(T0 + 15_000);
  });

  it('a_batch_the_provider_refuses_whole_is_a_source_failure_not_a_search', async () => {
    const { engine, book, provider } = setup();
    const markets = manyBinance(engine, provider, 100);
    provider.rejectAll = true;
    await round(engine, provider, T0);
    expect(provider.calls.length).toBeLessThanOrEqual(ISOLATION_BUDGET + 1);
    const binance = healthOf(engine, 'binance');
    expect(binance?.lastError).not.toBeNull();
    expect(binance?.retryAtMs, 'backed off, not retried at once').not.toBeNull();
    expect(quoteOf(book, markets[0] as MarketRef)?.freshness, 'nothing reads live').not.toBe(
      'live',
    );
    const before = provider.calls.length;
    await round(engine, provider, T0 + 1_000);
    expect(provider.calls, 'the backoff holds').toHaveLength(before);
  });

  it('a_few_bad_symbols_in_a_full_batch_are_found_within_the_budget', async () => {
    const { engine, book, provider } = setup();
    const markets = manyBinance(engine, provider, 100);
    for (const bad of [3, 47, 90]) provider.reject.add((markets[bad] as MarketRef).symbol);
    await round(engine, provider, T0);
    expect(provider.calls.length).toBeLessThanOrEqual(ISOLATION_BUDGET + 1);
    markets.forEach((market, index) => {
      expect(quoteOf(book, market)?.freshness, String(index)).toBe(
        [3, 47, 90].includes(index) ? 'unavailable' : 'live',
      );
    });
  });

  it('a_failing_source_backs_off_alone_keeping_its_last_price_stale', async () => {
    const { engine, book, provider } = setup();
    provider.price('BTCUSDT', 100);
    provider.price('bitcoin', 7);
    const btc = id('binance', 'BTCUSDT');
    engine.update(1, [btc, id('coin_gecko', 'bitcoin')], T0);
    await round(engine, provider, T0);

    provider.failure = { kind: 'other', message: 'boom' };
    await round(engine, provider, T0 + 5_000);
    const quote = quoteOf(book, btc);
    expect(quote?.last, 'last price kept').toBe(100);
    expect(quote?.freshness).toBe('stale');
    const binance = healthOf(engine, 'binance');
    expect(binance?.lastError).toBe('boom');
    expect(binance?.lastSuccessfulQuoteMs).toBe(T0);
    expect(binance?.retryAtMs).not.toBeNull();
    expect(binance?.hasDataGap).toBe(true);
    const before = provider.calls.length;

    // Backoff 5 s: not due at +7 s (5 + 5 = 10), due at +10 s.
    await round(engine, provider, T0 + 7_000);
    expect(provider.calls).toHaveLength(before);
    await round(engine, provider, T0 + 10_000);
    expect(provider.calls).toHaveLength(before + 1);
    // The second failure doubles to 10 s.
    await round(engine, provider, T0 + 15_000);
    expect(provider.calls).toHaveLength(before + 1);
    await round(engine, provider, T0 + 20_000);
    expect(provider.calls).toHaveLength(before + 2);

    // Recovery resets everything.
    provider.failure = null;
    await round(engine, provider, T0 + 40_000);
    const recovered = quoteOf(book, btc);
    expect(recovered?.freshness).toBe('live');
    expect(recovered?.note).toBeUndefined();
    expect(healthOf(engine, 'binance')?.lastError).toBeNull();
    expect(healthOf(engine, 'binance')?.lastSuccessfulQuoteMs).toBe(T0 + 40_000);
  });

  it('a_failure_with_no_history_says_why_instead_of_a_bare_dash', async () => {
    const { engine, book, provider } = setup();
    provider.failure = { kind: 'rate_limited', message: 'HTTP 429' };
    const btc = id('binance', 'BTCUSDT');
    engine.update(1, [btc], T0);
    await round(engine, provider, T0);
    const quote = quoteOf(book, btc);
    expect(quote?.last).toBeUndefined();
    expect(quote?.freshness).toBe('unavailable');
    expect(quote?.note).toBe('Rate limited by the provider');
  });

  it('a_rate_limit_backs_off_further_than_a_plain_failure', async () => {
    const { engine, provider } = setup();
    provider.failure = { kind: 'rate_limited', message: 'HTTP 429' };
    engine.update(1, [id('binance', 'BTCUSDT')], T0);
    await round(engine, provider, T0);
    await round(engine, provider, T0 + 14_000);
    expect(provider.calls, '15 s minimum').toHaveLength(1);
    await round(engine, provider, T0 + 15_000);
    expect(provider.calls).toHaveLength(2);
  });

  it('a_bad_symbol_is_found_by_halving_and_left_out_for_ten_minutes', async () => {
    const { engine, book, provider } = setup();
    const symbols = ['AAAUSDT', 'BBBUSDT', 'CCCUSDT', 'DDDUSDT'];
    for (const symbol of symbols) provider.price(symbol, 10);
    provider.reject.add('CCCUSDT');
    const markets = symbols.map((symbol) => id('binance', symbol));
    engine.update(1, markets, T0);
    await round(engine, provider, T0);

    for (const index of [0, 1, 3]) expect(last(book, markets[index] as MarketRef)).toBe(10);
    const bad = quoteOf(book, markets[2] as MarketRef);
    expect(bad?.last).toBeUndefined();
    expect(bad?.note).toBe("The provider doesn't know this market");

    // The next rounds skip the bad one: every call after the first omits it.
    const firstRound = provider.calls.length;
    await round(engine, provider, T0 + 5_000);
    for (const [, called] of provider.calls.slice(firstRound))
      expect(called).not.toContain('CCCUSDT');
    // After ten minutes it is tried again.
    const before = provider.calls.length;
    await round(engine, provider, T0 + 601_000);
    expect(provider.calls.slice(before).some(([, called]) => called.includes('CCCUSDT'))).toBe(
      true,
    );
  });

  it('if_every_symbol_is_rejected_the_source_is_treated_as_down_not_the_symbols', async () => {
    const { engine, book, provider } = setup();
    provider.reject.add('AAAUSDT');
    const only = id('binance', 'AAAUSDT');
    engine.update(1, [only], T0);
    await round(engine, provider, T0);
    expect(quoteOf(book, only)?.note, 'no neighbour answered, so the symbol is not blamed').toBe(
      'The provider returned no quote',
    );
    await round(engine, provider, T0 + 5_000);
    expect(provider.calls, 'and it is retried at the normal pace').toHaveLength(2);
  });

  it('missing_credentials_mark_stocks_unsupported_and_retry_after_a_minute', async () => {
    const { engine, book, provider } = setup();
    provider.failure = {
      kind: 'missing_key',
      message: 'Add your Alpaca API key in Settings to see stock quotes',
    };
    const aapl = id('alpaca', 'AAPL');
    engine.update(1, [aapl], T0);
    await round(engine, provider, T0);
    const quote = quoteOf(book, aapl);
    expect(quote?.freshness).toBe('unsupported');
    expect(quote?.note).toContain('Alpaca');
    await round(engine, provider, T0 + 30_000);
    expect(provider.calls).toHaveLength(1);
    await round(engine, provider, T0 + 61_000);
    expect(provider.calls).toHaveLength(2);
  });
});

describe('ageing and forgetting', () => {
  it('prices_age_into_stale_when_nothing_refreshes_them', async () => {
    const { engine, book, provider } = setup();
    provider.price('BTCUSDT', 100);
    const btc = id('binance', 'BTCUSDT');
    engine.update(1, [btc], T0);
    await round(engine, provider, T0);
    expect(quoteOf(book, btc)?.freshness).toBe('live');
    engine.ageQuotes(T0 + 44_000);
    expect(quoteOf(book, btc)?.freshness).toBe('live');
    engine.ageQuotes(T0 + 46_000);
    expect(quoteOf(book, btc)?.freshness).toBe('stale');
    expect(last(book, btc), 'dimmed, not dropped').toBe(100);
    // Asking for it again keeps the stale mark of a price that went unpolled meanwhile.
    engine.update(1, [btc], T0 + 100_000);
    expect(quoteOf(book, btc)?.freshness).toBe('stale');
  });

  it('markets_nobody_asks_for_are_forgotten_after_the_grace_period', async () => {
    const { engine, book, provider } = setup();
    const grace = QUOTE_ENGINE_DEFAULTS.idleGraceMs;
    provider.price('BTCUSDT', 100);
    const btc = id('binance', 'BTCUSDT');
    engine.update(1, [btc], T0);
    await round(engine, provider, T0);
    expect(last(book, btc)).toBe(100);

    // Dropped by every holder: kept through the grace period, then forgotten.
    engine.update(1, [], T0 + 10_000);
    await round(engine, provider, T0 + 20_000);
    expect(last(book, btc), 'still remembered').toBe(100);
    engine.expire(T0 + 10_000 + grace + 1);
    expect(quoteOf(book, btc)).toBeUndefined();
    expect(engine.rememberedMarkets()).toBe(0);

    // It comes back with no old price to show.
    engine.update(1, [btc], T0 + 2 * grace);
    expect(quoteOf(book, btc), 'nothing live until it is fetched').toBeUndefined();
  });

  it('a_market_asked_for_again_inside_the_grace_period_keeps_its_price', async () => {
    const { engine, book, provider } = setup();
    provider.price('BTCUSDT', 100);
    const btc = id('binance', 'BTCUSDT');
    engine.update(1, [btc], T0);
    await round(engine, provider, T0);
    engine.update(1, [], T0 + 10_000);
    engine.update(1, [btc], T0 + 60_000);
    engine.update(1, [], T0 + 70_000);
    // The idle clock restarted at +70 s, so +10 min after the first drop is too soon.
    engine.expire(T0 + 10_000 + 600_001);
    expect(last(book, btc)).toBe(100);
    engine.expire(T0 + 70_000 + 600_001);
    expect(quoteOf(book, btc)).toBeUndefined();
  });

  it('churning_through_many_markets_keeps_the_engine_bounded', async () => {
    const { engine, book, provider } = setup();
    const grace = QUOTE_ENGINE_DEFAULTS.idleGraceMs;
    let now = T0;
    for (let batch = 0; batch < 20; batch += 1) {
      const markets = Array.from({ length: 50 }, (_, index) =>
        id('binance', `B${String(batch).padStart(2, '0')}M${String(index).padStart(2, '0')}USDT`),
      );
      for (const market of markets) provider.price(market.symbol, 1);
      engine.update(1, markets, now);
      await round(engine, provider, now);
      now += grace / 2;
    }
    // 1,000 markets passed through; only those of the last grace period remain.
    expect(engine.rememberedMarkets()).toBeLessThan(4 * 150);
    engine.update(1, [], now);
    engine.expire(now + 2 * grace);
    expect(engine.rememberedMarkets()).toBe(0);
    expect(quoteOf(book, id('binance', 'B00M00USDT')), 'the book is pruned too').toBeUndefined();
  });
});

describe('ticker sockets', () => {
  it('coinbase_is_fed_by_the_socket_with_rest_as_a_fallback', async () => {
    const { engine, book, provider } = setup();
    provider.price('BTC-USD', 100);
    const btc = id('coinbase', 'BTC-USD');
    engine.update(1, [btc], T0);
    expect(engine.streamProducts('coinbase')).toEqual(['BTC-USD']);

    // The socket has not answered yet: REST waits out the fallback delay.
    await round(engine, provider, T0 + 1_000);
    expect(provider.calls).toEqual([]);
    await round(engine, provider, T0 + 6_000);
    expect(provider.calls, 'REST fills a product the socket has not answered').toHaveLength(1);

    // A tick lands: the socket now owns the price and REST stays quiet...
    engine.receiveTicks([tick('btc-usd', 105, 100)], T0 + 7_000);
    const quote = quoteOf(book, btc);
    expect(quote?.last).toBe(105);
    expect(Math.abs((quote?.changePercent ?? 0) - 5)).toBeLessThan(1e-9);
    await round(engine, provider, T0 + 20_000);
    expect(provider.calls).toHaveLength(1);
    // ...until it has been quiet for 30 s, when REST refreshes it.
    await round(engine, provider, T0 + 37_000);
    expect(provider.calls).toHaveLength(2);
  });

  it('ticks_for_unwatched_products_are_ignored_and_hiding_closes_the_socket_set', () => {
    const { engine, book } = setup();
    engine.update(1, [id('coinbase', 'BTC-USD')], T0);
    engine.receiveTicks([tick('DOGE-USD', 1, undefined)], T0);
    expect(quoteOf(book, id('coinbase', 'DOGE-USD'))).toBeUndefined();
    // On a server a holder that stops needing a market releases it.
    engine.release(1, T0 + 1);
    expect(engine.streamProducts('coinbase')).toEqual([]);
  });

  it('a_rest_refresh_of_a_streamed_market_keeps_the_sockets_reference_for_a_while', async () => {
    const { engine, book, provider } = setup();
    provider.withoutReference = true;
    provider.price('BTC-USD', 110);
    const btc = id('coinbase', 'BTC-USD');
    engine.update(1, [btc], T0);
    engine.receiveTicks([tick('BTC-USD', 105, 100)], T0 + 7_000);

    // The socket goes quiet; REST brings a new price and no price a day ago: the change is still
    // measured against the reference the socket gave.
    await round(engine, provider, T0 + 37_000);
    const quote = quoteOf(book, btc);
    expect(quote?.last).toBe(110);
    expect(Math.abs((quote?.changePercent ?? 0) - 10)).toBeLessThan(1e-9);

    // Ten minutes on with no tick, the reference is too old to say what a day ago was.
    engine.update(1, [btc], T0 + 700_000);
    await round(engine, provider, T0 + 700_000);
    const later = quoteOf(book, btc);
    expect(later?.last).toBe(110);
    expect(later?.changePercent).toBeUndefined();
  });

  it('a_streamed_market_the_socket_never_answered_has_no_change_from_rest', async () => {
    const { engine, book, provider } = setup();
    provider.withoutReference = true;
    provider.price('ETH-USD', 50);
    const eth = id('coinbase', 'ETH-USD');
    engine.update(1, [eth], T0);
    await round(engine, provider, T0 + 6_000);
    expect(last(book, eth)).toBe(50);
    expect(quoteOf(book, eth)?.change).toBeUndefined();
  });

  it('a_reference_is_forgotten_with_its_market', () => {
    const { engine } = setup();
    engine.update(1, [id('coinbase', 'BTC-USD')], T0);
    engine.receiveTicks([tick('BTC-USD', 105, 100)], T0 + 1_000);
    expect(engine.rememberedMarkets()).toBeGreaterThan(0);

    // Nobody asks for it any more: marked idle, then forgotten once the grace has passed.
    engine.update(1, [], T0 + 10_000);
    engine.expire(T0 + 10_000 + QUOTE_ENGINE_DEFAULTS.idleGraceMs + 1);
    expect(engine.rememberedMarkets()).toBe(0);
  });

  it('each_streamed_source_has_its_own_products_and_takes_only_its_own_ticks', async () => {
    const { engine, book, provider } = setup();
    provider.price('BTC-USDT', 100);
    const okx = id('okx', 'btc-usdt');
    const coinbase = id('coinbase', 'BTC-USD');
    engine.update(1, [okx, coinbase], T0);
    expect(engine.streamProducts('okx')).toEqual(['BTC-USDT']);
    expect(engine.streamProducts('coinbase')).toEqual(['BTC-USD']);

    // A Coinbase tick under an OKX product's name does not reach the OKX market.
    engine.receiveTicks([{ ...tick('BTC-USDT', 1, undefined), source: 'coinbase' }], T0 + 1_000);
    expect(quoteOf(book, okx)).toBeUndefined();
    engine.receiveTicks([{ ...tick('BTC-USDT', 105, 100), source: 'okx' }], T0 + 2_000);
    expect(last(book, okx)).toBe(105);
    expect(quoteOf(book, coinbase)).toBeUndefined();

    // The socket owns the OKX price: REST waits, and refreshes it after 30 quiet seconds.
    await round(engine, provider, T0 + 20_000);
    expect(provider.calls.every(([source]) => source !== 'okx')).toBe(true);
    await round(engine, provider, T0 + 33_000);
    expect(provider.calls.some(([source]) => source === 'okx')).toBe(true);
  });

  it('bare_coinbase_symbols_subscribe_under_their_product_id', () => {
    const { engine } = setup();
    engine.update(1, [id('coinbase', 'eth')], T0);
    expect(engine.streamProducts('coinbase')).toEqual(['ETH-USD']);
  });
});
