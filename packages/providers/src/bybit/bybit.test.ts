// Ported from DegenView src/service/market/bybit.rs, src/service/market/live/bybit.rs,
// src/service/watchlist_quotes/quote_stream/bybit.rs and src/service/watchlist_quotes/provider.rs
// (GPL-3.0-only).
import { baseCount } from '@md/core/market/bucket';
import { compareTimeframes, parseTimeframe } from '@md/core/market/timeframe';
import { SearchResult } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import { otherError } from '../provider/index.ts';
import {
  createSpacingLimiter,
  type FetchLike,
  ManualClock,
  planForSource,
  requestedCandles,
} from '../shared/index.ts';
import {
  BYBIT_CANDLE_STREAM_SPEC,
  BYBIT_KEEPALIVE,
  BYBIT_LIMITS,
  BYBIT_MAX_QUOTE_SYMBOLS,
  BYBIT_MAX_TOPICS_PER_CONNECTION,
  BYBIT_NATIVES,
  BYBIT_PAGING,
  BYBIT_QUOTE_STREAM_SPEC,
  BYBIT_STREAM_MAX_SILENCE_MS,
  bybitCandleTopic,
  bybitInterval,
  bybitSymbolId,
  classifyBybitStatus,
  createBybitProvider,
  parseBybitCandles,
  parseBybitInstruments,
  parseBybitKlineFrame,
  parseBybitKlineRow,
  parseBybitQuoteFrame,
  parseBybitQuotes,
} from './index.ts';

function mustParseTimeframe(text: string) {
  const parsed = parseTimeframe(text);
  if (!parsed.ok) throw new Error(`invalid timeframe: ${text}`);
  return parsed.value;
}

function baseOf(timeframe: string): readonly [string, number] {
  const planned = planForSource('bybit', mustParseTimeframe(timeframe));
  if (!planned.ok) throw new Error(planned.error.message);
  const interval = bybitInterval(planned.value.base);
  if (interval === undefined) throw new Error(`no bybit interval for ${planned.value.base}`);
  return [interval, baseCount(planned.value, 500)];
}

function klineRow(openTime: number, close = 11): string[] {
  return [String(openTime), '10', '12', '9', String(close), '1', '10'];
}

function klineEnvelope(rows: readonly string[][]): string {
  return JSON.stringify({
    retCode: 0,
    retMsg: 'OK',
    result: { category: 'spot', symbol: 'BTCUSDT', list: rows },
  });
}

describe('bybit REST parsers and planning (ported from service/market/bybit.rs)', () => {
  it('every_native_has_its_interval_and_nothing_else_does', () => {
    const intervals = BYBIT_NATIVES.map((native) => {
      const iv = bybitInterval(native);
      expect(iv, `a native has an interval: ${native}`).toBeDefined();
      return iv;
    });
    expect(intervals).toEqual([
      '1',
      '3',
      '5',
      '15',
      '30',
      '60',
      '120',
      '240',
      '360',
      '720',
      'D',
      'W',
      'M',
    ]);
    for (const other of ['2m', '10m', '45m', '8h', '2D', '2W', '3M', '1Y'] as const) {
      expect(bybitInterval(mustParseTimeframe(other)), other).toBeUndefined();
    }
  });

  it('other_lengths_fold_the_coarsest_native_that_nests', () => {
    // A request for 500 candles also asks for the one the start cuts.
    expect(baseOf('1h')).toEqual(['60', 500]);
    expect(baseOf('22m')).toEqual(['1', 501 * 22]);
    expect(baseOf('8h')).toEqual(['240', 501 * 2]);
    expect(baseOf('3D')).toEqual(['D', 501 * 3]);
    expect(baseOf('3M')).toEqual(['M', 501 * 3]);
    expect(baseOf('1Y')).toEqual(['M', 501 * 12]);
  });

  it('a_request_wider_than_the_paging_is_capped_before_it_is_folded', () => {
    // 500 candles of 1,439 minutes (nothing larger folds from one-minute bars) is 720,939
    // base candles; paging reaches 60,000.
    const wide = planForSource('bybit', mustParseTimeframe('1439m'));
    expect(wide.ok).toBe(true);
    if (!wide.ok) return;
    expect(requestedCandles(BYBIT_PAGING, wide.value, 500)).toBe(BYBIT_PAGING.maxCandles);

    const hour = planForSource('bybit', '1h');
    expect(hour.ok).toBe(true);
    if (!hour.ok) return;
    expect(requestedCandles(BYBIT_PAGING, hour.value, 500)).toBe(500);
  });

  it('symbols_are_bybits_however_they_are_spelled', () => {
    expect(bybitSymbolId('btc/usdt')).toBe('BTCUSDT');
    expect(bybitSymbolId('ETH-USDC')).toBe('ETHUSDC');
    expect(bybitSymbolId('sol')).toBe('SOLUSDT');
    expect(bybitSymbolId('WBTC')).toBe('WBTCUSDT');
  });

  const ROWS = `{"retCode":0,"retMsg":"OK","result":{"category":"spot","symbol":"BTCUSDT","list":[
    ["1700002800000","11","13","10","12","5.5","60"],
    ["1699999200000","10","12","9","11","42.5","450"]
  ]}}`;

  it('rows_come_newest_first_and_leave_oldest_first_with_the_close_of_their_bucket', () => {
    const parsed = parseBybitCandles(ROWS, '1h');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value).toHaveLength(2);
    expect(parsed.value[0]).toEqual({
      openTime: 1_699_999_200_000,
      closeTime: 1_700_002_799_999,
      open: 10.0,
      high: 12.0,
      low: 9.0,
      close: 11.0,
      volume: 42.5,
    });
    expect(parsed.value[1]?.openTime).toBe(1_700_002_800_000);
  });

  it('a_month_closes_when_the_next_calendar_month_opens', () => {
    // 2026-02-01 00:00 UTC.
    const row = ['1769904000000', '1', '2', '0.5', '1.5', '3', '4'];
    const parsed = parseBybitKlineRow(row, '1M');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.closeTime).toBe(1_772_323_200_000 - 1);
  });

  it('a_refusal_is_bybits_message_and_the_limits_are_rate_limits', () => {
    const unknown = '{"retCode":10001,"retMsg":"Not supported symbols","result":{}}';
    expect(parseBybitCandles(unknown, '1h')).toEqual({
      ok: false,
      error: otherError('bybit', 'Bybit: Not supported symbols'),
    });
    for (const code of [10_006, 10_018]) {
      const limited = `{"retCode":${code},"retMsg":"Too many visits!","result":{}}`;
      const result = parseBybitCandles(limited, '1h');
      expect(result.ok, String(code)).toBe(false);
      if (!result.ok) {
        expect(result.error.kind, `${code}: ${result.error.message}`).toBe('rate_limited');
      }
    }
    expect(parseBybitCandles('not json', '1h').ok).toBe(false);
    expect(parseBybitCandles('{"retCode":0,"result":{}}', '1h').ok).toBe(false);
    expect(parseBybitCandles('{"result":{"list":[]}}', '1h').ok).toBe(false);
    const badField = '{"retCode":0,"result":{"list":[["1700000000000","x","1","1","1","1","1"]]}}';
    expect(parseBybitCandles(badField, '1h').ok).toBe(false);
  });

  it('the_catalog_keeps_only_trading_markets_and_follows_its_cursor', () => {
    const body = `{"retCode":0,"result":{"category":"spot","nextPageCursor":"page2","list":[
      {"symbol":"BTCUSDT","baseCoin":"BTC","quoteCoin":"USDT","status":"Trading"},
      {"symbol":"OLDUSDT","baseCoin":"OLD","quoteCoin":"USDT","status":"Closed"},
      {"symbol":"NOQUOTE","baseCoin":"X","quoteCoin":"","status":"Trading"}
    ]}}`;
    const parsed = parseBybitInstruments(body);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.listings).toHaveLength(1);
    expect(parsed.value.listings[0]).toEqual({
      market: { source: 'bybit', symbol: 'BTCUSDT' },
      symbol: 'BTCUSDT',
      base: 'BTC',
      quote: 'USDT',
      kind: 'spot',
    });
    expect(SearchResult.parse(parsed.value.listings[0])).toEqual(parsed.value.listings[0]);
    expect(parsed.value.nextCursor).toBe('page2');

    const last = '{"retCode":0,"result":{"nextPageCursor":"","list":[]}}';
    const lastParsed = parseBybitInstruments(last);
    expect(lastParsed.ok).toBe(true);
    if (lastParsed.ok) {
      expect(lastParsed.value.nextCursor).toBeUndefined();
    }
    expect(parseBybitInstruments('not json').ok).toBe(false);
  });
});

describe('bybit live kline stream (ported from service/market/live/bybit.rs)', () => {
  it('drops candle and ticker topics in requests within the spot argument limit', () => {
    const markets = Array.from({ length: 11 }, (_, i) => ({ symbol: `COIN${i}USDT` }));
    const candles = markets.map((sub) => ({ ...sub, base: '1m' as const }));
    const decode = (frame: string | Uint8Array) => JSON.parse(String(frame));
    expect(BYBIT_CANDLE_STREAM_SPEC.unsubscribeFrames?.(candles).map(decode)).toEqual(
      markets.map(({ symbol }) => ({ op: 'unsubscribe', args: [`kline.1.${symbol}`] })),
    );
    expect(BYBIT_QUOTE_STREAM_SPEC.unsubscribeFrames?.(markets).map(decode)).toEqual(
      markets.map(({ symbol }) => ({ op: 'unsubscribe', args: [`tickers.${symbol}`] })),
    );
  });

  it('every_market_is_its_own_subscribe_request_for_the_interval_of_the_base_candle', () => {
    const subs = [
      { symbol: 'btc/usdt', base: '1D' },
      { symbol: 'ETHUSDT', base: '1D' },
    ] as const;
    expect(BYBIT_CANDLE_STREAM_SPEC.url(subs)).toBe('wss://stream.bybit.com/v5/public/spot');
    const messages = BYBIT_CANDLE_STREAM_SPEC.subscribeFrames(subs).map((frame) => {
      expect(typeof frame).toBe('string');
      return JSON.parse(frame as string);
    });
    expect(messages).toEqual([
      { op: 'subscribe', args: ['kline.D.BTCUSDT'] },
      { op: 'subscribe', args: ['kline.D.ETHUSDT'] },
    ]);

    const hours = BYBIT_CANDLE_STREAM_SPEC.subscribeFrames([{ symbol: 'BTCUSDT', base: '4h' }]);
    expect(hours[0]).toContain('kline.240.BTCUSDT');
  });

  it('a_length_bybit_has_no_interval_for_has_no_session', () => {
    const eightHours = mustParseTimeframe('8h');
    const threeMonths = mustParseTimeframe('3M');
    expect(bybitCandleTopic({ symbol: 'BTCUSDT', base: eightHours })).toBeUndefined();
    expect(bybitCandleTopic({ symbol: 'BTCUSDT', base: threeMonths })).toBeUndefined();
    expect(
      BYBIT_CANDLE_STREAM_SPEC.subscribeFrames([
        { symbol: 'BTCUSDT', base: eightHours },
        { symbol: 'BTCUSDT', base: threeMonths },
      ]),
    ).toEqual([]);
  });

  it('parses_a_push_whichever_its_type', () => {
    for (const kind of ['snapshot', 'delta']) {
      const text = `{"type":"${kind}","topic":"kline.60.ETHUSDT","data":[{"start":1794913200000,"end":1794916799999,"interval":"60","open":"1788.99","close":"1796.76","high":"1797.44","low":"1786.76","volume":"929.60082","turnover":"1666024.34","confirm":false,"timestamp":1794913916197}],"ts":1794913916197}`;
      const parsed = parseBybitKlineFrame(text);
      expect(parsed).toHaveLength(1);
      expect(parsed[0]).toEqual({
        symbol: 'ETHUSDT',
        base: '1h',
        candle: {
          openTime: 1_794_913_200_000,
          closeTime: 1_794_916_799_999,
          open: 1788.99,
          high: 1797.44,
          low: 1786.76,
          close: 1796.76,
          volume: 929.60082,
        },
      });
    }
  });

  it('acknowledgements_pongs_errors_and_other_topics_are_not_candles', () => {
    for (const ignored of [
      '{"success":true,"ret_msg":"subscribe","conn_id":"a","op":"subscribe"}',
      '{"success":true,"ret_msg":"pong","conn_id":"a","op":"ping"}',
      '{"success":false,"ret_msg":"Invalid symbol :[kline.1.NOPEUSDT]","op":"subscribe"}',
      '{"topic":"tickers.BTCUSDT","ts":1,"type":"snapshot","data":{"symbol":"BTCUSDT"}}',
      '{"topic":"kline.1.BTCUSDT","data":[]}',
      '{"topic":"kline.1.BTCUSDT","data":[{"start":1,"end":2,"open":"x"}]}',
      'not json',
    ]) {
      expect(parseBybitKlineFrame(ignored), ignored).toEqual([]);
    }
    expect(parseBybitKlineFrame(new Uint8Array([1, 2, 3]))).toEqual([]);
  });
});

describe('bybit quote stream (ported from service/watchlist_quotes/quote_stream/bybit.rs)', () => {
  it('every_product_is_its_own_subscribe_request', () => {
    const subs = [{ symbol: 'BTCUSDT' }, { symbol: 'ETHUSDC' }] as const;
    expect(BYBIT_QUOTE_STREAM_SPEC.url(subs)).toBe('wss://stream.bybit.com/v5/public/spot');
    const messages = BYBIT_QUOTE_STREAM_SPEC.subscribeFrames(subs).map((frame) => {
      expect(typeof frame).toBe('string');
      return JSON.parse(frame as string);
    });
    expect(messages).toEqual([
      { op: 'subscribe', args: ['tickers.BTCUSDT'] },
      { op: 'subscribe', args: ['tickers.ETHUSDC'] },
    ]);
  });

  it('parses_a_ticker_with_the_price_a_day_ago_and_ignores_the_rest', () => {
    const text =
      '{"topic":"tickers.BTCUSDT","ts":1794913918523,"type":"snapshot","cs":1,"data":{"symbol":"BTCUSDT","lastPrice":"64303.3","highPrice24h":"65691.2","lowPrice24h":"63906.1","prevPrice24h":"64675.6","volume24h":"12400.5","turnover24h":"801846107.8","price24hPcnt":"-0.0058","usdIndexPrice":"64231.4"}}';
    const ticks = parseBybitQuoteFrame(text);
    expect(ticks).toHaveLength(1);
    expect(ticks[0]).toEqual({
      symbol: 'BTCUSDT',
      quote: {
        price: 64_303.3,
        referencePrice: 64_675.6,
        volume24h: 801_846_107.8,
        volumeUnit: 'quote',
        time: 1_794_913_918_523,
      },
    });

    for (const ignored of [
      '{"success":true,"ret_msg":"subscribe","op":"subscribe"}',
      '{"success":true,"ret_msg":"pong","op":"ping"}',
      '{"topic":"kline.1.BTCUSDT","data":[]}',
      '{"topic":"tickers.BTCUSDT","data":{"symbol":"BTCUSDT","lastPrice":"0"}}',
      '{"topic":"tickers.BTCUSDT","data":[]}',
      'not json',
    ]) {
      expect(parseBybitQuoteFrame(ignored), ignored).toEqual([]);
    }
    expect(parseBybitQuoteFrame(new Uint8Array([1, 2, 3]))).toEqual([]);
  });
});

describe('bybit REST quotes (ported from service/watchlist_quotes/provider.rs)', () => {
  it('bybit_answers_every_spot_market_with_the_real_24h_reference', () => {
    const body = `{"retCode":0,"retMsg":"OK","result":{"category":"spot","list":[
      {"symbol":"BTCUSDT","lastPrice":"64298.1","prevPrice24h":"64675.6","volume24h":"12398.7","turnover24h":"801728667.2"},
      {"symbol":"ETHBTC","lastPrice":"0.05","prevPrice24h":"0.049","volume24h":"2000","turnover24h":"100"},
      {"symbol":"DEADUSDT","lastPrice":"0","prevPrice24h":"1","volume24h":"1","turnover24h":"1"}
    ]},"time":1}`;
    const parsed = parseBybitQuotes(body, ['BTCUSDT', 'ETHBTC', 'DEADUSDT', 'MISSINGUSDT']);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const quotes = parsed.value;
    expect(quotes.size).toBe(2);

    expect(quotes.get('BTCUSDT')).toEqual({
      price: 64_298.1,
      referencePrice: 64_675.6,
      volume24h: 801_728_667.2,
      volumeUnit: 'quote',
    });
    // A pair quoted in a coin reports the units traded.
    expect(quotes.get('ETHBTC')).toEqual({
      price: 0.05,
      referencePrice: 0.049,
      volume24h: 2_000.0,
      volumeUnit: 'base',
    });
  });

  it('bybit_reports_its_own_refusals', () => {
    const refused = (code: number) => {
      const result = parseBybitQuotes(`{"retCode":${code},"retMsg":"No"}`, []);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected error');
      return result.error;
    };
    expect(refused(10_006).kind).toBe('rate_limited');
    expect(refused(10_018).kind).toBe('rate_limited');
    expect(refused(10_001)).toEqual(otherError('bybit', 'Bybit error: No'));
    expect(parseBybitQuotes('not json', []).ok).toBe(false);
    expect(parseBybitQuotes('{"retCode":0}', []).ok).toBe(false);

    const blocked = classifyBybitStatus(403);
    expect(blocked.kind).toBe('region_blocked');
    expect(blocked.message).toContain('not available in every country');

    expect(classifyBybitStatus(429, 10_000)).toEqual({
      kind: 'rate_limited',
      source: 'bybit',
      message: 'Network error: HTTP 429',
      retryAfterMs: 10_000,
    });
  });
});

describe('BybitProvider with fake fetch', () => {
  it('exposes Bybit metadata, natives, limits, keepalive and both stream specs', () => {
    const provider = createBybitProvider();
    expect(provider.source).toBe('bybit');
    expect(provider.natives).toEqual(BYBIT_NATIVES);
    expect(provider.natives).toHaveLength(13);
    expect(provider.limits).toEqual(BYBIT_LIMITS);
    expect(provider.quotes.maxSymbols).toBe(BYBIT_MAX_QUOTE_SYMBOLS);
    expect(provider.markets.kind).toBe('listed');

    expect(provider.candleStream.keepalive).toEqual(BYBIT_KEEPALIVE);
    expect(provider.candleStream.maxSilenceMs).toBe(BYBIT_STREAM_MAX_SILENCE_MS);
    expect(provider.candleStream.maxTopicsPerConnection).toBe(BYBIT_MAX_TOPICS_PER_CONNECTION);
    expect(provider.quoteStream.keepalive).toEqual(BYBIT_KEEPALIVE);
    expect(provider.quoteStream.maxSilenceMs).toBe(BYBIT_STREAM_MAX_SILENCE_MS);
    expect(provider.quoteStream.maxTopicsPerConnection).toBe(BYBIT_MAX_TOPICS_PER_CONNECTION);
  });

  it('fetches native candles in one request, reverses newest-first rows and retries once on 503', async () => {
    const clock = new ManualClock(1_700_010_000_000);
    const urls: string[] = [];
    let attempt = 0;
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      attempt += 1;
      if (attempt === 1) {
        return new Response('unavailable', { status: 503 });
      }
      // Newest first, as Bybit answers.
      const body = klineEnvelope([
        klineRow(1_700_002_800_000, 12),
        klineRow(1_699_999_200_000, 11),
      ]);
      return new Response(body, { status: 200 });
    };

    const provider = createBybitProvider({ clock, fetch, random: () => 0 });
    const pending = provider.fetchCandles(
      { symbol: 'btc/usdt', timeframe: '1h', limit: 2 },
      { lane: 'interactive' },
    );
    await clock.advance(1_000);
    const result = await pending;

    expect(urls).toEqual([
      'https://api.bybit.com/v5/market/kline?category=spot&symbol=BTCUSDT&interval=60&limit=2',
      'https://api.bybit.com/v5/market/kline?category=spot&symbol=BTCUSDT&interval=60&limit=2',
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(2);
    expect(result.value[0]?.openTime).toBe(1_699_999_200_000);
    expect(result.value[0]?.closeTime).toBe(1_700_002_799_999);
    expect(result.value[0]?.close).toBe(11);
    expect(result.value[1]?.openTime).toBe(1_700_002_800_000);
    expect(result.value[1]?.close).toBe(12);
  });

  it('returns empty array for non-positive limit or empty range without calling fetch', async () => {
    let calls = 0;
    const fetch: FetchLike = async () => {
      calls += 1;
      return new Response(klineEnvelope([]), { status: 200 });
    };
    const provider = createBybitProvider({ fetch, clock: new ManualClock(0) });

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

  it('folds a non-native timeframe fitting in one page (22m tail refresh)', async () => {
    const origin = Date.UTC(2024, 0, 1, 0, 0, 0);
    const minuteMs = 60_000;
    const urls: string[] = [];
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      // 4 bars of 22m need (4 + 1) * 22 = 110 one-minute candles, returned newest first.
      const rows: string[][] = [];
      for (let i = 109; i >= 0; i -= 1) {
        rows.push(klineRow(origin + i * minuteMs, 100 + i));
      }
      return new Response(klineEnvelope(rows), { status: 200 });
    };

    const provider = createBybitProvider({
      fetch,
      clock: new ManualClock(origin + 110 * minuteMs),
    });
    const result = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '22m', limit: 4 },
      { lane: 'interactive' },
    );

    expect(urls).toEqual([
      'https://api.bybit.com/v5/market/kline?category=spot&symbol=BTCUSDT&interval=1&limit=110',
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(4);
    expect(result.value[0]?.openTime).toBe(origin + 22 * minuteMs);
    expect(result.value[0]?.volume).toBe(22);
    expect(result.value[3]?.openTime).toBe(origin + 88 * minuteMs);
    expect(result.value[3]?.close).toBe(209);
  });

  it('pages a large folded fetchCandles backwards using end = after - 1 across 12 pages', async () => {
    const origin = Date.UTC(2024, 0, 1, 0, 0, 0);
    const minuteMs = 60_000;
    // 500 bars of 22m -> 501 * 22 = 11,022 1m candles -> 12 pages (11 x 1000 + 1 x 22).
    const totalMinutes = 12_000;
    const nowMs = origin + totalMinutes * minuteMs;
    const clock = new ManualClock(nowMs);
    const seenLimits: number[] = [];
    const seenEnds: number[] = [];

    const fetch: FetchLike = async (rawUrl) => {
      const parsed = new URL(rawUrl);
      const limit = Number(parsed.searchParams.get('limit'));
      const end = Number(parsed.searchParams.get('end'));
      expect(parsed.searchParams.get('interval')).toBe('1');
      seenLimits.push(limit);
      seenEnds.push(end);

      // Bybit `end` is inclusive of the candle opening at `end`; return up to `limit` newest-first.
      const lastOpen = Math.floor(Math.min(end, nowMs - minuteMs) / minuteMs) * minuteMs;
      const rows: string[][] = [];
      for (let i = 0; i < limit; i += 1) {
        const openTime = lastOpen - i * minuteMs;
        if (openTime < origin) break;
        rows.push(klineRow(openTime, 100));
      }
      return new Response(klineEnvelope(rows), { status: 200 });
    };

    const provider = createBybitProvider({ clock, fetch });
    const result = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '22m', limit: 500 },
      { lane: 'interactive' },
    );

    expect(seenLimits).toHaveLength(12);
    expect(seenLimits.slice(0, 11)).toEqual(Array(11).fill(1_000));
    expect(seenLimits[11]).toBe(22);
    // First page asks for `end = (nowMs + 1) - 1 = nowMs`; each subsequent page steps back.
    expect(seenEnds[0]).toBe(nowMs);
    for (let i = 1; i < seenEnds.length; i += 1) {
      expect(seenEnds[i]).toBeLessThan(seenEnds[i - 1] ?? -1);
    }

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(500);
    for (let i = 1; i < result.value.length; i += 1) {
      expect(result.value[i - 1]?.openTime).toBeLessThan(result.value[i]?.openTime ?? -1);
    }
  });

  it('pages fetchCandlesRange backwards, stops at start of history and propagates errors', async () => {
    const origin = Date.UTC(2024, 0, 1, 0, 0, 0);
    const hourMs = 3_600_000;
    // Only 1,250 hourly candles exist starting at `origin`, while caller asks for 2,500.
    let calls = 0;
    const fetch: FetchLike = async (rawUrl) => {
      calls += 1;
      const parsed = new URL(rawUrl);
      const limit = Number(parsed.searchParams.get('limit'));
      const end = Number(parsed.searchParams.get('end'));
      const lastOpen = Math.floor(end / hourMs) * hourMs;
      const rows: string[][] = [];
      for (let i = 0; i < limit; i += 1) {
        const openTime = lastOpen - i * hourMs;
        if (openTime < origin) break;
        rows.push(klineRow(openTime, (openTime - origin) / hourMs));
      }
      return new Response(klineEnvelope(rows), { status: 200 });
    };

    const provider = createBybitProvider({
      fetch,
      clock: new ManualClock(origin + 1_250 * hourMs),
    });
    const result = await provider.fetchCandlesRange(
      {
        symbol: 'eth-usdt',
        timeframe: '1h',
        startMs: origin - 1_000 * hourMs,
        endMs: origin + 1_250 * hourMs,
        max: 2_500,
      },
      { lane: 'background' },
    );

    // Page 1 returns 1,000 rows; page 2 returns 250 (< 1,000), marking start of history.
    expect(calls).toBe(2);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(1_250);
    expect(result.value[0]?.openTime).toBe(origin);
    expect(result.value.at(-1)?.openTime).toBe(origin + 1_249 * hourMs);

    // Propagates typed errors from a failed page.
    const failing = createBybitProvider({
      fetch: async () => new Response('forbidden', { status: 403 }),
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

  it('classifies HTTP 403, HTTP 429, and HTTP 200 retCodes on klines', async () => {
    const clock = new ManualClock(0);
    const responses: Array<() => Response> = [
      () => new Response('geo blocked', { status: 403 }),
      () => new Response('', { status: 429, headers: { 'Retry-After': '2' } }),
      () => new Response('', { status: 429, headers: { 'Retry-After': '9' } }),
      () =>
        new Response('{"retCode":10006,"retMsg":"Too many visits!","result":{}}', { status: 200 }),
      () =>
        new Response('{"retCode":10018,"retMsg":"exceed the IP rate limit","result":{}}', {
          status: 200,
        }),
      () =>
        new Response('{"retCode":10001,"retMsg":"Not supported symbols","result":{}}', {
          status: 200,
        }),
    ];
    let index = 0;
    const fetch: FetchLike = async () => {
      const next = responses[index];
      index += 1;
      if (next === undefined) throw new Error('unexpected call');
      return next();
    };

    const provider = createBybitProvider({ clock, fetch });

    // HTTP 403 is region_blocked and does not retry.
    const r403 = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '1h', limit: 10 },
      { lane: 'interactive' },
    );
    expect(r403.ok).toBe(false);
    if (!r403.ok) expect(r403.error.kind).toBe('region_blocked');

    // HTTP 429 retries once under transient retry, then returns rate_limited with Retry-After.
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
        source: 'bybit',
        message: 'Network error: HTTP 429',
        retryAfterMs: 9_000,
      },
    });

    // retCode 10006 and 10018 in HTTP 200 bodies map to rate_limited.
    for (const _ of [10_006, 10_018]) {
      const limited = await provider.fetchCandles(
        { symbol: 'BTCUSDT', timeframe: '1h', limit: 10 },
        { lane: 'interactive' },
      );
      expect(limited.ok).toBe(false);
      if (!limited.ok) expect(limited.error.kind).toBe('rate_limited');
    }

    // retCode 10001 maps to other with Bybit's message.
    const refused = await provider.fetchCandles(
      { symbol: 'NOPEUSDT', timeframe: '1h', limit: 10 },
      { lane: 'interactive' },
    );
    expect(refused).toEqual({
      ok: false,
      error: otherError('bybit', 'Bybit: Not supported symbols'),
    });
  });

  it('lists trading spot markets across cursor pages and classifies catalog errors', async () => {
    const urls: string[] = [];
    let call = 0;
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      call += 1;
      if (call === 1) {
        return new Response(
          JSON.stringify({
            retCode: 0,
            result: {
              category: 'spot',
              nextPageCursor: 'cursor 2',
              list: [
                { symbol: 'BTCUSDT', baseCoin: 'BTC', quoteCoin: 'USDT', status: 'Trading' },
                { symbol: 'OLDUSDT', baseCoin: 'OLD', quoteCoin: 'USDT', status: 'Closed' },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (call === 2) {
        return new Response(
          JSON.stringify({
            retCode: 0,
            result: {
              category: 'spot',
              nextPageCursor: '',
              list: [{ symbol: 'ETHUSDC', baseCoin: 'ETH', quoteCoin: 'USDC', status: 'Trading' }],
            },
          }),
          { status: 200 },
        );
      }
      return new Response('forbidden', { status: 403 });
    };

    const provider = createBybitProvider({ fetch, clock: new ManualClock(0) });
    expect(provider.markets.kind).toBe('listed');
    if (provider.markets.kind !== 'listed') return;

    const ok = await provider.markets.list({ lane: 'background' });
    expect(urls.slice(0, 2)).toEqual([
      'https://api.bybit.com/v5/market/instruments-info?category=spot&limit=1000',
      'https://api.bybit.com/v5/market/instruments-info?category=spot&limit=1000&cursor=cursor%202',
    ]);
    expect(ok).toEqual({
      ok: true,
      value: [
        {
          market: { source: 'bybit', symbol: 'BTCUSDT' },
          symbol: 'BTCUSDT',
          base: 'BTC',
          quote: 'USDT',
          kind: 'spot',
        },
        {
          market: { source: 'bybit', symbol: 'ETHUSDC' },
          symbol: 'ETHUSDC',
          base: 'ETH',
          quote: 'USDC',
          kind: 'spot',
        },
      ],
    });

    const blocked = await provider.markets.list({ lane: 'background' });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.kind).toBe('region_blocked');
  });

  it('fetches REST spot quotes without retrying, preserves caller casing and maps errors', async () => {
    const urls: string[] = [];
    let call = 0;
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      call += 1;
      if (call === 1) {
        return new Response(
          JSON.stringify({
            retCode: 0,
            retMsg: 'OK',
            result: {
              category: 'spot',
              list: [
                {
                  symbol: 'BTCUSDT',
                  lastPrice: '64298.1',
                  prevPrice24h: '64675.6',
                  volume24h: '12398.7',
                  turnover24h: '801728667.2',
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (call === 2) {
        return new Response('', { status: 429, headers: { 'Retry-After': '15' } });
      }
      if (call === 3) {
        return new Response('forbidden', { status: 403 });
      }
      return new Response('{"retCode":10006,"retMsg":"Too many visits!"}', { status: 200 });
    };

    const provider = createBybitProvider({ fetch, clock: new ManualClock(0) });

    // Empty request skips the network.
    expect(await provider.quotes.fetch([], { lane: 'interactive' })).toEqual({
      ok: true,
      value: { quotes: new Map(), rejected: [], failed: [] },
    });
    expect(urls).toHaveLength(0);

    const ok = await provider.quotes.fetch(['btcusdt', 'MISSINGUSDT'], { lane: 'interactive' });
    expect(urls[0]).toBe('https://api.bybit.com/v5/market/tickers?category=spot');
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.quotes.size).toBe(1);
      expect(ok.value.quotes.get('btcusdt')).toEqual({
        price: 64_298.1,
        referencePrice: 64_675.6,
        volume24h: 801_728_667.2,
        volumeUnit: 'quote',
      });
      expect(ok.value.rejected).toEqual([]);
      expect(ok.value.failed).toEqual([]);
    }

    // Quotes must not retry on HTTP 429 (`retry: 'never'`).
    const limited = await provider.quotes.fetch(['BTCUSDT'], { lane: 'interactive' });
    expect(limited).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'bybit',
        message: 'Network error: HTTP 429',
        retryAfterMs: 15_000,
      },
    });

    const blocked = await provider.quotes.fetch(['BTCUSDT'], { lane: 'interactive' });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.kind).toBe('region_blocked');

    const retLimited = await provider.quotes.fetch(['BTCUSDT'], { lane: 'interactive' });
    expect(retLimited.ok).toBe(false);
    if (!retLimited.ok) expect(retLimited.error.kind).toBe('rate_limited');
    expect(call).toBe(4);
  });

  it('enforces priority lanes on the shared limiter and rejects on AbortSignal', async () => {
    const clock = new ManualClock(0);
    const limiter = createSpacingLimiter(100, clock);
    const order: string[] = [];
    const fetch: FetchLike = async (url) => {
      const symbol = new URL(url).searchParams.get('symbol') ?? '';
      order.push(symbol);
      return new Response(klineEnvelope([]), { status: 200 });
    };

    const provider = createBybitProvider({ clock, limiter, fetch });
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

describe.skipIf(process.env.MD_LIVE_TESTS !== '1')('Bybit live smoke test', () => {
  it('live_bybit_serves_candles_pairs_and_every_native', async () => {
    const provider = createBybitProvider();

    expect(provider.markets.kind).toBe('listed');
    if (provider.markets.kind === 'listed') {
      const listings = await provider.markets.list({ lane: 'background' });
      expect(listings.ok).toBe(true);
      if (listings.ok) {
        const btc = listings.value.find((entry) => entry.symbol === 'BTCUSDT');
        expect(btc?.quote).toBe('USDT');
      }
    }

    for (const native of BYBIT_NATIVES) {
      // More than one page of the shortest bars, so paging is exercised.
      const wanted = native === '1m' ? 1_500 : 350;
      const candles = await provider.fetchCandles(
        { symbol: 'BTCUSDT', timeframe: native, limit: wanted },
        { lane: 'interactive' },
      );
      expect(candles.ok, native).toBe(true);
      if (!candles.ok) continue;
      // Weeks and months reach back only to the market's listing.
      if (compareTimeframes(native, '1W') >= 0) {
        expect(candles.value.length, native).toBeGreaterThan(30);
      } else {
        expect(candles.value.length, native).toBe(wanted);
      }
      for (let i = 1; i < candles.value.length; i += 1) {
        expect(candles.value[i - 1]?.openTime, native).toBeLessThan(
          candles.value[i]?.openTime ?? -1,
        );
      }
    }

    // A 22-minute chart of 500 candles is eleven thousand one-minute ones: 12 pages.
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

    const unknown = await provider.fetchCandles(
      { symbol: 'NOPEUSDT', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.error.message).toBe('Bybit: Not supported symbols');
    }
  });
});
