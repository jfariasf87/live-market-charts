// Ported from DegenView src/service/market/okx.rs, src/service/market/live/okx.rs,
// src/service/watchlist_quotes/quote_stream/okx.rs and src/service/watchlist_quotes/provider.rs
// (GPL-3.0-only).
import { baseCount } from '@md/core/market/bucket';
import { parseTimeframe } from '@md/core/market/timeframe';
import { Candle, type Timeframe } from '@md/protocol/base';
import { SearchResult } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import { type FetchLike, ManualClock, planForSource } from '../shared/index.ts';
import {
  createOkxCandleStreamSpec,
  createOkxProvider,
  createOkxQuoteStreamSpec,
  OKX_CANDLE_MAX_SILENCE_MS,
  OKX_KEEPALIVE,
  OKX_LIMITS,
  OKX_NATIVES,
  OKX_QUOTE_MAX_SILENCE_MS,
  OKX_WS_BUSINESS_URL,
  OKX_WS_PUBLIC_URL,
  okxBar,
  okxInstrumentId,
  okxTimeframeFromBar,
  parseOkxCandleRow,
  parseOkxCandles,
  parseOkxInstruments,
  parseOkxTicker,
  parseOkxTickers,
} from './index.ts';

function tf(input: string): Timeframe {
  const parsed = parseTimeframe(input);
  if (!parsed.ok) throw new Error(`bad timeframe in test: ${input}`);
  return parsed.value;
}

function makeOkxCandleRows(
  openTimesNewestFirst: readonly number[],
  basePrice = 100,
): readonly (readonly string[])[] {
  return openTimesNewestFirst.map((openTime, index) => {
    const price = basePrice + index;
    return [
      String(openTime),
      String(price),
      String(price + 2),
      String(price - 1),
      String(price + 1),
      '10.5',
      '1050',
      '1050',
      '1',
    ];
  });
}

describe('okx REST parsers (ported from service/market/okx.rs)', () => {
  it('every_native_has_its_bar_and_nothing_else_does', () => {
    const bars = OKX_NATIVES.map((native) => {
      const token = okxBar(native);
      expect(token).not.toBeNull();
      return token;
    });
    expect(bars).toEqual([
      '1m',
      '3m',
      '5m',
      '15m',
      '30m',
      '1H',
      '2H',
      '4H',
      '6Hutc',
      '12Hutc',
      '1Dutc',
      '1Wutc',
      '1Mutc',
      '3Mutc',
    ]);
    for (const native of OKX_NATIVES) {
      const token = okxBar(native);
      expect(token).not.toBeNull();
      if (token !== null) {
        expect(okxTimeframeFromBar(token)).toBe(native);
      }
    }
    for (const other of ['2m', '8h', '2D', '3D', '2W', '2M', '6M', '1Y']) {
      expect(okxBar(tf(other)), other).toBeNull();
    }
  });

  function baseOf(timeframe: string): readonly [string, number] {
    const planned = planForSource('okx', tf(timeframe));
    if (!planned.ok) throw new Error(`expected plan for ${timeframe}`);
    const token = okxBar(planned.value.base);
    if (token === null) throw new Error(`expected bar for ${planned.value.base}`);
    return [token, baseCount(planned.value, 500)];
  }

  it('other_lengths_fold_the_coarsest_native_that_nests', () => {
    // A request for 500 candles also asks for the one the start cuts.
    expect(baseOf('1h')).toEqual(['1H', 500]);
    expect(baseOf('22m')).toEqual(['1m', 501 * 22]);
    expect(baseOf('3h')).toEqual(['1H', 501 * 3]);
    expect(baseOf('8h')).toEqual(['4H', 501 * 2]);
    expect(baseOf('3D')).toEqual(['1Dutc', 501 * 3]);
    expect(baseOf('1Y')).toEqual(['3Mutc', 501 * 4]);
  });

  it('symbols_are_okx_ids', () => {
    expect(okxInstrumentId('btc-usdt')).toBe('BTC-USDT');
    expect(okxInstrumentId('ETH/USDC')).toBe('ETH-USDC');
    expect(okxInstrumentId('sol')).toBe('SOL-USDT');
  });

  const ROWS = `{"code":"0","msg":"","data":[
    ["1700002800000","11","13","10","12","5.5","60","60","0"],
    ["1699999200000","10","12","9","11","42.5","450","450","1"]
  ]}`;

  it('rows_come_newest_first_and_leave_oldest_first', () => {
    const parsed = parseOkxCandles(ROWS, '1h');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value).toHaveLength(2);
    expect(parsed.value[0]).toEqual({
      openTime: 1_699_999_200_000,
      closeTime: 1_700_002_799_999,
      open: 10,
      high: 12,
      low: 9,
      close: 11,
      volume: 42.5,
    });
    expect(parsed.value[1]?.openTime).toBe(1_700_002_800_000);
    for (const candle of parsed.value) {
      expect(() => Candle.parse(candle)).not.toThrow();
    }
  });

  it('a_month_closes_when_the_next_calendar_month_opens', () => {
    // 2026-02-01 00:00 UTC.
    const row = ['1769904000000', '1', '2', '0.5', '1.5', '3', '4', '4', '1'];
    const parsed = parseOkxCandleRow(row, '1M');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // 2026-03-01 00:00 UTC, less a millisecond: February has 28 days.
    expect(parsed.value.closeTime).toBe(1_772_323_200_000 - 1);
  });

  it('an_error_answer_is_okxs_message', () => {
    const body = '{"code":"51001","msg":"Instrument ID doesn\'t exist.","data":[]}';
    const unknown = parseOkxCandles(body, '1h');
    expect(unknown).toEqual({
      ok: false,
      error: {
        kind: 'unknown_market',
        source: 'okx',
        message: "OKX: Instrument ID doesn't exist.",
      },
    });
    expect(parseOkxCandles('not json', '1h').ok).toBe(false);
    expect(parseOkxCandles('{"code":"0"}', '1h').ok).toBe(false);
    const badField = '{"code":"0","data":[["1700000000000","x","1","1","1","1"]]}';
    expect(parseOkxCandles(badField, '1h').ok).toBe(false);
  });

  it('the_catalog_keeps_only_live_markets_with_all_their_fields', () => {
    const body = `{"code":"0","data":[
      {"instId":"BTC-USDT","state":"live","baseCcy":"BTC","quoteCcy":"USDT"},
      {"instId":"OLD-USDT","state":"suspend","baseCcy":"OLD","quoteCcy":"USDT"},
      {"instId":"NOQUOTE","state":"live","baseCcy":"X","quoteCcy":""}
    ]}`;
    const pairs = parseOkxInstruments(body);
    expect(pairs.ok).toBe(true);
    if (!pairs.ok) return;
    expect(pairs.value).toHaveLength(1);
    expect(pairs.value[0]).toEqual({
      market: { source: 'okx', symbol: 'BTC-USDT' },
      symbol: 'BTC-USDT',
      base: 'BTC',
      quote: 'USDT',
      kind: 'spot',
    });
    expect(() => SearchResult.parse(pairs.value[0])).not.toThrow();
    expect(parseOkxInstruments('not json').ok).toBe(false);
  });
});

describe('okx candle stream (ported from service/market/live/okx.rs)', () => {
  it('one_message_subscribes_every_market_to_the_bar_of_the_base_candle', () => {
    const spec = createOkxCandleStreamSpec();
    const subs = [
      { symbol: 'btc-usdt', base: '1D' as const },
      { symbol: 'ETH-USDT', base: '1D' as const },
    ];
    expect(spec.url(subs)).toBe(OKX_WS_BUSINESS_URL);
    const frames = spec.subscribeFrames(subs);
    expect(frames).toHaveLength(1);
    const message = JSON.parse(String(frames[0])) as { op: string; args: unknown };
    expect(message.op).toBe('subscribe');
    expect(message.args).toEqual([
      { channel: 'candle1Dutc', instId: 'BTC-USDT' },
      { channel: 'candle1Dutc', instId: 'ETH-USDT' },
    ]);
    expect(spec.keepalive).toEqual(OKX_KEEPALIVE);
    expect(spec.keepalive).toEqual({ kind: 'text', frame: 'ping', pongPrefix: 'pong' });
    expect(spec.maxSilenceMs).toBe(OKX_CANDLE_MAX_SILENCE_MS);
  });

  it('a_length_okx_has_no_bar_for_has_no_session', () => {
    const spec = createOkxCandleStreamSpec();
    expect(spec.subscribeFrames([{ symbol: 'BTC-USDT', base: tf('8h') }])).toEqual([]);
    expect(spec.unsubscribeFrames?.([{ symbol: 'BTC-USDT', base: tf('8h') }])).toEqual([]);
  });

  it('parses_a_candle_push_with_the_close_of_its_bucket', () => {
    const spec = createOkxCandleStreamSpec();
    const text =
      '{"arg":{"channel":"candle1H","instId":"BTC-USDT"},"data":[["1699999200000","10","12","9","11","42.5","450","450","0"]]}';
    const parsed = spec.parse(text);
    expect(parsed).toHaveLength(1);
    const kline = parsed[0];
    expect(kline).toBeDefined();
    if (kline === undefined) return;
    expect(kline.symbol).toBe('BTC-USDT');
    expect(kline.base).toBe('1h');
    expect(kline.candle.openTime).toBe(1_699_999_200_000);
    expect(kline.candle.closeTime).toBe(1_700_002_799_999);
    expect([kline.candle.open, kline.candle.high, kline.candle.low, kline.candle.close]).toEqual([
      10, 12, 9, 11,
    ]);
    expect(kline.candle.volume).toBe(42.5);
  });

  it('answers_and_errors_are_not_candles', () => {
    const spec = createOkxCandleStreamSpec();
    for (const ignored of [
      '{"event":"subscribe","arg":{"channel":"candle1m","instId":"BTC-USDT"},"connId":"a"}',
      '{"event":"error","msg":"Wrong URL or channel","code":"60018"}',
      '{"arg":{"channel":"candle1m","instId":"BTC-USDT"},"data":[]}',
      '{"arg":{"channel":"candle1m","instId":"BTC-USDT"},"data":[["x"]]}',
      'not json',
    ]) {
      expect(spec.parse(ignored), ignored).toEqual([]);
    }
    expect(spec.parse(new Uint8Array([1, 2, 3]))).toEqual([]);
  });
});

describe('okx quote stream (ported from service/watchlist_quotes/quote_stream/okx.rs)', () => {
  it('one_message_subscribes_every_product', () => {
    const spec = createOkxQuoteStreamSpec();
    const subs = [{ symbol: 'BTC-USDT' }, { symbol: 'ETH-USDT' }];
    expect(spec.url(subs)).toBe(OKX_WS_PUBLIC_URL);
    const frames = spec.subscribeFrames(subs);
    expect(frames).toHaveLength(1);
    const message = JSON.parse(String(frames[0])) as { op: string; args: unknown };
    expect(message.op).toBe('subscribe');
    expect(message.args).toEqual([
      { channel: 'tickers', instId: 'BTC-USDT' },
      { channel: 'tickers', instId: 'ETH-USDT' },
    ]);
    expect(spec.keepalive).toEqual({ kind: 'text', frame: 'ping', pongPrefix: 'pong' });
    expect(spec.maxSilenceMs).toBe(OKX_QUOTE_MAX_SILENCE_MS);
  });

  it('parses_a_ticker_push_and_ignores_the_rest', () => {
    const spec = createOkxQuoteStreamSpec();
    const text =
      '{"arg":{"channel":"tickers","instId":"BTC-USDT"},"data":[{"instType":"SPOT","instId":"BTC-USDT","last":"64370.7","open24h":"64561.6","vol24h":"10021.2","volCcy24h":"648492231.3","ts":"1794904542764"}]}';
    const parsed = spec.parse(text);
    expect(parsed).toHaveLength(1);
    const tick = parsed[0];
    expect(tick).toBeDefined();
    if (tick === undefined) return;
    expect(tick.symbol).toBe('BTC-USDT');
    expect(tick.quote.price).toBe(64_370.7);
    expect(tick.quote.referencePrice).toBe(64_561.6);
    expect(tick.quote.time).toBe(1_794_904_542_764);
    expect([tick.quote.volume24h, tick.quote.volumeUnit]).toEqual([648_492_231.3, 'quote']);

    for (const ignored of [
      '{"event":"subscribe","arg":{"channel":"tickers","instId":"BTC-USDT"},"connId":"a"}',
      '{"event":"error","msg":"Wrong URL or channel","code":"60018"}',
      '{"arg":{"channel":"tickers","instId":"BTC-USDT"},"data":[{"instId":"BTC-USDT","last":"0"}]}',
      '{"arg":{"channel":"tickers","instId":"BTC-USDT"},"data":[]}',
      'not json',
    ]) {
      expect(spec.parse(ignored), ignored).toEqual([]);
    }
    expect(spec.parse(new Uint8Array([1, 2, 3]))).toEqual([]);
  });
});

describe('okx REST quotes parser (ported from service/watchlist_quotes/provider.rs)', () => {
  it('okx_answers_every_spot_market_and_the_requested_ones_are_kept', () => {
    const body = `{"code":"0","data":[
      {"instId":"BTC-USDT","last":"64370.7","open24h":"64561.6","vol24h":"10021.2","volCcy24h":"648492231.3","ts":"1794904542764"},
      {"instId":"ETH-BTC","last":"0.05","open24h":"0.049","vol24h":"2000","volCcy24h":"100","ts":"1794904542765"},
      {"instId":"DEAD-USDT","last":"0","open24h":"1","vol24h":"1","volCcy24h":"1","ts":"1"},
      {"instId":"SOL-USDT","last":"150","open24h":"","vol24h":"5","volCcy24h":"750","ts":"1794904542766"}
    ]}`;
    const result = parseOkxTickers(body, ['BTC-USDT', 'ETH-BTC', 'DEAD-USDT', 'MISSING-USDT']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const quotes = result.value;
    expect(quotes.size).toBe(2);

    const btc = quotes.get('BTC-USDT');
    expect(btc).toBeDefined();
    if (btc === undefined) return;
    expect(btc.price).toBe(64_370.7);
    expect(btc.referencePrice).toBe(64_561.6);
    expect(btc.time).toBe(1_794_904_542_764);
    expect([btc.volume24h, btc.volumeUnit]).toEqual([648_492_231.3, 'quote']);

    // A pair quoted in BTC reports the units traded, not a dollar figure.
    const eth = quotes.get('ETH-BTC');
    expect(eth).toBeDefined();
    if (eth === undefined) return;
    expect([eth.volume24h, eth.volumeUnit]).toEqual([2_000, 'base']);

    // An empty open is no reference.
    const sol = parseOkxTicker({
      instId: 'SOL-USDT',
      last: '150',
      open24h: '',
      vol24h: '5',
      volCcy24h: '750',
    });
    expect(sol).not.toBeNull();
    expect(sol?.[1].referencePrice).toBeUndefined();
  });

  it('okx_reports_its_own_error_and_odd_answers', () => {
    const failure = parseOkxTickers('{"code":"50011","msg":"Too many requests","data":[]}', []);
    expect(failure).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'okx',
        message: 'OKX: Too many requests',
      },
    });
    const invalidJson = parseOkxTickers('not json', []);
    expect(invalidJson.ok).toBe(false);
    if (!invalidJson.ok) expect(invalidJson.error.kind).toBe('data');
    const missingData = parseOkxTickers('{"code":"0"}', []);
    expect(missingData.ok).toBe(false);
    if (!missingData.ok) expect(missingData.error.kind).toBe('data');
  });
});

describe('OkxProvider fake-fetch contract', () => {
  it('exposes OKX metadata, natives and limits', () => {
    const provider = createOkxProvider({ clock: new ManualClock(0) });
    expect(provider.source).toBe('okx');
    expect(provider.natives).toBe(OKX_NATIVES);
    expect(provider.limits).toEqual(OKX_LIMITS);
    expect(provider.limits.pageSize).toBe(300);
    expect(provider.limits.maxPages).toBe(120);
    expect(provider.limits.rate).toEqual({ kind: 'spacing', gapMs: 100 });
    expect(provider.limits.history).toEqual({ kind: 'unbounded' });
    expect(provider.markets.kind).toBe('listed');
    expect(provider.quotes?.maxSymbols).toBe(2_000);
  });

  it('fetches single-page newest candles from /market/candles and folds non-native timeframes', async () => {
    const urls: string[] = [];
    const hourMs = 3_600_000;
    const baseOpen = Date.UTC(2024, 0, 1);
    const clock = new ManualClock(baseOpen + 100 * hourMs);

    const fetch: FetchLike = async (url) => {
      urls.push(url);
      // 8h folds from 4h: 2 * (3 + 1) = 8 base candles requested.
      const times = Array.from({ length: 8 }, (_, i) => baseOpen + (7 - i) * 4 * hourMs);
      return new Response(JSON.stringify({ code: '0', msg: '', data: makeOkxCandleRows(times) }), {
        status: 200,
      });
    };

    const provider = createOkxProvider({ fetch, clock });
    const result = await provider.fetchCandles(
      { symbol: 'btc/usdt', timeframe: '8h', limit: 3 },
      { lane: 'interactive' },
    );

    expect(urls).toEqual([
      'https://www.okx.com/api/v5/market/candles?instId=BTC-USDT&bar=4H&limit=8',
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(3);
    expect(result.value[0]?.openTime).toBe(baseOpen + 8 * hourMs);
    expect(result.value[1]?.openTime).toBe(baseOpen + 16 * hourMs);
    expect(result.value[2]?.openTime).toBe(baseOpen + 24 * hourMs);
    expect(result.value[2]?.closeTime).toBe(baseOpen + 32 * hourMs - 1);
  });

  it('pages back through /market/history-candles with 100 ms spacing when requested exceeds 300', async () => {
    const hourMs = 3_600_000;
    const origin = Date.UTC(2024, 0, 1);
    const total = 350;
    const clock = new ManualClock(origin + total * hourMs);
    const requests: { readonly url: string; readonly atMs: number }[] = [];

    const fetch: FetchLike = async (url) => {
      requests.push({ url, atMs: clock.now() });
      const parsed = new URL(url);
      const limit = Number(parsed.searchParams.get('limit'));
      const after = Number(parsed.searchParams.get('after'));
      const matching: number[] = [];
      for (let i = total - 1; i >= 0; i -= 1) {
        const openTime = origin + i * hourMs;
        if (openTime < after) {
          matching.push(openTime);
          if (matching.length >= limit) break;
        }
      }
      return new Response(
        JSON.stringify({ code: '0', msg: '', data: makeOkxCandleRows(matching) }),
        { status: 200 },
      );
    };

    const provider = createOkxProvider({ fetch, clock });
    const pending = provider.fetchCandles(
      { symbol: 'BTC-USDT', timeframe: '1h', limit: 350 },
      { lane: 'interactive' },
    );
    await clock.advance(200);
    const result = await pending;

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(350);
    expect(result.value[0]?.openTime).toBe(origin);
    expect(result.value.at(-1)?.openTime).toBe(origin + 349 * hourMs);

    expect(requests).toHaveLength(2);
    expect(requests[0]?.url).toBe(
      `https://www.okx.com/api/v5/market/history-candles?instId=BTC-USDT&bar=1H&limit=300&after=${origin + total * hourMs + 1}`,
    );
    expect(requests[1]?.url).toBe(
      `https://www.okx.com/api/v5/market/history-candles?instId=BTC-USDT&bar=1H&limit=50&after=${origin + 50 * hourMs}`,
    );
    expect((requests[1]?.atMs ?? 0) - (requests[0]?.atMs ?? 0)).toBe(100);
  });

  it('short-circuits zero limits and empty ranges without calling fetch', async () => {
    let calls = 0;
    const fetch: FetchLike = async () => {
      calls += 1;
      return new Response('{}', { status: 200 });
    };
    const provider = createOkxProvider({ fetch, clock: new ManualClock(0) });

    expect(
      await provider.fetchCandles(
        { symbol: 'BTC-USDT', timeframe: '1h', limit: 0 },
        { lane: 'interactive' },
      ),
    ).toEqual({ ok: true, value: [] });
    expect(
      await provider.fetchCandlesRange(
        { symbol: 'BTC-USDT', timeframe: '1h', startMs: 1_000, endMs: 1_000, max: 10 },
        { lane: 'background' },
      ),
    ).toEqual({ ok: true, value: [] });
    expect(await provider.quotes.fetch([], { lane: 'interactive' })).toEqual({
      ok: true,
      value: { quotes: new Map(), rejected: [], failed: [] },
    });
    expect(calls).toBe(0);
  });

  it('fetches live spot market catalog and batched REST quotes', async () => {
    const urls: string[] = [];
    const clock = new ManualClock(0);
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      if (url.includes('/public/instruments')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: [
              { instId: 'BTC-USDT', state: 'live', baseCcy: 'BTC', quoteCcy: 'USDT' },
              { instId: 'OLD-USDT', state: 'suspend', baseCcy: 'OLD', quoteCcy: 'USDT' },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          code: '0',
          data: [
            {
              instId: 'BTC-USDT',
              last: '64370.7',
              open24h: '64561.6',
              vol24h: '10021.2',
              volCcy24h: '648492231.3',
              ts: '1794904542764',
            },
          ],
        }),
        { status: 200 },
      );
    };

    const provider = createOkxProvider({ fetch, clock });
    if (provider.markets.kind !== 'listed') throw new Error('expected listed catalog');

    const listed = await provider.markets.list({ lane: 'background' });
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.value).toEqual([
        {
          market: { source: 'okx', symbol: 'BTC-USDT' },
          symbol: 'BTC-USDT',
          base: 'BTC',
          quote: 'USDT',
          kind: 'spot',
        },
      ]);
    }

    const pendingQuotes = provider.quotes.fetch(['btc-usdt', 'MISSING-USDT'], {
      lane: 'interactive',
    });
    await clock.advance(100);
    const quoteRes = await pendingQuotes;
    expect(quoteRes.ok).toBe(true);
    if (quoteRes.ok) {
      expect(quoteRes.value.rejected).toEqual([]);
      expect(quoteRes.value.failed).toEqual([]);
      expect(quoteRes.value.quotes.size).toBe(1);
      expect(quoteRes.value.quotes.get('btc-usdt')?.price).toBe(64_370.7);
    }

    expect(urls).toEqual([
      'https://www.okx.com/api/v5/public/instruments?instType=SPOT',
      'https://www.okx.com/api/v5/market/tickers?instType=SPOT',
    ]);
  });

  it('maps HTTP and OKX API errors to typed ProviderError kinds', async () => {
    const clock = new ManualClock(0);
    const replies: readonly Response[] = [
      new Response('forbidden', { status: 403 }),
      new Response('unavailable for legal reasons', { status: 451 }),
      new Response('too many', { status: 429, headers: { 'Retry-After': '3' } }),
      new Response(JSON.stringify({ code: '50011', msg: 'Requests too frequent', data: [] }), {
        status: 200,
      }),
      new Response(
        JSON.stringify({ code: '51001', msg: "Instrument ID doesn't exist.", data: [] }),
        {
          status: 200,
        },
      ),
      new Response(JSON.stringify({ code: '50000', msg: 'Body cannot be empty', data: [] }), {
        status: 200,
      }),
    ];
    let index = 0;
    const fetch: FetchLike = async () => {
      const reply = replies[index];
      index += 1;
      if (reply === undefined) throw new Error('unexpected fetch');
      return reply;
    };

    const provider = createOkxProvider({ fetch, clock });

    const r403 = await provider.quotes.fetch(['BTC-USDT'], { lane: 'interactive' });
    expect(r403.ok).toBe(false);
    if (!r403.ok) expect(r403.error.kind).toBe('region_blocked');

    const p451 = provider.quotes.fetch(['BTC-USDT'], { lane: 'interactive' });
    await clock.advance(100);
    const r451 = await p451;
    expect(r451.ok).toBe(false);
    if (!r451.ok) expect(r451.error.kind).toBe('region_blocked');

    const p429 = provider.quotes.fetch(['BTC-USDT'], { lane: 'interactive' });
    await clock.advance(100);
    const r429 = await p429;
    expect(r429).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'okx',
        message: 'Network error: HTTP 429',
        retryAfterMs: 3_000,
      },
    });

    const p50011 = provider.quotes.fetch(['BTC-USDT'], { lane: 'interactive' });
    await clock.advance(100);
    const r50011 = await p50011;
    expect(r50011).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'okx',
        message: 'OKX: Requests too frequent',
      },
    });

    const p51001 = provider.fetchCandles(
      { symbol: 'NOPE-USDT', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    await clock.advance(100);
    const r51001 = await p51001;
    expect(r51001).toEqual({
      ok: false,
      error: {
        kind: 'unknown_market',
        source: 'okx',
        message: "OKX: Instrument ID doesn't exist.",
      },
    });

    const p50000 = provider.fetchCandles(
      { symbol: 'BTC-USDT', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    await clock.advance(100);
    const r50000 = await p50000;
    expect(r50000).toEqual({
      ok: false,
      error: {
        kind: 'other',
        source: 'okx',
        message: 'OKX: Body cannot be empty',
      },
    });
  });

  it('serves interactive requests ahead of background requests on the shared limiter', async () => {
    const clock = new ManualClock(0);
    const order: string[] = [];
    const fetch: FetchLike = async (url) => {
      order.push(url);
      return new Response(JSON.stringify({ code: '0', msg: '', data: [] }), { status: 200 });
    };
    const provider = createOkxProvider({ fetch, clock });

    const first = provider.fetchCandles(
      { symbol: 'BTC-USDT', timeframe: '1h', limit: 5 },
      { lane: 'background' },
    );
    const bg = provider.fetchCandles(
      { symbol: 'ETH-USDT', timeframe: '1h', limit: 5 },
      { lane: 'background' },
    );
    const interactive = provider.fetchCandles(
      { symbol: 'SOL-USDT', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );

    await clock.advance(300);
    await Promise.all([first, bg, interactive]);

    expect(order.map((url) => new URL(url).searchParams.get('instId'))).toEqual([
      'BTC-USDT',
      'SOL-USDT',
      'ETH-USDT',
    ]);
  });

  it('honours AbortSignal cancellation without wrapping it in ProviderError', async () => {
    const clock = new ManualClock(0);
    const controller = new AbortController();
    const reason = new Error('caller cancelled');
    controller.abort(reason);

    const provider = createOkxProvider({ clock });
    await expect(
      provider.fetchCandles(
        { symbol: 'BTC-USDT', timeframe: '1h', limit: 10 },
        { lane: 'interactive', signal: controller.signal },
      ),
    ).rejects.toBe(reason);
  });
});
