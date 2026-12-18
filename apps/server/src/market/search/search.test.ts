// Ported from DegenView src/ui/chart/symbol_picker/search.rs (the scopes, the merged answers and a
// failing provider) and the providers' `search_tickers` (GPL-3.0-only).
import { SearchResponse } from '@md/protocol/market';
import { createFixtureProvider } from '@md/providers/fixture';
import type { MarketListing, MarketProvider } from '@md/providers/provider';
import { afterEach, describe, expect, it } from 'vitest';
import { ManualClock } from '../../contracts/testing/clock.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { type SignedInApp, signedInApp } from '../quotes/testing.ts';
import { createSearchService, popular, scopeIncludes } from './service.ts';

const clock = new ManualClock(1_700_000_000_000);

function listing(
  source: MarketListing['market']['source'],
  id: string,
  base?: string,
  quote?: string,
): MarketListing {
  return {
    market: { source, symbol: id },
    symbol: id,
    ...(base === undefined || quote === undefined ? {} : { base, quote }),
    kind: source === 'alpaca' ? 'stock' : 'spot',
  };
}

const SHARE: MarketListing = {
  market: { source: 'alpaca', symbol: 'BTC' },
  symbol: 'BTC — Grayscale Bitcoin Mini Trust',
  kind: 'stock',
};

function service(providers: MarketProvider[]) {
  return createSearchService({ providers, clock, logger: new RecordingLogger() });
}

const symbols = (response: SearchResponse) => response.results.map((result) => result.symbol);
const options = { lane: 'interactive' } as const;

describe('scopes', () => {
  it('the_scopes_cover_their_own_markets', () => {
    expect(scopeIncludes('all', 'binance')).toBe(true);
    expect(scopeIncludes('all', 'alpaca')).toBe(true);
    expect(scopeIncludes('crypto', 'dex_screener')).toBe(true);
    expect(scopeIncludes('crypto', 'alpaca')).toBe(false);
    expect(scopeIncludes('stocks', 'alpaca')).toBe(true);
    expect(scopeIncludes('stocks', 'coinbase')).toBe(false);
    expect(scopeIncludes('predictions', 'polymarket')).toBe(true);
    expect(scopeIncludes('predictions', 'kalshi')).toBe(true);
    expect(scopeIncludes('predictions', 'binance')).toBe(false);
    // Prediction markets and indices never leak into the tabs that list spot markets.
    for (const scope of ['all', 'stocks', 'crypto'] as const) {
      for (const source of ['polymarket', 'kalshi', 'coin_market_cap'] as const) {
        expect(scopeIncludes(scope, source), `${scope} ${source}`).toBe(false);
      }
    }
  });
});

describe('searching the providers', () => {
  it('answers_are_listed_best_first_and_kept_per_scope', async () => {
    const binance = createFixtureProvider({
      source: 'binance',
      clock,
      markets: [
        listing('binance', 'BTCTRY', 'BTC', 'TRY'),
        listing('binance', 'BTCUSDT', 'BTC', 'USDT'),
      ],
    });
    const alpaca = createFixtureProvider({ source: 'alpaca', clock, markets: [SHARE] });
    const search = service([binance, alpaca]);
    const all = await search.search({ q: 'BTC', scope: 'all' }, options);
    expect(symbols(all)).toEqual(['BTCUSDT', 'BTC — Grayscale Bitcoin Mini Trust', 'BTCTRY']);
    expect(all.failures).toEqual([]);
    expect((await search.search({ q: 'btc', scope: 'stocks' }, options)).results).toHaveLength(1);
    expect(
      (await search.search({ q: 'btc', scope: 'all', source: 'binance' }, options)).results,
    ).toHaveLength(2);
  });

  it('a_failing_provider_is_reported_while_the_others_answer', async () => {
    const alpaca = createFixtureProvider({ source: 'alpaca', clock, markets: [SHARE] });
    alpaca.setFailure('missing_key', 'Add your Alpaca API key in Settings');
    const binance = createFixtureProvider({
      source: 'binance',
      clock,
      markets: [listing('binance', 'AAPLUSDT', 'AAPL', 'USDT')],
    });
    const stocks = await service([binance, alpaca]).search({ q: 'aapl', scope: 'stocks' }, options);
    expect(stocks.results).toEqual([]);
    expect(stocks.failures).toEqual([
      { source: 'alpaca', kind: 'missing_key', message: 'Add your Alpaca API key in Settings' },
    ]);
    const all = await service([binance, alpaca]).search({ q: 'aapl', scope: 'all' }, options);
    expect(symbols(all), 'the others still answer').toEqual(['AAPLUSDT']);
    expect(all.failures).toHaveLength(1);
  });

  it('Kraken ranks by the name it reads, so xbtusd finds its BTC/USD first', async () => {
    const kraken = createFixtureProvider({
      source: 'kraken',
      clock,
      markets: [
        listing('kraken', 'WBTC/USD', 'WBTC', 'USD'),
        listing('kraken', 'BTC/USD', 'BTC', 'USD'),
      ],
    });
    expect(symbols(await service([kraken]).search({ q: 'xbtusd' }, options))[0]).toBe('BTC/USD');
  });

  it('each provider keeps its best 20, so its dollar markets are never cut off by odd quotes', async () => {
    const quotes = [
      'USDT',
      ...Array.from({ length: 30 }, (_, index) => `Q${String(index).padStart(2, '0')}`),
    ];
    const binance = createFixtureProvider({
      source: 'binance',
      clock,
      markets: quotes.reverse().map((quote) => listing('binance', `ETH${quote}`, 'ETH', quote)),
    });
    const found = await service([binance]).search({ q: 'eth' }, options);
    expect(found.results).toHaveLength(20);
    expect(found.results[0]?.symbol).toBe('ETHUSDT');
  });

  it('a list is downloaded once for every keystroke after it', async () => {
    const binance = createFixtureProvider({
      source: 'binance',
      clock,
      markets: [listing('binance', 'BTCUSDT', 'BTC', 'USDT')],
    });
    let lists = 0;
    const counted: MarketProvider = {
      ...binance,
      source: binance.source,
      natives: binance.natives,
      limits: binance.limits,
      fetchCandles: (request, fetchOptions) => binance.fetchCandles(request, fetchOptions),
      markets: {
        kind: 'listed',
        list: async (fetchOptions) => {
          lists += 1;
          return binance.markets.kind === 'listed'
            ? binance.markets.list(fetchOptions)
            : { ok: true, value: [] };
        },
      },
    };
    const search = service([counted]);
    for (const q of ['b', 'bt', 'btc', 'btcu']) await search.search({ q }, options);
    expect(lists).toBe(1);
  });

  // Not in DegenView: what a provider writes of a market reaches the app's lists and its stored
  // watchlists, so a name that would read as another market's never does.
  it('drops the controls and text-direction characters a provider wrote, never the market id', async () => {
    const OVERRIDE = '\u{202E}';
    const spoof: MarketListing = {
      market: { source: 'binance', symbol: `${OVERRIDE}TDSUUSDT` },
      symbol: `${OVERRIDE}TDSU\u{0}USDT`,
      name: `${OVERRIDE}rehteT\u{2066}`,
      base: `${OVERRIDE}TDSU`,
      quote: 'USDT\u{1B}',
      kind: 'spot',
      currency: 'USDT\u{2028}',
      exchange: `\u{7}${OVERRIDE}`,
    };
    const binance = createFixtureProvider({ source: 'binance', clock, markets: [spoof] });
    const found = await service([binance]).search({ q: 'usdt' }, options);
    expect(found.results).toEqual([
      {
        market: spoof.market,
        symbol: 'TDSUUSDT',
        name: 'rehteT',
        base: 'TDSU',
        quote: 'USDT',
        kind: 'spot',
        currency: 'USDT',
        exchange: '?',
      },
    ]);
    expect(SearchResponse.safeParse(found).success).toBe(true);

    const event: MarketListing = {
      market: { source: 'polymarket', symbol: '123456' },
      symbol: 'Yes',
      kind: 'prediction',
      price: 0.4,
      event: {
        title: `Will it rain${OVERRIDE}?`,
        stats: {
          category: `Weather\u{2067}`,
          about: `Resolves yes\non rain.${OVERRIDE}\tSee rules.`,
        },
      },
    };
    const polymarket = createFixtureProvider({ source: 'polymarket', clock, markets: [event] });
    const predicted = await service([polymarket]).search(
      { q: 'yes', scope: 'predictions' },
      options,
    );
    expect(predicted.results.map((hit) => hit.event)).toEqual([
      {
        title: 'Will it rain?',
        stats: { category: 'Weather', about: 'Resolves yes\non rain.\tSee rules.' },
      },
    ]);
  });

  it('an empty query offers the popular markets of the providers the server has', async () => {
    const search = service([createFixtureProvider({ source: 'binance', clock })]);
    const all = await search.search({ q: '  ' }, options);
    expect(symbols(all)).toEqual(
      popular()
        .filter((hit) => hit.market.source === 'binance')
        .map((hit) => hit.symbol),
    );
    expect(symbols(all)[0]).toBe('BTCUSDT');
    expect(
      (await search.search({ scope: 'stocks' }, options)).results,
      'no stock provider',
    ).toEqual([]);
    expect((await search.search({ scope: 'predictions' }, options)).results).toEqual([]);
  });
});

describe('the search route', () => {
  let signed: SignedInApp | undefined;
  afterEach(async () => {
    await signed?.close();
    signed = undefined;
  });

  it('GET /api/market/search answers a signed-in browser and refuses one without a session', async () => {
    const binance = createFixtureProvider({
      source: 'binance',
      clock,
      markets: [listing('binance', 'BTCUSDT', 'BTC', 'USDT')],
    });
    signed = await signedInApp(clock, { search: service([binance]) });
    const refused = await signed.app.inject({ method: 'GET', url: '/api/market/search?q=btc' });
    expect(refused.statusCode).toBe(401);
    const answered = await signed.app.inject({
      method: 'GET',
      url: '/api/market/search?q=btc',
      headers: signed.headers,
    });
    expect(answered.statusCode).toBe(200);
    const body = SearchResponse.parse(answered.json());
    expect(body.results.map((result) => result.symbol)).toEqual(['BTCUSDT']);
  });
});
