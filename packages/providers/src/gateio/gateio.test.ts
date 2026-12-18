// Ported from DegenView src/service/market/gateio.rs, src/service/market/live/gateio.rs,
// src/service/watchlist_quotes/quote_stream/gateio.rs and src/service/watchlist_quotes/provider.rs
// (GPL-3.0-only).
import { baseCount, nextBucketStartMs } from '@md/core/market/bucket';
import { normalizeSearchText } from '@md/core/market/search';
import { parseTimeframe } from '@md/core/market/timeframe';
import type { Candle, Timeframe } from '@md/protocol/base';
import { SearchResult } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import type { MarketListing, ProviderResult } from '../provider/index.ts';
import {
  createSpacingLimiter,
  type FetchLike,
  ManualClock,
  planForSource,
  requestedCandles,
} from '../shared/index.ts';
import {
  classifyGateStatus,
  collectGateCandles,
  createGateProvider,
  GATE_CANDLE_STREAM_SPEC,
  GATE_LIMITS,
  GATE_MAX_CANDLES,
  GATE_MAX_QUOTE_SYMBOLS,
  GATE_MAX_TOPICS_PER_CONNECTION,
  GATE_NATIVES,
  GATE_PAGING,
  GATE_QUOTE_STREAM_SPEC,
  GATE_STREAM_MAX_SILENCE_MS,
  GATE_UNKNOWN_MARKET_MESSAGE,
  gateCandleSubscribeFrame,
  gateInterval,
  gatePairId,
  gateReachLeft,
  parseGateCandleRow,
  parseGateCandles,
  parseGateKlineFrame,
  parseGatePairs,
  parseGateQuoteFrame,
  parseGateQuotes,
} from './index.ts';

function mustTimeframe(text: string): Timeframe {
  const parsed = parseTimeframe(text);
  if (!parsed.ok) throw new Error(`invalid timeframe: ${text}`);
  return parsed.value;
}

function mustPlan(timeframe: Timeframe) {
  const planned = planForSource('gate', timeframe);
  if (!planned.ok) throw new Error(planned.error.message);
  return planned.value;
}

function baseOf(timeframe: string): readonly [string, number] {
  const plan = mustPlan(mustTimeframe(timeframe));
  const token = gateInterval(plan.base);
  if (token === undefined) throw new Error(`missing interval for ${plan.base}`);
  return [token, baseCount(plan, 500)];
}

/** 12:00:30 UTC on 2026-11-16: the forming one-minute candle opened at 12:00:00. */
const NOW_MS = 1_794_830_430_000;
const MINUTE = 60_000;

/**
 * A fake Gate.io (`gateio.rs::Fake`): a market whose one-minute candles (volume 1) reach back
 * `depth` minutes from the forming one, answering `fetch(toSeconds, limit)` as the API does and
 * refusing, as the real service does with a 400, a request that reaches 9,000 points back from now.
 */
class FakeGateMarket {
  readonly #depth: number;
  readonly #now: number;
  asked = 0;

  constructor(depth: number, now: number = NOW_MS) {
    this.#depth = depth;
    this.#now = now;
  }

  async answer(toSeconds: number, limit: number): Promise<ProviderResult<Candle[]>> {
    this.asked += 1;
    const newest = Math.trunc(this.#now / MINUTE) * MINUTE;
    const oldest = newest - (this.#depth - 1) * MINUTE;
    const pointsAgo = Math.trunc((this.#now - toSeconds * 1_000) / MINUTE) + limit;
    expect(pointsAgo, `Gate.io refuses: too long ago (${pointsAgo})`).toBeLessThanOrEqual(9_000);
    const last = Math.min(Math.trunc((toSeconds * 1_000) / MINUTE) * MINUTE, newest);
    const candles: Candle[] = [];
    for (let back = limit - 1; back >= 0; back -= 1) {
      const openTime = last - back * MINUTE;
      if (openTime >= oldest) {
        candles.push({
          openTime,
          closeTime: openTime + MINUTE - 1,
          open: 1.0,
          high: 1.0,
          low: 1.0,
          close: 1.0,
          volume: 1.0,
        });
      }
    }
    return { ok: true, value: candles };
  }
}

/** Whether `candle` holds every minute of its bucket: nothing was cut off it. */
function isWhole(candle: Candle, target: Timeframe): boolean {
  return (
    Math.trunc(candle.volume * MINUTE) ===
    nextBucketStartMs(target, candle.openTime) - candle.openTime
  );
}

/** The close is the third field and the open the sixth; the base volume is the seventh. */
const ROWS = `[
  ["1699999200","450","11","12","9","10","42.5","true"],
  ["1700002800","60","12","13","10","11","5.5","false"]
]`;

function candleRow(openTimeMs: number, close = 11, volume = 1): string[] {
  return [
    String(Math.trunc(openTimeMs / 1_000)),
    String(close * volume),
    String(close),
    String(close + 1),
    String(close - 1),
    String(close),
    String(volume),
    'true',
  ];
}

describe('gate.io REST parsers, planning and reach (ported from service/market/gateio.rs)', () => {
  it('every_native_has_its_interval_and_nothing_else_does', () => {
    const intervals = GATE_NATIVES.map((native) => {
      const token = gateInterval(native);
      expect(token).toBeDefined();
      return token;
    });
    expect(intervals).toEqual(['1m', '5m', '15m', '30m', '1h', '4h', '8h', '1d', '7d', '30d']);
    // Gate.io also answers 3m, 2h, 6h and 12h, but documents none of them.
    for (const other of ['3m', '2h', '6h', '12h', '2D', '2W', '3M', '1Y']) {
      expect(gateInterval(mustTimeframe(other)), other).toBeUndefined();
    }
  });

  it('other_lengths_fold_the_coarsest_native_that_nests', () => {
    // A request for 500 candles also asks for the one the start cuts.
    expect(baseOf('1h')).toEqual(['1h', 500]);
    expect(baseOf('22m')).toEqual(['1m', 501 * 22]);
    expect(baseOf('2h')).toEqual(['1h', 501 * 2]);
    expect(baseOf('12h')).toEqual(['4h', 501 * 3]);
    expect(baseOf('3D')).toEqual(['1d', 501 * 3]);
    expect(baseOf('3M')).toEqual(['30d', 501 * 3]);
    expect(baseOf('1Y')).toEqual(['30d', 501 * 12]);
  });

  it('a_request_wider_than_the_paging_is_capped_before_it_is_folded', () => {
    // 500 candles of 1,439 minutes is 720,939 one-minute candles; paging reaches 8,900.
    const wide = mustPlan(mustTimeframe('1439m'));
    expect(requestedCandles(GATE_PAGING, wide, 500)).toBe(GATE_PAGING.maxCandles);
    const hour = mustPlan('1h');
    expect(requestedCandles(GATE_PAGING, hour, 500)).toBe(500);
  });

  it('a_request_stops_where_gate_stops_reaching_back', () => {
    const hour = 3_600_000;
    const now = 100_000 * hour;
    const base: Timeframe = '1h';
    // The page right behind the newest candles has nearly all the reach left.
    expect(gateReachLeft(now, now - 500 * hour, base)).toBe(8_399);
    // Near the end only what is left may be asked for, and past it nothing.
    expect(gateReachLeft(now, now - 8_000 * hour, base)).toBe(899);
    expect(gateReachLeft(now, now - 8_899 * hour, base)).toBe(0);
    expect(gateReachLeft(now, now - 20_000 * hour, base)).toBe(0);
    // A cursor in the future (a clock that is behind) has all of it.
    expect(gateReachLeft(now, now + hour, base)).toBe(8_899);
  });

  it('a_22_minute_chart_cut_short_by_the_reach_drops_its_partial_first_candle', async () => {
    const target = mustTimeframe('22m');
    const plan = mustPlan(target);
    // Where the reach ends against the 22-minute grid depends on the minute it is asked in.
    for (let minute = 0; minute < 22; minute += 1) {
      const now = NOW_MS + minute * MINUTE;
      const market = new FakeGateMarket(20_000, now);
      const result = await collectGateCandles(
        { plan, nowMs: now, startMs: 0, endMs: now + 1, max: 500 },
        (to, limit) => market.answer(to, limit),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const shown = result.value;
      expect(shown.length).toBeGreaterThan(300);
      const oldest = shown[0];
      expect(oldest).toBeDefined();
      if (oldest === undefined) return;
      expect(
        isWhole(oldest, target),
        `minute ${minute}: oldest candle holds ${oldest.volume} minutes`,
      ).toBe(true);
    }
  });

  it('an_older_page_near_the_reach_is_cut_short_and_the_one_after_it_is_empty', async () => {
    const target = mustTimeframe('22m');
    const plan = mustPlan(target);
    const market = new FakeGateMarket(20_000);
    const newest = Math.trunc(NOW_MS / MINUTE) * MINUTE;
    const end = newest - 8_400 * MINUTE;
    const page = await collectGateCandles(
      { plan, nowMs: NOW_MS, startMs: 0, endMs: end, max: 1_000 },
      (to, limit) => market.answer(to, limit),
    );
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.value.length).toBeGreaterThan(0);
    const first = page.value[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    expect(isWhole(first, target)).toBe(true);

    const asked = market.asked;
    const pastEnd = newest - 8_899 * MINUTE;
    const past = await collectGateCandles(
      { plan, nowMs: NOW_MS, startMs: 0, endMs: pastEnd, max: 1_000 },
      (to, limit) => market.answer(to, limit),
    );
    expect(past).toEqual({ ok: true, value: [] });
    expect(market.asked, 'no request is made past the reach').toBe(asked);
  });

  it('a_market_that_began_inside_the_reach_keeps_its_first_candle_as_it_is', async () => {
    const target = mustTimeframe('22m');
    const plan = mustPlan(target);
    const market = new FakeGateMarket(3_000);
    const result = await collectGateCandles(
      { plan, nowMs: NOW_MS, startMs: 0, endMs: NOW_MS + 1, max: 500 },
      (to, limit) => market.answer(to, limit),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const oldest = result.value[0];
    expect(oldest).toBeDefined();
    if (oldest === undefined) return;
    // Listed 3,000 minutes ago: its first bucket is genuinely short.
    expect(isWhole(oldest, target)).toBe(false);
  });

  it('a_native_length_reaches_as_far_back_as_gate_lets_it', async () => {
    const one = mustPlan('1m');
    const market = new FakeGateMarket(20_000);
    const result = await collectGateCandles(
      { plan: one, nowMs: NOW_MS, startMs: 0, endMs: NOW_MS + 1, max: 8_900 },
      (to, limit) => market.answer(to, limit),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const all = result.value;
    expect(all).toHaveLength(8_899);
    for (let i = 1; i < all.length; i += 1) {
      expect(all[i - 1]?.openTime).toBeLessThan(all[i]?.openTime ?? -1);
    }
  });

  it('symbols_are_gateios_however_they_are_spelled', () => {
    expect(gatePairId('btc/usdt')).toBe('BTC_USDT');
    expect(gatePairId('eth-usdc')).toBe('ETH_USDC');
    expect(gatePairId('ETH_BTC')).toBe('ETH_BTC');
    expect(gatePairId('sol')).toBe('SOL_USDT');
  });

  it('rows_are_candles_with_the_close_of_their_bucket', () => {
    const result = parseGateCandles(ROWS, '1h');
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

  it('a_month_closes_when_the_next_calendar_month_opens', () => {
    // 2026-02-01 00:00 UTC.
    const row = ['1769904000', '4', '1.5', '2', '0.5', '1', '3', 'true'];
    const result = parseGateCandleRow(row, '1M');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.closeTime).toBe(1_772_323_200_000 - 1);
  });

  it('odd_answers_are_errors', () => {
    expect(parseGateCandles('not json', '1h').ok).toBe(false);
    expect(parseGateCandles('{"label":"INVALID_PARAM_VALUE"}', '1h').ok).toBe(false);
    expect(parseGateCandles('[]', '1h')).toEqual({ ok: true, value: [] });
    const badField = '[["1700000000","1","x","1","1","1","1","true"]]';
    expect(parseGateCandles(badField, '1h').ok).toBe(false);
    expect(parseGateCandles('[["x","1","1","1","1","1","1","true"]]', '1h').ok).toBe(false);
  });

  it('the_catalog_keeps_only_tradable_markets', () => {
    const body = `[
      {"id":"BTC_USDT","base":"BTC","quote":"USDT","trade_status":"tradable"},
      {"id":"OLD_USDT","base":"OLD","quote":"USDT","trade_status":"untradable"},
      {"id":"SELL_USDT","base":"SELL","quote":"USDT","trade_status":"sellable"},
      {"id":"NOQUOTE","base":"X","quote":"","trade_status":"tradable"}
    ]`;
    const pairs = parseGatePairs(body);
    expect(pairs.ok).toBe(true);
    if (!pairs.ok) return;
    expect(pairs.value).toHaveLength(1);
    expect(pairs.value[0]).toEqual({
      market: { source: 'gate', symbol: 'BTC_USDT' },
      symbol: 'BTC_USDT',
      base: 'BTC',
      quote: 'USDT',
      kind: 'spot',
    });
    expect(SearchResult.parse(pairs.value[0])).toEqual(pairs.value[0]);

    expect(parseGatePairs('not json').ok).toBe(false);
    expect(parseGatePairs('{}').ok).toBe(false);
  });

  it('a_pair_is_found_however_it_is_separated', () => {
    const pairs: MarketListing[] = [
      {
        market: { source: 'gate', symbol: 'BTC_USDT' },
        symbol: 'BTC_USDT',
        base: 'BTC',
        quote: 'USDT',
        kind: 'spot',
      },
      {
        market: { source: 'gate', symbol: 'ETH_BTC' },
        symbol: 'ETH_BTC',
        base: 'ETH',
        quote: 'BTC',
        kind: 'spot',
      },
    ];
    const match = (query: string) => {
      const needle = normalizeSearchText(query);
      return pairs.filter((pair) => normalizeSearchText(pair.symbol).includes(needle));
    };
    for (const query of ['btcusdt', 'BTC_USDT', 'btc/usdt', 'BTC USDT', 'btc-usdt']) {
      const found = match(query);
      expect(found, query).toHaveLength(1);
      expect(found[0]?.symbol).toBe('BTC_USDT');
    }
    expect(match('BTC')).toHaveLength(2);
  });
});

describe('gate.io live kline stream (ported from service/market/live/gateio.rs)', () => {
  it('every_market_is_its_own_subscribe_request_for_the_interval_of_the_base_candle', () => {
    const subs = [
      { symbol: 'btc/usdt', base: '1D' },
      { symbol: 'ETH_USDT', base: '1D' },
    ] as const;
    expect(GATE_CANDLE_STREAM_SPEC.url(subs)).toBe('wss://api.gateio.ws/ws/v4/');
    const frames = GATE_CANDLE_STREAM_SPEC.subscribeFrames(subs);
    const messages = frames.map((frame) => JSON.parse(String(frame)));
    expect(messages).toEqual([
      { channel: 'spot.candlesticks', event: 'subscribe', payload: ['1d', 'BTC_USDT'] },
      { channel: 'spot.candlesticks', event: 'subscribe', payload: ['1d', 'ETH_USDT'] },
    ]);
    const weekFrames = GATE_CANDLE_STREAM_SPEC.subscribeFrames([
      { symbol: 'BTC_USDT', base: '1W' },
    ]);
    expect(String(weekFrames[0])).toContain('["7d","BTC_USDT"]');
    expect(GATE_CANDLE_STREAM_SPEC.keepalive).toEqual({ kind: 'protocol-ping' });
    expect(GATE_CANDLE_STREAM_SPEC.maxSilenceMs).toBe(GATE_STREAM_MAX_SILENCE_MS);
    expect(GATE_CANDLE_STREAM_SPEC.maxTopicsPerConnection).toBe(GATE_MAX_TOPICS_PER_CONNECTION);
  });

  it('a_length_gate_does_not_document_has_no_session', () => {
    for (const text of ['3m', '2h', '6h', '12h', '3M']) {
      const timeframe = mustTimeframe(text);
      expect(
        gateCandleSubscribeFrame({ symbol: 'BTC_USDT', base: timeframe }),
        text,
      ).toBeUndefined();
      expect(
        GATE_CANDLE_STREAM_SPEC.subscribeFrames([{ symbol: 'BTC_USDT', base: timeframe }]),
        text,
      ).toEqual([]);
    }
  });

  it('parses_an_update_with_the_close_of_its_bucket', () => {
    const text =
      '{"time":1794918322,"time_ms":1794918322926,"channel":"spot.candlesticks","event":"update","result":{"t":"1794918300","v":"6630.1164403","c":"64955.5","h":"64961.7","l":"64955.1","o":"64958.3","n":"1m_BTC_USDT","a":"0.102065","w":false}}';
    const parsed = parseGateKlineFrame(text);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toEqual({
      symbol: 'BTC_USDT',
      base: '1m',
      candle: {
        openTime: 1_794_918_300_000,
        closeTime: 1_794_918_359_999,
        open: 64_958.3,
        high: 64_961.7,
        low: 64_955.1,
        close: 64_955.5,
        volume: 0.102065,
      },
    });
  });

  it('answers_errors_and_other_channels_are_not_candles', () => {
    for (const ignored of [
      '{"channel":"spot.candlesticks","event":"subscribe","payload":["1m","BTC_USDT"],"result":{"status":"success"}}',
      '{"channel":"spot.candlesticks","event":"subscribe","payload":["1m","NOPE_USDT"],"error":{"code":2,"message":"unknown currency pair"},"result":{"status":"fail"}}',
      '{"channel":"spot.pong","event":"","result":null}',
      '{"channel":"spot.tickers","event":"update","result":{"currency_pair":"BTC_USDT"}}',
      '{"channel":"spot.candlesticks","event":"update","result":{"t":"1","n":"1m_BTC_USDT","o":"x"}}',
      'not json',
    ]) {
      expect(parseGateKlineFrame(ignored), ignored).toEqual([]);
    }
    expect(parseGateKlineFrame(new Uint8Array([1, 2, 3]))).toEqual([]);
  });

  it('maps 7d to 1W and 30d to 1M on kline frames and builds unsubscribe frames', () => {
    // 2026-02-01 00:00 UTC -> next calendar month is 2026-03-01 00:00 UTC.
    const monthFrame =
      '{"channel":"spot.candlesticks","event":"update","result":{"t":"1769904000","v":"4","c":"1.5","h":"2","l":"0.5","o":"1","n":"30d_BTC_USDT","a":"3","w":false}}';
    const parsedMonth = parseGateKlineFrame(monthFrame);
    expect(parsedMonth).toHaveLength(1);
    expect(parsedMonth[0]?.base).toBe('1M');
    expect(parsedMonth[0]?.candle.closeTime).toBe(1_772_323_200_000 - 1);

    const weekFrame =
      '{"channel":"spot.candlesticks","event":"update","result":{"t":"1704067200","v":"10","c":"11","h":"12","l":"9","o":"10","n":"7d_ETH_USDT","a":"2","w":false}}';
    const parsedWeek = parseGateKlineFrame(weekFrame);
    expect(parsedWeek).toHaveLength(1);
    expect(parsedWeek[0]?.base).toBe('1W');
    expect(parsedWeek[0]?.symbol).toBe('ETH_USDT');

    const unsub = GATE_CANDLE_STREAM_SPEC.unsubscribeFrames?.([
      { symbol: 'btc/usdt', base: '1W' },
      { symbol: 'BTC_USDT', base: '3m' },
    ]);
    expect(unsub?.map((f) => JSON.parse(String(f)))).toEqual([
      { channel: 'spot.candlesticks', event: 'unsubscribe', payload: ['7d', 'BTC_USDT'] },
    ]);
  });
});

describe('gate.io quote stream (ported from service/watchlist_quotes/quote_stream/gateio.rs)', () => {
  it('every_product_is_its_own_subscribe_request', () => {
    const subs = [{ symbol: 'BTC_USDT' }, { symbol: 'ETH_BTC' }] as const;
    expect(GATE_QUOTE_STREAM_SPEC.url(subs)).toBe('wss://api.gateio.ws/ws/v4/');
    const messages = GATE_QUOTE_STREAM_SPEC.subscribeFrames(subs).map((frame) =>
      JSON.parse(String(frame)),
    );
    expect(messages).toEqual([
      { channel: 'spot.tickers', event: 'subscribe', payload: ['BTC_USDT'] },
      { channel: 'spot.tickers', event: 'subscribe', payload: ['ETH_BTC'] },
    ]);
    expect(GATE_QUOTE_STREAM_SPEC.keepalive).toEqual({ kind: 'protocol-ping' });
    expect(GATE_QUOTE_STREAM_SPEC.maxSilenceMs).toBe(GATE_STREAM_MAX_SILENCE_MS);
    const unsub = GATE_QUOTE_STREAM_SPEC.unsubscribeFrames?.(subs);
    expect(unsub?.map((frame) => JSON.parse(String(frame)))).toEqual([
      { channel: 'spot.tickers', event: 'unsubscribe', payload: ['BTC_USDT'] },
      { channel: 'spot.tickers', event: 'unsubscribe', payload: ['ETH_BTC'] },
    ]);
  });

  it('parses_a_ticker_with_the_price_a_day_ago_from_the_change_and_ignores_the_rest', () => {
    const text =
      '{"time":1794918485,"time_ms":1794918485791,"channel":"spot.tickers","event":"update","result":{"currency_pair":"BTC_USDT","last":"65100","lowest_ask":"65100.1","highest_bid":"65100","change_percentage":"2","base_volume":"14040.69","quote_volume":"908513512.9","high_24h":"65683.5","low_24h":"63908.7"}}';
    const parsed = parseGateQuoteFrame(text);
    expect(parsed).toHaveLength(1);
    const tick = parsed[0];
    expect(tick).toBeDefined();
    if (tick === undefined) return;
    expect(tick.symbol).toBe('BTC_USDT');
    expect(tick.quote.price).toBe(65_100.0);
    // 2 % up on the day: a day ago it was 65,100 / 1.02.
    expect(tick.quote.referencePrice).toBeDefined();
    expect(Math.abs((tick.quote.referencePrice ?? 0) - 63_823.529)).toBeLessThan(0.001);
    expect(tick.quote.time).toBe(1_794_918_485_791);
    expect(tick.quote.volume24h).toBe(908_513_512.9);
    expect(tick.quote.volumeUnit).toBe('quote');

    for (const ignored of [
      '{"channel":"spot.tickers","event":"subscribe","payload":["BTC_USDT"],"result":{"status":"success"}}',
      '{"channel":"spot.tickers","event":"subscribe","payload":["NOPE_USDT"],"error":{"code":2,"message":"unknown currency pair"},"result":{"status":"fail"}}',
      '{"channel":"spot.pong","event":"","result":null}',
      '{"channel":"spot.candlesticks","event":"update","result":{"n":"1m_BTC_USDT"}}',
      '{"channel":"spot.tickers","event":"update","result":{"currency_pair":"BTC_USDT","last":"0"}}',
      'not json',
    ]) {
      expect(parseGateQuoteFrame(ignored), ignored).toEqual([]);
    }
    expect(parseGateQuoteFrame(new Uint8Array([1, 2, 3]))).toEqual([]);
  });
});

describe('gate.io REST quotes (ported from service/watchlist_quotes/provider.rs)', () => {
  it('gate_answers_every_spot_market_with_the_price_a_day_ago_from_the_change', () => {
    const body = `[
      {"currency_pair":"BTC_USDT","last":"65100","change_percentage":"2","base_volume":"14040.69","quote_volume":"908513512.9"},
      {"currency_pair":"ETH_BTC","last":"0.05","change_percentage":"-1.5","base_volume":"2000","quote_volume":"100"},
      {"currency_pair":"DEAD_USDT","last":"0","change_percentage":"0","base_volume":"1","quote_volume":"1"},
      {"currency_pair":"WILD_USDT","last":"1","change_percentage":"-100","base_volume":"1","quote_volume":"1"}
    ]`;
    const result = parseGateQuotes(body, [
      'BTC_USDT',
      'ETH_BTC',
      'DEAD_USDT',
      'WILD_USDT',
      'MISSING_USDT',
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const quotes = result.value;
    expect(quotes.size).toBe(3);

    const btc = quotes.get('BTC_USDT');
    expect(btc?.price).toBe(65_100.0);
    expect(Math.abs((btc?.referencePrice ?? 0) - 63_823.529)).toBeLessThan(0.001);
    expect(btc?.volume24h).toBe(908_513_512.9);
    expect(btc?.volumeUnit).toBe('quote');

    // A pair quoted in a coin reports the units traded; a fall of 1.5 % has a higher past.
    const eth = quotes.get('ETH_BTC');
    expect(eth?.referencePrice).toBeGreaterThan(0.05);
    expect(eth?.volume24h).toBe(2_000.0);
    expect(eth?.volumeUnit).toBe('base');

    // A change of -100 % leaves no price a day ago to divide by.
    expect(quotes.get('WILD_USDT')?.referencePrice).toBeUndefined();
  });

  it('gate_odd_answers_and_refusals', () => {
    expect(parseGateQuotes('not json', []).ok).toBe(false);
    expect(parseGateQuotes('{"label":"INVALID_CURRENCY"}', []).ok).toBe(false);

    const forbidden = classifyGateStatus(403);
    expect(forbidden.kind).toBe('region_blocked');
    expect(forbidden.message).toContain('not available in every country');

    const limited = classifyGateStatus(429, 5_000);
    expect(limited).toEqual({
      kind: 'rate_limited',
      source: 'gate',
      message: 'Network error: HTTP 429',
      retryAfterMs: 5_000,
    });

    const unknown = classifyGateStatus(400);
    expect(unknown).toEqual({
      kind: 'unknown_market',
      source: 'gate',
      message: GATE_UNKNOWN_MARKET_MESSAGE,
    });
  });
});

describe('GateProvider with fake fetch', () => {
  it('exposes Gate.io metadata, natives, limits, markets, quotes and both streams', () => {
    const provider = createGateProvider();
    expect(provider.source).toBe('gate');
    expect(provider.natives).toEqual(GATE_NATIVES);
    expect(provider.natives).toHaveLength(10);
    expect(provider.limits).toEqual(GATE_LIMITS);
    expect(provider.limits.history).toEqual({ kind: 'candles', count: GATE_MAX_CANDLES });
    expect(provider.markets.kind).toBe('listed');
    expect(provider.quotes.maxSymbols).toBe(GATE_MAX_QUOTE_SYMBOLS);
    expect(provider.candleStream).toBeDefined();
    expect(provider.quoteStream).toBeDefined();
  });

  it('fetches native candles in one request, normalizes symbols, and retries once on 503', async () => {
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

    const provider = createGateProvider({ clock, fetch, random: () => 0 });
    const pending = provider.fetchCandles(
      { symbol: 'btc/usdt', timeframe: '1h', limit: 2 },
      { lane: 'interactive' },
    );
    await clock.advance(1_000);
    const result = await pending;

    expect(urls).toEqual([
      'https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=BTC_USDT&interval=1h&limit=2',
      'https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=BTC_USDT&interval=1h&limit=2',
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(2);
    expect(result.value[0]?.open).toBe(10);
    expect(result.value[1]?.open).toBe(11);
  });

  it('returns empty array for non-positive limit or empty range without calling fetch', async () => {
    let calls = 0;
    const fetch: FetchLike = async () => {
      calls += 1;
      return new Response('[]', { status: 200 });
    };
    const provider = createGateProvider({ fetch, clock: new ManualClock(NOW_MS) });

    expect(
      await provider.fetchCandles(
        { symbol: 'BTC_USDT', timeframe: '1h', limit: 0 },
        { lane: 'interactive' },
      ),
    ).toEqual({ ok: true, value: [] });
    expect(
      await provider.fetchCandlesRange(
        { symbol: 'BTC_USDT', timeframe: '1h', startMs: 1_000, endMs: 1_000, max: 10 },
        { lane: 'interactive' },
      ),
    ).toEqual({ ok: true, value: [] });
    expect(calls).toBe(0);
  });

  it('folds a non-native timeframe fitting in one page and pages back when larger than 1,000', async () => {
    const origin = Date.UTC(2026, 0, 1, 0, 0, 0);
    const nowMs = origin + 2_000 * MINUTE;
    const clock = new ManualClock(nowMs);
    const seenUrls: string[] = [];

    const fetch: FetchLike = async (rawUrl) => {
      seenUrls.push(rawUrl);
      const parsed = new URL(rawUrl);
      const limit = Number(parsed.searchParams.get('limit'));
      const toParam = parsed.searchParams.get('to');
      const lastOpen =
        toParam === null
          ? nowMs - MINUTE
          : Math.min(Math.trunc((Number(toParam) * 1_000) / MINUTE) * MINUTE, nowMs - MINUTE);
      const rows: string[][] = [];
      for (let i = limit - 1; i >= 0; i -= 1) {
        const openTime = lastOpen - i * MINUTE;
        if (openTime >= origin) {
          rows.push(candleRow(openTime, 100 + Math.trunc((openTime - origin) / MINUTE), 1));
        }
      }
      return new Response(JSON.stringify(rows), { status: 200 });
    };

    const provider = createGateProvider({ clock, fetch });

    // Single-page folded tail: 4 bars of 22m need (4 + 1) * 22 = 110 one-minute candles.
    const tail = await provider.fetchCandles(
      { symbol: 'BTC_USDT', timeframe: '22m', limit: 4 },
      { lane: 'interactive' },
    );
    expect(seenUrls).toHaveLength(1);
    expect(seenUrls[0]).toBe(
      'https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=BTC_USDT&interval=1m&limit=110',
    );
    expect(tail.ok).toBe(true);
    if (tail.ok) {
      expect(tail.value).toHaveLength(4);
    }

    // Multi-page native request: 1,500 one-minute candles page back via `to`.
    seenUrls.length = 0;
    const paged = await provider.fetchCandles(
      { symbol: 'BTC_USDT', timeframe: '1m', limit: 1_500 },
      { lane: 'interactive' },
    );
    expect(seenUrls).toHaveLength(2);
    expect(new URL(seenUrls[0] ?? '').searchParams.get('limit')).toBe('1000');
    expect(new URL(seenUrls[0] ?? '').searchParams.get('to')).not.toBeNull();
    expect(new URL(seenUrls[1] ?? '').searchParams.get('limit')).toBe('500');
    expect(paged.ok).toBe(true);
    if (paged.ok) {
      expect(paged.value).toHaveLength(1_500);
      for (let i = 1; i < paged.value.length; i += 1) {
        expect(paged.value[i - 1]?.openTime).toBeLessThan(paged.value[i]?.openTime ?? -1);
      }
    }
  });

  it('classifies HTTP 400, 403, 429 and 500 to typed ProviderErrors on candlesticks', async () => {
    const clock = new ManualClock(0);
    const responses: Array<{ status: number; headers?: Record<string, string> }> = [
      { status: 400 },
      { status: 403 },
      { status: 429, headers: { 'Retry-After': '2' } },
      { status: 429, headers: { 'Retry-After': '9' } },
      { status: 500 },
      { status: 500 },
    ];
    let index = 0;
    const fetch: FetchLike = async () => {
      const next = responses[index];
      index += 1;
      if (next === undefined) throw new Error('unexpected call');
      return new Response('', { status: next.status, headers: next.headers });
    };

    const provider = createGateProvider({ clock, fetch, random: () => 0 });

    const r400 = await provider.fetchCandles(
      { symbol: 'NOPE_USDT', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(r400).toEqual({
      ok: false,
      error: {
        kind: 'unknown_market',
        source: 'gate',
        message: GATE_UNKNOWN_MARKET_MESSAGE,
      },
    });

    const r403 = await provider.fetchCandles(
      { symbol: 'BTC_USDT', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(r403.ok).toBe(false);
    if (!r403.ok) {
      expect(r403.error.kind).toBe('region_blocked');
      expect(r403.error.message).toContain('not available in every country');
    }

    const r429Pending = provider.fetchCandles(
      { symbol: 'BTC_USDT', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    await clock.advance(2_000);
    const r429 = await r429Pending;
    expect(r429).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'gate',
        message: 'Network error: HTTP 429',
        retryAfterMs: 9_000,
      },
    });

    const r500Pending = provider.fetchCandles(
      { symbol: 'BTC_USDT', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    await clock.advance(1_000);
    const r500 = await r500Pending;
    expect(r500.ok).toBe(false);
    if (!r500.ok) {
      expect(r500.error.kind).toBe('network');
      if (r500.error.kind === 'network') {
        expect(r500.error.status).toBe(500);
      }
    }
  });

  it('lists tradable markets from /currency_pairs and classifies catalog errors', async () => {
    const urls: string[] = [];
    let call = 0;
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      call += 1;
      if (call === 1) {
        return new Response(
          JSON.stringify([
            { id: 'BTC_USDT', base: 'BTC', quote: 'USDT', trade_status: 'tradable' },
            { id: 'OLD_USDT', base: 'OLD', quote: 'USDT', trade_status: 'untradable' },
          ]),
          { status: 200 },
        );
      }
      if (call === 2) {
        return new Response('forbidden', { status: 403 });
      }
      return new Response('bad request', { status: 400 });
    };

    const provider = createGateProvider({ fetch, clock: new ManualClock(0) });
    expect(provider.markets.kind).toBe('listed');
    if (provider.markets.kind !== 'listed') return;

    const ok = await provider.markets.list({ lane: 'background' });
    expect(urls[0]).toBe('https://api.gateio.ws/api/v4/spot/currency_pairs');
    expect(ok).toEqual({
      ok: true,
      value: [
        {
          market: { source: 'gate', symbol: 'BTC_USDT' },
          symbol: 'BTC_USDT',
          base: 'BTC',
          quote: 'USDT',
          kind: 'spot',
        },
      ],
    });

    const blocked = await provider.markets.list({ lane: 'background' });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.kind).toBe('region_blocked');

    // Non-symbol endpoint HTTP 400 is a network error, not unknown_market.
    const badReq = await provider.markets.list({ lane: 'background' });
    expect(badReq.ok).toBe(false);
    if (!badReq.ok) expect(badReq.error.kind).toBe('network');
  });

  it('fetches REST quotes without retrying, preserves caller casing and classifies 403/429', async () => {
    const urls: string[] = [];
    let call = 0;
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      call += 1;
      if (call === 1) {
        return new Response(
          JSON.stringify([
            {
              currency_pair: 'BTC_USDT',
              last: '65100',
              change_percentage: '2',
              base_volume: '14040.69',
              quote_volume: '908513512.9',
            },
          ]),
          { status: 200 },
        );
      }
      if (call === 2) {
        return new Response('region blocked', { status: 403 });
      }
      return new Response('', { status: 429, headers: { 'Retry-After': '10' } });
    };

    const provider = createGateProvider({ fetch, clock: new ManualClock(0) });

    // Empty request skips the network.
    expect(await provider.quotes.fetch([], { lane: 'interactive' })).toEqual({
      ok: true,
      value: { quotes: new Map(), rejected: [], failed: [] },
    });
    expect(urls).toHaveLength(0);

    const ok = await provider.quotes.fetch(['btc_usdt'], { lane: 'interactive' });
    expect(urls[0]).toBe('https://api.gateio.ws/api/v4/spot/tickers');
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.quotes.get('btc_usdt')?.price).toBe(65_100);
      expect(ok.value.rejected).toEqual([]);
      expect(ok.value.failed).toEqual([]);
    }

    const blocked = await provider.quotes.fetch(['BTC_USDT'], { lane: 'interactive' });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.kind).toBe('region_blocked');

    // Quotes must not retry on 429 (`retry: 'never'`).
    const limited = await provider.quotes.fetch(['BTC_USDT'], { lane: 'interactive' });
    expect(limited).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'gate',
        message: 'Network error: HTTP 429',
        retryAfterMs: 10_000,
      },
    });
    expect(call).toBe(3);
  });

  it('enforces priority lanes on the shared limiter and rejects on AbortSignal', async () => {
    const clock = new ManualClock(0);
    const limiter = createSpacingLimiter(100, clock);
    const order: string[] = [];
    const fetch: FetchLike = async (url) => {
      const pair = new URL(url).searchParams.get('currency_pair') ?? '';
      order.push(pair);
      return new Response('[]', { status: 200 });
    };

    const provider = createGateProvider({ clock, limiter, fetch });
    const pFirst = provider.fetchCandles(
      { symbol: 'FIRST_USDT', timeframe: '1h', limit: 1 },
      { lane: 'background' },
    );
    const pBg = provider.fetchCandles(
      { symbol: 'BG_USDT', timeframe: '1h', limit: 1 },
      { lane: 'background' },
    );
    const pInteractive = provider.fetchCandles(
      { symbol: 'INTERACTIVE_USDT', timeframe: '1h', limit: 1 },
      { lane: 'interactive' },
    );

    await clock.advance(250);
    await Promise.all([pFirst, pBg, pInteractive]);
    expect(order).toEqual(['FIRST_USDT', 'INTERACTIVE_USDT', 'BG_USDT']);

    const controller = new AbortController();
    const reason = new Error('cancelled');
    controller.abort(reason);
    await expect(
      provider.fetchCandles(
        { symbol: 'BTC_USDT', timeframe: '1h', limit: 1 },
        { lane: 'interactive', signal: controller.signal },
      ),
    ).rejects.toBe(reason);
  });
});

describe.skipIf(process.env.MD_LIVE_TESTS !== '1')('Gate.io live smoke test', () => {
  it('live_gate_serves_candles_pairs_and_every_native', async () => {
    const provider = createGateProvider();

    expect(provider.markets.kind).toBe('listed');
    if (provider.markets.kind === 'listed') {
      const markets = await provider.markets.list({ lane: 'background' });
      expect(markets.ok).toBe(true);
      if (markets.ok) {
        const btc = markets.value.find((m) => m.symbol === 'BTC_USDT');
        expect(btc?.quote).toBe('USDT');
      }
    }

    for (const native of GATE_NATIVES) {
      const wanted = native === '1m' ? 1_500 : 350;
      const candles = await provider.fetchCandles(
        { symbol: 'BTC_USDT', timeframe: native, limit: wanted },
        { lane: 'interactive' },
      );
      expect(candles.ok, native).toBe(true);
      if (!candles.ok) continue;
      if (native === '1M') {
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

    const folded = await provider.fetchCandles(
      { symbol: 'BTC_USDT', timeframe: '22m', limit: 500 },
      { lane: 'interactive' },
    );
    expect(folded.ok).toBe(true);
    if (folded.ok) {
      expect(folded.value.length).toBeGreaterThanOrEqual(395);
      expect(folded.value.length).toBeLessThanOrEqual(420);
    }

    const quotes = await provider.quotes.fetch(['BTC_USDT'], { lane: 'interactive' });
    expect(quotes.ok).toBe(true);
    if (quotes.ok) {
      expect((quotes.value.quotes.get('BTC_USDT')?.price ?? 0) > 0).toBe(true);
    }

    const nope = await provider.fetchCandles(
      { symbol: 'NOPE_USDT', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(nope).toEqual({
      ok: false,
      error: {
        kind: 'unknown_market',
        source: 'gate',
        message: GATE_UNKNOWN_MARKET_MESSAGE,
      },
    });
  });
});
