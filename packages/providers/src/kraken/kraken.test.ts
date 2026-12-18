// Ported from DegenView src/service/market/kraken.rs, src/service/market/live/kraken.rs,
// src/service/watchlist_quotes/quote_stream/kraken.rs and src/service/watchlist_quotes/provider.rs
// (GPL-3.0-only).
import { baseCount, shapeAnswer } from '@md/core/market/bucket';
import { parseTimeframe } from '@md/core/market/timeframe';
import type { Candle } from '@md/protocol/base';
import { SearchResult } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import { otherError, statusError, unknownMarketError } from '../provider/index.ts';
import { type FetchLike, ManualClock, planForSource } from '../shared/index.ts';
import {
  classifyKrakenStatus,
  createKrakenProvider,
  KRAKEN_BARS,
  KRAKEN_CANDLE_STREAM_SPEC,
  KRAKEN_LIMITS,
  KRAKEN_MAX_QUOTE_SYMBOLS,
  KRAKEN_MAX_TOPICS_PER_CONNECTION,
  KRAKEN_NATIVES,
  KRAKEN_QUOTE_STREAM_SPEC,
  KRAKEN_STREAM_MAX_SILENCE_MS,
  KRAKEN_STREAM_URL,
  krakenInterval,
  krakenPair,
  krakenTickerUrl,
  krakenWindow,
  newestCandles,
  parseKrakenKlineFrame,
  parseKrakenOhlc,
  parseKrakenPairs,
  parseKrakenQuoteFrame,
  parseKrakenQuotes,
} from './index.ts';

/** Matches DegenView's `service::cache::TAIL_LIMIT` (4 candles). */
const TAIL_LIMIT = 4;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** 2026-11-17 00:00 UTC (`kraken.rs::TODAY`). */
const TODAY = 1_794_873_600_000;

const OHLC = `{"error":[],"result":{"BTC/USD":[
  [1699999200,"10.0","12.0","9.0","11.0","10.5","42.5",7],
  [1700002800,"11.0","13.0","10.0","12.0","11.5","5.5",3]
],"last":1699999200}}`;

function baseOf(timeframe: string): readonly [number, number] {
  const parsed = parseTimeframe(timeframe);
  if (!parsed.ok) throw new Error(`invalid timeframe: ${timeframe}`);
  const planned = planForSource('kraken', parsed.value);
  if (!planned.ok) throw new Error(planned.error.message);
  const minutes = krakenInterval(planned.value.base);
  if (minutes === undefined) throw new Error(`non-native base: ${planned.value.base}`);
  return [minutes, baseCount(planned.value, 500)];
}

/** `count` daily candles of volume 1 with the last one opening at `lastOpen` (`kraken.rs::days`). */
function days(count: number, lastOpen: number): Candle[] {
  const out: Candle[] = [];
  for (let back = count - 1; back >= 0; back -= 1) {
    const openTime = lastOpen - back * DAY_MS;
    out.push({
      openTime,
      closeTime: openTime + DAY_MS - 1,
      open: 1.0,
      high: 1.0,
      low: 1.0,
      close: 1.0,
      volume: 1.0,
    });
  }
  return out;
}

function ohlcRow(openSec: number, close = 11): unknown[] {
  return [openSec, '10.0', '12.0', '9.0', String(close), '10.5', '1.0', 2];
}

describe('kraken REST parsers and planning (ported from service/market/kraken.rs)', () => {
  it('every_native_has_its_interval_in_minutes_and_nothing_else_does', () => {
    const minutes = KRAKEN_NATIVES.map((native) => {
      const iv = krakenInterval(native);
      expect(iv).toBeDefined();
      return iv;
    });
    expect(minutes).toEqual([1, 5, 15, 30, 60, 240, 1440]);
    for (const other of ['2m', '3m', '2h', '8h', '1W', '1M', '1Y']) {
      const parsed = parseTimeframe(other);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(krakenInterval(parsed.value)).toBeUndefined();
      }
    }
  });

  it('other_lengths_fold_the_coarsest_native_that_nests', () => {
    // A request for 500 candles also asks for the one the start cuts.
    expect(baseOf('1h')).toEqual([60, 500]);
    expect(baseOf('22m')).toEqual([1, 501 * 22]);
    expect(baseOf('3h')).toEqual([60, 501 * 3]);
    expect(baseOf('12h')).toEqual([240, 501 * 3]);
    // Kraken's own week starts on a Thursday and its month is not offered.
    expect(baseOf('1W')).toEqual([1440, 501 * 7]);
    expect(baseOf('1M')).toEqual([1440, 501 * 31]);
  });

  it('a_request_is_capped_at_the_candles_kraken_answers_with', () => {
    const planned = planForSource('kraken', '1W');
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(Math.min(baseCount(planned.value, 500), KRAKEN_BARS)).toBe(KRAKEN_BARS);
    // A tail refresh stays small.
    expect(baseCount(planned.value, TAIL_LIMIT)).toBeLessThan(KRAKEN_BARS);
  });

  it('symbols_are_krakens_common_names', () => {
    expect(krakenPair('btc/usd')).toBe('BTC/USD');
    expect(krakenPair('XBT/USD')).toBe('BTC/USD');
    expect(krakenPair('xdg-eur')).toBe('DOGE/EUR');
    expect(krakenPair('sol')).toBe('SOL/USD');
  });

  it('rows_are_candles_with_the_close_of_their_bucket_and_the_last_key_is_not_a_pair', () => {
    const result = parseKrakenOhlc(OHLC, '1h');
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
    expect(result.value[1]?.openTime).toBe(1_700_002_800_000);
  });

  it('a_refusal_is_krakens_message_and_a_rate_limit_is_one', () => {
    const unknown = '{"error":["EQuery:Unknown asset pair"]}';
    expect(parseKrakenOhlc(unknown, '1h')).toEqual({
      ok: false,
      error: unknownMarketError('kraken', 'Kraken: Unknown asset pair'),
    });
    for (const code of [
      'EAPI:Rate limit exceeded',
      'EGeneral:Too many requests',
      'EService:Throttled: 1700000000',
      'EGeneral:Temporary lockout',
    ]) {
      const limited = `{"error":["${code}"]}`;
      const result = parseKrakenOhlc(limited, '1h');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.kind).toBe('rate_limited');
      }
    }
    expect(parseKrakenOhlc('not json', '1h').ok).toBe(false);
    expect(parseKrakenOhlc('{"error":[]}', '1h').ok).toBe(false);
    expect(parseKrakenOhlc('{"error":[],"result":{"last":1}}', '1h').ok).toBe(false);
    const badField = '{"error":[],"result":{"BTC/USD":[[1699999200,"x","1","1","1","1","1",1]]}}';
    expect(parseKrakenOhlc(badField, '1h').ok).toBe(false);
  });

  it('the_first_older_page_brings_the_rest_of_the_candles_kraken_holds', () => {
    // 721 hourly candles: the chart showed the newest 500, the page before them is the rest.
    const planned = planForSource('kraken', '1h');
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    const rows: Candle[] = Array.from({ length: 721 }, (_, index) => ({
      openTime: index * HOUR_MS,
      closeTime: index * HOUR_MS + HOUR_MS - 1,
      open: 1.0,
      high: 1.0,
      low: 1.0,
      close: 1.0,
      volume: 1.0,
    }));
    const end = rows[721 - 500]?.openTime ?? 0;
    const page = krakenWindow(planned.value, rows, 0, end, 1_000);
    expect(page).toHaveLength(221);
    expect(page[0]?.openTime).toBe(0);
    expect(page.at(-1)?.openTime).toBe(end - HOUR_MS);
  });

  it('an_older_page_of_a_fold_does_not_bring_back_the_fragment_the_window_cut', () => {
    // Kraken's 720 days begin mid-week: the first weekly candle the chart showed is the first
    // whole one, and what lies before it is only that fragment, which is not a week.
    const planned = planForSource('kraken', '1W');
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    const rows = days(721, TODAY);
    const shown = shapeAnswer(planned.value, newestCandles(rows, 720), 720, 500);
    const end = shown[0]?.openTime ?? 0;
    expect(krakenWindow(planned.value, rows, 0, end, 1_000)).toEqual([]);
  });

  it('a_market_that_began_inside_the_window_keeps_its_first_partial_week', () => {
    const planned = planForSource('kraken', '1W');
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    // Ten days of history that start on a Wednesday: the first week genuinely began then.
    const rows = days(10, TODAY);
    const weeks = krakenWindow(planned.value, rows, 0, TODAY + DAY_MS, 500);
    expect(weeks[0]).toBeDefined();
    expect((weeks[0]?.volume ?? 7) < 7.0).toBe(true);
  });

  it('a_range_keeps_the_candles_that_open_in_it', () => {
    const parsed = parseKrakenOhlc(OHLC, '1h');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const inside = parsed.value.filter((candle) => candle.openTime >= 1_700_000_000_000);
    expect(inside).toHaveLength(1);
    expect(newestCandles(parsed.value, 1)[0]?.openTime).toBe(1_700_002_800_000);
  });

  it('the_catalog_keeps_only_online_markets_under_their_common_names', () => {
    const body = `{"error":[],"result":{
      "XXBTZUSD":{"wsname":"XBT/USD","status":"online"},
      "XDGUSD":{"wsname":"XDG/USD","status":"online"},
      "OLDUSD":{"wsname":"OLD/USD","status":"cancel_only"},
      "NOWS":{"status":"online"}
    }}`;
    const result = parseKrakenPairs(body);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const listing of result.value) {
      expect(SearchResult.parse(listing)).toEqual(listing);
    }
    const ids = result.value.map((pair) => `${pair.symbol} ${pair.base} ${pair.quote}`).sort();
    expect(ids).toEqual(['BTC/USD BTC USD', 'DOGE/USD DOGE USD']);
    expect(parseKrakenPairs('not json').ok).toBe(false);
  });

  it('classifies fiat-fiat Kraken pairs as forex while keeping crypto pairs as default spot', () => {
    const body = `{"error":[],"result":{
      "ZEURZUSD":{"wsname":"EUR/USD","status":"online"},
      "ZGBPZUSD":{"wsname":"GBP/USD","status":"online"},
      "ZUSDZJPY":{"wsname":"USD/JPY","status":"online"},
      "XXBTZUSD":{"wsname":"XBT/USD","status":"online"},
      "USDTZUSD":{"wsname":"USDT/USD","status":"online"}
    }}`;
    const result = parseKrakenPairs(body);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const bySymbol = new Map(result.value.map((entry) => [entry.symbol, entry]));
    expect(bySymbol.get('EUR/USD')).toMatchObject({
      assetClass: 'forex',
      currency: 'USD',
      trades24_7: true,
    });
    expect(bySymbol.get('GBP/USD')?.assetClass).toBe('forex');
    expect(bySymbol.get('USD/JPY')?.assetClass).toBe('forex');
    expect(bySymbol.get('BTC/USD')?.assetClass).toBeUndefined();
    expect(bySymbol.get('USDT/USD')?.assetClass).toBeUndefined();
  });
});

describe('kraken live kline stream (ported from service/market/live/kraken.rs)', () => {
  it('one_message_subscribes_every_market_to_the_interval_of_the_base_candle', () => {
    const subs = [
      { symbol: 'btc/usd', base: '1D' },
      { symbol: 'XDG/EUR', base: '1D' },
    ] as const;
    expect(KRAKEN_CANDLE_STREAM_SPEC.url(subs)).toBe(KRAKEN_STREAM_URL);
    const frames = KRAKEN_CANDLE_STREAM_SPEC.subscribeFrames(subs);
    expect(frames).toHaveLength(1);
    expect(JSON.parse(frames[0] as string)).toEqual({
      method: 'subscribe',
      params: {
        channel: 'ohlc',
        symbol: ['BTC/USD', 'DOGE/EUR'],
        interval: 1440,
        snapshot: false,
      },
    });
    expect(KRAKEN_CANDLE_STREAM_SPEC.keepalive).toEqual({ kind: 'protocol-ping' });
    expect(KRAKEN_CANDLE_STREAM_SPEC.maxSilenceMs).toBe(KRAKEN_STREAM_MAX_SILENCE_MS);
    expect(KRAKEN_CANDLE_STREAM_SPEC.maxTopicsPerConnection).toBe(KRAKEN_MAX_TOPICS_PER_CONNECTION);
  });

  it('a_length_kraken_has_no_interval_for_has_no_session', () => {
    expect(KRAKEN_CANDLE_STREAM_SPEC.subscribeFrames([{ symbol: 'BTC/USD', base: '8h' }])).toEqual(
      [],
    );
    expect(KRAKEN_CANDLE_STREAM_SPEC.subscribeFrames([{ symbol: 'BTC/USD', base: '1W' }])).toEqual(
      [],
    );
  });

  it('parses_an_update_with_the_close_of_its_bucket', () => {
    const text =
      '{"channel":"ohlc","type":"update","timestamp":"2026-11-17T10:17:54.974820754Z","data":[{"symbol":"BTC/USD","open":64813.7,"high":65118.0,"low":64116.6,"close":64268.8,"trades":61705,"volume":1383.85408542,"vwap":64571.3,"interval_begin":"2026-11-17T00:00:00.000000000Z","interval":1440,"timestamp":"2026-11-18T00:00:00.000000Z"}]}';
    const parsed = parseKrakenKlineFrame(text);
    expect(parsed).toHaveLength(1);
    const item = parsed[0];
    expect(item).toEqual({
      symbol: 'BTC/USD',
      base: '1D',
      candle: {
        openTime: 1_794_873_600_000,
        closeTime: 1_794_959_999_999,
        open: 64_813.7,
        high: 65_118.0,
        low: 64_116.6,
        close: 64_268.8,
        volume: 1383.85408542,
      },
    });
  });

  it('status_heartbeat_replies_and_snapshots_are_not_candles', () => {
    for (const ignored of [
      '{"channel":"status","type":"update","data":[{"system":"online"}]}',
      '{"channel":"heartbeat"}',
      '{"method":"subscribe","result":{"channel":"ohlc","interval":1,"snapshot":false,"symbol":"BTC/USD"},"success":true}',
      '{"error":"Currency pair not supported XBT/USD","method":"subscribe","success":false}',
      '{"channel":"ohlc","type":"snapshot","data":[{"symbol":"BTC/USD","open":1,"high":1,"low":1,"close":1,"volume":1,"interval_begin":"2026-11-17T00:00:00.000000000Z","interval":1}]}',
      '{"channel":"ohlc","type":"update","data":[]}',
      'not json',
    ]) {
      expect(parseKrakenKlineFrame(ignored)).toEqual([]);
    }
    expect(parseKrakenKlineFrame(new Uint8Array([1, 2, 3]))).toEqual([]);
  });

  it('groups multi-interval candle subscribe and unsubscribe frames cleanly', () => {
    const subs = [
      { symbol: 'btc/usd', base: '1m' },
      { symbol: 'ETH/USD', base: '1h' },
      { symbol: 'XBT/USD', base: '1m' },
      { symbol: 'SOL/USD', base: '1m' },
    ] as const;
    const subFrames = KRAKEN_CANDLE_STREAM_SPEC.subscribeFrames(subs).map((frame) =>
      JSON.parse(frame as string),
    );
    expect(subFrames).toEqual([
      {
        method: 'subscribe',
        params: {
          channel: 'ohlc',
          symbol: ['BTC/USD', 'SOL/USD'],
          interval: 1,
          snapshot: false,
        },
      },
      {
        method: 'subscribe',
        params: {
          channel: 'ohlc',
          symbol: ['ETH/USD'],
          interval: 60,
          snapshot: false,
        },
      },
    ]);

    const unsubFrames =
      KRAKEN_CANDLE_STREAM_SPEC.unsubscribeFrames?.(subs).map((frame) =>
        JSON.parse(frame as string),
      ) ?? [];
    expect(unsubFrames).toEqual([
      {
        method: 'unsubscribe',
        params: {
          channel: 'ohlc',
          symbol: ['BTC/USD', 'SOL/USD'],
          interval: 1,
        },
      },
      {
        method: 'unsubscribe',
        params: {
          channel: 'ohlc',
          symbol: ['ETH/USD'],
          interval: 60,
        },
      },
    ]);
  });
});

describe('kraken quote stream (ported from service/watchlist_quotes/quote_stream/kraken.rs)', () => {
  it('one_message_subscribes_every_product', () => {
    const subs = [{ symbol: 'BTC/USD' }, { symbol: 'ETH/EUR' }] as const;
    expect(KRAKEN_QUOTE_STREAM_SPEC.url(subs)).toBe(KRAKEN_STREAM_URL);
    const frames = KRAKEN_QUOTE_STREAM_SPEC.subscribeFrames(subs);
    expect(frames).toHaveLength(1);
    expect(JSON.parse(frames[0] as string)).toEqual({
      method: 'subscribe',
      params: {
        channel: 'ticker',
        symbol: ['BTC/USD', 'ETH/EUR'],
      },
    });
    expect(KRAKEN_QUOTE_STREAM_SPEC.keepalive).toEqual({ kind: 'protocol-ping' });
    expect(KRAKEN_QUOTE_STREAM_SPEC.maxSilenceMs).toBe(KRAKEN_STREAM_MAX_SILENCE_MS);
    const unsub = KRAKEN_QUOTE_STREAM_SPEC.unsubscribeFrames?.(subs) ?? [];
    expect(unsub).toHaveLength(1);
    expect(JSON.parse(unsub[0] as string)).toEqual({
      method: 'unsubscribe',
      params: {
        channel: 'ticker',
        symbol: ['BTC/USD', 'ETH/EUR'],
      },
    });
  });

  it('parses_a_ticker_with_the_change_as_the_reference_and_ignores_the_rest', () => {
    const text =
      '{"channel":"ticker","type":"update","data":[{"symbol":"BTC/USD","bid":64268.3,"ask":64268.4,"last":64268.8,"volume":4527.0,"vwap":64719.4,"low":63840.0,"high":65633.5,"change":-114.0,"change_pct":-0.18,"trades":183747,"timestamp":"2026-11-17T10:17:54.974820Z"}]}';
    const parsed = parseKrakenQuoteFrame(text);
    expect(parsed).toHaveLength(1);
    const tick = parsed[0];
    expect(tick).toEqual({
      symbol: 'BTC/USD',
      quote: {
        price: 64_268.8,
        referencePrice: 64_382.8,
        time: 1_794_910_674_974,
        volume24h: 4527.0 * 64_719.4,
        volumeUnit: 'quote',
      },
    });

    // A pair quoted in a coin reports the units traded.
    const coin = text.replace('BTC/USD', 'ETH/BTC');
    expect(parseKrakenQuoteFrame(coin)[0]?.quote.volumeUnit).toBe('base');

    for (const ignored of [
      '{"channel":"heartbeat"}',
      '{"channel":"status","type":"update","data":[{"system":"online"}]}',
      '{"method":"subscribe","result":{"channel":"ticker","symbol":"BTC/USD"},"success":true}',
      '{"error":"Currency pair not supported XBT/USD","method":"subscribe","success":false}',
      '{"channel":"ticker","type":"update","data":[{"symbol":"BTC/USD","last":0.0}]}',
      '{"channel":"ticker","type":"update","data":[]}',
      'not json',
    ]) {
      expect(parseKrakenQuoteFrame(ignored)).toEqual([]);
    }
    expect(parseKrakenQuoteFrame(new Uint8Array([1, 2, 3]))).toEqual([]);
  });
});

describe('kraken REST quotes (ported from service/watchlist_quotes/provider.rs)', () => {
  it('kraken_answers_by_the_pairs_asked_for_with_the_open_and_the_24h_volume', () => {
    const body = `{"error":[],"result":{
      "BTC/USD":{"c":["64297.1","0.0003"],"o":"64813.7","v":["1383.5","4526.9"],"p":["64571.4","64719.4"]},
      "ETH/BTC":{"c":["0.05","1"],"o":"0.049","v":["10","2000"],"p":["0.05","0.05"]},
      "DEAD/USD":{"c":["0","0"],"o":"1","v":["1","1"],"p":["1","1"]}
    }}`;
    const result = parseKrakenQuotes(body, ['BTC/USD', 'ETH/BTC', 'DEAD/USD', 'MISSING/USD']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const quotes = result.value;
    expect(quotes.size).toBe(2);

    const btc = quotes.get('BTC/USD');
    expect(btc).toEqual({
      price: 64_297.1,
      // `o` is the UTC day's open, not what the price was a day ago: no change is reported.
      volume24h: 4526.9 * 64_719.4,
      volumeUnit: 'quote',
    });
    expect(btc?.referencePrice).toBeUndefined();

    // A pair quoted in a coin reports the units traded.
    const eth = quotes.get('ETH/BTC');
    expect(eth).toEqual({
      price: 0.05,
      volume24h: 2_000.0,
      volumeUnit: 'base',
    });
  });

  it('kraken_refusals_are_told_apart_by_their_code', () => {
    const refused = (code: string) => {
      const result = parseKrakenQuotes(`{"error":["${code}"]}`, []);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected error');
      return result.error;
    };

    expect(refused('EQuery:Unknown asset pair')).toEqual(
      unknownMarketError('kraken', 'Unknown asset pair'),
    );
    expect(refused('EAPI:Rate limit exceeded')).toEqual(statusError('kraken', 429));
    expect(refused('EGeneral:Too many requests')).toEqual(statusError('kraken', 429));
    expect(refused('EService:Unavailable')).toEqual(
      otherError('kraken', 'Kraken error: Unavailable'),
    );
    expect(parseKrakenQuotes('not json', []).ok).toBe(false);
    expect(parseKrakenQuotes('{"error":[]}', []).ok).toBe(false);
  });

  it('builds Kraken ticker URLs and classifies HTTP status errors', () => {
    expect(krakenTickerUrl(['xbt/usd', 'xdg-eur'])).toBe(
      'https://api.kraken.com/0/public/Ticker?pair=BTC/USD,DOGE/EUR',
    );
    expect(classifyKrakenStatus(429, 6_000)).toEqual({
      kind: 'rate_limited',
      source: 'kraken',
      message: 'Network error: HTTP 429',
      retryAfterMs: 6_000,
    });
    expect(classifyKrakenStatus(451).kind).toBe('region_blocked');
    expect(classifyKrakenStatus(503)).toEqual({
      kind: 'network',
      source: 'kraken',
      message: 'Network error: HTTP 503',
      status: 503,
    });
  });
});

describe('KrakenProvider with fake fetch', () => {
  it('exposes Kraken metadata, 7 natives, token-bucket limits and both streams', () => {
    const provider = createKrakenProvider();
    expect(provider.source).toBe('kraken');
    expect(provider.natives).toEqual(KRAKEN_NATIVES);
    expect(provider.natives).toHaveLength(7);
    expect(provider.natives).not.toContain('1W');
    expect(provider.limits).toEqual(KRAKEN_LIMITS);
    expect(provider.limits.rate).toEqual({ kind: 'token-bucket', capacity: 9, refillMs: 6_000 });
    expect(provider.limits.history).toEqual({ kind: 'candles', count: 720 });
    expect(provider.quotes.maxSymbols).toBe(KRAKEN_MAX_QUOTE_SYMBOLS);
    expect(provider.markets.kind).toBe('listed');
    expect(provider.candleStream).toBeDefined();
    expect(provider.quoteStream).toBeDefined();
  });

  it('fetches recent native candles with since, normalizes legacy pairs and retries transient 503', async () => {
    const nowMs = 1_700_010_000_000;
    const clock = new ManualClock(nowMs);
    const urls: string[] = [];
    let attempt = 0;
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      attempt += 1;
      if (attempt === 1) {
        return new Response('unavailable', { status: 503 });
      }
      return new Response(OHLC, { status: 200 });
    };

    const provider = createKrakenProvider({ clock, fetch, random: () => 0 });
    const pending = provider.fetchCandles(
      { symbol: 'XBT/USD', timeframe: '1h', limit: 2 },
      { lane: 'interactive' },
    );
    await clock.advance(1_000);
    const result = await pending;

    const expectedSince = Math.trunc(nowMs / 1_000) - (2 + 1) * 60 * 60;
    const expectedUrl = `https://api.kraken.com/0/public/OHLC?pair=BTC/USD&interval=60&since=${expectedSince}`;
    expect(urls).toEqual([expectedUrl, expectedUrl]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(2);
    expect(result.value[0]?.close).toBe(11);
    expect(result.value[1]?.close).toBe(12);
  });

  it('omits since for capped 720-bar folded fetches and drops truncated leading fragment', async () => {
    const urls: string[] = [];
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      const daily = days(721, TODAY);
      const rows = daily.map((candle) => ohlcRow(candle.openTime / 1_000, 100));
      return new Response(JSON.stringify({ error: [], result: { 'BTC/USD': rows, last: 0 } }), {
        status: 200,
      });
    };

    const provider = createKrakenProvider({ fetch, clock: new ManualClock(TODAY + DAY_MS) });
    const result = await provider.fetchCandles(
      { symbol: 'BTC/USD', timeframe: '1W', limit: 500 },
      { lane: 'interactive' },
    );
    expect(urls).toEqual(['https://api.kraken.com/0/public/OHLC?pair=BTC/USD&interval=1440']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 720 days folded to Monday weeks drops the truncated first partial week: ~102 whole weeks.
    expect(result.value.length).toBeGreaterThanOrEqual(100);
    expect(result.value.length).toBeLessThanOrEqual(104);
    expect(result.value[0]?.volume).toBe(7);
  });

  it('serves fetchCandlesRange from the 720-bar window without since and skips empty ranges', async () => {
    const urls: string[] = [];
    const originSec = 1_700_000_000 - (1_700_000_000 % 3_600);
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      const rows = Array.from({ length: 721 }, (_, idx) => ohlcRow(originSec + idx * 3_600, idx));
      return new Response(JSON.stringify({ error: [], result: { 'BTC/USD': rows, last: 0 } }), {
        status: 200,
      });
    };

    const provider = createKrakenProvider({
      fetch,
      clock: new ManualClock((originSec + 721 * 3_600) * 1_000),
    });

    expect(
      await provider.fetchCandles(
        { symbol: 'BTC/USD', timeframe: '1h', limit: 0 },
        { lane: 'interactive' },
      ),
    ).toEqual({ ok: true, value: [] });
    expect(
      await provider.fetchCandlesRange(
        { symbol: 'BTC/USD', timeframe: '1h', startMs: 1_000, endMs: 1_000, max: 10 },
        { lane: 'interactive' },
      ),
    ).toEqual({ ok: true, value: [] });
    expect(urls).toHaveLength(0);

    const endMs = (originSec + 221 * 3_600) * 1_000;
    const older = await provider.fetchCandlesRange(
      { symbol: 'BTC/USD', timeframe: '1h', startMs: 0, endMs, max: 1_000 },
      { lane: 'background' },
    );
    expect(urls).toEqual(['https://api.kraken.com/0/public/OHLC?pair=BTC/USD&interval=60']);
    expect(older.ok).toBe(true);
    if (!older.ok) return;
    expect(older.value).toHaveLength(221);
    expect(older.value[0]?.openTime).toBe(originSec * 1_000);
    expect(older.value.at(-1)?.openTime).toBe(endMs - HOUR_MS);
  });

  it('classifies HTTP 200 refusals and HTTP 429/451 statuses on OHLC', async () => {
    const clock = new ManualClock(1_700_000_000_000);
    const responses: Array<() => Response> = [
      () => new Response('{"error":["EGeneral:Too many requests"]}', { status: 200 }),
      () => new Response('{"error":["EQuery:Unknown asset pair"]}', { status: 200 }),
      () => new Response('{"error":["EService:Unavailable"]}', { status: 200 }),
      () => new Response('', { status: 451 }),
      () => new Response('', { status: 429, headers: { 'Retry-After': '2' } }),
      () => new Response('', { status: 429, headers: { 'Retry-After': '9' } }),
    ];
    let index = 0;
    const fetch: FetchLike = async () => {
      const next = responses[index];
      index += 1;
      if (next === undefined) throw new Error('unexpected call');
      return next();
    };

    const provider = createKrakenProvider({ clock, fetch });

    // HTTP 200 rate limit must not retry and yields `rate_limited`.
    const rLimit = await provider.fetchCandles(
      { symbol: 'BTC/USD', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(rLimit.ok).toBe(false);
    if (!rLimit.ok) expect(rLimit.error.kind).toBe('rate_limited');
    expect(index).toBe(1);

    const rUnknown = await provider.fetchCandles(
      { symbol: 'NOPE/USD', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(rUnknown).toEqual({
      ok: false,
      error: unknownMarketError('kraken', 'Kraken: Unknown asset pair'),
    });

    const rOther = await provider.fetchCandles(
      { symbol: 'BTC/USD', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(rOther).toEqual({
      ok: false,
      error: otherError('kraken', 'Kraken: Unavailable'),
    });

    const rRegion = await provider.fetchCandles(
      { symbol: 'BTC/USD', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(rRegion.ok).toBe(false);
    if (!rRegion.ok) expect(rRegion.error.kind).toBe('region_blocked');

    const r429Pending = provider.fetchCandles(
      { symbol: 'BTC/USD', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    await clock.advance(2_000);
    const r429 = await r429Pending;
    expect(r429).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'kraken',
        message: 'Network error: HTTP 429',
        retryAfterMs: 9_000,
      },
    });
  });

  it('lists online markets from /AssetPairs and classifies errors', async () => {
    const urls: string[] = [];
    let call = 0;
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      call += 1;
      if (call === 1) {
        return new Response(
          JSON.stringify({
            error: [],
            result: {
              XXBTZUSD: { wsname: 'XBT/USD', status: 'online' },
              OLDUSD: { wsname: 'OLD/USD', status: 'cancel_only' },
            },
          }),
          { status: 200 },
        );
      }
      return new Response('{"error":["EAPI:Rate limit exceeded"]}', { status: 200 });
    };

    const provider = createKrakenProvider({ fetch, clock: new ManualClock(0) });
    expect(provider.markets.kind).toBe('listed');
    if (provider.markets.kind !== 'listed') return;

    const listed = await provider.markets.list({ lane: 'background' });
    expect(urls[0]).toBe('https://api.kraken.com/0/public/AssetPairs');
    expect(listed).toEqual({
      ok: true,
      value: [
        {
          market: { source: 'kraken', symbol: 'BTC/USD' },
          symbol: 'BTC/USD',
          base: 'BTC',
          quote: 'USD',
          kind: 'spot',
        },
      ],
    });

    const limited = await provider.markets.list({ lane: 'background' });
    expect(limited.ok).toBe(false);
    if (!limited.ok) expect(limited.error.kind).toBe('rate_limited');
  });

  it('fetches REST quotes without retrying, stamps clock time, preserves caller keys and chunks over 100', async () => {
    const nowMs = 1_794_910_000_000;
    const urls: string[] = [];
    let call = 0;
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      call += 1;
      if (call === 1) {
        return new Response(
          JSON.stringify({
            error: [],
            result: {
              'BTC/USD': {
                c: ['64297.1', '0.0003'],
                o: '64813.7',
                v: ['1383.5', '4526.9'],
                p: ['64571.4', '64719.4'],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (call === 2) {
        return new Response('{"error":["EQuery:Unknown asset pair"]}', { status: 200 });
      }
      if (call === 3) {
        return new Response('', { status: 429, headers: { 'Retry-After': '12' } });
      }
      if (call === 4) {
        return new Response(
          JSON.stringify({
            error: [],
            result: {
              'SYM0/USD': {
                c: ['10', '1'],
                o: '9',
                v: ['1', '5'],
                p: ['10', '10'],
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response('{"error":["EGeneral:Too many requests"]}', { status: 200 });
    };

    const provider = createKrakenProvider({ fetch, clock: new ManualClock(nowMs) });

    // Empty request skips the network.
    expect(await provider.quotes.fetch([], { lane: 'interactive' })).toEqual({
      ok: true,
      value: { quotes: new Map(), rejected: [], failed: [] },
    });
    expect(urls).toHaveLength(0);

    const ok = await provider.quotes.fetch(['xbt/usd'], { lane: 'interactive' });
    expect(urls[0]).toBe('https://api.kraken.com/0/public/Ticker?pair=BTC/USD');
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.quotes.get('xbt/usd')).toEqual({
        price: 64_297.1,
        volume24h: 4526.9 * 64_719.4,
        volumeUnit: 'quote',
        time: nowMs,
      });
    }

    const rejected = await provider.quotes.fetch(['NOPE/USD'], { lane: 'interactive' });
    expect(rejected).toEqual({
      ok: false,
      error: unknownMarketError('kraken', 'Unknown asset pair'),
    });

    // Quotes must not retry on HTTP 429 (`retry: 'never'`).
    const limited = await provider.quotes.fetch(['BTC/USD'], { lane: 'interactive' });
    expect(limited).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'kraken',
        message: 'Network error: HTTP 429',
        retryAfterMs: 12_000,
      },
    });
    expect(call).toBe(3);

    // Over 100 symbols: chunks in 100s, preserves first batch, stops remaining on rate limit.
    const big = Array.from({ length: 205 }, (_, i) => `SYM${i}/USD`);
    const chunked = await provider.quotes.fetch(big, { lane: 'background' });
    expect(call).toBe(5);
    expect(chunked.ok).toBe(true);
    if (!chunked.ok) return;
    expect(chunked.value.quotes.get('SYM0/USD')?.price).toBe(10);
    expect(chunked.value.failed).toHaveLength(2);
    expect(chunked.value.failed[0]?.symbols).toHaveLength(100);
    expect(chunked.value.failed[0]?.error.kind).toBe('rate_limited');
    expect(chunked.value.failed[1]?.symbols).toHaveLength(5);
    expect(chunked.value.failed[1]?.error.kind).toBe('rate_limited');
  });

  it('enforces the 9-burst / 6 s token bucket with priority lanes and AbortSignal', async () => {
    const clock = new ManualClock(1_700_000_000_000);
    const order: string[] = [];
    const fetch: FetchLike = async (url) => {
      const pair = new URL(url).searchParams.get('pair') ?? '';
      order.push(pair);
      return new Response(OHLC, { status: 200 });
    };

    const provider = createKrakenProvider({ clock, fetch });

    // Exhaust the 9-request burst immediately at t = 0.
    const burst = Array.from({ length: 9 }, (_, i) =>
      provider.fetchCandles(
        { symbol: `B${i}/USD`, timeframe: '1h', limit: 2 },
        { lane: 'background' },
      ),
    );
    await Promise.all(burst);
    expect(order).toHaveLength(9);

    // 10th (background) and 11th (interactive) must wait for 6 s refills, interactive first.
    const pBg = provider.fetchCandles(
      { symbol: 'BG/USD', timeframe: '1h', limit: 2 },
      { lane: 'background' },
    );
    const pInteractive = provider.fetchCandles(
      { symbol: 'INT/USD', timeframe: '1h', limit: 2 },
      { lane: 'interactive' },
    );

    await clock.advance(5_999);
    expect(order).toHaveLength(9);

    await clock.advance(1);
    await pInteractive;
    expect(order[9]).toBe('INT/USD');

    await clock.advance(6_000);
    await pBg;
    expect(order[10]).toBe('BG/USD');

    const controller = new AbortController();
    const reason = new Error('cancelled');
    controller.abort(reason);
    await expect(
      provider.fetchCandles(
        { symbol: 'BTC/USD', timeframe: '1h', limit: 2 },
        { lane: 'interactive', signal: controller.signal },
      ),
    ).rejects.toBe(reason);
  });
});

describe.skipIf(process.env.MD_LIVE_TESTS !== '1')('Kraken live smoke test', () => {
  it('live_kraken_serves_candles_pairs_and_every_native', async () => {
    const provider = createKrakenProvider();

    expect(provider.markets.kind).toBe('listed');
    if (provider.markets.kind === 'listed') {
      const pairs = await provider.markets.list({ lane: 'background' });
      expect(pairs.ok).toBe(true);
      if (pairs.ok) {
        const btc = pairs.value.find((hit) => hit.symbol === 'BTC/USD');
        expect(btc).toBeDefined();
        expect(btc?.quote).toBe('USD');
      }
    }

    for (const native of KRAKEN_NATIVES) {
      const candles = await provider.fetchCandles(
        { symbol: 'BTC/USD', timeframe: native, limit: 100 },
        { lane: 'interactive' },
      );
      expect(candles.ok).toBe(true);
      if (candles.ok) {
        expect(candles.value).toHaveLength(100);
        for (let i = 1; i < candles.value.length; i += 1) {
          expect(candles.value[i - 1]?.openTime).toBeLessThan(candles.value[i]?.openTime ?? -1);
        }
      }
    }

    // A weekly chart is folded from the 720 days Kraken holds.
    const weekly = await provider.fetchCandles(
      { symbol: 'BTC/USD', timeframe: '1W', limit: 500 },
      { lane: 'interactive' },
    );
    expect(weekly.ok).toBe(true);
    if (weekly.ok) {
      expect(weekly.value.length).toBeGreaterThanOrEqual(90);
      expect(weekly.value.length).toBeLessThanOrEqual(105);
    }

    // The chart's first 500 leave the rest of the 720 for one older page, then nothing.
    const shown = await provider.fetchCandles(
      { symbol: 'BTC/USD', timeframe: '1h', limit: 500 },
      { lane: 'interactive' },
    );
    expect(shown.ok).toBe(true);
    if (shown.ok) {
      const firstEnd = shown.value[0]?.openTime ?? 0;
      const older = await provider.fetchCandlesRange(
        { symbol: 'BTC/USD', timeframe: '1h', startMs: 0, endMs: firstEnd, max: 1_000 },
        { lane: 'interactive' },
      );
      expect(older.ok).toBe(true);
      if (older.ok) {
        expect(older.value.length).toBeGreaterThanOrEqual(200);
        expect(older.value.length).toBeLessThanOrEqual(225);
        const secondEnd = older.value[0]?.openTime ?? 0;
        const none = await provider.fetchCandlesRange(
          { symbol: 'BTC/USD', timeframe: '1h', startMs: 0, endMs: secondEnd, max: 1_000 },
          { lane: 'interactive' },
        );
        expect(none).toEqual({ ok: true, value: [] });
      }
    }

    // A tail refresh asks for little.
    const tail = await provider.fetchCandles(
      { symbol: 'BTC/USD', timeframe: '1m', limit: TAIL_LIMIT },
      { lane: 'interactive' },
    );
    expect(tail.ok).toBe(true);
    if (tail.ok) {
      expect(tail.value).toHaveLength(TAIL_LIMIT);
    }

    const unknown = await provider.fetchCandles(
      { symbol: 'NOPE/USD', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.error.kind).toBe('unknown_market');
      expect(unknown.error.message).toBe('Kraken: Unknown asset pair');
    }

    const quotes = await provider.quotes.fetch(['BTC/USD'], { lane: 'interactive' });
    expect(quotes.ok).toBe(true);
    if (quotes.ok) {
      expect((quotes.value.quotes.get('BTC/USD')?.price ?? 0) > 0).toBe(true);
    }
  }, 120_000);
});
