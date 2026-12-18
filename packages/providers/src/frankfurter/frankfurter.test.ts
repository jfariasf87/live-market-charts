import { SearchResult } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import { type FetchLike, ManualClock } from '../shared/index.ts';
import {
  createFrankfurterProvider,
  formatIsoDateUtc,
  parseFrankfurterCurrencies,
  parseFrankfurterPair,
  parseFrankfurterRates,
  parseIsoDateUtc,
} from './index.ts';

const LIVE = process.env.MD_LIVE_TESTS === '1';

const CURRENCIES_V2_FIXTURE = JSON.stringify([
  { iso_code: 'USD', iso_numeric: '840', name: 'United States Dollar', symbol: '$' },
  { iso_code: 'EUR', iso_numeric: '978', name: 'Euro', symbol: '€' },
  { iso_code: 'GBP', iso_numeric: '826', name: 'British Pound', symbol: '£' },
  { iso_code: 'JPY', iso_numeric: '392', name: 'Japanese Yen', symbol: '¥' },
  { iso_code: 'XAU', iso_numeric: '959', name: 'Gold (Troy Ounce)', type: 'metal' },
  { iso_code: 'XAG', iso_numeric: '961', name: 'Silver (Troy Ounce)', type: 'metal' },
]);

const RATES_EUR_USD_FIXTURE = JSON.stringify([
  { date: '2026-11-18', base: 'EUR', quote: 'USD', rate: 1.0812 },
  { date: '2026-11-19', base: 'EUR', quote: 'USD', rate: 1.085 },
  { date: '2026-11-20', base: 'EUR', quote: 'USD', rate: 1.0895 },
]);

describe('frankfurter parsers', () => {
  it('parses v2 currencies into FX pairs and central-bank metal commodities', () => {
    const parsed = parseFrankfurterCurrencies(CURRENCIES_V2_FIXTURE);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    for (const listing of parsed.value) {
      expect(SearchResult.parse(listing)).toEqual(listing);
      expect(listing.kind).toBe('reference');
      expect(listing.trades24_7).toBe(false);
    }
    const bySymbol = new Map(parsed.value.map((item) => [item.symbol, item]));
    expect(bySymbol.get('EUR/USD')).toMatchObject({
      assetClass: 'forex',
      currency: 'USD',
      base: 'EUR',
      quote: 'USD',
    });
    expect(bySymbol.get('USD/JPY')).toMatchObject({
      assetClass: 'forex',
      currency: 'JPY',
      base: 'USD',
      quote: 'JPY',
    });
    expect(bySymbol.get('XAU/USD')).toMatchObject({
      assetClass: 'commodity',
      currency: 'USD',
    });
    expect(bySymbol.get('XAG/EUR')).toMatchObject({
      assetClass: 'commodity',
      currency: 'EUR',
    });
  });

  it('validates ISO dates, pairs, and flat v2 rates rows', () => {
    expect(formatIsoDateUtc(Date.UTC(2026, 10, 24))).toBe('2026-11-24');
    expect(parseIsoDateUtc('2026-11-24')).toBe(Date.UTC(2026, 10, 24));
    expect(parseIsoDateUtc('2026-02-30')).toBeUndefined();
    expect(parseFrankfurterPair('eur-usd')).toEqual(['EUR', 'USD']);
    expect(parseFrankfurterPair('USD/USD')).toBeUndefined();

    const rates = parseFrankfurterRates(RATES_EUR_USD_FIXTURE);
    expect(rates.ok).toBe(true);
    if (rates.ok) {
      expect(rates.value).toHaveLength(3);
      expect(rates.value[2]?.rate).toBe(1.0895);
    }
  });
});

describe('FrankfurterProvider with fake fetch', () => {
  it('serves daily candles, rejects intraday timeframes, and returns quotes with prior-day reference', async () => {
    const urls: string[] = [];
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      if (url.includes('/currencies')) return new Response(CURRENCIES_V2_FIXTURE);
      if (url.includes('/rates')) return new Response(RATES_EUR_USD_FIXTURE);
      return new Response('', { status: 404 });
    };

    const nowMs = Date.UTC(2026, 10, 22, 12, 0, 0); // Sunday
    const provider = createFrankfurterProvider({ fetch, clock: new ManualClock(nowMs) });
    expect(provider.source).toBe('frankfurter');
    expect('candleStream' in provider).toBe(false);
    expect('quoteStream' in provider).toBe(false);

    const intraday = await provider.fetchCandles(
      { symbol: 'EUR/USD', timeframe: '1h', limit: 10 },
      { lane: 'interactive' },
    );
    expect(intraday.ok).toBe(false);
    if (!intraday.ok) expect(intraday.error.kind).toBe('unsupported_timeframe');

    const daily = await provider.fetchCandles(
      { symbol: 'EUR/USD', timeframe: '1D', limit: 3 },
      { lane: 'interactive' },
    );
    expect(daily.ok).toBe(true);
    if (daily.ok) {
      expect(daily.value).toHaveLength(3);
      expect(daily.value[2]).toMatchObject({
        openTime: Date.UTC(2026, 10, 20),
        open: 1.0895,
        close: 1.0895,
        volume: 0,
      });
    }

    const quotes = await provider.quotes.fetch(['EUR/USD', 'INVALID'], { lane: 'interactive' });
    expect(quotes.ok).toBe(true);
    if (quotes.ok) {
      expect(quotes.value.rejected).toEqual(['INVALID']);
      expect(quotes.value.quotes.get('EUR/USD')).toEqual({
        price: 1.0895,
        referencePrice: 1.085,
        time: Date.UTC(2026, 10, 20),
      });
    }

    if (provider.markets.kind === 'listed') {
      const listed = await provider.markets.list({ lane: 'background' });
      expect(listed.ok).toBe(true);
      if (listed.ok) expect(listed.value.length).toBeGreaterThanOrEqual(5);
    }
    expect(urls.length).toBe(3);
  });

  it('asks an older page only for the days it can hold, and nothing before 1999-01-04', async () => {
    // The candle service asks for older history from its reach, 1970 for an unbounded source.
    // Frankfurter reads every day of such a range (25 s for an uncached pair, past the deadline),
    // so the provider asks for the window that holds `max` rates, and none before the ECB's first.
    const urls: string[] = [];
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      return new Response(RATES_EUR_USD_FIXTURE);
    };
    const provider = createFrankfurterProvider({
      fetch,
      clock: new ManualClock(Date.UTC(2026, 10, 22)),
    });
    const endMs = Date.UTC(2024, 1, 8);
    const older = await provider.fetchCandlesRange(
      { symbol: 'EUR/USD', timeframe: '1D', startMs: 0, endMs, max: 1_000 },
      { lane: 'interactive' },
    );
    expect(older.ok).toBe(true);
    const asked = new URL(urls[0] ?? '');
    // 1,000 rates: 1,614 calendar days back from 2024-02-08.
    expect(asked.searchParams.get('from')).toBe('2019-09-08');
    expect(asked.searchParams.get('to')).toBe('2024-02-07');

    urls.length = 0;
    const early = await provider.fetchCandlesRange(
      { symbol: 'EUR/USD', timeframe: '1D', startMs: 0, endMs: Date.UTC(2000, 0, 10), max: 1_000 },
      { lane: 'interactive' },
    );
    expect(early.ok).toBe(true);
    expect(new URL(urls[0] ?? '').searchParams.get('from')).toBe('1999-01-04');

    urls.length = 0;
    const before = await provider.fetchCandlesRange(
      { symbol: 'EUR/USD', timeframe: '1D', startMs: 0, endMs: Date.UTC(1999, 0, 4), max: 1_000 },
      { lane: 'interactive' },
    );
    expect(before).toEqual({ ok: true, value: [] });
    expect(urls).toEqual([]);
  });

  it.skipIf(!LIVE)(
    'live smoke: fetches Frankfurter v2 currencies and EUR/USD daily rates',
    async () => {
      const provider = createFrankfurterProvider();
      const res = await provider.fetchCandles(
        { symbol: 'EUR/USD', timeframe: '1D', limit: 5 },
        { lane: 'interactive' },
      );
      expect(res.ok).toBe(true);
    },
  );
});
