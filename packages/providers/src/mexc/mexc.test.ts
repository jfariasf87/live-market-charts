// Ported from DegenView src/service/market/mexc.rs, src/service/market/live/mexc.rs and
// src/service/watchlist_quotes/provider.rs (GPL-3.0-only).
import { baseCount } from '@md/core/market/bucket';
import { compareTimeframes, parseTimeframe } from '@md/core/market/timeframe';
import { SearchResult } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import { otherError } from '../provider/index.ts';
import {
  concatBytes,
  createSpacingLimiter,
  encodeNested,
  encodeText,
  encodeVarint,
  type FetchLike,
  ManualClock,
  planForSource,
  requestedCandles,
} from '../shared/index.ts';
import {
  classifyMexcKlineStatus,
  classifyMexcStatus,
  createMexcProvider,
  MEXC_CANDLE_STREAM_SPEC,
  MEXC_EARLIEST_MS,
  MEXC_LIMITS,
  MEXC_MAX_QUOTE_SYMBOLS,
  MEXC_MAX_TOPICS_PER_CONNECTION,
  MEXC_NATIVES,
  MEXC_PAGING,
  MEXC_STREAM_MAX_SILENCE_MS,
  MEXC_STREAM_URL,
  mexcInterval,
  mexcSocketInterval,
  mexcSubscribeFrames,
  mexcSymbolId,
  mexcWindowBefore,
  parseMexcExchangeInfo,
  parseMexcKlineFrame,
  parseMexcKlines,
  parseMexcQuotes,
  parseMexcRow,
} from './index.ts';

function mustParseTimeframe(text: string) {
  const parsed = parseTimeframe(text);
  if (!parsed.ok) throw new Error(`invalid timeframe: ${text}`);
  return parsed.value;
}

function baseOf(timeframe: string): readonly [string, number] {
  const planned = planForSource('mexc', mustParseTimeframe(timeframe));
  if (!planned.ok) throw new Error(planned.error.message);
  const rest = mexcInterval(planned.value.base);
  if (rest === undefined) throw new Error(`missing MEXC interval for ${planned.value.base}`);
  return [rest, baseCount(planned.value, 500)];
}

/** A kline push as MEXC sends it (captured from the live socket, one minute of BTCUSDT). */
function klineFrame(channel: string, symbol: string): Uint8Array {
  const body = concatBytes([
    encodeText(1, 'Min1'),
    encodeVarint(2, 1_794_920_160),
    encodeText(3, '64983.8'),
    encodeText(4, '64960.6'),
    encodeText(5, '64983.8'),
    encodeText(6, '64958.32'),
    encodeText(7, '3.41012162'),
    encodeText(8, '221524.57'),
    encodeVarint(9, 1_794_920_220),
  ]);
  return concatBytes([
    encodeText(1, channel),
    encodeText(3, symbol),
    encodeText(4, '2fb942154ef44a4ab2ef98c8afb6a4a7'),
    encodeVarint(5, 1_794_920_181_910),
    encodeNested(308, body),
  ]);
}

function klineRow(openTime: number, nextOpenTime: number, close = 11): unknown[] {
  return [openTime, '10.0', '12.0', '9.0', String(close), '1.0', nextOpenTime, '11.0'];
}

// A one-minute-shaped candle row: volume is field 5, next open is field 6, quote volume is field 7.
const ROWS = `[
  [1699999200000,"10.0","12.0","9.0","11.0","42.5",1700002800000,"450"],
  [1700002800000,"11.0","13.0","10.0","12.0","5.5",1700006400000,"60"]
]`;

describe('mexc REST parsers and planning (ported from service/market/mexc.rs)', () => {
  it('every_native_has_its_interval_and_socket_name_and_nothing_else_does', () => {
    const names = MEXC_NATIVES.map((native) => [mexcInterval(native), mexcSocketInterval(native)]);
    expect(names).toEqual([
      ['1m', 'Min1'],
      ['5m', 'Min5'],
      ['15m', 'Min15'],
      ['30m', 'Min30'],
      ['60m', 'Min60'],
      ['4h', 'Hour4'],
      ['8h', 'Hour8'],
      ['1d', 'Day1'],
      ['1W', 'Week1'],
      ['1M', 'Month1'],
    ]);
    for (const other of ['3m', '2h', '6h', '12h', '2D', '2W', '3M', '1Y']) {
      expect(mexcInterval(mustParseTimeframe(other))).toBeUndefined();
    }
  });

  it('other_lengths_fold_the_coarsest_native_that_nests', () => {
    // A request for 500 candles also asks for the one the start cuts.
    expect(baseOf('1h')).toEqual(['60m', 500]);
    expect(baseOf('22m')).toEqual(['1m', 501 * 22]);
    expect(baseOf('2h')).toEqual(['60m', 501 * 2]);
    expect(baseOf('12h')).toEqual(['4h', 501 * 3]);
    expect(baseOf('3D')).toEqual(['1d', 501 * 3]);
    expect(baseOf('3M')).toEqual(['1M', 501 * 3]);
    expect(baseOf('1Y')).toEqual(['1M', 501 * 12]);
  });

  it('a_request_wider_than_the_paging_is_capped_before_it_is_folded', () => {
    // 500 candles of 1,439 minutes is 720,939 one-minute candles; paging reaches 20,000.
    const wide = planForSource('mexc', mustParseTimeframe('1439m'));
    expect(wide.ok).toBe(true);
    if (!wide.ok) return;
    expect(requestedCandles(MEXC_PAGING, wide.value, 500)).toBe(MEXC_PAGING.maxCandles);

    const hour = planForSource('mexc', '1h');
    expect(hour.ok).toBe(true);
    if (!hour.ok) return;
    expect(requestedCandles(MEXC_PAGING, hour.value, 500)).toBe(500);
  });

  it('symbols_are_mexcs_however_they_are_spelled', () => {
    expect(mexcSymbolId('btc/usdt')).toBe('BTCUSDT');
    expect(mexcSymbolId('ETH-USDC')).toBe('ETHUSDC');
    expect(mexcSymbolId('sol')).toBe('SOLUSDT');
  });

  it('a_page_is_asked_for_as_a_window_that_holds_what_is_wanted_and_no_more', () => {
    const hour = 3_600_000;
    const after = 1_794_916_800_000;
    // The end is the millisecond before `after`; the start is `wanted` candles back.
    expect(mexcWindowBefore(after, 500, '1h')).toEqual([after - 500 * hour, after - 1]);
    // A month is taken at its shortest: 100 of them never hold more than 100 candles.
    const [start, end] = mexcWindowBefore(after, 100, '1M');
    expect(Math.trunc((end - start + 1) / (28 * 86_400_000))).toBe(100);
    // A window never starts before the first date MEXC answers for.
    expect(mexcWindowBefore(MEXC_EARLIEST_MS + 1, 500, '1h')[0]).toBe(MEXC_EARLIEST_MS);
  });

  it('rows_are_candles_with_the_close_of_their_bucket', () => {
    const result = parseMexcKlines(ROWS, '1h');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(2);
    expect(result.value[0]).toEqual({
      openTime: 1_699_999_200_000,
      closeTime: 1_700_002_799_999,
      open: 10.0,
      high: 12.0,
      low: 9.0,
      close: 11.0,
      volume: 42.5,
    });
  });

  it('candles_cut_at_utc_plus_8_midnight_are_not_on_the_grid_and_are_left_out', () => {
    // 2018-06-01 16:00 UTC, which MEXC's oldest days open at, and 2018-12-04 00:00 UTC.
    const body = `[
      [1527868800000,"1","2","0.5","1.5","3",1527955200000,"4"],
      [1543881600000,"1","2","0.5","1.5","3",1543968000000,"4"]
    ]`;
    const days = parseMexcKlines(body, '1D');
    expect(days.ok).toBe(true);
    if (!days.ok) return;
    expect(days.value).toHaveLength(1);
    expect(days.value[0]?.openTime).toBe(1_543_881_600_000);

    // The same for months: one that opens at 16:00 on the last day of the month before.
    const monthsBody = `[
      [1506787200000,"1","2","0.5","1.5","3",1509465600000,"4"],
      [1509494400000,"1","2","0.5","1.5","3",1512086400000,"4"]
    ]`;
    const months = parseMexcKlines(monthsBody, '1M');
    expect(months.ok).toBe(true);
    if (!months.ok) return;
    expect(months.value).toHaveLength(1);
    expect(months.value[0]?.openTime).toBe(1_509_494_400_000);
  });

  it('a_month_closes_when_the_next_calendar_month_opens', () => {
    // 2026-02-01 00:00 UTC.
    const row = [1_769_904_000_000, '1', '2', '0.5', '1.5', '3', 1_772_323_200_000, '4'];
    const candle = parseMexcRow(row, '1M');
    expect(candle.ok).toBe(true);
    if (!candle.ok) return;
    expect(candle.value.closeTime).toBe(1_772_323_200_000 - 1);
  });

  it('odd_answers_are_errors', () => {
    expect(parseMexcKlines('not json', '1h').ok).toBe(false);
    expect(parseMexcKlines('{"code":-1121,"msg":"Invalid symbol."}', '1h')).toEqual({
      ok: false,
      error: otherError('mexc', 'MEXC: Invalid symbol.'),
    });
    expect(parseMexcKlines('{"x":1}', '1h').ok).toBe(false);
    expect(parseMexcKlines('[]', '1h')).toEqual({ ok: true, value: [] });
    const badField = '[[1700000000000,"x","1","1","1","1",1,"1"]]';
    expect(parseMexcKlines(badField, '1h').ok).toBe(false);
    expect(parseMexcKlines('[["x","1","1","1","1","1",1,"1"]]', '1h').ok).toBe(false);
  });

  it('the_catalog_keeps_only_enabled_spot_markets_with_a_plain_name', () => {
    const body = `{"symbols":[
      {"symbol":"BTCUSDT","status":"1","baseAsset":"BTC","quoteAsset":"USDT","isSpotTradingAllowed":true},
      {"symbol":"OLDUSDT","status":"2","baseAsset":"OLD","quoteAsset":"USDT","isSpotTradingAllowed":true},
      {"symbol":"NOSPOTUSDT","status":"1","baseAsset":"NOSPOT","quoteAsset":"USDT","isSpotTradingAllowed":false},
      {"symbol":"GOLD(XAUT)USDC","status":"1","baseAsset":"GOLD(XAUT)","quoteAsset":"USDC","isSpotTradingAllowed":true}
    ]}`;
    const pairs = parseMexcExchangeInfo(body);
    expect(pairs.ok).toBe(true);
    if (!pairs.ok) return;
    expect(pairs.value).toHaveLength(1);
    expect(pairs.value[0]).toEqual({
      market: { source: 'mexc', symbol: 'BTCUSDT' },
      symbol: 'BTCUSDT',
      base: 'BTC',
      quote: 'USDT',
      kind: 'spot',
    });
    expect(SearchResult.parse(pairs.value[0])).toEqual(pairs.value[0]);

    expect(parseMexcExchangeInfo('not json').ok).toBe(false);
    expect(parseMexcExchangeInfo('{}').ok).toBe(false);
  });
});

describe('mexc live kline stream (ported from service/market/live/mexc.rs)', () => {
  it('unsubscribes using the same protobuf topic names as the subscribe frames', () => {
    const subs = [
      { symbol: 'BTC/USDT', base: '1m' },
      { symbol: 'ETHUSDT', base: '4h' },
      { symbol: 'SOLUSDT', base: '2m' },
    ] as const;
    const params = [
      ['spot@public.kline.v3.api.pb@BTCUSDT@Min1'],
      ['spot@public.kline.v3.api.pb@ETHUSDT@Hour4'],
    ];
    const decode = (frame: string | Uint8Array) => JSON.parse(String(frame));
    expect(MEXC_CANDLE_STREAM_SPEC.subscribeFrames(subs).map(decode)).toEqual(
      params.map((params) => ({ method: 'SUBSCRIPTION', params })),
    );
    expect(MEXC_CANDLE_STREAM_SPEC.unsubscribeFrames?.(subs).map(decode)).toEqual(
      params.map((params) => ({ method: 'UNSUBSCRIPTION', params })),
    );
  });

  it('markets_are_spread_over_connections_of_thirty_topics_one_request_each', () => {
    const subs = Array.from({ length: 65 }, (_, index) => ({
      symbol: `COIN${index}USDT`,
      base: '1m' as const,
    }));
    const chunks: (typeof subs)[] = [];
    for (let i = 0; i < subs.length; i += MEXC_CANDLE_STREAM_SPEC.maxTopicsPerConnection) {
      chunks.push(subs.slice(i, i + MEXC_CANDLE_STREAM_SPEC.maxTopicsPerConnection));
    }
    const counts = chunks.map((chunk) => MEXC_CANDLE_STREAM_SPEC.subscribeFrames(chunk).length);
    expect(counts).toEqual([30, 30, 5]);
    expect(MEXC_CANDLE_STREAM_SPEC.url(chunks[0] ?? [])).toBe('wss://wbs-api.mexc.com/ws');
    const firstFrame = MEXC_CANDLE_STREAM_SPEC.subscribeFrames(chunks[0] ?? [])[0];
    expect(typeof firstFrame).toBe('string');
    expect(JSON.parse(firstFrame as string)).toEqual({
      method: 'SUBSCRIPTION',
      params: ['spot@public.kline.v3.api.pb@COIN0USDT@Min1'],
    });
    const hours = mexcSubscribeFrames([{ symbol: 'btc/usdt', base: '4h' }])[0];
    expect(hours).toContain('@BTCUSDT@Hour4');
    expect(MEXC_CANDLE_STREAM_SPEC.subscribeFrames([])).toEqual([]);
  });

  it('a_length_mexc_has_no_topic_for_has_no_connection', () => {
    for (const text of ['3m', '2h', '6h', '12h', '3M']) {
      const timeframe = mustParseTimeframe(text);
      expect(mexcSocketInterval(timeframe)).toBeUndefined();
      expect(
        MEXC_CANDLE_STREAM_SPEC.subscribeFrames([{ symbol: 'BTCUSDT', base: timeframe }]),
      ).toEqual([]);
    }
  });

  it('a_ping_is_answered_by_a_pong_that_a_subscription_answer_is_not', () => {
    expect(MEXC_CANDLE_STREAM_SPEC.keepalive.kind).toBe('text');
    if (MEXC_CANDLE_STREAM_SPEC.keepalive.kind !== 'text') return;
    const { frame: ping, pongPrefix: pong } = MEXC_CANDLE_STREAM_SPEC.keepalive;
    expect(ping).toBe('{"method":"PING"}');
    expect('{"id":0,"code":0,"msg":"PONG"}'.startsWith(pong)).toBe(true);
    expect(
      '{"id":0,"code":0,"msg":"spot@public.kline.v3.api.pb@BTCUSDT@Min1"}'.startsWith(pong),
    ).toBe(false);
    expect(MEXC_CANDLE_STREAM_SPEC.maxSilenceMs).toBe(MEXC_STREAM_MAX_SILENCE_MS);
    expect(MEXC_CANDLE_STREAM_SPEC.maxTopicsPerConnection).toBe(MEXC_MAX_TOPICS_PER_CONNECTION);
  });

  it('parses_a_kline_push_with_the_close_of_its_bucket', () => {
    const frame = klineFrame('spot@public.kline.v3.api.pb@BTCUSDT@Min1', 'BTCUSDT');
    const parsed = parseMexcKlineFrame(frame);
    expect(parsed).toHaveLength(1);
    const first = parsed[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    expect(first.symbol).toBe('BTCUSDT');
    expect(first.base).toBe('1m');
    expect(first.candle.openTime).toBe(1_794_920_160_000);
    expect(first.candle.closeTime).toBe(1_794_920_219_999);
    expect([first.candle.open, first.candle.high, first.candle.low, first.candle.close]).toEqual([
      64_983.8, 64_983.8, 64_958.32, 64_960.6,
    ]);
    // The base volume, not the quote volume (the eighth field).
    expect(first.candle.volume).toBe(3.41012162);
  });

  it('answers_other_topics_text_and_broken_frames_are_not_candles', () => {
    const ticker = klineFrame('spot@public.miniTicker.v3.api.pb@BTCUSDT@UTC+8', 'BTCUSDT');
    expect(parseMexcKlineFrame(ticker)).toEqual([]);
    expect(parseMexcKlineFrame('{"id":0,"code":0,"msg":"PONG"}')).toEqual([]);
    expect(parseMexcKlineFrame(new Uint8Array([]))).toEqual([]);
    expect(parseMexcKlineFrame(new Uint8Array([0x0a, 0x7f, 0x78]))).toEqual([]);

    // A kline with a price that is not a number.
    const badBody = concatBytes([encodeVarint(2, 1), encodeText(3, 'x')]);
    const badFrame = concatBytes([
      encodeText(1, 'spot@public.kline.v3.api.pb@BTCUSDT@Min1'),
      encodeText(3, 'BTCUSDT'),
      encodeNested(308, badBody),
    ]);
    expect(parseMexcKlineFrame(badFrame)).toEqual([]);
  });
});

describe('mexc quotes (ported from service/watchlist_quotes/provider.rs)', () => {
  it('mexc_answers_every_spot_market_with_the_price_24_hours_ago', () => {
    const body = `[
      {"symbol":"BTCUSDT","lastPrice":"64990.71","openPrice":"64185.22","volume":"5486.66","quoteVolume":"354947733.48"},
      {"symbol":"ETHBTC","lastPrice":"0.05","openPrice":"0.049","volume":"2000","quoteVolume":"100"},
      {"symbol":"DEADUSDT","lastPrice":"0","openPrice":"1","volume":"1","quoteVolume":"1"},
      {"symbol":"NEWUSDT","lastPrice":"2","openPrice":"0","volume":"1","quoteVolume":"2"}
    ]`;
    const result = parseMexcQuotes(body, [
      'BTCUSDT',
      'ETHBTC',
      'DEADUSDT',
      'NEWUSDT',
      'MISSINGUSDT',
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const quotes = result.value;
    expect(quotes.size).toBe(3);

    const btc = quotes.get('BTCUSDT');
    expect(btc).toEqual({
      price: 64_990.71,
      referencePrice: 64_185.22,
      volume24h: 354_947_733.48,
      volumeUnit: 'quote',
    });

    // A pair quoted in a coin reports the units traded.
    const eth = quotes.get('ETHBTC');
    expect(eth).toEqual({
      price: 0.05,
      referencePrice: 0.049,
      volume24h: 2_000.0,
      volumeUnit: 'base',
    });

    // A market with no open price has no reference rather than a division by zero.
    expect(quotes.get('NEWUSDT')?.referencePrice).toBeUndefined();
  });

  it('mexc_odd_answers_and_refusals', () => {
    expect(parseMexcQuotes('not json', []).ok).toBe(false);
    expect(parseMexcQuotes('{"code":-1121,"msg":"Invalid symbol."}', []).ok).toBe(false);

    const geo = classifyMexcStatus(403);
    expect(geo.kind).toBe('region_blocked');
    expect(geo.message).toContain('not available in every country');

    const limited = classifyMexcStatus(429, 10_000);
    expect(limited).toEqual({
      kind: 'rate_limited',
      source: 'mexc',
      message: 'Network error: HTTP 429',
      retryAfterMs: 10_000,
    });
  });
});

describe('MexcProvider with fake fetch', () => {
  it('exposes MEXC metadata, 10 natives, limits, candleStream and no quoteStream', () => {
    const provider = createMexcProvider();
    expect(provider.source).toBe('mexc');
    expect(provider.natives).toEqual(MEXC_NATIVES);
    expect(provider.natives).toHaveLength(10);
    expect(provider.limits).toEqual(MEXC_LIMITS);
    expect(provider.quotes.maxSymbols).toBe(MEXC_MAX_QUOTE_SYMBOLS);
    expect(provider.markets.kind).toBe('listed');
    expect(provider.candleStream).toBeDefined();
    expect(provider.candleStream.url([])).toBe(MEXC_STREAM_URL);
    expect('quoteStream' in provider ? provider.quoteStream : undefined).toBeUndefined();
  });

  it('fetches native candles in one request, translates 1h to 60m, and retries once on 503', async () => {
    const clock = new ManualClock(1_700_010_000_000);
    const urls: string[] = [];
    let attempt = 0;
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      attempt += 1;
      if (attempt === 1) {
        return new Response('unavailable', { status: 503 });
      }
      return new Response(ROWS, { status: 200 });
    };

    const provider = createMexcProvider({ clock, fetch, random: () => 0 });
    const pending = provider.fetchCandles(
      { symbol: 'btc/usdt', timeframe: '1h', limit: 2 },
      { lane: 'interactive' },
    );
    await clock.advance(1_000);
    const result = await pending;

    expect(urls).toEqual([
      'https://api.mexc.com/api/v3/klines?symbol=BTCUSDT&interval=60m&limit=2',
      'https://api.mexc.com/api/v3/klines?symbol=BTCUSDT&interval=60m&limit=2',
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(2);
    expect(result.value[0]?.openTime).toBe(1_699_999_200_000);
    expect(result.value[0]?.closeTime).toBe(1_700_002_799_999);
    expect(result.value[1]?.close).toBe(12);
  });

  it('returns empty array for non-positive limit or empty range without calling fetch', async () => {
    let calls = 0;
    const fetch: FetchLike = async () => {
      calls += 1;
      return new Response('[]', { status: 200 });
    };
    const provider = createMexcProvider({ fetch, clock: new ManualClock(0) });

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

  it('pages fetchCandles backwards in startTime/endTime windows when more than 500 base candles are needed', async () => {
    const origin = Date.UTC(2024, 0, 1, 0, 0, 0);
    const minuteMs = 60_000;
    const totalMinutes = 1_200;
    // Clock is midway through the newest (1199th) forming minute bar.
    const nowMs = origin + (totalMinutes - 1) * minuteMs + 30_000;
    const clock = new ManualClock(nowMs);
    const seenParams: Array<{ limit: number; startTime: number; endTime: number }> = [];

    const fetch: FetchLike = async (rawUrl) => {
      const parsed = new URL(rawUrl);
      const limit = Number(parsed.searchParams.get('limit'));
      const startTime = Number(parsed.searchParams.get('startTime'));
      const endTime = Number(parsed.searchParams.get('endTime'));
      expect(parsed.searchParams.get('symbol')).toBe('BTCUSDT');
      expect(parsed.searchParams.get('interval')).toBe('1m');
      seenParams.push({ limit, startTime, endTime });

      const first = Math.ceil(Math.max(startTime, origin) / minuteMs) * minuteMs;
      const rows: unknown[][] = [];
      for (let t = first; t <= endTime && t <= nowMs && rows.length < limit; t += minuteMs) {
        rows.push(klineRow(t, t + minuteMs, (t - origin) / minuteMs));
      }
      return new Response(JSON.stringify(rows), { status: 200 });
    };

    const provider = createMexcProvider({ clock, fetch });
    const result = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '1m', limit: 1_200 },
      { lane: 'interactive' },
    );

    // 1,200 candles -> pages of 500, 500, 200.
    expect(seenParams.map((p) => p.limit)).toEqual([500, 500, 200]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(1_200);
    expect(result.value[0]?.openTime).toBe(origin);
    expect(result.value.at(-1)?.openTime).toBe(origin + 1_199 * minuteMs);
    for (let i = 1; i < result.value.length; i += 1) {
      expect(result.value[i - 1]?.openTime).toBeLessThan(result.value[i]?.openTime ?? -1);
    }
  });

  it('folds non-native timeframes across paged windows and stops cleanly at MEXC_EARLIEST_MS', async () => {
    const origin = Date.UTC(2024, 0, 1, 0, 0, 0);
    const hourMs = 3_600_000;
    const totalHours = 650;
    // Clock is inside the newest (649th) forming hour bar.
    const nowMs = origin + (totalHours - 1) * hourMs + 1_000;
    const fetch: FetchLike = async (rawUrl) => {
      const parsed = new URL(rawUrl);
      const limit = Number(parsed.searchParams.get('limit'));
      const startTime = Number(parsed.searchParams.get('startTime'));
      const endTime = Number(parsed.searchParams.get('endTime'));
      expect(parsed.searchParams.get('interval')).toBe('60m');

      const first = Math.ceil(Math.max(startTime, origin) / hourMs) * hourMs;
      const rows: unknown[][] = [];
      for (let t = first; t <= endTime && t <= nowMs && rows.length < limit; t += hourMs) {
        rows.push(klineRow(t, t + hourMs, 100));
      }
      return new Response(JSON.stringify(rows), { status: 200 });
    };

    const provider = createMexcProvider({ fetch, clock: new ManualClock(nowMs) });
    // 300 bars of 2h need (300 + 1) * 2 = 602 hourly candles -> 2 pages (500 + 102).
    const folded = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '2h', limit: 300 },
      { lane: 'interactive' },
    );
    expect(folded.ok).toBe(true);
    if (!folded.ok) return;
    expect(folded.value).toHaveLength(300);
    expect(folded.value[0]?.volume).toBe(2);

    // Asking for history strictly before MEXC_EARLIEST_MS short-circuits without calling fetch.
    let earlyCalls = 0;
    const earlyProvider = createMexcProvider({
      fetch: async () => {
        earlyCalls += 1;
        return new Response('[]', { status: 200 });
      },
      clock: new ManualClock(nowMs),
    });
    const empty = await earlyProvider.fetchCandlesRange(
      { symbol: 'BTCUSDT', timeframe: '1D', startMs: 0, endMs: MEXC_EARLIEST_MS, max: 100 },
      { lane: 'background' },
    );
    expect(empty).toEqual({ ok: true, value: [] });
    expect(earlyCalls).toBe(0);
  });

  it('classifies HTTP 400, 403, 429 and 451 to typed ProviderErrors on klines', async () => {
    const clock = new ManualClock(0);
    const statuses: Array<{ status: number; headers?: Record<string, string> }> = [
      { status: 400 },
      { status: 403 },
      { status: 429, headers: { 'Retry-After': '2' } },
      { status: 429, headers: { 'Retry-After': '9' } },
      { status: 451 },
    ];
    let index = 0;
    const fetch: FetchLike = async () => {
      const next = statuses[index];
      index += 1;
      if (next === undefined) throw new Error('unexpected call');
      return new Response('', { status: next.status, headers: next.headers });
    };

    const provider = createMexcProvider({ clock, fetch });

    const r400 = await provider.fetchCandles(
      { symbol: 'NOPEUSDT', timeframe: '1h', limit: 10 },
      { lane: 'interactive' },
    );
    expect(r400).toEqual({
      ok: false,
      error: classifyMexcKlineStatus(400),
    });
    if (!r400.ok) {
      expect(r400.error.kind).toBe('unknown_market');
      expect(r400.error.message).toBe(
        'MEXC refused the request (HTTP 400): it does not list this market',
      );
    }

    const r403 = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '1h', limit: 10 },
      { lane: 'interactive' },
    );
    expect(r403.ok).toBe(false);
    if (!r403.ok) {
      expect(r403.error.kind).toBe('region_blocked');
      expect(r403.error.message).toBe(
        'MEXC refused the request (HTTP 403): it is not available in every country',
      );
    }

    // 429 retries once under transient retry, then returns rate_limited with the final Retry-After.
    const r429Pending = provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '1h', limit: 10 },
      { lane: 'interactive' },
    );
    await clock.advance(2_000);
    const r429 = await r429Pending;
    expect(r429).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'mexc',
        message: 'Network error: HTTP 429',
        retryAfterMs: 9_000,
      },
    });

    const r451 = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '1h', limit: 10 },
      { lane: 'interactive' },
    );
    expect(r451.ok).toBe(false);
    if (!r451.ok) expect(r451.error.kind).toBe('region_blocked');
  });

  it('lists enabled spot markets from /api/v3/exchangeInfo and classifies catalog errors', async () => {
    const urls: string[] = [];
    let call = 0;
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      call += 1;
      if (call === 1) {
        return new Response(
          JSON.stringify({
            symbols: [
              {
                symbol: 'BTCUSDT',
                status: '1',
                baseAsset: 'BTC',
                quoteAsset: 'USDT',
                isSpotTradingAllowed: true,
              },
              {
                symbol: 'GOLD(XAUT)USDC',
                status: '1',
                baseAsset: 'GOLD(XAUT)',
                quoteAsset: 'USDC',
                isSpotTradingAllowed: true,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('forbidden', { status: 403 });
    };

    const provider = createMexcProvider({ fetch, clock: new ManualClock(0) });
    expect(provider.markets.kind).toBe('listed');
    if (provider.markets.kind !== 'listed') return;

    const ok = await provider.markets.list({ lane: 'background' });
    expect(urls[0]).toBe('https://api.mexc.com/api/v3/exchangeInfo');
    expect(ok).toEqual({
      ok: true,
      value: [
        {
          market: { source: 'mexc', symbol: 'BTCUSDT' },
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

  it('fetches REST quotes in one call without retrying, preserves caller casing and classifies 403/429/400', async () => {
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
              lastPrice: '64990.71',
              openPrice: '64185.22',
              volume: '5486.66',
              quoteVolume: '354947733.48',
            },
          ]),
          { status: 200 },
        );
      }
      if (call === 2) {
        return new Response('geo', { status: 403 });
      }
      if (call === 3) {
        return new Response('', { status: 429, headers: { 'Retry-After': '15' } });
      }
      return new Response('bad request', { status: 400 });
    };

    const provider = createMexcProvider({ fetch, clock: new ManualClock(0) });

    // Empty request skips the network.
    expect(await provider.quotes.fetch([], { lane: 'interactive' })).toEqual({
      ok: true,
      value: { quotes: new Map(), rejected: [], failed: [] },
    });
    expect(urls).toHaveLength(0);

    const ok = await provider.quotes.fetch(['btcusdt'], { lane: 'interactive' });
    expect(urls[0]).toBe('https://api.mexc.com/api/v3/ticker/24hr');
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.quotes.get('btcusdt')?.price).toBe(64_990.71);
      expect(ok.value.rejected).toEqual([]);
      expect(ok.value.failed).toEqual([]);
    }

    const blocked = await provider.quotes.fetch(['BTCUSDT'], { lane: 'interactive' });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.kind).toBe('region_blocked');

    // Quotes must not retry on 429 (`retry: 'never'`).
    const limited = await provider.quotes.fetch(['BTCUSDT'], { lane: 'interactive' });
    expect(limited).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'mexc',
        message: 'Network error: HTTP 429',
        retryAfterMs: 15_000,
      },
    });

    // Whole-market `/ticker/24hr` 400 is a network failure, not a symbol refusal.
    const bad = await provider.quotes.fetch(['BTCUSDT'], { lane: 'interactive' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.kind).toBe('network');
    expect(call).toBe(4);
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

    const provider = createMexcProvider({ clock, limiter, fetch });
    const pFirst = provider.fetchCandles(
      { symbol: 'FIRSTUSDT', timeframe: '1h', limit: 1 },
      { lane: 'background' },
    );
    const pBg = provider.fetchCandles(
      { symbol: 'BGUSDT', timeframe: '1h', limit: 1 },
      { lane: 'background' },
    );
    const pInteractive = provider.fetchCandles(
      { symbol: 'INTERACTIVEUSDT', timeframe: '1h', limit: 1 },
      { lane: 'interactive' },
    );

    await clock.advance(250);
    await Promise.all([pFirst, pBg, pInteractive]);
    expect(order).toEqual(['FIRSTUSDT', 'INTERACTIVEUSDT', 'BGUSDT']);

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

describe.skipIf(process.env.MD_LIVE_TESTS !== '1')('MEXC live smoke test', () => {
  it('live_mexc_serves_candles_pairs_and_every_native', async () => {
    const provider = createMexcProvider();

    expect(provider.markets.kind).toBe('listed');
    if (provider.markets.kind === 'listed') {
      const markets = await provider.markets.list({ lane: 'background' });
      expect(markets.ok).toBe(true);
      if (markets.ok) {
        const btc = markets.value.find((m) => m.symbol === 'BTCUSDT');
        expect(btc?.quote).toBe('USDT');
      }
    }

    for (const native of MEXC_NATIVES) {
      // More than one page of the shortest bars, so paging is exercised.
      const wanted = native === '1m' ? 1_200 : 350;
      const candles = await provider.fetchCandles(
        { symbol: 'BTCUSDT', timeframe: native, limit: wanted },
        { lane: 'interactive' },
      );
      expect(candles.ok).toBe(true);
      if (!candles.ok) continue;
      // Weeks and months reach back only as far as the UTC grid does.
      if (compareTimeframes(native, '1W') >= 0) {
        expect(candles.value.length).toBeGreaterThan(30);
      } else {
        expect(candles.value).toHaveLength(wanted);
      }
      for (let i = 1; i < candles.value.length; i += 1) {
        expect(candles.value[i - 1]?.openTime).toBeLessThan(candles.value[i]?.openTime ?? -1);
      }
    }

    // A 22-minute chart of 500 candles is 11,022 one-minute ones: 23 pages.
    const folded = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '22m', limit: 500 },
      { lane: 'interactive' },
    );
    expect(folded.ok).toBe(true);
    if (folded.ok) {
      expect(folded.value).toHaveLength(500);
    }

    const quotes = await provider.quotes.fetch(['BTCUSDT'], { lane: 'interactive' });
    expect(quotes.ok).toBe(true);
    if (quotes.ok) {
      expect((quotes.value.quotes.get('BTCUSDT')?.price ?? 0) > 0).toBe(true);
    }

    const error = await provider.fetchCandles(
      { symbol: 'NOPEUSDT', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(error.ok).toBe(false);
    if (!error.ok) {
      expect(error.error.kind).toBe('unknown_market');
      expect(error.error.message).toBe(
        'MEXC refused the request (HTTP 400): it does not list this market',
      );
    }
  });
});
