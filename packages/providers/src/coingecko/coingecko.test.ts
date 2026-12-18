// Ported from DegenView src/model/market/samples/tests.rs and src/service/market/coingecko.rs
// (GPL-3.0-only).
import { sourceServes } from '@md/core/market/natives';
import { makeTimeframe, parseTimeframe } from '@md/core/market/timeframe';
import { SearchResult } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import { dataError, unsupportedTimeframe } from '../provider/index.ts';
import { createSpacingLimiter, type FetchLike, ManualClock } from '../shared/index.ts';
import {
  COINGECKO_LIMITS,
  COINGECKO_MAX_HISTORY_DAYS,
  COINGECKO_MAX_SEARCH_RESULTS,
  COINGECKO_NATIVES,
  COINGECKO_RATE_GAP_MS,
  COINGECKO_SAMPLE_SPACINGS_MS,
  chartDays,
  coingeckoMarketChartUrl,
  coingeckoSearchUrl,
  createCoinGeckoProvider,
  foldCoinGeckoPrices,
  parseCoinGeckoPrices,
  parseCoinGeckoSearch,
} from './index.ts';

const DAY_MS = 86_400_000;

function days(timeframe: string, limit: number): number | null {
  const parsed = parseTimeframe(timeframe);
  if (!parsed.ok) throw new Error(`invalid timeframe: ${timeframe}`);
  return chartDays(parsed.value, limit);
}

describe('coingecko samples (ported from model/market/samples/tests.rs)', () => {
  it('hours_are_built_from_hourly_samples_over_as_many_days_as_the_candles_cover', () => {
    expect(days('1h', 500)).toBe(21);
    expect(days('2h', 500)).toBe(42);
    expect(days('3h', 500)).toBe(63);
    // A tail refresh asks for a day: five-minute samples, which fold into the hour as well.
    expect(days('1h', 4)).toBe(1);
  });

  it('a_length_only_five_minute_samples_divide_gets_a_day', () => {
    for (const timeframe of ['5m', '10m', '30m', '90m']) {
      expect(days(timeframe, 500), timeframe).toBe(1);
    }
  });

  it('days_and_up_reach_as_far_back_as_the_free_api_does', () => {
    for (const timeframe of ['1D', '2D', '1W', '1M', '3M', '1Y']) {
      expect(days(timeframe, 500), timeframe).toBe(365);
    }
    expect(days('1D', 30)).toBe(30);
  });

  it('a_length_no_sample_spacing_divides_is_unsupported', () => {
    // One minute is finer than any sample; 22 and 7 minutes are not whole fives.
    for (const timeframe of ['1m', '2m', '7m', '13m', '22m']) {
      expect(days(timeframe, 500), timeframe).toBeNull();
    }
  });

  it('agrees with @md/core/market/natives sourceServes across all minute, hour, day, week and month timeframes', () => {
    expect(COINGECKO_SAMPLE_SPACINGS_MS).toEqual([300_000, 3_600_000, 86_400_000]);
    for (let m = 1; m <= 120; m += 1) {
      const tf = makeTimeframe(m, 'minute');
      if (!tf.ok) continue;
      expect(chartDays(tf.value, 500) !== null, tf.value).toBe(
        sourceServes('coin_gecko', tf.value),
      );
    }
    for (let h = 1; h <= 24; h += 1) {
      const tf = makeTimeframe(h, 'hour');
      if (!tf.ok) continue;
      expect(chartDays(tf.value, 500) !== null, tf.value).toBe(
        sourceServes('coin_gecko', tf.value),
      );
    }
    for (const token of ['1D', '3D', '1W', '2W', '1M', '3M', '1Y']) {
      const tf = parseTimeframe(token);
      if (!tf.ok) continue;
      expect(chartDays(tf.value, 500) !== null, tf.value).toBe(
        sourceServes('coin_gecko', tf.value),
      );
    }
  });
});

describe('coingecko REST parsers and folding (ported from service/market/coingecko.rs)', () => {
  it('a_length_the_samples_cannot_build_is_refused_before_any_request', async () => {
    let calls = 0;
    const fetch: FetchLike = async () => {
      calls += 1;
      return new Response('{"prices":[]}', { status: 200 });
    };
    const provider = createCoinGeckoProvider({ fetch, clock: new ManualClock(0) });

    for (const token of ['1m', '22m']) {
      const parsed = parseTimeframe(token);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      const result = await provider.fetchCandles(
        { symbol: 'bitcoin', timeframe: parsed.value, limit: 100 },
        { lane: 'interactive' },
      );
      expect(result).toEqual({
        ok: false,
        error: unsupportedTimeframe('coin_gecko', parsed.value),
      });
    }
    expect(calls).toBe(0);
  });

  it('folds_prices_into_buckets', () => {
    const prices = [
      [1_700_000_000_000, 10.0],
      [1_700_001_800_000, 12.0], // same hour bucket as above
      [1_700_003_600_000, 8.0], // next hour bucket
    ] as const;
    const candles = foldCoinGeckoPrices(prices, '1h');
    expect(candles).toHaveLength(2);
    expect(candles[0]?.high).toBe(12.0);
    expect(candles[0]?.low).toBe(10.0);
    expect(candles[0]?.close).toBe(12.0);
    expect(candles[1]?.close).toBe(8.0);
    expect(candles[1]?.open).toBe(12.0);
    expect(candles[1]?.high).toBe(12.0);
    expect(candles[1]?.low).toBe(8.0);
  });

  it('first_candle_opens_at_its_first_sample', () => {
    const candles = foldCoinGeckoPrices([[1_700_000_000_000, 10.0]], '1h');
    expect(candles).toHaveLength(1);
    expect(candles[0]?.open).toBe(10.0);
    expect(candles[0]?.close).toBe(10.0);
  });

  it('single_sample_buckets_get_a_body_and_a_colour', () => {
    // One sample per hour, as `/market_chart` returns for 2–90 days.
    const prices = [
      [1_700_000_000_000, 10.0],
      [1_700_003_600_000, 9.0],
      [1_700_007_200_000, 11.0],
    ] as const;
    const candles = foldCoinGeckoPrices(prices, '1h');
    expect(candles).toHaveLength(3);
    const second = candles[1];
    const third = candles[2];
    expect(second !== undefined && second.close >= second.open).toBe(false);
    expect([second?.open, second?.close]).toEqual([10.0, 9.0]);
    expect([second?.high, second?.low]).toEqual([10.0, 9.0]);
    expect(third !== undefined && third.close >= third.open).toBe(true);
    expect([third?.open, third?.close]).toEqual([9.0, 11.0]);
  });

  it('parses_price_series_and_skips_nulls', () => {
    const body = '{"prices":[[1700000000000,10.0],[1700003600000,null],[1700007200000,11.0]]}';
    const result = parseCoinGeckoPrices(body);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(2);
    expect(result.value[1]?.[1]).toBe(11.0);
  });

  it('rejects malformed price JSON, missing prices array, and sorts out-of-order samples', () => {
    expect(parseCoinGeckoPrices('not json').ok).toBe(false);
    expect(parseCoinGeckoPrices('{"market_caps":[]}')).toEqual({
      ok: false,
      error: dataError('coin_gecko', 'expected a prices array'),
    });
    const sorted = parseCoinGeckoPrices(
      '{"prices":[[1700007200000,11.0],["bad",1],[1700000000000.9,10.0],[1700003600000]]}',
    );
    expect(sorted).toEqual({
      ok: true,
      value: [
        [1_700_000_000_000, 10.0],
        [1_700_007_200_000, 11.0],
      ],
    });
  });

  it('parses /search hits as aggregate MarketListings, skips incomplete rows and caps at 20', () => {
    const coins = [
      { id: 'bitcoin', symbol: 'btc', name: 'Bitcoin' },
      { id: '', symbol: 'empty' },
      { id: 'nosym' },
      ...Array.from({ length: 25 }, (_, i) => ({ id: `coin-${i}`, symbol: `c${i}` })),
    ];
    const parsed = parseCoinGeckoSearch(JSON.stringify({ coins }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value).toHaveLength(COINGECKO_MAX_SEARCH_RESULTS);
    expect(parsed.value[0]).toEqual({
      market: { source: 'coin_gecko', symbol: 'bitcoin' },
      symbol: 'BTC',
      kind: 'aggregate',
    });
    expect(SearchResult.parse(parsed.value[0])).toEqual(parsed.value[0]);
    expect(parseCoinGeckoSearch('{}')).toEqual({ ok: true, value: [] });
    expect(parseCoinGeckoSearch('not json').ok).toBe(false);
  });

  it('builds encoded CoinGecko URLs', () => {
    expect(coingeckoMarketChartUrl('Bitcoin', 21)).toBe(
      'https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=21',
    );
    expect(coingeckoSearchUrl('  Wrapped BTC  ')).toBe(
      'https://api.coingecko.com/api/v3/search?query=wrapped%20btc',
    );
  });
});

describe('CoinGeckoProvider with fake fetch', () => {
  it('exposes CoinGecko metadata, empty natives, 4 s spacing limits and searched catalog', () => {
    const provider = createCoinGeckoProvider();
    expect(provider.source).toBe('coin_gecko');
    expect(provider.natives).toEqual(COINGECKO_NATIVES);
    expect(provider.natives).toHaveLength(0);
    expect(provider.limits).toEqual(COINGECKO_LIMITS);
    expect(provider.limits.rate).toEqual({ kind: 'spacing', gapMs: COINGECKO_RATE_GAP_MS });
    expect(provider.limits.history).toEqual({
      kind: 'duration',
      ms: COINGECKO_MAX_HISTORY_DAYS * DAY_MS,
    });
    expect(provider.markets.kind).toBe('searched');
    expect(
      'fetchCandlesRange' in provider ? provider.fetchCandlesRange : undefined,
    ).toBeUndefined();
    expect('quotes' in provider ? provider.quotes : undefined).toBeUndefined();
    expect('candleStream' in provider ? provider.candleStream : undefined).toBeUndefined();
    expect('quoteStream' in provider ? provider.quoteStream : undefined).toBeUndefined();
  });

  it('fetches /market_chart, folds samples into candles, trims to limit and never retries', async () => {
    const urls: string[] = [];
    let call = 0;
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      call += 1;
      if (call === 1) {
        return new Response(
          JSON.stringify({
            prices: [
              [1_700_000_000_000, 10.0],
              [1_700_003_600_000, 12.0],
              [1_700_007_200_000, 11.0],
              [1_700_010_800_000, 15.0],
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('', { status: 429, headers: { 'Retry-After': '10' } });
    };

    const clock = new ManualClock(0);
    const provider = createCoinGeckoProvider({ fetch, clock });

    // Non-positive limit skips fetch for a supported timeframe.
    expect(
      await provider.fetchCandles(
        { symbol: 'bitcoin', timeframe: '1h', limit: 0 },
        { lane: 'interactive' },
      ),
    ).toEqual({ ok: true, value: [] });
    expect(urls).toHaveLength(0);

    const res = await provider.fetchCandles(
      { symbol: 'Bitcoin', timeframe: '1h', limit: 2 },
      { lane: 'interactive' },
    );
    expect(urls[0]).toBe(
      'https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=1',
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toHaveLength(2);
      expect(res.value[0]?.open).toBe(12.0);
      expect(res.value[0]?.close).toBe(11.0);
      expect(res.value[1]?.open).toBe(11.0);
      expect(res.value[1]?.close).toBe(15.0);
    }

    // Wait for the 4 s spacing slot, then verify 429 is returned without retrying.
    const limitedPending = provider.fetchCandles(
      { symbol: 'bitcoin', timeframe: '1h', limit: 2 },
      { lane: 'interactive' },
    );
    await clock.advance(COINGECKO_RATE_GAP_MS);
    const limited = await limitedPending;
    expect(limited).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'coin_gecko',
        message: 'Network error: HTTP 429',
        retryAfterMs: 10_000,
      },
    });
    expect(call).toBe(2);
  });

  it('searches markets via /search and returns empty without fetching for blank queries', async () => {
    const urls: string[] = [];
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      return new Response(
        JSON.stringify({ coins: [{ id: 'ethereum', symbol: 'eth', name: 'Ethereum' }] }),
        { status: 200 },
      );
    };
    const provider = createCoinGeckoProvider({ fetch, clock: new ManualClock(0) });
    expect(provider.markets.kind).toBe('searched');
    if (provider.markets.kind !== 'searched') return;

    expect(await provider.markets.search('   ', { lane: 'interactive' })).toEqual({
      ok: true,
      value: [],
    });
    expect(urls).toHaveLength(0);

    const hits = await provider.markets.search('ETH', { lane: 'interactive' });
    expect(urls).toEqual(['https://api.coingecko.com/api/v3/search?query=eth']);
    expect(hits).toEqual({
      ok: true,
      value: [
        {
          market: { source: 'coin_gecko', symbol: 'ethereum' },
          symbol: 'ETH',
          kind: 'aggregate',
        },
      ],
    });
  });

  it('enforces 4 s spacing, priority lanes and AbortSignal', async () => {
    const clock = new ManualClock(0);
    const limiter = createSpacingLimiter(COINGECKO_RATE_GAP_MS, clock);
    const seen: Array<{ readonly coin: string; readonly at: number }> = [];
    const fetch: FetchLike = async (url) => {
      const match = /\/coins\/([^/]+)\/market_chart/.exec(url);
      seen.push({ coin: match?.[1] ?? '', at: clock.now() });
      return new Response('{"prices":[[1700000000000,10.0]]}', { status: 200 });
    };

    const provider = createCoinGeckoProvider({ clock, limiter, fetch });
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

    await clock.advance(COINGECKO_RATE_GAP_MS * 2);
    await Promise.all([pFirst, pBg, pInteractive]);
    expect(seen).toEqual([
      { coin: 'first', at: 0 },
      { coin: 'interactive', at: 4_000 },
      { coin: 'bg', at: 8_000 },
    ]);

    const controller = new AbortController();
    const reason = new Error('cancelled');
    controller.abort(reason);
    await expect(
      provider.fetchCandles(
        { symbol: 'bitcoin', timeframe: '1h', limit: 1 },
        { lane: 'interactive', signal: controller.signal },
      ),
    ).rejects.toBe(reason);
  });
});

describe.skipIf(process.env.MD_LIVE_TESTS !== '1')('CoinGecko live smoke test', () => {
  it('fetches live candles and searches coins from api.coingecko.com', async () => {
    const provider = createCoinGeckoProvider();

    const candles = await provider.fetchCandles(
      { symbol: 'bitcoin', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(candles.ok).toBe(true);
    if (candles.ok) {
      expect(candles.value.length).toBeGreaterThan(0);
      expect(candles.value.length).toBeLessThanOrEqual(5);
      expect((candles.value[0]?.close ?? 0) > 0).toBe(true);
    }

    expect(provider.markets.kind).toBe('searched');
    if (provider.markets.kind === 'searched') {
      const hits = await provider.markets.search('bitcoin', { lane: 'interactive' });
      expect(hits.ok).toBe(true);
      if (hits.ok) {
        expect(hits.value.some((hit) => hit.market.symbol === 'bitcoin')).toBe(true);
      }
    }
  });
});
