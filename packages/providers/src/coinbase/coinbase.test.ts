// Ported from DegenView src/service/market/coinbase.rs, src/service/watchlist_quotes/provider.rs,
// src/service/watchlist_quotes/quote_stream/coinbase.rs, src/service/market/live/mod.rs and
// src/model/market/natives/tests.rs (GPL-3.0-only).
//
// Skipped DegenView test:
// - `coinbase::tests::a_product_is_found_however_it_is_separated`: DegenView filtered Coinbase
//   products inside `search_tickers`; in Live Market Charts Coinbase exposes a `listed` MarketCatalog
//   and search normalization/matching/ranking lives in C-12 / D-12.
import { daysFromCivil, iso8601 } from '@md/core/format';
import { foldCandles } from '@md/core/market/bucket';
import { nominalMs, parseTimeframe } from '@md/core/market/timeframe';
import type { Candle, Timeframe } from '@md/protocol/base';
import { SearchResult } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import type { MarketProvider } from '../provider/index.ts';
import {
  CATALOG_FAILURE_BACKOFF_MS,
  CATALOG_TTL_MS,
  type FetchLike,
  ManualClock,
  MemoryCatalogStore,
  mapHttpStatus,
  planForSource,
} from '../shared/index.ts';
import {
  COINBASE_LIMITS,
  COINBASE_MAX_CANDLES,
  COINBASE_RATE_GAP_MS,
  COINBASE_REST_URL,
  COINBASE_WS_MAX_SILENCE_MS,
  COINBASE_WS_URL,
  coinbaseProductId,
  coinbaseRequest,
  createCoinbaseProvider,
  createCoinbaseQuoteStreamSpec,
  mapCoinbaseProductStatus,
  parseCoinbasePage,
  parseCoinbaseProducts,
  parseCoinbaseStats,
  parseCoinbaseTicker,
} from './index.ts';

function tf(text: string): Timeframe {
  const parsed = parseTimeframe(text);
  if (!parsed.ok) throw new Error(`invalid timeframe: ${text}`);
  return parsed.value;
}

function makeCandle(openTime: number, lengthMs: number, price: number): Candle {
  return {
    openTime,
    closeTime: openTime + lengthMs - 1,
    open: price,
    high: price + 1.0,
    low: price - 1.0,
    close: price + 0.5,
    volume: 1.0,
  };
}

/** Builds a raw Coinbase `[time_s, low, high, open, close, volume]` row from a `Candle`. */
function toCoinbaseRow(candle: Candle): [number, number, number, number, number, number] {
  return [
    Math.trunc(candle.openTime / 1_000),
    candle.low,
    candle.high,
    candle.open,
    candle.close,
    candle.volume,
  ];
}

interface RecordedRequest {
  readonly url: string;
  readonly atMs: number;
}

interface MockResponseSpec {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  readonly body: string;
}

function fakeFetch(
  clock: ManualClock,
  handler: (url: string, callIndex: number) => MockResponseSpec,
): { readonly fetch: FetchLike; readonly requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const fetch: FetchLike = async (url) => {
    const index = requests.length;
    requests.push({ url, atMs: clock.now() });
    const spec = handler(url, index);
    return new Response(spec.body, {
      status: spec.status ?? 200,
      headers: spec.headers,
    });
  };
  return { fetch, requests };
}

// MARK: Ported tests from DegenView src/service/market/coinbase.rs

describe('coinbase parsers and planning (ported from service/market/coinbase.rs)', () => {
  it('the_catalog_keeps_only_online_enabled_products', () => {
    const body = `[
      {"id":"BTC-USD","base_currency":"BTC","quote_currency":"USD","status":"online"},
      {"id":"OLD-USD","base_currency":"OLD","quote_currency":"USD","status":"delisted"},
      {"id":"HALT-USD","base_currency":"HALT","quote_currency":"USD","status":"online","trading_disabled":true},
      {"id":"BAD","status":"online"}
    ]`;
    const parsed = parseCoinbaseProducts(body);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value).toHaveLength(1);
    const product = parsed.value[0];
    expect(product?.symbol).toBe('BTC-USD');
    expect([product?.base, product?.quote]).toEqual(['BTC', 'USD']);
    expect(SearchResult.parse(product)).toEqual({
      market: { source: 'coinbase', symbol: 'BTC-USD' },
      symbol: 'BTC-USD',
      base: 'BTC',
      quote: 'USD',
      kind: 'spot',
    });

    const invalid = parseCoinbaseProducts('{');
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.error.kind).toBe('data');
    }
  });

  it('product_id_maps_bare_and_slashed_symbols', () => {
    expect(coinbaseProductId('BTC')).toBe('BTC-USD');
    expect(coinbaseProductId('ETH/USD')).toBe('ETH-USD');
    expect(coinbaseProductId('BTC-USD')).toBe('BTC-USD');
  });

  function request(timeframe: string, limit: number): [number, number] {
    const planned = planForSource('coinbase', tf(timeframe));
    if (!planned.ok) throw new Error(`unexpected unsupported timeframe: ${timeframe}`);
    const plan = coinbaseRequest(planned.value, limit);
    return [plan.granularitySeconds, plan.needed];
  }

  it('coinbases_granularities_are_asked_for_as_they_are', () => {
    const cases: readonly [string, number][] = [
      ['1m', 60],
      ['5m', 300],
      ['15m', 900],
      ['1h', 3_600],
      ['6h', 21_600],
      ['1d', 86_400],
    ];
    for (const [token, seconds] of cases) {
      expect(request(token, 300), token).toEqual([seconds, 300]);
    }
  });

  it('other_lengths_fold_the_coarsest_granularity_that_nests', () => {
    // One extra candle's worth is asked for, the fragment the request's start cuts.
    expect(request('30m', 100)).toEqual([900, 101 * 2]);
    expect(request('4h', 100)).toEqual([3_600, 101 * 4]);
    expect(request('2h', 100)).toEqual([3_600, 101 * 2]);
    expect(request('12h', 100)).toEqual([21_600, 101 * 2]);
    expect(request('22m', 100)).toEqual([60, 101 * 22]);
    expect(request('1w', 100)).toEqual([86_400, 101 * 7]);
    expect(request('2d', 100)).toEqual([86_400, 101 * 2]);
    expect(request('3M', 100)).toEqual([86_400, 101 * 93]);
  });

  it('a_request_is_capped_at_what_the_paging_reaches', () => {
    expect(request('5m', 500)[1]).toBe(500);
    expect(request('22m', 1_000)).toEqual([60, COINBASE_MAX_CANDLES]);
  });

  it('hourly_candles_fold_into_four_hour_candles_on_utc_boundaries', () => {
    const midnight = daysFromCivil(2026, 10, 5) * 86_400_000;
    const hour = 3_600_000;
    // 01:00 to 08:00: the 00:00 bar is partial, 04:00 is whole, 08:00 is partial.
    const hourly: Candle[] = Array.from({ length: 8 }, (_, i) => {
      const index = i + 1;
      return makeCandle(midnight + index * hour, hour, 100.0 + index);
    });
    const folded = foldCandles(hourly, '4h', false);
    expect(folded.map((bar) => bar.openTime)).toEqual([
      midnight,
      midnight + 4 * hour,
      midnight + 8 * hour,
    ]);
    // The whole 04:00 bar: open of 04:00, close of 07:00, extremes and volume over the four.
    const whole = folded[1];
    expect([whole?.open, whole?.close]).toEqual([104.0, 107.5]);
    expect([whole?.low, whole?.high]).toEqual([103.0, 108.0]);
    expect(whole?.volume).toBe(4.0);
    // A page cut by the request drops the bucket it only half has.
    const cut = foldCandles(hourly, '4h', true);
    expect(cut[0]?.openTime).toBe(midnight + 4 * hour);
  });

  it('quarter_hours_fold_into_half_hours', () => {
    const midnight = daysFromCivil(2026, 10, 5) * 86_400_000;
    const quarter = 900_000;
    const candles: Candle[] = Array.from({ length: 4 }, (_, index) =>
      makeCandle(midnight + index * quarter, quarter, 10.0 + index),
    );
    const folded = foldCandles(candles, '30m', false);
    expect(folded).toHaveLength(2);
    expect(folded[1]?.openTime).toBe(midnight + 2 * quarter);
    expect([folded[1]?.open, folded[1]?.close]).toEqual([12.0, 13.5]);
    expect(folded[1]?.volume).toBe(2.0);
  });

  it('folds_daily_into_weekly_on_monday_boundaries', () => {
    // 2026-10-05 is a Monday; 2026-10-06 is Tuesday.
    const monday = daysFromCivil(2026, 10, 5) * 86_400_000;
    const tuesday = daysFromCivil(2026, 10, 6) * 86_400_000;
    const daily: Candle[] = [
      {
        openTime: monday,
        closeTime: monday + 86_399_999,
        open: 10.0,
        high: 11.0,
        low: 9.0,
        close: 10.5,
        volume: 1.0,
      },
      {
        openTime: tuesday,
        closeTime: tuesday + 86_399_999,
        open: 10.5,
        high: 12.0,
        low: 10.0,
        close: 11.5,
        volume: 2.0,
      },
    ];
    const weekly = foldCandles(daily, '1W', false);
    expect(weekly).toHaveLength(1);
    expect(weekly[0]?.openTime).toBe(monday);
    expect(weekly[0]?.high).toBe(12.0);
    expect(weekly[0]?.low).toBe(9.0);
    expect(weekly[0]?.close).toBe(11.5);
    expect(weekly[0]?.volume).toBe(3.0);
  });

  it('parses_coinbase_page', () => {
    const body = '[[1700000000,9.0,12.0,10.0,11.0,42.5],[1700003600,10.0,11.0,11.0,10.5,1.0]]';
    const parsed = parseCoinbasePage(body, 3600);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const candles = parsed.value;
    expect(candles).toHaveLength(2);
    expect(candles[0]?.openTime).toBe(1_700_000_000_000);
    expect(candles[0]?.closeTime).toBe(1_700_003_599_999);
    expect(candles[0]?.high).toBe(12.0);
    expect(candles[0]?.low).toBe(9.0);
    expect(candles[0]?.open).toBe(10.0);
    expect(candles[0]?.close).toBe(11.0);
    expect(candles[0]?.volume).toBe(42.5);
  });
});

// MARK: Ported tests from natives, live/mod.rs, watchlist_quotes/provider.rs and quote_stream/coinbase.rs

describe('coinbase natives, quotes and quote stream (ported from DegenView)', () => {
  it('coinbase_has_its_six_granularities', () => {
    const provider = createCoinbaseProvider();
    const seconds = provider.natives.map((timeframe) => nominalMs(timeframe) / 1_000);
    expect(seconds).toEqual([60, 300, 900, 3_600, 21_600, 86_400]);
  });

  it('a_source_without_a_candle_stream_opens_none', () => {
    const provider: MarketProvider = createCoinbaseProvider();
    expect(provider.candleStream).toBeUndefined();
  });

  it('chunk_sizes_respect_each_providers_limit', () => {
    const provider = createCoinbaseProvider();
    expect(provider.quotes.maxSymbols).toBe(20);
  });

  it('coinbase_stats_price_volume_in_dollars_only_for_dollar_pairs', () => {
    const body = '{"open":"100","high":"120","low":"90","last":"110","volume":"50"}';
    const usd = parseCoinbaseStats(body, 'BTC-USD', 1_700_000_000_000);
    expect(usd).toBeDefined();
    expect([usd?.price, usd?.referencePrice]).toEqual([110.0, 100.0]);
    expect([usd?.volume24h, usd?.volumeUnit]).toEqual([5_500.0, 'quote']);
    expect(usd?.time).toBe(1_700_000_000_000);

    const btc = parseCoinbaseStats(body, 'ETH-BTC', 1_700_000_000_000);
    expect(btc).toBeDefined();
    expect([btc?.volume24h, btc?.volumeUnit]).toEqual([50.0, 'base']);

    expect(parseCoinbaseStats('{"last":"0"}', 'BTC-USD', 1_700_000_000_000)).toBeUndefined();
    expect(parseCoinbaseStats('nope', 'BTC-USD', 1_700_000_000_000)).toBeUndefined();
  });

  it('only_a_symbol_level_refusal_makes_the_engine_search_for_the_bad_symbol', () => {
    const headers = new Headers();
    const classify = (status: number) =>
      mapCoinbaseProductStatus(status, headers, 'BTC-USD') ?? mapHttpStatus('coinbase', status);

    // Documented Coinbase symbol-level refusal: HTTP 404.
    expect(classify(404).kind).toBe('unknown_market');
    // Request, auth, endpoint failures stay `network` (not symbol rejection).
    expect(classify(400).kind).toBe('network');
    expect(classify(403).kind).toBe('network');
    // Rate limits and regional refusals carry their own typed kinds.
    expect(classify(429).kind).toBe('rate_limited');
    expect(classify(451).kind).toBe('region_blocked');
  });

  it('parses_a_ticker_message_and_ignores_the_rest', () => {
    const text =
      '{"type":"ticker","product_id":"btc-usd","price":"67000.1","open_24h":"66000","volume_24h":"10","time":"2024-01-15T15:00:00.250000Z"}';
    const tick = parseCoinbaseTicker(text);
    expect(tick).toBeDefined();
    expect(tick?.symbol).toBe('BTC-USD');
    expect(tick?.quote.price).toBe(67_000.1);
    expect(tick?.quote.referencePrice).toBe(66_000.0);
    expect(tick?.quote.time).toBe(1_705_330_800_250);

    for (const ignored of [
      '{"type":"heartbeat","product_id":"BTC-USD"}',
      '{"type":"subscriptions","channels":[]}',
      '{"type":"ticker","product_id":"BTC-USD","price":"0"}',
      '{"type":"ticker","price":"1"}',
      'not json',
    ]) {
      expect(parseCoinbaseTicker(ignored), ignored).toBeUndefined();
    }
  });

  it('a_tick_is_a_quote_with_the_24h_open_as_reference', () => {
    const frame = (open: string, volume: string) =>
      `{"type":"ticker","product_id":"ETH-USD","price":"2000","open_24h":"${open}","volume_24h":"${volume}"}`;

    const first = parseCoinbaseTicker(frame('1000', '5'));
    expect(first?.quote.referencePrice).toBe(1_000.0);
    expect([first?.quote.volume24h, first?.quote.volumeUnit]).toEqual([10_000.0, 'quote']);

    const second = parseCoinbaseTicker(frame('0', 'x'));
    expect(second?.quote.referencePrice, 'a zero open is no reference').toBeUndefined();
    expect(second?.quote.volume24h).toBeUndefined();
  });

  it('subscribes_to_ticker_and_heartbeat', () => {
    const spec = createCoinbaseQuoteStreamSpec();
    expect(spec.url([{ symbol: 'BTC-USD' }])).toBe(COINBASE_WS_URL);
    expect(spec.keepalive).toEqual({ kind: 'protocol-ping' });
    expect(spec.maxSilenceMs).toBe(COINBASE_WS_MAX_SILENCE_MS);

    const frames = spec.subscribeFrames([{ symbol: 'BTC-USD' }, { symbol: 'ETH-USD' }]);
    expect(frames).toHaveLength(1);
    const message = JSON.parse(frames[0] as string) as {
      type: string;
      product_ids: string[];
      channels: string[];
    };
    expect(message.type).toBe('subscribe');
    expect(message.product_ids[1]).toBe('ETH-USD');
    expect(message.channels).toEqual(['ticker', 'heartbeat']);
  });
});

// MARK: Fake-fetch provider tests (candles, paging, catalog, quotes, errors, stream spec)

describe('CoinbaseProvider with fake fetch', () => {
  it('fetches native candles oldest-first without start/end on the initial page', async () => {
    const clock = new ManualClock(1_700_010_000_000);
    const { fetch, requests } = fakeFetch(clock, () => ({
      // Coinbase sends newest first.
      body: JSON.stringify([
        [1700003600, 10.0, 11.0, 11.0, 10.5, 1.0],
        [1700000000, 9.0, 12.0, 10.0, 11.0, 42.5],
      ]),
    }));
    const provider = createCoinbaseProvider({ clock, fetch });

    const result = await provider.fetchCandles(
      { symbol: 'btc/usd', timeframe: '1h', limit: 2 },
      { lane: 'interactive' },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(requests).toEqual([
      { url: `${COINBASE_REST_URL}/products/BTC-USD/candles?granularity=3600`, atMs: clock.now() },
    ]);
    expect(result.value).toEqual([
      {
        openTime: 1_700_000_000_000,
        closeTime: 1_700_003_599_999,
        open: 10.0,
        high: 12.0,
        low: 9.0,
        close: 11.0,
        volume: 42.5,
      },
      {
        openTime: 1_700_003_600_000,
        closeTime: 1_700_007_199_999,
        open: 11.0,
        high: 11.0,
        low: 10.0,
        close: 10.5,
        volume: 1.0,
      },
    ]);
  });

  it('pages backwards with ISO-8601 windows, paces requests via limiter, and folds 1h into 4h', async () => {
    const midnight = daysFromCivil(2026, 10, 5) * 86_400_000;
    const hour = 3_600_000;
    // 10 hourly bars: 01:00..10:00 (00:00 partial, 04:00 whole, 08:00 forming).
    const allHourly = Array.from({ length: 10 }, (_, i) =>
      makeCandle(midnight + (i + 1) * hour, hour, 100 + i + 1),
    );
    const clock = new ManualClock(midnight + 11 * hour);
    const { fetch, requests } = fakeFetch(clock, (_url, callIndex) => {
      if (callIndex === 0) {
        // Initial newest page returns 06:00..10:00 (5 candles, newest first).
        return { body: JSON.stringify(allHourly.slice(5).reverse().map(toCoinbaseRow)) };
      }
      // Second page returns 01:00..06:00 (including boundary duplicate 06:00).
      return { body: JSON.stringify(allHourly.slice(0, 6).reverse().map(toCoinbaseRow)) };
    });

    const provider = createCoinbaseProvider({
      clock,
      fetch,
      limits: { pageSize: 5, maxPages: 4 },
    });

    // Requesting 2 4h candles needs (2 + 1) * 4 = 12 hourly candles.
    const pending = provider.fetchCandles(
      { symbol: 'BTC', timeframe: '4h', limit: 2 },
      { lane: 'interactive' },
    );
    await clock.advance(COINBASE_RATE_GAP_MS * 3);
    const result = await pending;

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Initial page (no start/end), window [01:00, 06:00], then window [20:00 prev, 01:00] whose
    // response has no candles < 01:00, signaling start of history and stopping paging.
    expect(requests).toHaveLength(3);
    expect(requests[0]?.url).toBe(`${COINBASE_REST_URL}/products/BTC-USD/candles?granularity=3600`);
    expect(requests[1]?.url).toBe(
      `${COINBASE_REST_URL}/products/BTC-USD/candles?granularity=3600&start=${iso8601(midnight + hour)}&end=${iso8601(midnight + 6 * hour)}`,
    );
    const [req0, req1, req2] = requests;
    expect((req1?.atMs ?? 0) - (req0?.atMs ?? 0)).toBeGreaterThanOrEqual(COINBASE_RATE_GAP_MS);
    expect((req2?.atMs ?? 0) - (req1?.atMs ?? 0)).toBeGreaterThanOrEqual(COINBASE_RATE_GAP_MS);
    // Because call 2 yielded no candles older than 01:00, history ended and the partial 00:00 bucket
    // was NOT dropped as a cut fragment; trimming to limit=2 returns the newest 2 buckets (04:00, 08:00).
    expect(result.value.map((c) => c.openTime)).toEqual([midnight + 4 * hour, midnight + 8 * hour]);
    expect(result.value[0]?.open).toBe(104);
    expect(result.value[0]?.close).toBe(107.5);
    expect(result.value[0]?.volume).toBe(4);
  });

  it('drops a partial first bucket when paging stops at maxPages on an illiquid product', async () => {
    const midnight = daysFromCivil(2026, 10, 5) * 86_400_000;
    const hour = 3_600_000;
    // Illiquid market: only 02:00, 03:00, 04:00, 05:00 traded inside a 2-page window starting at 01:00.
    const page0 = [
      makeCandle(midnight + 5 * hour, hour, 105),
      makeCandle(midnight + 4 * hour, hour, 104),
    ];
    const page1 = [
      makeCandle(midnight + 3 * hour, hour, 103),
      makeCandle(midnight + 2 * hour, hour, 102),
    ];
    const clock = new ManualClock(midnight + 6 * hour);
    const { fetch, requests } = fakeFetch(clock, (_url, index) => ({
      body: JSON.stringify((index === 0 ? page0 : page1).map(toCoinbaseRow)),
    }));

    // pageSize=3 => span = 3h, so page 1 asks [01:00, 04:00] and stops at maxPages=2.
    // The 00:00 bucket opened before windowStart (01:00), so shapeWindowAnswer drops it.
    const provider = createCoinbaseProvider({
      clock,
      fetch,
      limits: { pageSize: 3, maxPages: 2 },
    });

    const pending = provider.fetchCandles(
      { symbol: 'ILLIQ-USD', timeframe: '4h', limit: 10 },
      { lane: 'interactive' },
    );
    await clock.advance(COINBASE_RATE_GAP_MS);
    const result = await pending;

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(requests).toHaveLength(2);
    expect(result.value.map((c) => c.openTime)).toEqual([midnight + 4 * hour]);
  });

  it('fetches older history ranges in [startMs, endMs) across multiple windows', async () => {
    const midnight = daysFromCivil(2026, 10, 5) * 86_400_000;
    const hour = 3_600_000;
    const allHourly = Array.from({ length: 8 }, (_, i) =>
      makeCandle(midnight + i * hour, hour, 50 + i),
    );
    const clock = new ManualClock(midnight + 12 * hour);
    const { fetch, requests } = fakeFetch(clock, (url) => {
      const parsed = new URL(url);
      const start = Date.parse(parsed.searchParams.get('start') ?? '');
      const end = Date.parse(parsed.searchParams.get('end') ?? '');
      const slice = allHourly
        .filter((c) => c.openTime >= start && c.openTime <= end)
        .reverse()
        .map(toCoinbaseRow);
      return { body: JSON.stringify(slice) };
    });

    const provider = createCoinbaseProvider({
      clock,
      fetch,
      limits: { pageSize: 4, maxPages: 10 },
    });

    const pending = provider.fetchCandlesRange(
      {
        symbol: 'ETH-USD',
        timeframe: '1h',
        startMs: midnight + 1 * hour,
        endMs: midnight + 7 * hour,
        max: 10,
      },
      { lane: 'interactive' },
    );
    await clock.advance(COINBASE_RATE_GAP_MS * 3);
    const result = await pending;

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // [01:00, 07:00) contains 6 hourly candles: 01:00..06:00.
    expect(result.value.map((c) => c.openTime)).toEqual([
      midnight + 1 * hour,
      midnight + 2 * hour,
      midnight + 3 * hour,
      midnight + 4 * hour,
      midnight + 5 * hour,
      midnight + 6 * hour,
    ]);
    // Window 1: [03:00, 07:00], Window 2 clamped to startMs: [01:00, 03:00].
    expect(requests[0]?.url).toContain(
      `start=${iso8601(midnight + 3 * hour)}&end=${iso8601(midnight + 7 * hour)}`,
    );
    expect(requests[1]?.url).toContain(
      `start=${iso8601(midnight + 1 * hour)}&end=${iso8601(midnight + 3 * hour)}`,
    );
  });

  it('returns empty without fetching for non-positive limits or inverted ranges', async () => {
    const clock = new ManualClock(1_700_000_000_000);
    const { fetch, requests } = fakeFetch(clock, () => ({ body: '[]' }));
    const provider = createCoinbaseProvider({ clock, fetch });

    expect(
      await provider.fetchCandles(
        { symbol: 'BTC-USD', timeframe: '1h', limit: 0 },
        { lane: 'interactive' },
      ),
    ).toEqual({ ok: true, value: [] });
    expect(
      await provider.fetchCandlesRange(
        { symbol: 'BTC-USD', timeframe: '1h', startMs: 1_000, endMs: 1_000, max: 10 },
        { lane: 'interactive' },
      ),
    ).toEqual({ ok: true, value: [] });
    expect(requests).toHaveLength(0);
  });

  it('classifies HTTP 404, 429 (with Retry-After), 451, 503 transient retry, and malformed payloads', async () => {
    const clock = new ManualClock(1_700_000_000_000);
    const replies: MockResponseSpec[] = [
      { status: 404, body: '{"message":"NotFound"}' },
      {
        status: 429,
        headers: { 'Retry-After': '3' },
        body: '{"message":"Public rate limit exceeded"}',
      },
      {
        status: 429,
        headers: { 'Retry-After': '7' },
        body: '{"message":"Public rate limit exceeded"}',
      },
      { status: 451, body: '{"message":"Unavailable For Legal Reasons"}' },
      { status: 503, body: 'unavailable' },
      { status: 200, body: '[[1700000000,9,12,10,11,5]]' },
      { status: 200, body: '{"message":"unexpected object"}' },
    ];
    let idx = 0;
    const fetch: FetchLike = async () => {
      const reply = replies[idx++];
      if (reply === undefined) throw new Error('unexpected fetch');
      return new Response(reply.body, { status: reply.status ?? 200, headers: reply.headers });
    };

    const provider = createCoinbaseProvider({
      clock,
      fetch,
      limits: { rate: { kind: 'spacing', gapMs: 0 } },
      random: () => 0,
    });

    // 404 -> unknown_market (no retry)
    const r404 = await provider.fetchCandles(
      { symbol: 'NOPE-USD', timeframe: '1h', limit: 1 },
      { lane: 'interactive' },
    );
    expect(r404.ok).toBe(false);
    if (!r404.ok) expect(r404.error.kind).toBe('unknown_market');

    // 429 retries once honoring Retry-After (3s), then surfaces second 429's retryAfterMs (7s)
    const r429Pending = provider.fetchCandles(
      { symbol: 'BTC-USD', timeframe: '1h', limit: 1 },
      { lane: 'interactive' },
    );
    await clock.advance(3_000);
    const r429 = await r429Pending;
    expect(r429.ok).toBe(false);
    if (!r429.ok) {
      expect(r429.error.kind).toBe('rate_limited');
      if (r429.error.kind === 'rate_limited') {
        expect(r429.error.retryAfterMs).toBe(7_000);
      }
    }

    // 451 -> region_blocked (no retry)
    const r451 = await provider.fetchCandles(
      { symbol: 'BTC-USD', timeframe: '1h', limit: 1 },
      { lane: 'interactive' },
    );
    expect(r451.ok).toBe(false);
    if (!r451.ok) expect(r451.error.kind).toBe('region_blocked');

    // 503 retries once on transient and succeeds
    const r503Pending = provider.fetchCandles(
      { symbol: 'BTC-USD', timeframe: '1h', limit: 1 },
      { lane: 'interactive' },
    );
    await clock.advance(500);
    const r503 = await r503Pending;
    expect(r503.ok).toBe(true);
    if (r503.ok) expect(r503.value).toHaveLength(1);

    // Non-array JSON on HTTP 200 -> data error
    const rBad = await provider.fetchCandles(
      { symbol: 'BTC-USD', timeframe: '1h', limit: 1 },
      { lane: 'interactive' },
    );
    expect(rBad.ok).toBe(false);
    if (!rBad.ok) expect(rBad.error.kind).toBe('data');
  });

  it('caches the market list for 24h, deduplicates concurrent calls, and serves stale on refresh failure', async () => {
    const clock = new ManualClock(1_700_000_000_000);
    const store = new MemoryCatalogStore<SearchResult>(clock);
    let failNext = false;
    const { fetch, requests } = fakeFetch(clock, () => {
      if (failNext) {
        return { status: 500, body: 'boom' };
      }
      return {
        body: JSON.stringify([
          { id: 'BTC-USD', base_currency: 'BTC', quote_currency: 'USD', status: 'online' },
          { id: 'ETH-USD', base_currency: 'ETH', quote_currency: 'USD', status: 'online' },
          { id: 'OFF-USD', base_currency: 'OFF', quote_currency: 'USD', status: 'offline' },
        ]),
      };
    });

    const provider = createCoinbaseProvider({
      clock,
      fetch,
      catalogStore: store,
      limits: { rate: { kind: 'spacing', gapMs: 0 } },
      random: () => 0,
    });
    expect(provider.markets.kind).toBe('listed');
    if (provider.markets.kind !== 'listed') return;

    // Concurrent calls share a single HTTP download.
    const [a, b] = await Promise.all([
      provider.markets.list({ lane: 'background' }),
      provider.markets.list({ lane: 'interactive' }),
    ]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(`${COINBASE_REST_URL}/products`);
    expect(a.ok && b.ok).toBe(true);
    if (a.ok) expect(a.value.map((m) => m.symbol)).toEqual(['BTC-USD', 'ETH-USD']);

    // Still fresh inside 24h TTL.
    await clock.advance(CATALOG_TTL_MS - 1_000);
    const cached = await provider.markets.list({ lane: 'background' });
    expect(cached.ok).toBe(true);
    expect(requests).toHaveLength(1);

    // After TTL expires, a failing refresh falls back to stale data for 5 minutes.
    failNext = true;
    await clock.advance(2_000);
    const stalePending = provider.markets.list({ lane: 'background' });
    // Transient retry sleeps ~187ms before failing the second attempt.
    await clock.advance(1_000);
    const stale = await stalePending;
    expect(stale.ok).toBe(true);
    if (stale.ok) expect(stale.value.map((m) => m.symbol)).toEqual(['BTC-USD', 'ETH-USD']);

    // Inside failure backoff, no new HTTP call is made.
    const countAfterFail = requests.length;
    await clock.advance(CATALOG_FAILURE_BACKOFF_MS - 5_000);
    const backedOff = await provider.markets.list({ lane: 'background' });
    expect(backedOff.ok).toBe(true);
    expect(requests).toHaveLength(countAfterFail);

    // Clearing memory still recovers from catalogStore or re-downloads once recovered.
    failNext = false;
    provider.clearCatalog();
    await clock.advance(10_000);
    const recovered = await provider.markets.list({ lane: 'background' });
    expect(recovered.ok).toBe(true);
    expect(requests.length).toBeGreaterThan(countAfterFail);
  });

  it('fetches REST quotes per product, isolates 404 rejections, and stops on 429 or 3 consecutive failures', async () => {
    const clock = new ManualClock(1_700_000_000_000);
    const responses = new Map<string, MockResponseSpec>([
      ['BTC-USD', { body: '{"open":"60000","last":"62000","volume":"10"}' }],
      ['BAD-USD', { status: 404, body: '{"message":"NotFound"}' }],
      ['ETH-BTC', { body: '{"open":"0.05","last":"0.06","volume":"25"}' }],
      ['LIMIT-USD', { status: 429, headers: { 'Retry-After': '4' }, body: 'too many' }],
      ['ERR1-USD', { status: 503, body: 'err' }],
      ['ERR2-USD', { status: 503, body: 'err' }],
      ['ERR3-USD', { status: 503, body: 'err' }],
      ['SKIP-USD', { body: '{"open":"1","last":"2","volume":"1"}' }],
    ]);
    const { fetch, requests } = fakeFetch(clock, (url) => {
      const match = /\/products\/([^/]+)\/stats$/.exec(url);
      const id = match?.[1] ?? '';
      return responses.get(id) ?? { status: 500, body: 'missing' };
    });

    const provider = createCoinbaseProvider({ clock, fetch });

    // Empty input does not hit the network.
    const empty = await provider.quotes.fetch([], { lane: 'interactive' });
    expect(empty).toEqual({
      ok: true,
      value: { quotes: new Map(), rejected: [], failed: [] },
    });
    expect(requests).toHaveLength(0);

    // Mixed batch: success, 404 rejected, success, then 429 stops before SKIP-USD.
    const pendingMixed = provider.quotes.fetch(
      ['btc', 'BAD-USD', 'ETH/BTC', 'LIMIT-USD', 'SKIP-USD'],
      { lane: 'interactive' },
    );
    await clock.advance(COINBASE_RATE_GAP_MS * 5);
    const mixed = await pendingMixed;
    expect(mixed.ok).toBe(true);
    if (!mixed.ok) return;
    expect(mixed.value.quotes.get('btc')).toEqual({
      price: 62_000,
      referencePrice: 60_000,
      volume24h: 620_000,
      volumeUnit: 'quote',
      time: mixed.value.quotes.get('btc')?.time,
    });
    expect(mixed.value.quotes.get('ETH/BTC')).toEqual({
      price: 0.06,
      referencePrice: 0.05,
      volume24h: 25,
      volumeUnit: 'base',
      time: mixed.value.quotes.get('ETH/BTC')?.time,
    });
    expect(mixed.value.rejected).toEqual(['BAD-USD']);
    expect(mixed.value.failed).toHaveLength(1);
    expect(mixed.value.failed[0]?.symbols).toEqual(['LIMIT-USD', 'SKIP-USD']);
    expect(mixed.value.failed[0]?.error.kind).toBe('rate_limited');
    expect(requests.map((r) => r.url)).toEqual([
      `${COINBASE_REST_URL}/products/BTC-USD/stats`,
      `${COINBASE_REST_URL}/products/BAD-USD/stats`,
      `${COINBASE_REST_URL}/products/ETH-BTC/stats`,
      `${COINBASE_REST_URL}/products/LIMIT-USD/stats`,
    ]);
    // Consecutive calls obey the shared rate limiter gap.
    expect((requests[1]?.atMs ?? 0) - (requests[0]?.atMs ?? 0)).toBeGreaterThanOrEqual(
      COINBASE_RATE_GAP_MS,
    );

    // Three consecutive non-404 failures abort the rest of the batch (SKIP-USD never requested).
    const beforeStreak = requests.length;
    const pendingStreak = provider.quotes.fetch(['ERR1-USD', 'ERR2-USD', 'ERR3-USD', 'SKIP-USD'], {
      lane: 'interactive',
    });
    await clock.advance(COINBASE_RATE_GAP_MS * 5);
    const streak = await pendingStreak;
    expect(streak.ok).toBe(true);
    if (!streak.ok) return;
    expect(requests.length - beforeStreak).toBe(3);
    expect(streak.value.failed.map((f) => f.symbols)).toEqual([
      ['ERR1-USD'],
      ['ERR2-USD'],
      ['ERR3-USD', 'SKIP-USD'],
    ]);
  });

  it('propagates caller AbortSignal rejection without wrapping as ProviderError', async () => {
    const clock = new ManualClock(0);
    const controller = new AbortController();
    const reason = new Error('cancelled by caller');
    controller.abort(reason);

    const { fetch, requests } = fakeFetch(clock, () => ({ body: '[]' }));
    const provider = createCoinbaseProvider({ clock, fetch });

    await expect(
      provider.fetchCandles(
        { symbol: 'BTC-USD', timeframe: '1h', limit: 5 },
        { lane: 'interactive', signal: controller.signal },
      ),
    ).rejects.toBe(reason);
    await expect(
      provider.quotes.fetch(['BTC-USD'], { lane: 'interactive', signal: controller.signal }),
    ).rejects.toBe(reason);
    expect(requests).toHaveLength(0);
  });

  it('quoteStream builds subscribe/unsubscribe frames, deduplicates ids, and ignores binary frames', () => {
    const provider = createCoinbaseProvider();
    const spec = provider.quoteStream;

    expect(spec.subscribeFrames([])).toEqual([]);
    expect(spec.unsubscribeFrames?.([])).toEqual([]);

    const sub = spec.subscribeFrames([
      { symbol: 'btc/usd' },
      { symbol: 'BTC-USD' },
      { symbol: 'eth' },
    ]);
    expect(JSON.parse(sub[0] as string)).toEqual({
      type: 'subscribe',
      product_ids: ['BTC-USD', 'ETH-USD'],
      channels: ['ticker', 'heartbeat'],
    });

    const unsub = spec.unsubscribeFrames?.([{ symbol: 'ETH-USD' }]);
    expect(JSON.parse(unsub?.[0] as string)).toEqual({
      type: 'unsubscribe',
      product_ids: ['ETH-USD'],
      channels: ['ticker', 'heartbeat'],
    });

    expect(spec.parse(new Uint8Array([1, 2, 3]))).toEqual([]);
    expect(
      spec.parse(
        '{"type":"ticker","product_id":"BTC-USD","price":"65000","open_24h":"64000","volume_24h":"2"}',
      ),
    ).toEqual([
      {
        symbol: 'BTC-USD',
        quote: {
          price: 65_000,
          referencePrice: 64_000,
          volume24h: 130_000,
          volumeUnit: 'quote',
        },
      },
    ]);
    expect(COINBASE_LIMITS.pageSize).toBe(290);
    expect(COINBASE_LIMITS.maxPages).toBe(60);
    expect(COINBASE_LIMITS.history).toEqual({ kind: 'unbounded' });
  });
});

// MARK: Live network smoke test (opt-in via MD_LIVE_TESTS=1)

describe.skipIf(process.env.MD_LIVE_TESTS !== '1')('coinbase live smoke (MD_LIVE_TESTS=1)', () => {
  it('fetches BTC-USD candles, catalog and REST quote from Coinbase Exchange', async () => {
    const provider = createCoinbaseProvider();

    const candles = await provider.fetchCandles(
      { symbol: 'BTC-USD', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(candles.ok).toBe(true);
    if (candles.ok) {
      expect(candles.value.length).toBeGreaterThan(0);
      expect(candles.value[0]?.close).toBeGreaterThan(0);
    }

    expect(provider.markets.kind).toBe('listed');
    if (provider.markets.kind === 'listed') {
      const listed = await provider.markets.list({ lane: 'background' });
      expect(listed.ok).toBe(true);
      if (listed.ok) {
        expect(listed.value.some((m) => m.symbol === 'BTC-USD')).toBe(true);
      }
    }

    const quotes = await provider.quotes.fetch(['BTC-USD'], { lane: 'interactive' });
    expect(quotes.ok).toBe(true);
    if (quotes.ok) {
      const btc = quotes.value.quotes.get('BTC-USD');
      expect(btc).toBeDefined();
      expect(btc?.price).toBeGreaterThan(0);
    }
  }, 30_000);
});
