// Ported from DegenView src/service/market/polymarket.rs (GPL-3.0-only).
import { PRESET_TIMEFRAMES, parseTimeframe } from '@md/core/market/timeframe';
import { SearchResult } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import { type FetchLike, ManualClock } from '../shared/index.ts';
import {
  createPolymarketProvider,
  decodeStringArray,
  isValidPolymarketTokenId,
  POLYMARKET_QUOTE_STREAM_SPEC,
  POLYMARKET_WINDOWS,
  parseIsoTimestampMs,
  parsePolymarketHistory,
  parsePolymarketQuoteFrame,
  polymarketEventResults,
  polymarketWindow,
} from './index.ts';

const LIVE = process.env.MD_LIVE_TESTS === '1';

function windowOf(timeframe: string): readonly [string, number] {
  const parsed = parseTimeframe(timeframe);
  if (!parsed.ok) throw new Error(`invalid timeframe: ${timeframe}`);
  const win = polymarketWindow(parsed.value);
  return [win.token, win.fidelity];
}

describe('polymarket (ported from DegenView src/service/market/polymarket.rs)', () => {
  it('artwork_lookup_refuses_ids_that_are_not_tokens', () => {
    expect(isValidPolymarketTokenId('')).toBe(false);
    expect(isValidPolymarketTokenId('1&limit=500')).toBe(false);
    expect(isValidPolymarketTokenId('1234567890')).toBe(true);
  });

  it('the_window_holds_the_span_and_the_fidelity_is_the_timeframe', () => {
    expect(windowOf('1h')).toEqual(['1m', 60]);
    expect(windowOf('3h')).toEqual(['1m', 180]);
    expect(windowOf('12h')).toEqual(['1m', 720]);
    expect(windowOf('1d')).toEqual(['max', 1_440]);
    expect(windowOf('2d')).toEqual(['max', 2_880]);
    // A point is never a week and more apart.
    expect(windowOf('1w')).toEqual(['max', 10_080]);
    expect(windowOf('1Y')).toEqual(['max', 10_080]);
  });

  it('a_short_timeframe_reaches_back_hours_or_days_at_its_own_fidelity', () => {
    expect(windowOf('1m')).toEqual(['1d', 1]);
    expect(windowOf('5m')).toEqual(['1w', 5]);
    // The month window allows no finer than ten minutes: a 15-minute line fits it.
    expect(windowOf('15m')).toEqual(['1m', 15]);
  });

  it('a_fidelity_the_long_window_forbids_gets_a_shorter_line', () => {
    // Two-minute points are not allowed over a week, so the line stops at a day.
    const parsed = parseTimeframe('2m');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const win = polymarketWindow(parsed.value);
    expect([win.token, win.fidelity]).toEqual(['1d', 2]);
    expect(win.spanMs).toBe(86_400_000);
  });

  it('every_timeframe_has_a_window_that_allows_its_fidelity', () => {
    for (const timeframe of PRESET_TIMEFRAMES) {
      const win = polymarketWindow(timeframe);
      const found = POLYMARKET_WINDOWS.find(([token]) => token === win.token);
      expect(found, timeframe).toBeDefined();
      if (found !== undefined) {
        expect(win.fidelity, timeframe).toBeGreaterThanOrEqual(found[2]);
      }
      expect(win.spanMs, timeframe).toBeGreaterThan(0);
    }
  });

  it('an_event_lists_its_open_markets_with_yes_tokens', () => {
    const event = {
      markets: [
        { groupItemTitle: 'Yes wins', clobTokenIds: '["11","12"]', bestAsk: 0.62 },
        { question: 'Closed one', closed: true, clobTokenIds: '["21"]' },
        { question: 'No tokens' },
      ],
    };
    const results = polymarketEventResults(event);
    expect(results).toHaveLength(1);
    expect(results[0]?.symbol).toBe('Yes wins');
    expect(results[0]?.market.symbol).toBe('11');
    expect(results[0]?.price).toBe(0.62);
    expect(SearchResult.parse(results[0])).toEqual(results[0]);
  });

  it('a_choice_carries_its_event_title_and_nearest_artwork', () => {
    const event = {
      title: 'Fed decision',
      icon: 'https://img/event.png',
      markets: [
        { groupItemTitle: 'Cut', clobTokenIds: '["1"]', image: 'https://img/cut.png' },
        { groupItemTitle: 'Hold', clobTokenIds: '["2"]', icon: '' },
      ],
    };
    const results = polymarketEventResults(event);
    expect(results[0]?.event?.title).toBe('Fed decision');
    expect(results[0]?.event?.imageUrl).toBe('https://img/cut.png');
    expect(results[1]?.event?.imageUrl).toBe('https://img/event.png');
  });

  it('decodes_string_arrays', () => {
    expect(decodeStringArray('["Yes","No"]')).toEqual(['Yes', 'No']);
  });

  it('an_event_carries_what_gamma_says_about_it', () => {
    const event = {
      title: 'Fed Decision',
      volume: 31625166.69,
      volume24hr: '4615987.7',
      liquidity: 1834558.05,
      openInterest: 5149829.2,
      endDate: '2026-12-10T04:59:00Z',
      description: '  How the FED decides.  ',
      markets: [{ groupItemTitle: 'Hold', clobTokenIds: '["11"]', bestAsk: 0.5 }],
    };
    const results = polymarketEventResults(event);
    const stats = results[0]?.event?.stats;
    expect(stats).toEqual({
      volume: 31_625_167,
      volume24h: 4_615_988,
      liquidity: 1_834_558,
      openInterest: 5_149_829,
      endsAt: parseIsoTimestampMs('2026-12-10 04:59'),
      about: 'How the FED decides.',
    });

    const bare = polymarketEventResults({
      markets: [{ groupItemTitle: 'Yes', clobTokenIds: '["1"]' }],
    });
    expect(bare[0]?.event?.stats).toEqual({});
  });
});

describe('Polymarket stream and provider with fake fetch', () => {
  it('builds market WS subscribe frames and parses book, price_change, and last_trade_price', () => {
    const frames = POLYMARKET_QUOTE_STREAM_SPEC.subscribeFrames([
      { symbol: '111' },
      { symbol: '222' },
    ]);
    expect(frames.map((f) => JSON.parse(f as string))).toEqual([
      { assets_ids: ['111', '222'], type: 'market' },
    ]);

    expect(
      parsePolymarketQuoteFrame(
        JSON.stringify({
          event_type: 'last_trade_price',
          asset_id: '111',
          price: '0.64',
          timestamp: '1700000000000',
        }),
      ),
    ).toEqual([{ symbol: '111', quote: { price: 0.64, time: 1_700_000_000_000 } }]);

    expect(
      parsePolymarketQuoteFrame(
        JSON.stringify({
          event_type: 'price_change',
          timestamp: '1700000001000',
          price_changes: [{ asset_id: '222', best_ask: '0.41' }],
        }),
      ),
    ).toEqual([{ symbol: '222', quote: { price: 0.41, time: 1_700_000_001_000 } }]);

    expect(
      parsePolymarketQuoteFrame(
        JSON.stringify({
          event_type: 'book',
          asset_id: '111',
          timestamp: 1_700_000_002_000,
          asks: [{ price: '0.68' }, { price: '0.65' }],
        }),
      ),
    ).toEqual([{ symbol: '111', quote: { price: 0.65, time: 1_700_000_002_000 } }]);
  });

  it('fetches line history with live ask overlay, trending/search and REST quotes', async () => {
    const nowMs = 1_700_100_000_000;
    const fetch: FetchLike = async (url) => {
      if (url.includes('/prices-history')) {
        return new Response(
          JSON.stringify({
            history: [
              { t: Math.trunc((nowMs - 7_200_000) / 1_000), p: 0.52 },
              { t: Math.trunc((nowMs - 3_600_000) / 1_000), p: 0.55 },
            ],
          }),
        );
      }
      if (url.includes('/price?token_id=')) {
        return new Response(JSON.stringify({ price: '0.59' }));
      }
      if (url.includes('/public-search')) {
        return new Response(
          JSON.stringify({
            events: [
              {
                title: 'Fed decision',
                markets: [{ groupItemTitle: 'Hold', clobTokenIds: '["111"]', bestAsk: 0.59 }],
              },
            ],
          }),
        );
      }
      if (url.includes('/events?active=true')) {
        return new Response(
          JSON.stringify([
            {
              title: 'Trending event',
              markets: [{ groupItemTitle: 'Yes', clobTokenIds: '["222"]', bestAsk: 0.71 }],
            },
          ]),
        );
      }
      return new Response('', { status: 404 });
    };

    const provider = createPolymarketProvider({ fetch, clock: new ManualClock(nowMs) });
    const line = await provider.fetchCandles(
      { symbol: '111', timeframe: '1h', limit: 10 },
      { lane: 'interactive' },
    );
    expect(line.ok).toBe(true);
    if (line.ok) {
      expect(line.value).toHaveLength(2);
      expect(line.value[1]?.close).toBe(0.59);
    }

    if (provider.markets.kind === 'searched') {
      const searched = await provider.markets.search('fed', { lane: 'interactive' });
      expect(searched.ok).toBe(true);
      if (searched.ok) expect(searched.value[0]?.symbol).toBe('Hold');

      const trending = await provider.markets.search('', { lane: 'interactive' });
      expect(trending.ok).toBe(true);
      if (trending.ok) expect(trending.value[0]?.event?.title).toBe('Trending event');
    }

    const quotes = await provider.quotes.fetch(['111', 'bad&id'], { lane: 'interactive' });
    expect(quotes.ok).toBe(true);
    if (quotes.ok) {
      expect(quotes.value.quotes.get('111')?.price).toBe(0.59);
      expect(quotes.value.rejected).toEqual(['bad&id']);
    }
  });

  it.skipIf(!LIVE)('live smoke: fetches trending Polymarket events', async () => {
    const provider = createPolymarketProvider();
    const res = await provider.fetchTrending(3, { lane: 'interactive' });
    expect(res.ok).toBe(true);
  });
});

describe('the second charts review', () => {
  it('R8 fixture: a history point is a point at its own instant, as the chart’s R8 test compares it', () => {
    const at = Date.UTC(2026, 10, 20, 8, 30);
    const parsed = parsePolymarketHistory(
      JSON.stringify({ history: [{ t: at / 1_000, p: 0.3 }] }),
      86_400_000,
      at + 60_000,
    );
    if (!parsed.ok) throw new Error(parsed.error.message);
    expect(parsed.value).toEqual([
      { openTime: at, closeTime: at, open: 0.3, high: 0.3, low: 0.3, close: 0.3, volume: 0 },
    ]);
  });
});
