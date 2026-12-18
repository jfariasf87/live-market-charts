import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { UNCONFIRMED_CLOSE_TIME } from '../base/index.ts';
import {
  AlpacaKeys,
  CandlesPage,
  CandlesQuery,
  CoinMarketCapKey,
  KalshiKeys,
  MARKET_KINDS,
  MAX_CANDLE_LIMIT,
  MAX_QUOTE_MARKETS,
  type MarketKind,
  ProviderErrorKind,
  ProviderKeys,
  ProviderKeyTest,
  ProviderStatus,
  ProviderStatusList,
  ProviderToggle,
  Quote,
  QuotesRequest,
  QuotesResponse,
  SEARCH_SCOPES,
  SearchQuery,
  SearchResponse,
  SearchResult,
} from './index.ts';

function roundTrip<T extends z.ZodType>(schema: T, value: z.output<T>): void {
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
}

/** Refused, with an issue at `path`: the refinement under test fired, not some other check. */
function refused(schema: z.ZodType, value: unknown, path: (string | number)[]): void {
  const result = schema.safeParse(value);
  expect(result.success).toBe(false);
  expect(result.error?.issues.map((issue) => issue.path)).toContainEqual(path);
}

const T0 = 1_763_700_000_000;
const HOUR = 3_600_000;
const btc = { source: 'binance', symbol: 'BTCUSDT' } as const;

/** One realistic hit of every kind. */
const hits = {
  spot: {
    market: btc,
    symbol: 'BTCUSDT',
    base: 'BTC',
    quote: 'USDT',
    kind: 'spot',
    price: 97_250.5,
  },
  perp: {
    market: { source: 'bybit', symbol: 'BTCUSDT' },
    symbol: 'BTCUSDT',
    base: 'BTC',
    quote: 'USDT',
    kind: 'perp',
  },
  dex_pool: {
    market: {
      source: 'dex_screener',
      symbol: 'solana/7qbRF6YsyGuLUVs6Y1q64bdVrfe4ZcUUz1JRdoVNUJnm',
    },
    symbol: 'WIF/SOL',
    base: 'WIF',
    quote: 'SOL',
    kind: 'dex_pool',
    price: 2.5,
  },
  aggregate: {
    market: { source: 'coin_gecko', symbol: 'bitcoin' },
    symbol: 'BTC',
    kind: 'aggregate',
  },
  stock: {
    market: { source: 'alpaca', symbol: 'AAPL' },
    symbol: 'AAPL',
    name: 'Apple Inc.',
    kind: 'stock',
    assetClass: 'stock',
    country: 'US',
    exchange: 'NASDAQ',
    currency: 'USD',
  },
  reference: {
    market: { source: 'frankfurter', symbol: 'EUR/USD' },
    symbol: 'EUR/USD',
    name: 'Euro / US Dollar',
    base: 'EUR',
    quote: 'USD',
    kind: 'reference',
    assetClass: 'forex',
    currency: 'USD',
    trades24_7: false,
  },
  prediction: {
    market: { source: 'kalshi', symbol: 'KXFEDDECISION/KXFEDDECISION-25DEC-H0' },
    symbol: 'Hold rates',
    kind: 'prediction',
    price: 0.66,
    event: {
      title: 'Fed decision in December',
      imageUrl: 'https://kalshi.com/images/fed.png',
      stats: {
        volume: 12_500_000,
        volume24h: 340_000,
        liquidity: 2_000_000,
        openInterest: 5_000_000,
        endsAt: T0 + 30 * 24 * HOUR,
        category: 'Economics',
        about: 'Resolves to the target range announced after the December meeting.',
      },
    },
  },
  index: {
    market: { source: 'coin_market_cap', symbol: 'fear_and_greed' },
    symbol: 'Fear & Greed Index',
    kind: 'index',
  },
} as const satisfies Record<MarketKind, SearchResult>;

const quote: Quote = {
  market: btc,
  freshness: 'live',
  last: 97_250.5,
  change: 1_250.5,
  changePercent: 1.3026,
  reference: { kind: 'rolling_24h', price: 96_000, time: T0 - 24 * HOUR },
  volume24h: 1_234_567_890,
  volumeUnit: 'quote',
  time: T0,
};

const candle = (openTime: number, closeTime = openTime + HOUR - 1) => ({
  openTime,
  closeTime,
  open: 100,
  high: 110,
  low: 95,
  close: 105,
  volume: 12.5,
});

const hourly = { source: 'okx', symbol: 'BTC-USDT', timeframe: '1h' } as const;

describe('market', () => {
  it('round-trips a search hit of every kind', () => {
    expect(Object.keys(hits).sort()).toEqual([...MARKET_KINDS].sort());
    for (const hit of Object.values(hits)) roundTrip(SearchResult, hit);
    roundTrip(SearchResponse, {
      results: [hits.spot, hits.stock],
      failures: [
        { source: 'alpaca', kind: 'missing_key', message: 'Set up your Alpaca API key first.' },
      ],
    });
  });

  it('refuses a base without a quote', () => {
    const { quote: _, ...alone } = hits.spot;
    refused(SearchResult, alone, ['quote']);
  });

  it('refuses an event on anything but a prediction, and a prediction without one', () => {
    refused(SearchResult, { ...hits.stock, event: hits.prediction.event }, ['event']);
    const { event: _, ...bare } = hits.prediction;
    refused(SearchResult, bare, ['event']);
  });

  it('refuses a prediction price outside 0…1', () => {
    refused(SearchResult, { ...hits.prediction, price: 66 }, ['price']);
  });

  it('reads a search query, empty text included', () => {
    expect(SearchQuery.parse({ q: '  btc ', scope: 'crypto', source: 'binance' })).toEqual({
      q: 'btc',
      scope: 'crypto',
      source: 'binance',
    });
    expect(
      SearchQuery.parse({ q: 'nvda', scope: 'stocks', country: ' us ', kind: 'perp' }),
    ).toEqual({
      q: 'nvda',
      scope: 'stocks',
      country: 'US',
      kind: 'perp',
    });
    for (const scope of SEARCH_SCOPES) {
      expect(SearchQuery.safeParse({ scope }).success, scope).toBe(true);
    }
    expect(SearchQuery.parse({})).toEqual({});
    expect(SearchQuery.safeParse({ scope: 'futures' }).success).toBe(false);
    expect(SearchQuery.safeParse({ country: 'USA' }).success).toBe(false);
  });

  it('round-trips quotes of every freshness', () => {
    roundTrip(Quote, quote);
    roundTrip(Quote, {
      market: { source: 'alpaca', symbol: 'AAPL' },
      freshness: 'market_closed',
      last: 228.1,
      change: -1.9,
      changePercent: -0.826,
      reference: { kind: 'previous_close', price: 230, time: T0 - 20 * HOUR },
      volume24h: 45_000_000,
      volumeUnit: 'shares',
      time: T0 - 8 * HOUR,
    });
    // A probability that was zero is a real reference, and moves in percentage points.
    roundTrip(Quote, {
      market: { source: 'polymarket', symbol: '7182934' },
      freshness: 'stale',
      last: 0.04,
      change: 0.04,
      changePercent: 4,
      reference: { kind: 'window', price: 0 },
      time: T0,
    });
    roundTrip(Quote, { market: btc, freshness: 'unavailable' });
    roundTrip(Quote, {
      market: { source: 'alpaca', symbol: 'TSLA' },
      freshness: 'unsupported',
      note: 'Add your Alpaca API key in Settings',
    });
    roundTrip(QuotesResponse, { quotes: [quote] });
  });

  it('refuses a price on a quote that has none, and none on a live one', () => {
    refused(Quote, { ...quote, freshness: 'unavailable' }, ['last']);
    const { last: _, change: __, changePercent: ___, ...unpriced } = quote;
    refused(Quote, unpriced, ['last']);
  });

  it('refuses a change without its percent', () => {
    const { changePercent: _, ...half } = quote;
    refused(Quote, half, ['changePercent']);
  });

  it('refuses a change without a reference price', () => {
    refused(Quote, { ...quote, reference: { kind: 'rolling_24h' } }, ['change']);
  });

  it('refuses a zero reference price for a market that is not a prediction', () => {
    refused(Quote, { ...quote, reference: { kind: 'rolling_24h', price: 0 } }, [
      'reference',
      'price',
    ]);
  });

  it('refuses a volume unit without a volume', () => {
    const { volume24h: _, ...unitOnly } = quote;
    refused(Quote, unitOnly, ['volumeUnit']);
  });

  it('asks for quotes of distinct markets, at most MAX_QUOTE_MARKETS', () => {
    roundTrip(QuotesRequest, { markets: [btc, { source: 'coinbase', symbol: 'BTC-USD' }] });
    refused(QuotesRequest, { markets: [btc, { ...btc }] }, ['markets']);
    refused(QuotesRequest, { markets: [] }, ['markets']);
    const many = Array.from({ length: MAX_QUOTE_MARKETS + 1 }, (_, i) => ({
      source: 'binance',
      symbol: `C${i}USDT`,
    }));
    refused(QuotesRequest, { markets: many }, ['markets']);
  });

  it('reads candle queries from query-string text in each mode', () => {
    const market = { source: 'binance', symbol: 'BTCUSDT', timeframe: '22m' };
    expect(CandlesQuery.parse({ ...market, limit: '500' })).toEqual({ ...market, limit: 500 });
    expect(CandlesQuery.parse({ ...market, before: String(T0), limit: '1000' })).toEqual({
      ...market,
      before: T0,
      limit: 1000,
    });
    expect(CandlesQuery.parse({ ...market, from: String(T0 - HOUR), to: String(T0) })).toEqual({
      ...market,
      from: T0 - HOUR,
      to: T0,
    });
    refused(CandlesQuery, { ...market, limit: String(MAX_CANDLE_LIMIT + 1) }, ['limit']);
    refused(CandlesQuery, { ...market, timeframe: '1d' }, ['timeframe']);
  });

  it('refuses a candle query with before and a range', () => {
    refused(CandlesQuery, { ...hourly, before: T0, from: 0, to: T0 }, ['before']);
  });

  it('refuses half a range', () => {
    refused(CandlesQuery, { ...hourly, from: T0 }, ['to']);
  });

  it('refuses a range that ends before it starts', () => {
    refused(CandlesQuery, { ...hourly, from: T0, to: T0 }, ['to']);
  });

  it('round-trips candle pages, the newest bar still forming', () => {
    roundTrip(CandlesPage, {
      candles: [candle(T0), candle(T0 + HOUR), candle(T0 + 2 * HOUR, UNCONFIRMED_CLOSE_TIME)],
      historyExhausted: false,
      oldestCompleteOpenTime: T0,
    });
    roundTrip(CandlesPage, { candles: [], historyExhausted: true });
  });

  it('refuses candles out of order or repeated', () => {
    const backwards = {
      candles: [candle(T0 + HOUR), candle(T0)],
      historyExhausted: false,
      oldestCompleteOpenTime: T0 + HOUR,
    };
    refused(CandlesPage, backwards, ['candles', 1, 'openTime']);
    const repeated = {
      candles: [candle(T0), candle(T0)],
      historyExhausted: false,
      oldestCompleteOpenTime: T0,
    };
    refused(CandlesPage, repeated, ['candles', 1, 'openTime']);
  });

  it('refuses a candle that closes before it opens', () => {
    const page = {
      candles: [candle(T0, T0 - 1)],
      historyExhausted: false,
      oldestCompleteOpenTime: T0,
    };
    refused(CandlesPage, page, ['candles', 0, 'closeTime']);
  });

  it('refuses a forming candle that is not the newest', () => {
    const page = {
      candles: [candle(T0, UNCONFIRMED_CLOSE_TIME), candle(T0 + HOUR)],
      historyExhausted: false,
      oldestCompleteOpenTime: T0,
    };
    refused(CandlesPage, page, ['candles', 0, 'closeTime']);
  });

  it('refuses an oldest complete open time that is not the first candle’s', () => {
    const candles = [candle(T0), candle(T0 + HOUR)];
    refused(CandlesPage, { candles, historyExhausted: false, oldestCompleteOpenTime: T0 + HOUR }, [
      'oldestCompleteOpenTime',
    ]);
    refused(CandlesPage, { candles, historyExhausted: false }, ['oldestCompleteOpenTime']);
    refused(CandlesPage, { candles: [], historyExhausted: true, oldestCompleteOpenTime: T0 }, [
      'oldestCompleteOpenTime',
    ]);
  });

  it('round-trips a status of every state', () => {
    const statuses = {
      available: { state: 'available', source: 'binance', lastSuccessAt: T0 },
      disabled: { state: 'disabled', source: 'hyperliquid' },
      rate_limited: {
        state: 'rate_limited',
        source: 'kraken',
        retryAt: T0 + 6_000,
        lastSuccessAt: T0,
      },
      region_blocked: { state: 'region_blocked', source: 'bybit' },
      missing_key: { state: 'missing_key', source: 'alpaca' },
      failing: {
        state: 'failing',
        source: 'coin_gecko',
        lastError: 'network',
        message: 'Network error: HTTP 503',
        since: T0 - 60_000,
        lastSuccessAt: T0 - 120_000,
      },
    } as const satisfies Record<ProviderStatus['state'], ProviderStatus>;
    for (const status of Object.values(statuses)) roundTrip(ProviderStatus, status);
    roundTrip(ProviderStatusList, { providers: Object.values(statuses) });
    roundTrip(ProviderToggle, { enabled: false });
  });

  it('refuses a provider listed twice', () => {
    const twice = [
      { state: 'available', source: 'binance' },
      { state: 'missing_key', source: 'binance' },
    ];
    refused(ProviderStatusList, { providers: twice }, ['providers']);
  });

  it('names every provider failure the routes can report', () => {
    expect(ProviderErrorKind.options).toContain('unsupported_timeframe');
    expect(ProviderErrorKind.safeParse('timeout').success).toBe(false);
  });

  it('keeps provider keys write-only', () => {
    roundTrip(ProviderKeys, {
      alpaca: { isSet: true },
      coin_market_cap: { isSet: false },
      kalshi: { isSet: true },
    });
    roundTrip(AlpacaKeys, { keyId: 'PKTEST1234567890ABCD', secretKey: 'abcdEFGH1234/+xyz' });
    roundTrip(CoinMarketCapKey, { apiKey: 'b54bcf4d-1bca-4e8e-9a24-22ff2c3d462c' });
    roundTrip(KalshiKeys, {
      keyId: 'kalshi-key-id-123',
      privateKey: '-----BEGIN PRIVATE KEY-----\nMIIE...\n-----END PRIVATE KEY-----',
    });
    const tests = {
      true: { ok: true },
      false: { ok: false, kind: 'network', message: 'Alpaca error: HTTP 401' },
    } as const satisfies Record<`${ProviderKeyTest['ok']}`, ProviderKeyTest>;
    for (const result of Object.values(tests)) roundTrip(ProviderKeyTest, result);
  });

  it('refuses a key with a space or a line break in it', () => {
    refused(CoinMarketCapKey, { apiKey: 'b54bcf4d 1bca' }, ['apiKey']);
    refused(AlpacaKeys, { keyId: 'PK1\n', secretKey: 'abc' }, ['keyId']);
  });
});
