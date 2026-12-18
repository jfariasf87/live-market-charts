// Ported from DegenView src/service/market/geckoterminal.rs and src/service/market/dexscreener.rs
// (GPL-3.0-only).
import { daysFromCivil } from '@md/core/format';
import { isNativePlan } from '@md/core/market/bucket';
import { parseTimeframe } from '@md/core/market/timeframe';
import type { Candle } from '@md/protocol/base';
import { SearchResult } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import { otherError } from '../provider/index.ts';
import {
  createSpacingLimiter,
  type FetchLike,
  ManualClock,
  planForSource,
} from '../shared/index.ts';
import {
  createGeckoTerminalProvider,
  createGeckoTerminalWindow,
  GECKOTERMINAL_HISTORY_DAYS,
  GECKOTERMINAL_LIMITS,
  GECKOTERMINAL_NATIVES,
  GECKOTERMINAL_NETWORK_TTL_MS,
  GECKOTERMINAL_PAGE,
  GECKOTERMINAL_RATE_GAP_MS,
  GECKOTERMINAL_SIDE_TTL_MS,
  type GeckoTerminalWindow,
  geckoterminalOhlcvUrl,
  parseDexScreenerSearch,
  parseGeckoTerminalOhlcv,
  parsePoolNetwork,
  parsePoolSymbols,
  shapeGeckoTerminalCandles,
  tradedSide,
} from './index.ts';

const DAY_MS = 86_400_000;

function windowFor(timeframe: string, limit: number): GeckoTerminalWindow {
  const parsed = parseTimeframe(timeframe);
  if (!parsed.ok) throw new Error(`invalid timeframe: ${timeframe}`);
  const planned = planForSource('dex_screener', parsed.value);
  if (!planned.ok) throw new Error(planned.error.message);
  return createGeckoTerminalWindow(planned.value, limit);
}

function daily(start: number, days: readonly number[]): Candle[] {
  return days.map((day) => {
    const openTime = start + day * DAY_MS;
    return {
      openTime,
      closeTime: openTime,
      open: 10.0,
      high: 12.0 + day,
      low: 9.0,
      close: 11.0,
      volume: 1.0,
    };
  });
}

describe('geckoterminal planning, shaping and quote-side flip (ported from service/market/geckoterminal.rs)', () => {
  it('a_native_length_is_asked_for_as_it_is', () => {
    for (const [token, unit, aggregate] of [
      ['1m', 'minute', 1],
      ['5m', 'minute', 5],
      ['15m', 'minute', 15],
      ['1h', 'hour', 1],
      ['4h', 'hour', 4],
      ['12h', 'hour', 12],
      ['1d', 'day', 1],
    ] as const) {
      const hourly = windowFor(token, 500);
      expect([hourly.timeframe, hourly.aggregate], token).toEqual([unit, aggregate]);
      expect(hourly.fetchLimit, token).toBe(500);
      expect(isNativePlan(hourly.plan), token).toBe(true);
    }
  });

  it('other_lengths_fold_the_coarsest_native_that_nests_up_to_a_page', () => {
    const threeHours = windowFor('3h', 100);
    expect([threeHours.timeframe, threeHours.aggregate]).toEqual(['hour', 1]);
    expect(threeHours.fetchLimit).toBe(101 * 3);

    const weekly = windowFor('1w', 500);
    expect(weekly.timeframe).toBe('day');
    expect(isNativePlan(weekly.plan)).toBe(false);
    expect(weekly.fetchLimit).toBe(GECKOTERMINAL_PAGE);

    const odd = windowFor('22m', 100);
    expect([odd.timeframe, odd.aggregate]).toEqual(['minute', 1]);
  });

  it('weeks_are_folded_on_the_calendar_not_in_equal_runs', () => {
    // 2024-01-01 is a Monday. Days 2 and 3 never traded, and the pool has far fewer days than
    // the 500 bars asked for, which used to come back as mislabelled daily bars.
    const monday = daysFromCivil(2024, 1, 1) * DAY_MS;
    const raw = daily(monday, [0, 1, 4, 5, 6, 7, 8, 9, 10]);
    const now = monday + 10 * DAY_MS + 1_000;
    const weeks = shapeGeckoTerminalCandles(raw, windowFor('1w', 500), now);
    expect(weeks).toHaveLength(2);
    expect(weeks[0]?.openTime).toBe(monday);
    expect(weeks[0]?.closeTime).toBe(monday + 7 * DAY_MS - 1);
    expect(weeks[1]?.openTime).toBe(monday + 7 * DAY_MS);
    // Filled days are flat, so only days that traded add volume.
    expect(weeks[0]?.volume).toBe(5.0);
    expect(weeks[0]?.high).toBe(18.0);
  });

  it('empty_days_are_filled_up_to_today', () => {
    const start = daysFromCivil(2024, 1, 1) * DAY_MS;
    const now = start + 6 * DAY_MS + 5;
    const days = shapeGeckoTerminalCandles(daily(start, [0, 1, 4]), windowFor('1d', 500), now);
    expect(days).toHaveLength(7);
    expect(days[2]?.volume).toBe(0.0);
    expect(days[2]?.open).toBe(11.0);
    expect(days[6]?.openTime).toBe(start + 6 * DAY_MS);
    expect(days[6]?.closeTime).toBe((days[6]?.openTime ?? 0) + DAY_MS - 1);
  });

  it('keeps the first of two rows for one bucket, as served', () => {
    const start = daysFromCivil(2024, 1, 1) * DAY_MS;
    const hourMs = 3_600_000;
    const row = (hour: number, close: number): Candle => ({
      openTime: start + hour * hourMs,
      closeTime: start + (hour + 1) * hourMs - 1,
      open: 1,
      high: 10,
      low: 0.5,
      close,
      volume: 1,
    });
    // Newest first, as GeckoTerminal serves them, with hour 1 twice.
    const raw = [row(2, 3), row(1, 2.5), row(1, 9), row(0, 1)];
    const hours = shapeGeckoTerminalCandles(raw, windowFor('1h', 10), start + 3 * hourMs - 1);
    expect(hours.map((candle) => candle.close)).toEqual([1, 2.5, 3]);
  });

  it('drops the fold fragment at the start of a full page, not of a pool that began there', () => {
    // 2 hours fold from GeckoTerminal's hours; one 2-hour candle asks for (1 + 1) × 2 = 4 hours.
    const start = daysFromCivil(2024, 1, 1) * DAY_MS;
    const hourMs = 3_600_000;
    const window = windowFor('2h', 1);
    expect(window.fetchLimit).toBe(4);
    const hour = (index: number): Candle => ({
      openTime: start + index * hourMs,
      closeTime: start + (index + 1) * hourMs - 1,
      open: 1,
      high: 2,
      low: 0.5,
      close: 1.5,
      volume: 1,
    });
    // A full page (4 rows) was cut by the request: hour 1 is half of the 00:00 candle, so it goes.
    const full = shapeGeckoTerminalCandles(
      [hour(1), hour(2), hour(3), hour(4)],
      window,
      start + 5 * hourMs - 1,
    );
    expect(full.map((candle) => candle.openTime)).toEqual([start + 2 * hourMs, start + 4 * hourMs]);
    // A short page is where the pool's history begins: its first candle stays.
    const short = shapeGeckoTerminalCandles(
      [hour(1), hour(2), hour(3)],
      window,
      start + 4 * hourMs - 1,
    );
    expect(short.map((candle) => candle.openTime)).toEqual([start, start + 2 * hourMs]);
  });

  it('a_pool_listing_the_stablecoin_first_is_charted_by_its_quote', () => {
    expect(tradedSide('USDT', 'MCADE')).toBe('quote');
    expect(tradedSide('usdc', 'WEN')).toBe('quote');
    expect(tradedSide('WBNB', 'WSM')).toBe('quote');
    expect(tradedSide('MCADE', 'USDT')).toBe('base');
    expect(tradedSide('WSM', 'WBNB')).toBe('base');
    // Two quote assets, or two traded tokens: nothing says to flip, so the base stays.
    expect(tradedSide('ETH', 'USDC')).toBe('base');
    expect(tradedSide('PEPE', 'WIF')).toBe('base');
  });

  it('pool_symbols_come_from_the_included_tokens', () => {
    const body = `{"data":{"relationships":{
      "base_token":{"data":{"id":"eth_0xdac1","type":"token"}},
      "quote_token":{"data":{"id":"eth_0xed32","type":"token"}}}},
      "included":[
        {"id":"eth_0xed32","type":"token","attributes":{"symbol":"MCADE"}},
        {"id":"eth_0xdac1","type":"token","attributes":{"symbol":"USDT"}}]}`;
    expect(parsePoolSymbols(body)).toEqual(['USDT', 'MCADE']);
    expect(parsePoolSymbols('{"data":{}}')).toBeNull();
    expect(parsePoolSymbols('not json')).toBeNull();
  });

  it('parses OHLCV rows, network lookups and OHLCV URLs', () => {
    const ohlcv = parseGeckoTerminalOhlcv(
      JSON.stringify({
        data: {
          attributes: {
            ohlcv_list: [
              [1_700_003_600, 11, 13, 10, 12, 500.5],
              [1_700_000_000, 10, 12, 9, 11, null],
              [1_700_007_200, 'bad', 1, 1, 1, 1],
              [1_700_010_800, 1, 2],
            ],
          },
        },
      }),
      3_600_000,
    );
    expect(ohlcv).toEqual({
      ok: true,
      value: [
        {
          openTime: 1_700_003_600_000,
          closeTime: 1_700_007_199_999,
          open: 11,
          high: 13,
          low: 10,
          close: 12,
          volume: 500.5,
        },
        {
          openTime: 1_700_000_000_000,
          closeTime: 1_700_003_599_999,
          open: 10,
          high: 12,
          low: 9,
          close: 11,
          volume: 0,
        },
      ],
    });
    expect(parseGeckoTerminalOhlcv('{}', 3_600_000)).toEqual({
      ok: false,
      error: otherError('dex_screener', 'No chart data for this pool'),
    });
    expect(parseGeckoTerminalOhlcv('not json', 3_600_000).ok).toBe(false);

    expect(
      parsePoolNetwork(
        JSON.stringify({
          data: [
            { id: 'solana_0xother', attributes: { address: '0xother' } },
            { id: 'polygon_pos_0xAbC', attributes: { address: '0xAbC' } },
          ],
        }),
        '0xabc',
      ),
    ).toEqual({ ok: true, value: 'polygon_pos' });
    expect(parsePoolNetwork('{"data":[]}', '0xmissing')).toEqual({
      ok: false,
      error: otherError('dex_screener', 'Pool not indexed by GeckoTerminal'),
    });

    const url = geckoterminalOhlcvUrl('eth', '0xPool', 'quote', windowFor('4h', 50), 1_700_000_000);
    expect(url).toBe(
      'https://api.geckoterminal.com/api/v2/networks/eth/pools/0xPool/ohlcv/hour?aggregate=4&limit=50&currency=usd&token=quote&before_timestamp=1700000000',
    );
  });
});

describe('dexscreener search (ported from service/market/dexscreener.rs)', () => {
  it('search_dedupes_by_pair_keeping_highest_liquidity', () => {
    const body = `{"pairs":[
      {"baseToken":{"symbol":"WIF"},"quoteToken":{"symbol":"SOL"},"pairAddress":"a1","priceUsd":"2.5","liquidity":{"usd":1000.0}},
      {"baseToken":{"symbol":"WIF"},"quoteToken":{"symbol":"SOL"},"pairAddress":"a2","priceUsd":"2.6","liquidity":{"usd":5000.0}}
    ]}`;
    const result = parseDexScreenerSearch(body, 'wif');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(1);
    expect(result.value[0]).toEqual({
      market: { source: 'dex_screener', symbol: 'a2' },
      symbol: 'WIF/SOL',
      base: 'WIF',
      quote: 'SOL',
      kind: 'dex_pool',
      price: 2.6,
    });
    expect(SearchResult.parse(result.value[0])).toEqual(result.value[0]);
  });
});

describe('GeckoTerminalProvider with fake fetch', () => {
  it('exposes GeckoTerminal metadata, natives, 2.2 s spacing, 180-day reach and searched catalog', () => {
    const provider = createGeckoTerminalProvider();
    expect(provider.source).toBe('dex_screener');
    expect(provider.natives).toEqual(GECKOTERMINAL_NATIVES);
    expect(provider.natives).toEqual(['1m', '5m', '15m', '1h', '4h', '12h', '1D']);
    expect(provider.limits).toEqual(GECKOTERMINAL_LIMITS);
    expect(provider.limits.rate).toEqual({ kind: 'spacing', gapMs: GECKOTERMINAL_RATE_GAP_MS });
    expect(provider.limits.pageSize).toBe(GECKOTERMINAL_PAGE);
    expect(provider.limits.history).toEqual({
      kind: 'duration',
      ms: GECKOTERMINAL_HISTORY_DAYS * DAY_MS,
    });
    expect(provider.markets.kind).toBe('searched');
    expect(provider.fetchCandlesRange).toBeDefined();
    expect('quotes' in provider ? provider.quotes : undefined).toBeUndefined();
    expect('candleStream' in provider ? provider.candleStream : undefined).toBeUndefined();
    expect('quoteStream' in provider ? provider.quoteStream : undefined).toBeUndefined();
  });

  it('resolves network, flips stablecoin-base pool to token=quote, fills gaps and caches lookups', async () => {
    const origin = daysFromCivil(2024, 1, 1) * DAY_MS;
    const hourMs = 3_600_000;
    const clock = new ManualClock(origin + 3 * hourMs + 10);
    const urls: string[] = [];

    const fetch: FetchLike = async (url) => {
      urls.push(url);
      if (url.includes('/search/pools?')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 'eth_0xpool1', attributes: { address: '0xPool1' } }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('include=base_token,quote_token')) {
        return new Response(
          JSON.stringify({
            data: {
              relationships: {
                base_token: { data: { id: 'eth_0xdac1', type: 'token' } },
                quote_token: { data: { id: 'eth_0xed32', type: 'token' } },
              },
            },
            included: [
              { id: 'eth_0xdac1', attributes: { symbol: 'USDT' } },
              { id: 'eth_0xed32', attributes: { symbol: 'MCADE' } },
            ],
          }),
          { status: 200 },
        );
      }
      // OHLCV: hours 0 and 2 traded (newest first); hour 1 and hour 3 should be filled flat.
      return new Response(
        JSON.stringify({
          data: {
            attributes: {
              ohlcv_list: [
                [(origin + 2 * hourMs) / 1_000, 11, 13, 10, 12, 40],
                [origin / 1_000, 9, 11, 8, 10, 20],
              ],
            },
          },
        }),
        { status: 200 },
      );
    };

    const provider = createGeckoTerminalProvider({ fetch, clock });
    const firstPending = provider.fetchCandles(
      { symbol: '0xPool1', timeframe: '1h', limit: 10 },
      { lane: 'interactive' },
    );
    await clock.advance(GECKOTERMINAL_RATE_GAP_MS * 3);
    const first = await firstPending;

    expect(urls).toEqual([
      'https://api.geckoterminal.com/api/v2/search/pools?query=0xPool1',
      'https://api.geckoterminal.com/api/v2/networks/eth/pools/0xPool1?include=base_token,quote_token',
      'https://api.geckoterminal.com/api/v2/networks/eth/pools/0xPool1/ohlcv/hour?aggregate=1&limit=10&currency=usd&token=quote',
    ]);
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.value).toHaveLength(4);
      expect(first.value[0]?.openTime).toBe(origin);
      expect(first.value[1]?.openTime).toBe(origin + hourMs);
      expect(first.value[1]?.volume).toBe(0);
      expect(first.value[1]?.open).toBe(10);
      expect(first.value[3]?.openTime).toBe(origin + 3 * hourMs);
      expect(first.value[3]?.open).toBe(12);
    }

    // Second fetch reuses cached network and side, issuing only the OHLCV request.
    urls.length = 0;
    const secondPending = provider.fetchCandles(
      { symbol: '0xPool1', timeframe: '1h', limit: 2 },
      { lane: 'interactive' },
    );
    await clock.advance(GECKOTERMINAL_RATE_GAP_MS);
    const second = await secondPending;
    expect(urls).toEqual([
      'https://api.geckoterminal.com/api/v2/networks/eth/pools/0xPool1/ohlcv/hour?aggregate=1&limit=2&currency=usd&token=quote',
    ]);
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.value).toHaveLength(2);
    }

    // After network TTL (30 d) expires, network is looked up again while side (90 d) stays cached.
    await clock.advance(GECKOTERMINAL_NETWORK_TTL_MS);
    urls.length = 0;
    const thirdPending = provider.fetchCandles(
      { symbol: '0xPool1', timeframe: '1h', limit: 2 },
      { lane: 'interactive' },
    );
    await clock.advance(GECKOTERMINAL_RATE_GAP_MS * 2);
    await thirdPending;
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('/search/pools?');
    expect(urls[1]).toContain('/ohlcv/hour?');

    // After side TTL (90 d) expires, both network and side are refreshed.
    await clock.advance(GECKOTERMINAL_SIDE_TTL_MS);
    urls.length = 0;
    const fourthPending = provider.fetchCandles(
      { symbol: '0xPool1', timeframe: '1h', limit: 2 },
      { lane: 'interactive' },
    );
    await clock.advance(GECKOTERMINAL_RATE_GAP_MS * 3);
    await fourthPending;
    expect(urls).toHaveLength(3);
  });

  it('defaults to base without caching when pool symbols cannot be read', async () => {
    const origin = daysFromCivil(2024, 1, 1) * DAY_MS;
    const clock = new ManualClock(origin + 1_000);
    let sideLookups = 0;
    const ohlcvUrls: string[] = [];

    const fetch: FetchLike = async (url) => {
      if (url.includes('/search/pools?')) {
        return new Response(
          JSON.stringify({ data: [{ id: 'eth_0xpool2', attributes: { address: '0xPool2' } }] }),
          { status: 200 },
        );
      }
      if (url.includes('include=base_token,quote_token')) {
        sideLookups += 1;
        if (sideLookups === 1) {
          return new Response('server error', { status: 500 });
        }
        return new Response(
          JSON.stringify({
            data: {
              relationships: {
                base_token: { data: { id: 'eth_usdc', type: 'token' } },
                quote_token: { data: { id: 'eth_wen', type: 'token' } },
              },
            },
            included: [
              { id: 'eth_usdc', attributes: { symbol: 'USDC' } },
              { id: 'eth_wen', attributes: { symbol: 'WEN' } },
            ],
          }),
          { status: 200 },
        );
      }
      ohlcvUrls.push(url);
      return new Response(
        JSON.stringify({
          data: { attributes: { ohlcv_list: [[origin / 1_000, 1, 2, 0.5, 1.5, 10]] } },
        }),
        { status: 200 },
      );
    };

    const provider = createGeckoTerminalProvider({ fetch, clock });
    const firstPending = provider.fetchCandles(
      { symbol: '0xPool2', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    await clock.advance(GECKOTERMINAL_RATE_GAP_MS * 3);
    const first = await firstPending;
    expect(first.ok).toBe(true);
    expect(ohlcvUrls[0]).not.toContain('token=quote');

    // Because the failed lookup was not cached, the next call retries it and flips to token=quote.
    const secondPending = provider.fetchCandles(
      { symbol: '0xPool2', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    await clock.advance(GECKOTERMINAL_RATE_GAP_MS * 3);
    const second = await secondPending;
    expect(second.ok).toBe(true);
    expect(sideLookups).toBe(2);
    expect(ohlcvUrls[1]).toContain('&token=quote');
  });

  it('treats HTTP 401 with before_timestamp as end of 180-day history, but fails on fetchCandles', async () => {
    const origin = daysFromCivil(2024, 1, 1) * DAY_MS;
    const hourMs = 3_600_000;
    const clock = new ManualClock(origin + 10 * hourMs);
    let ohlcvMode: '401' | 'data' | 'empty' = 'data';
    const ohlcvUrls: string[] = [];

    const fetch: FetchLike = async (url) => {
      if (url.includes('/search/pools?')) {
        return new Response(
          JSON.stringify({ data: [{ id: 'sol_0xpool3', attributes: { address: '0xPool3' } }] }),
          { status: 200 },
        );
      }
      if (url.includes('include=base_token,quote_token')) {
        return new Response(
          JSON.stringify({
            data: {
              relationships: {
                base_token: { data: { id: 'sol_wif', type: 'token' } },
                quote_token: { data: { id: 'sol_usdc', type: 'token' } },
              },
            },
            included: [
              { id: 'sol_wif', attributes: { symbol: 'WIF' } },
              { id: 'sol_usdc', attributes: { symbol: 'USDC' } },
            ],
          }),
          { status: 200 },
        );
      }
      ohlcvUrls.push(url);
      if (ohlcvMode === '401') {
        return new Response('unauthorized', { status: 401 });
      }
      if (ohlcvMode === 'empty') {
        return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: [] } } }), {
          status: 200,
        });
      }
      // Hours 0 and 1 traded; range asks [origin, origin + 4h), so hours 2 and 3 fill up to endMs - 1.
      return new Response(
        JSON.stringify({
          data: {
            attributes: {
              ohlcv_list: [
                [(origin + hourMs) / 1_000, 2, 3, 1.5, 2.5, 100],
                [origin / 1_000, 1, 2, 0.5, 2, 50],
              ],
            },
          },
        }),
        { status: 200 },
      );
    };

    const provider = createGeckoTerminalProvider({ fetch, clock });

    // Empty / invalid range skips network.
    expect(
      await provider.fetchCandlesRange(
        { symbol: '0xPool3', timeframe: '1h', startMs: origin, endMs: origin, max: 5 },
        { lane: 'interactive' },
      ),
    ).toEqual({ ok: true, value: [] });

    const pagePending = provider.fetchCandlesRange(
      { symbol: '0xPool3', timeframe: '1h', startMs: origin, endMs: origin + 4 * hourMs, max: 10 },
      { lane: 'interactive' },
    );
    await clock.advance(GECKOTERMINAL_RATE_GAP_MS * 3);
    const page = await pagePending;
    // The range's end in whole seconds: a millisecond value would ask for the newest page every
    // time, so older history would never load (and it starts with the same digits, so compare it
    // whole).
    expect(new URL(ohlcvUrls[0] ?? '').searchParams.get('before_timestamp')).toBe(
      String((origin + 4 * hourMs) / 1_000),
    );
    expect(page.ok).toBe(true);
    if (page.ok) {
      expect(page.value).toHaveLength(4);
      expect(page.value[2]?.volume).toBe(0);
      expect(page.value[3]?.openTime).toBe(origin + 3 * hourMs);
    }

    // A range starting at hour 1 leaves hour 0 out, and `max` keeps the newest.
    for (const [max, first, count] of [
      [10, origin + hourMs, 3],
      [2, origin + 2 * hourMs, 2],
    ] as const) {
      const laterPending = provider.fetchCandlesRange(
        {
          symbol: '0xPool3',
          timeframe: '1h',
          startMs: origin + hourMs,
          endMs: origin + 4 * hourMs,
          max,
        },
        { lane: 'interactive' },
      );
      await clock.advance(GECKOTERMINAL_RATE_GAP_MS);
      const later = await laterPending;
      expect(later.ok, `max ${max}`).toBe(true);
      if (later.ok) {
        expect(later.value.map((candle) => candle.openTime)[0], `max ${max}`).toBe(first);
        expect(later.value, `max ${max}`).toHaveLength(count);
      }
    }

    // 401 on fetchCandlesRange (with before_timestamp) means past 180-day history -> empty array.
    ohlcvMode = '401';
    const beyondPending = provider.fetchCandlesRange(
      { symbol: '0xPool3', timeframe: '1h', startMs: 0, endMs: origin, max: 10 },
      { lane: 'interactive' },
    );
    await clock.advance(GECKOTERMINAL_RATE_GAP_MS);
    const beyond = await beyondPending;
    expect(beyond).toEqual({ ok: true, value: [] });

    // 401 on fetchCandles (without before_timestamp) is a network status error, not end of history.
    const latest401Pending = provider.fetchCandles(
      { symbol: '0xPool3', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    await clock.advance(GECKOTERMINAL_RATE_GAP_MS);
    const latest401 = await latest401Pending;
    expect(latest401.ok).toBe(false);
    if (!latest401.ok) {
      expect(latest401.error.kind).toBe('network');
      if (latest401.error.kind === 'network') {
        expect(latest401.error.status).toBe(401);
      }
    }

    // Empty ohlcv_list on fetchCandles returns "No chart data for this pool".
    ohlcvMode = 'empty';
    const emptyLatestPending = provider.fetchCandles(
      { symbol: '0xPool3', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    await clock.advance(GECKOTERMINAL_RATE_GAP_MS);
    expect(await emptyLatestPending).toEqual({
      ok: false,
      error: otherError('dex_screener', 'No chart data for this pool'),
    });
  });

  it('searches DEX pools via DEXScreener with transient retry and skips empty queries', async () => {
    const clock = new ManualClock(0);
    const urls: string[] = [];
    let attempt = 0;
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      attempt += 1;
      if (attempt === 1) {
        return new Response('busy', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          pairs: [
            {
              baseToken: { symbol: 'PEPE' },
              quoteToken: { symbol: 'WETH' },
              pairAddress: '0xpepe1',
              priceUsd: '0.000012',
              liquidity: { usd: 250_000 },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const provider = createGeckoTerminalProvider({ fetch, clock, random: () => 0 });
    expect(provider.markets.kind).toBe('searched');
    if (provider.markets.kind !== 'searched') return;

    expect(await provider.markets.search('  ', { lane: 'interactive' })).toEqual({
      ok: true,
      value: [],
    });
    expect(urls).toHaveLength(0);

    const searchPending = provider.markets.search('PEPE', { lane: 'interactive' });
    await clock.advance(1_000);
    const search = await searchPending;
    expect(urls).toEqual([
      'https://api.dexscreener.com/latest/dex/search?q=pepe',
      'https://api.dexscreener.com/latest/dex/search?q=pepe',
    ]);
    expect(search).toEqual({
      ok: true,
      value: [
        {
          market: { source: 'dex_screener', symbol: '0xpepe1' },
          symbol: 'PEPE/WETH',
          base: 'PEPE',
          quote: 'WETH',
          kind: 'dex_pool',
          price: 0.000012,
        },
      ],
    });
  });

  it('enforces 2.2 s spacing, priority lanes and AbortSignal on GeckoTerminal requests', async () => {
    const clock = new ManualClock(0);
    const limiter = createSpacingLimiter(GECKOTERMINAL_RATE_GAP_MS, clock);
    const seen: Array<{ readonly pool: string; readonly at: number }> = [];
    const fetch: FetchLike = async (url) => {
      const parsed = new URL(url);
      seen.push({ pool: parsed.searchParams.get('query') ?? '', at: clock.now() });
      return new Response('{"data":[]}', { status: 200 });
    };

    const provider = createGeckoTerminalProvider({ clock, limiter, fetch });
    const pFirst = provider.fetchCandles(
      { symbol: 'first', timeframe: '1h', limit: 1 },
      { lane: 'background' },
    );
    const pBg = provider.fetchCandles(
      { symbol: 'bg', timeframe: '1h', limit: 1 },
      { lane: 'background' },
    );
    const pInteractive = provider.fetchCandles(
      { symbol: 'interactive', timeframe: '1h', limit: 1 },
      { lane: 'interactive' },
    );

    await clock.advance(GECKOTERMINAL_RATE_GAP_MS * 2);
    await Promise.all([pFirst, pBg, pInteractive]);
    expect(seen).toEqual([
      { pool: 'first', at: 0 },
      { pool: 'interactive', at: 2_200 },
      { pool: 'bg', at: 4_400 },
    ]);

    const controller = new AbortController();
    const reason = new Error('cancelled');
    controller.abort(reason);
    await expect(
      provider.fetchCandles(
        { symbol: '0xPool1', timeframe: '1h', limit: 1 },
        { lane: 'interactive', signal: controller.signal },
      ),
    ).rejects.toBe(reason);
  });
});

describe.skipIf(process.env.MD_LIVE_TESTS !== '1')('GeckoTerminal live smoke test', () => {
  it('searches DEX pools on DEXScreener and fetches live OHLCV from GeckoTerminal', async () => {
    const provider = createGeckoTerminalProvider();
    expect(provider.markets.kind).toBe('searched');
    if (provider.markets.kind !== 'searched') return;

    const hits = await provider.markets.search('WETH USDC', { lane: 'interactive' });
    expect(hits.ok).toBe(true);
    if (!hits.ok || hits.value.length === 0) return;

    const pool = hits.value[0]?.market.symbol;
    if (pool === undefined) return;
    const candles = await provider.fetchCandles(
      { symbol: pool, timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(candles.ok).toBe(true);
    if (candles.ok) {
      expect(candles.value.length).toBeGreaterThan(0);
      expect(candles.value.length).toBeLessThanOrEqual(5);
    }
  });
});
