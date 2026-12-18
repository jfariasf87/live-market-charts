// Ported from DegenView src/service/market/binance.rs, src/service/market/live/binance.rs and
// src/service/watchlist_quotes/provider.rs (GPL-3.0-only).
import { baseCount } from '@md/core/market/bucket';
import { parseTimeframe, timeframeInterval } from '@md/core/market/timeframe';
import { SearchResult } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import { dataError } from '../provider/index.ts';
import {
  createSpacingLimiter,
  type FetchLike,
  ManualClock,
  planForSource,
} from '../shared/index.ts';
import {
  BINANCE_CANDLE_STREAM_SPEC,
  BINANCE_LIMITS,
  BINANCE_MAX_QUOTE_SYMBOLS,
  BINANCE_MAX_TOPICS_PER_CONNECTION,
  BINANCE_NATIVES,
  BINANCE_STREAM_MAX_SILENCE_MS,
  binanceTickerUrl,
  classifyBinanceStatus,
  createBinanceProvider,
  parseBinanceExchangeInfo,
  parseBinanceKlineFrame,
  parseBinanceKlines,
  parseBinanceQuotes,
} from './index.ts';
import {
  BINANCE_MAX_FRAME_PARAM_BYTES,
  BINANCE_MAX_STREAMS_PER_FRAME,
  binanceSubscriptionFrames,
} from './stream.ts';

/** Matches DegenView's `service::cache::TAIL_LIMIT` (4 candles). */
const TAIL_LIMIT = 4;

function baseOf(timeframe: string): readonly [string, number] {
  const parsed = parseTimeframe(timeframe);
  if (!parsed.ok) throw new Error(`invalid timeframe: ${timeframe}`);
  const planned = planForSource('binance', parsed.value);
  if (!planned.ok) throw new Error(planned.error.message);
  return [timeframeInterval(planned.value.base), baseCount(planned.value, 500)];
}

function klineRow(openTime: number, closeTime: number, close = 11): unknown[] {
  return [openTime, '10.0', '12.0', '9.0', String(close), '1.0', closeTime];
}

describe('binance REST parsers and planning (ported from service/market/binance.rs)', () => {
  it('parses_binance_rows', () => {
    const body = '[[1700000000000,"10.0","12.0","9.0","11.0","42.5",1700003599999]]';
    const result = parseBinanceKlines(body);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(1);
    expect(result.value[0]).toEqual({
      openTime: 1_700_000_000_000,
      closeTime: 1_700_003_599_999,
      open: 10.0,
      high: 12.0,
      low: 9.0,
      close: 11.0,
      volume: 42.5,
    });
  });

  it('a_native_length_is_asked_for_as_it_is', () => {
    for (const token of [
      '1m',
      '3m',
      '5m',
      '15m',
      '30m',
      '1h',
      '2h',
      '4h',
      '6h',
      '8h',
      '12h',
    ] as const) {
      expect(baseOf(token)).toEqual([token, 500]);
    }
    expect(baseOf('1d')).toEqual(['1d', 500]);
    expect(baseOf('1w')).toEqual(['1w', 500]);
    expect(baseOf('1M')).toEqual(['1M', 500]);
  });

  it('other_lengths_fold_the_coarsest_native_that_nests', () => {
    // A request for 500 candles also asks for the one the start cuts.
    expect(baseOf('22m')).toEqual(['1m', 501 * 22]);
    expect(baseOf('6m')).toEqual(['3m', 501 * 2]);
    expect(baseOf('3h')).toEqual(['1h', 501 * 3]);
    expect(baseOf('10h')).toEqual(['2h', 501 * 5]);
    expect(baseOf('24h')).toEqual(['12h', 501 * 2]);
    // Binance's own 3d is not on the grid the other sources cut, so days are folded.
    expect(baseOf('3d')).toEqual(['1d', 501 * 3]);
    expect(baseOf('2w')).toEqual(['1w', 501 * 2]);
    expect(baseOf('3M')).toEqual(['1M', 501 * 3]);
    expect(baseOf('1Y')).toEqual(['1M', 501 * 12]);
  });

  it('a_series_of_more_than_one_requests_candles_is_paged_but_its_tail_is_not', () => {
    expect(baseOf('5m')[1]).toBeLessThanOrEqual(BINANCE_LIMITS.pageSize);
    expect(baseOf('22m')[1]).toBeGreaterThan(BINANCE_LIMITS.pageSize);
    const parsed = parseTimeframe('22m');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const planned = planForSource('binance', parsed.value);
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    const tail = baseCount(planned.value, TAIL_LIMIT);
    expect(tail).toBeLessThanOrEqual(BINANCE_LIMITS.pageSize);
  });

  it('rejects_error_objects', () => {
    const result = parseBinanceKlines('{"code":-1121,"msg":"Invalid symbol."}');
    expect(result).toEqual({
      ok: false,
      error: dataError('binance', 'expected a candle array'),
    });
  });

  it('the_catalog_keeps_only_trading_markets_with_all_their_fields', () => {
    const body = `{"symbols":[
      {"symbol":"BTCUSDT","status":"TRADING","baseAsset":"BTC","quoteAsset":"USDT"},
      {"symbol":"LUNAUSDT","status":"BREAK","baseAsset":"LUNA","quoteAsset":"USDT"},
      {"symbol":"NOQUOTE","status":"TRADING","baseAsset":"X"}
    ]}`;
    const pairs = parseBinanceExchangeInfo(body);
    expect(pairs.ok).toBe(true);
    if (!pairs.ok) return;
    expect(pairs.value).toHaveLength(1);
    expect(pairs.value[0]).toEqual({
      market: { source: 'binance', symbol: 'BTCUSDT' },
      symbol: 'BTCUSDT',
      base: 'BTC',
      quote: 'USDT',
      kind: 'spot',
    });
    expect(SearchResult.parse(pairs.value[0])).toEqual(pairs.value[0]);

    const invalid = parseBinanceExchangeInfo('not json');
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.error.kind).toBe('data');
    }
    expect(parseBinanceExchangeInfo('{}')).toEqual({ ok: true, value: [] });
  });

  it('rejects malformed kline rows and non-numeric fields', () => {
    expect(parseBinanceKlines('not json').ok).toBe(false);
    expect(parseBinanceKlines('[{}]').ok).toBe(false);
    expect(parseBinanceKlines('[[1700000000000,"","12","9","11","1",1700003599999]]')).toEqual({
      ok: false,
      error: dataError('binance', 'invalid field 1'),
    });
    expect(parseBinanceKlines('[[1700000000000,"10","12","9","11","1","bad"]]')).toEqual({
      ok: false,
      error: dataError('binance', 'invalid timestamp 6'),
    });
  });
});

describe('binance live kline stream (ported from service/market/live/binance.rs)', () => {
  it('batches subscriptions and removals on the fixed combined-stream URL', () => {
    const subs = [
      { symbol: 'BTCUSDT', base: '1h' },
      { symbol: 'ETHUSDT', base: '1h' },
    ] as const;
    const spec = BINANCE_CANDLE_STREAM_SPEC;
    expect(spec.url(subs)).toBe('wss://stream.binance.com/stream');
    expect(spec.url([])).toBe(spec.url(subs));
    expect(spec.minFrameIntervalMs).toBe(250);
    const params = ['btcusdt@kline_1h', 'ethusdt@kline_1h'];
    expect(spec.subscribeFrames(subs).map((frame) => JSON.parse(String(frame)))).toEqual([
      { method: 'SUBSCRIBE', params, id: 1 },
    ]);
    expect(spec.unsubscribeFrames?.(subs).map((frame) => JSON.parse(String(frame)))).toEqual([
      { method: 'UNSUBSCRIBE', params, id: 2 },
    ]);
    expect(spec.subscribeFrames([])).toEqual([]);
    expect(spec.unsubscribeFrames?.([])).toEqual([]);
  });

  it('splits a resubscription of a full connection into commands Binance accepts', () => {
    const { subscribeFrames, unsubscribeFrames } = binanceSubscriptionFrames<string>((t) => t);
    const topics = Array.from({ length: 1_024 }, (_, i) => `sym${i}usdt@kline_1m`);
    const frames = subscribeFrames(topics).map((frame) => JSON.parse(String(frame)));
    expect(frames.flatMap((frame) => frame.params)).toEqual(topics);
    expect(frames.map((frame) => frame.id)).toEqual(frames.map((_, i) => i + 1));
    for (const frame of frames) {
      expect(frame.method).toBe('SUBSCRIBE');
      expect(frame.params.length).toBeLessThanOrEqual(BINANCE_MAX_STREAMS_PER_FRAME);
      expect(JSON.stringify(frame.params).length).toBeLessThanOrEqual(
        BINANCE_MAX_FRAME_PARAM_BYTES + 2,
      );
    }
    expect(frames[0].params).toHaveLength(BINANCE_MAX_STREAMS_PER_FRAME);
    const long = Array.from({ length: 150 }, (_, i) => `${'x'.repeat(40)}${i}@kline_1m`);
    const byBytes = unsubscribeFrames(long).map((frame) => JSON.parse(String(frame)));
    expect(byBytes.flatMap((frame) => frame.params)).toEqual(long);
    expect(byBytes.length).toBeGreaterThan(2);
    for (const frame of byBytes) {
      expect(frame.method).toBe('UNSUBSCRIBE');
      expect(JSON.stringify(frame.params).length).toBeLessThanOrEqual(
        BINANCE_MAX_FRAME_PARAM_BYTES + 2,
      );
    }
    expect(subscribeFrames(['one@kline_1m']).map((frame) => JSON.parse(String(frame)))).toEqual([
      { method: 'SUBSCRIBE', params: ['one@kline_1m'], id: frames.length + byBytes.length + 1 },
    ]);
  });

  it('parses_kline_stream_message', () => {
    const text =
      '{"stream":"btcusdt@kline_1h","data":{"k":{"t":1700000000000,"T":1700003599999,"o":"10","h":"12","l":"9","c":"11","v":"42.5","q":"0","x":false}}}';
    const parsed = parseBinanceKlineFrame(text);
    expect(parsed).toHaveLength(1);
    const first = parsed[0];
    expect(first).toEqual({
      symbol: 'BTCUSDT',
      base: '1h',
      candle: {
        openTime: 1_700_000_000_000,
        closeTime: 1_700_003_599_999,
        open: 10,
        high: 12,
        low: 9,
        close: 11,
        volume: 42.5,
      },
    });
  });

  it('separates subscription acknowledgements and errors from market data', () => {
    const controls: unknown[] = [];
    const receive = (control: unknown) => controls.push(control);
    expect(parseBinanceKlineFrame('{"result":null,"id":1}', receive)).toEqual([]);
    expect(
      parseBinanceKlineFrame('{"error":{"code":2,"msg":"Invalid request"},"id":2}', receive),
    ).toEqual([]);
    expect(controls).toEqual([
      { kind: 'ack' },
      { kind: 'error', id: 2, code: 2, message: 'Invalid request' },
    ]);
  });

  it('a_message_without_a_close_time_falls_back_to_the_open_time', () => {
    const text =
      '{"stream":"btcusdt@kline_1h","data":{"k":{"t":1700000000000,"o":"10","h":"12","l":"9","c":"11","v":"1"}}}';
    const parsed = parseBinanceKlineFrame(text);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.candle.closeTime).toBe(1_700_000_000_000);
  });

  it('uses protocol-ping keepalive, 60 s max silence, and ignores binary or invalid frames', () => {
    expect(BINANCE_CANDLE_STREAM_SPEC.keepalive).toEqual({ kind: 'protocol-ping' });
    expect(BINANCE_CANDLE_STREAM_SPEC.maxSilenceMs).toBe(BINANCE_STREAM_MAX_SILENCE_MS);
    expect(BINANCE_CANDLE_STREAM_SPEC.maxTopicsPerConnection).toBe(
      BINANCE_MAX_TOPICS_PER_CONNECTION,
    );
    expect(
      BINANCE_CANDLE_STREAM_SPEC.subscribeFrames([
        { symbol: 'BTCUSDT', base: '1D' },
        { symbol: 'ETHUSDT', base: '1W' },
        { symbol: 'SOLUSDT', base: '1M' },
      ]).map((frame) => JSON.parse(String(frame)).params),
    ).toEqual([['btcusdt@kline_1d', 'ethusdt@kline_1w', 'solusdt@kline_1M']]);
    expect(parseBinanceKlineFrame(new Uint8Array([1, 2, 3]))).toEqual([]);
    expect(parseBinanceKlineFrame('not json')).toEqual([]);
    expect(parseBinanceKlineFrame('{"result":null,"id":1}')).toEqual([]);
    expect(parseBinanceKlineFrame('{"stream":"btcusdt@miniTicker","data":{}}')).toEqual([]);
    expect(
      parseBinanceKlineFrame(
        '{"stream":"btcusdt@kline_1d","data":{"k":{"t":1700000000000,"T":1700086399999,"o":"1","h":"2","l":"0.5","c":"1.5","v":"10"}}}',
      )[0]?.base,
    ).toBe('1D');
  });
});

describe('binance quotes (ported from service/watchlist_quotes/provider.rs)', () => {
  it('binance_mini_ticker_with_dollar_and_base_volume', () => {
    const body = `[
      {"symbol":"BTCUSDT","lastPrice":"67000.5","openPrice":"66000","volume":"100","quoteVolume":"6700000","closeTime":1700000000000},
      {"symbol":"ETHBTC","lastPrice":"0.05","openPrice":"0.049","volume":"2000","quoteVolume":"100","closeTime":1700000000001}
    ]`;
    const result = parseBinanceQuotes(body, ['BTCUSDT', 'ETHBTC', 'GONEUSDT']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const quotes = result.value;
    expect(quotes.size).toBe(2);

    const btc = quotes.get('BTCUSDT');
    expect(btc).toEqual({
      price: 67_000.5,
      referencePrice: 66_000.0,
      volume24h: 6_700_000.0,
      volumeUnit: 'quote',
      time: 1_700_000_000_000,
    });

    const eth = quotes.get('ETHBTC');
    expect(eth).toEqual({
      price: 0.05,
      referencePrice: 0.049,
      volume24h: 2_000.0,
      volumeUnit: 'base',
      time: 1_700_000_000_001,
    });
  });

  it('the_binance_url_encodes_its_symbol_list', () => {
    const url = binanceTickerUrl(['btcusdt', 'ETHUSDT']);
    expect(url).toBe(
      'https://api.binance.com/api/v3/ticker/24hr?symbols=%5B%22BTCUSDT%22%2C%22ETHUSDT%22%5D&type=MINI',
    );
    expect(url).not.toMatch(/[[\]"]/);
  });

  it('binance_rejects_non_arrays_and_zero_prices', () => {
    const err = parseBinanceQuotes('{"code":-1121}', ['X']);
    expect(err.ok).toBe(false);
    if (!err.ok) {
      expect(err.error.kind).toBe('data');
    }

    const zero = '[{"symbol":"AUSDT","lastPrice":"0","openPrice":"1"}]';
    const parsed = parseBinanceQuotes(zero, ['AUSDT']);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.size).toBe(0);
    }
  });

  it('only_a_symbol_level_refusal_makes_the_engine_search_for_the_bad_symbol (Binance subset)', () => {
    // HTTP 400 is Binance's documented unknown-symbol refusal.
    expect(classifyBinanceStatus(400).kind).toBe('unknown_market');
    // HTTP 429 and 418 (Binance's IP auto-ban) are rate limits.
    expect(classifyBinanceStatus(429, 12_000)).toEqual({
      kind: 'rate_limited',
      source: 'binance',
      message: 'Network error: HTTP 429',
      retryAfterMs: 12_000,
    });
    expect(classifyBinanceStatus(418, 60_000)).toEqual({
      kind: 'rate_limited',
      source: 'binance',
      message: 'Network error: HTTP 418',
      retryAfterMs: 60_000,
    });
    // HTTP 451 is Binance's restricted-location (region block) signal.
    expect(classifyBinanceStatus(451).kind).toBe('region_blocked');
    // Other client/server errors are plain network errors, never symbol refusals.
    for (const status of [401, 403, 404, 500, 503]) {
      const error = classifyBinanceStatus(status);
      expect(error.kind).toBe('network');
      if (error.kind === 'network') {
        expect(error.status).toBe(status);
      }
    }
  });
});

describe('BinanceProvider with fake fetch', () => {
  it('exposes Binance metadata, natives (excluding 3D), limits, candleStream and no quoteStream', () => {
    const provider = createBinanceProvider();
    expect(provider.source).toBe('binance');
    expect(provider.natives).toEqual(BINANCE_NATIVES);
    expect(provider.natives).toHaveLength(14);
    expect(provider.natives).not.toContain('3D');
    expect(provider.limits).toEqual(BINANCE_LIMITS);
    expect(provider.quotes.maxSymbols).toBe(BINANCE_MAX_QUOTE_SYMBOLS);
    expect(provider.markets.kind).toBe('listed');
    expect(provider.candleStream).toBeDefined();
    expect('quoteStream' in provider ? provider.quoteStream : undefined).toBeUndefined();
  });

  it('fetches native candles in one request and retries once on transient 503', async () => {
    const clock = new ManualClock(1_700_010_000_000);
    const urls: string[] = [];
    let attempt = 0;
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      attempt += 1;
      if (attempt === 1) {
        return new Response('unavailable', { status: 503 });
      }
      const rows = [
        klineRow(1_700_000_000_000, 1_700_003_599_999, 11),
        klineRow(1_700_003_600_000, 1_700_007_199_999, 12),
      ];
      return new Response(JSON.stringify(rows), { status: 200 });
    };

    const provider = createBinanceProvider({ clock, fetch, random: () => 0 });
    const pending = provider.fetchCandles(
      { symbol: 'btcusdt', timeframe: '1h', limit: 2 },
      { lane: 'interactive' },
    );
    await clock.advance(1_000);
    const result = await pending;

    expect(urls).toEqual([
      'https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=2',
      'https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=2',
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(2);
    expect(result.value[0]?.close).toBe(11);
    expect(result.value[1]?.close).toBe(12);
  });

  it('returns empty array for non-positive limit or empty range without calling fetch', async () => {
    let calls = 0;
    const fetch: FetchLike = async () => {
      calls += 1;
      return new Response('[]', { status: 200 });
    };
    const provider = createBinanceProvider({ fetch, clock: new ManualClock(0) });

    expect(
      await provider.fetchCandles(
        { symbol: 'BTCUSDT', timeframe: '1h', limit: 0 },
        { lane: 'interactive' },
      ),
    ).toEqual({ ok: true, value: [] });
    expect(
      await provider.fetchCandlesRange(
        { symbol: 'BTCUSDT', timeframe: '1h', startMs: 1_000, endMs: 1_000, max: 10 },
        { lane: 'interactive' },
      ),
    ).toEqual({ ok: true, value: [] });
    expect(calls).toBe(0);
  });

  it('folds a non-native timeframe fitting in one page (tail refresh of 22m)', async () => {
    // 2024-01-01T00:00:00Z is aligned to midnight UTC.
    const origin = Date.UTC(2024, 0, 1, 0, 0, 0);
    const minuteMs = 60_000;
    const urls: string[] = [];
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      // 4 bars of 22m need (4 + 1) * 22 = 110 one-minute candles.
      const rows: unknown[][] = [];
      for (let i = 0; i < 110; i += 1) {
        const openTime = origin + i * minuteMs;
        rows.push(klineRow(openTime, openTime + minuteMs - 1, 100 + i));
      }
      return new Response(JSON.stringify(rows), { status: 200 });
    };

    const provider = createBinanceProvider({
      fetch,
      clock: new ManualClock(origin + 110 * minuteMs),
    });
    const result = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '22m', limit: TAIL_LIMIT },
      { lane: 'interactive' },
    );

    expect(urls).toEqual([
      'https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=110',
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(4);
    // 110 minutes from midnight yields 5 exact 22m buckets (0..22, 22..44, 44..66, 66..88, 88..110),
    // trimmed to the newest 4.
    expect(result.value[0]?.openTime).toBe(origin + 22 * minuteMs);
    expect(result.value[0]?.volume).toBe(22);
    expect(result.value[3]?.openTime).toBe(origin + 88 * minuteMs);
    expect(result.value[3]?.close).toBe(209);
  });

  it('pages a large folded fetchCandles across parallel windows up to 8 side by side', async () => {
    const origin = Date.UTC(2024, 0, 1, 0, 0, 0);
    const minuteMs = 60_000;
    // 500 bars of 22m -> 501 * 22 = 11,022 1m candles -> 12 windows of 1,000 (batches of 8 and 4).
    const totalMinutes = 12_000;
    const nowMs = origin + totalMinutes * minuteMs;
    const clock = new ManualClock(nowMs);
    let inFlight = 0;
    let peakInFlight = 0;
    let requests = 0;

    const fetch: FetchLike = async (rawUrl) => {
      requests += 1;
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await clock.sleep(10);
      inFlight -= 1;

      const parsed = new URL(rawUrl);
      const startTime = Number(parsed.searchParams.get('startTime'));
      const endTime = Number(parsed.searchParams.get('endTime'));
      expect(parsed.searchParams.get('interval')).toBe('1m');
      expect(parsed.searchParams.get('limit')).toBe('1000');

      const firstMinute = Math.ceil(Math.max(startTime, origin) / minuteMs) * minuteMs;
      const rows: unknown[][] = [];
      for (let t = firstMinute; t <= endTime && t < nowMs; t += minuteMs) {
        rows.push(klineRow(t, t + minuteMs - 1, 100));
      }
      return new Response(JSON.stringify(rows), { status: 200 });
    };

    const provider = createBinanceProvider({ clock, fetch });
    const pending = provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '22m', limit: 500 },
      { lane: 'interactive' },
    );
    await clock.advance(100);
    const result = await pending;

    expect(requests).toBe(12);
    expect(peakInFlight).toBe(8);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(500);
    for (let i = 1; i < result.value.length; i += 1) {
      expect(result.value[i - 1]?.openTime).toBeLessThan(result.value[i]?.openTime ?? -1);
    }
  });

  it('pages fetchCandlesRange in parallel, deduplicates overlaps and propagates errors', async () => {
    const origin = Date.UTC(2024, 0, 1, 0, 0, 0);
    const hourMs = 3_600_000;
    const seenWindows: Array<readonly [number, number]> = [];
    const fetch: FetchLike = async (rawUrl) => {
      const parsed = new URL(rawUrl);
      const startTime = Number(parsed.searchParams.get('startTime'));
      const endTime = Number(parsed.searchParams.get('endTime'));
      seenWindows.push([startTime, endTime]);
      const rows: unknown[][] = [];
      for (let t = startTime; t <= endTime; t += hourMs) {
        rows.push(klineRow(t, t + hourMs - 1, (t - origin) / hourMs));
      }
      // Duplicate the last row to verify deduplication.
      const last = rows.at(-1);
      if (last !== undefined) rows.push(last);
      return new Response(JSON.stringify(rows), { status: 200 });
    };

    const provider = createBinanceProvider({
      fetch,
      clock: new ManualClock(origin + 3_000 * hourMs),
    });
    const result = await provider.fetchCandlesRange(
      {
        symbol: 'ETHUSDT',
        timeframe: '1h',
        startMs: origin,
        endMs: origin + 2_500 * hourMs,
        max: 2_500,
      },
      { lane: 'background' },
    );
    expect(seenWindows).toEqual([
      [origin, origin + 1_000 * hourMs - 1],
      [origin + 1_000 * hourMs, origin + 2_000 * hourMs - 1],
      [origin + 2_000 * hourMs, origin + 2_500 * hourMs - 1],
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(2_500);
    expect(result.value[0]?.openTime).toBe(origin);
    expect(result.value.at(-1)?.openTime).toBe(origin + 2_499 * hourMs);

    // Propagates Binance's typed error when a window fails.
    const failing = createBinanceProvider({
      fetch: async () => new Response('geo blocked', { status: 451 }),
      clock: new ManualClock(0),
    });
    const blocked = await failing.fetchCandlesRange(
      { symbol: 'ETHUSDT', timeframe: '1h', startMs: origin, endMs: origin + hourMs, max: 1 },
      { lane: 'interactive' },
    );
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error.kind).toBe('region_blocked');
    }
  });

  it('classifies HTTP 400, 429, 418 and 451 to typed ProviderErrors on klines', async () => {
    const clock = new ManualClock(0);
    const statuses: Array<{ status: number; headers?: Record<string, string> }> = [
      { status: 400 },
      { status: 429, headers: { 'Retry-After': '3' } },
      { status: 429, headers: { 'Retry-After': '7' } },
      { status: 418, headers: { 'Retry-After': '120' } },
      { status: 451 },
    ];
    let index = 0;
    const fetch: FetchLike = async () => {
      const next = statuses[index];
      index += 1;
      if (next === undefined) throw new Error('unexpected call');
      return new Response('', { status: next.status, headers: next.headers });
    };

    const provider = createBinanceProvider({ clock, fetch });

    const r400 = await provider.fetchCandles(
      { symbol: 'NOPEUSDT', timeframe: '1h', limit: 10 },
      { lane: 'interactive' },
    );
    expect(r400.ok).toBe(false);
    if (!r400.ok) expect(r400.error.kind).toBe('unknown_market');

    // 429 retries once under transient retry, then returns rate_limited with the final Retry-After.
    const r429Pending = provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '1h', limit: 10 },
      { lane: 'interactive' },
    );
    await clock.advance(3_000);
    const r429 = await r429Pending;
    expect(r429).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'binance',
        message: 'Network error: HTTP 429',
        retryAfterMs: 7_000,
      },
    });

    const r418 = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '1h', limit: 10 },
      { lane: 'interactive' },
    );
    expect(r418).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'binance',
        message: 'Network error: HTTP 418',
        retryAfterMs: 120_000,
      },
    });

    const r451 = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '1h', limit: 10 },
      { lane: 'interactive' },
    );
    expect(r451.ok).toBe(false);
    if (!r451.ok) expect(r451.error.kind).toBe('region_blocked');
  });

  it('lists trading markets from /api/v3/exchangeInfo and classifies catalog errors', async () => {
    const urls: string[] = [];
    let call = 0;
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      call += 1;
      if (call === 1) {
        return new Response(
          JSON.stringify({
            symbols: [
              { symbol: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT' },
              { symbol: 'OLDUSDT', status: 'BREAK', baseAsset: 'OLD', quoteAsset: 'USDT' },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('restricted', { status: 451 });
    };

    const provider = createBinanceProvider({ fetch, clock: new ManualClock(0) });
    expect(provider.markets.kind).toBe('listed');
    if (provider.markets.kind !== 'listed') return;

    const ok = await provider.markets.list({ lane: 'background' });
    expect(urls[0]).toBe('https://api.binance.com/api/v3/exchangeInfo');
    expect(ok).toEqual({
      ok: true,
      value: [
        {
          market: { source: 'binance', symbol: 'BTCUSDT' },
          symbol: 'BTCUSDT',
          base: 'BTC',
          quote: 'USDT',
          kind: 'spot',
        },
      ],
    });

    const blocked = await provider.markets.list({ lane: 'background' });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.kind).toBe('region_blocked');
  });

  it('fetches REST quotes without retrying, preserves caller casing and maps 400 to unknown_market', async () => {
    const urls: string[] = [];
    let call = 0;
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      call += 1;
      if (call === 1) {
        return new Response(
          JSON.stringify([
            {
              symbol: 'BTCUSDT',
              lastPrice: '67000.5',
              openPrice: '66000',
              volume: '100',
              quoteVolume: '6700000',
              closeTime: 1_700_000_000_000,
            },
          ]),
          { status: 200 },
        );
      }
      if (call === 2) {
        return new Response('{"code":-1121,"msg":"Invalid symbol."}', { status: 400 });
      }
      return new Response('', { status: 429, headers: { 'Retry-After': '15' } });
    };

    const provider = createBinanceProvider({ fetch, clock: new ManualClock(0) });

    // Empty request skips the network.
    expect(await provider.quotes.fetch([], { lane: 'interactive' })).toEqual({
      ok: true,
      value: { quotes: new Map(), rejected: [], failed: [] },
    });
    expect(urls).toHaveLength(0);

    const ok = await provider.quotes.fetch(['btcusdt'], { lane: 'interactive' });
    expect(urls[0]).toBe(
      'https://api.binance.com/api/v3/ticker/24hr?symbols=%5B%22BTCUSDT%22%5D&type=MINI',
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.quotes.get('btcusdt')?.price).toBe(67_000.5);
      expect(ok.value.rejected).toEqual([]);
      expect(ok.value.failed).toEqual([]);
    }

    const rejected = await provider.quotes.fetch(['NOPEUSDT'], { lane: 'interactive' });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.error.kind).toBe('unknown_market');

    // Quotes must not retry on 429 (`retry: 'never'`).
    const limited = await provider.quotes.fetch(['BTCUSDT'], { lane: 'interactive' });
    expect(limited).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'binance',
        message: 'Network error: HTTP 429',
        retryAfterMs: 15_000,
      },
    });
    expect(call).toBe(3);
  });

  it('chunks quote requests larger than maxSymbols and preserves good batches on partial failure', async () => {
    const symbols = Array.from({ length: 105 }, (_, i) => `SYM${i}USDT`);
    let batchCount = 0;
    const fetch: FetchLike = async () => {
      batchCount += 1;
      if (batchCount === 1) {
        return new Response(
          JSON.stringify([
            {
              symbol: 'SYM0USDT',
              lastPrice: '10',
              openPrice: '9',
              volume: '5',
              quoteVolume: '50',
              closeTime: 1_700_000_000_000,
            },
          ]),
          { status: 200 },
        );
      }
      return new Response('', { status: 400 });
    };

    const provider = createBinanceProvider({ fetch, clock: new ManualClock(0) });
    const result = await provider.quotes.fetch(symbols, { lane: 'background' });
    expect(batchCount).toBe(2);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.quotes.get('SYM0USDT')?.price).toBe(10);
    expect(result.value.failed).toHaveLength(1);
    expect(result.value.failed[0]?.symbols).toHaveLength(5);
    expect(result.value.failed[0]?.error.kind).toBe('unknown_market');
  });

  it('enforces priority lanes on the shared limiter and rejects on AbortSignal', async () => {
    const clock = new ManualClock(0);
    const limiter = createSpacingLimiter(100, clock);
    const order: string[] = [];
    const fetch: FetchLike = async (url) => {
      const symbol = new URL(url).searchParams.get('symbol') ?? '';
      order.push(symbol);
      return new Response('[]', { status: 200 });
    };

    const provider = createBinanceProvider({ clock, limiter, fetch });
    const pFirst = provider.fetchCandles(
      { symbol: 'FIRST', timeframe: '1h', limit: 1 },
      { lane: 'background' },
    );
    const pBg = provider.fetchCandles(
      { symbol: 'BG', timeframe: '1h', limit: 1 },
      { lane: 'background' },
    );
    const pInteractive = provider.fetchCandles(
      { symbol: 'INTERACTIVE', timeframe: '1h', limit: 1 },
      { lane: 'interactive' },
    );

    await clock.advance(250);
    await Promise.all([pFirst, pBg, pInteractive]);
    expect(order).toEqual(['FIRST', 'INTERACTIVE', 'BG']);

    const controller = new AbortController();
    const reason = new Error('cancelled');
    controller.abort(reason);
    await expect(
      provider.fetchCandles(
        { symbol: 'BTCUSDT', timeframe: '1h', limit: 1 },
        { lane: 'interactive', signal: controller.signal },
      ),
    ).rejects.toBe(reason);
  });
});

describe.skipIf(process.env.MD_LIVE_TESTS !== '1')('Binance live smoke test', () => {
  it('fetches live candles, market list and quotes from api.binance.com', async () => {
    const provider = createBinanceProvider();

    const candles = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(candles.ok).toBe(true);
    if (candles.ok) {
      expect(candles.value).toHaveLength(5);
      expect((candles.value[0]?.close ?? 0) > 0).toBe(true);
      for (let i = 1; i < candles.value.length; i += 1) {
        expect(candles.value[i - 1]?.openTime).toBeLessThan(candles.value[i]?.openTime ?? -1);
      }
    }

    expect(provider.markets.kind).toBe('listed');
    if (provider.markets.kind === 'listed') {
      const markets = await provider.markets.list({ lane: 'background' });
      expect(markets.ok).toBe(true);
      if (markets.ok) {
        expect(markets.value.some((m) => m.symbol === 'BTCUSDT')).toBe(true);
      }
    }

    const quotes = await provider.quotes.fetch(['BTCUSDT'], { lane: 'interactive' });
    expect(quotes.ok).toBe(true);
    if (quotes.ok) {
      const btc = quotes.value.quotes.get('BTCUSDT');
      expect(btc).toBeDefined();
      expect((btc?.price ?? 0) > 0).toBe(true);
      expect(btc?.volumeUnit).toBe('quote');
    }
  });
});
