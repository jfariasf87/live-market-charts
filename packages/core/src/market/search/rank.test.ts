// Ported from DegenView src/service/market/search_rank.rs (GPL-3.0-only).
import { SOURCE_IDS, type SourceId } from '@md/protocol/base';
import type { SearchResult } from '@md/protocol/market';
import { fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import {
  DOLLAR_QUOTES,
  homeDollarQuote,
  isDollarQuote,
  mergeRanked,
  normalizeSearchText,
  rankResults,
  searchResultBaseAsset,
  searchResultCompany,
  searchResultPairLabel,
  searchResultTicker,
} from './index.ts';

function binance(base: string, quote: string): SearchResult {
  const symbol = `${base}${quote}`;
  return {
    market: { source: 'binance', symbol },
    symbol,
    base,
    quote,
    kind: 'spot',
  };
}

function coinbase(base: string, quote: string): SearchResult {
  const symbol = `${base}-${quote}`;
  return {
    market: { source: 'coinbase', symbol },
    symbol,
    base,
    quote,
    kind: 'spot',
  };
}

function spot(source: SourceId, symbol: string, base: string, quote: string): SearchResult {
  return {
    market: { source, symbol },
    symbol,
    base,
    quote,
    kind: 'spot',
  };
}

function symbols(results: readonly SearchResult[]): string[] {
  return results.map((result) => result.symbol);
}

describe('market/search (DegenView search_rank.rs golden tests)', () => {
  it('the_asset_in_dollars_comes_before_odd_quotes_and_lookalikes', () => {
    const results = mergeRanked(
      [
        [
          binance('ABTC', 'USDT'),
          binance('BTC', 'TRY'),
          binance('BTC', 'EUR'),
          binance('BTC', 'USDC'),
          binance('BTC', 'USDT'),
          binance('BTCB', 'USDT'),
        ],
        [coinbase('BTC', 'EUR'), coinbase('BTC', 'USD')],
      ],
      'btc',
    );
    expect(symbols(results)).toEqual([
      'BTCUSDT',
      'BTCUSDC',
      'BTC-USD',
      'BTCTRY',
      'BTCEUR',
      'BTC-EUR',
      'BTCBUSDT',
      'ABTCUSDT',
    ]);
  });

  it('every_spelling_of_a_market_finds_the_same_markets', () => {
    const hits = (): SearchResult[][] => [
      [binance('BTC', 'TRY'), binance('BTC', 'USDT')],
      [coinbase('BTC', 'USD'), coinbase('BTC', 'EUR')],
    ];
    for (const query of ['BTCUSD', 'btc/usd', 'BTC-USD', 'btc usd']) {
      const results = mergeRanked(hits(), query);
      const top = symbols(results).slice(0, 2);
      // The exact market leads, then its dollar lookalikes; the odd quotes trail.
      expect(top, query).toEqual(['BTC-USD', 'BTCUSDT']);
    }
  });

  it('an_exact_market_beats_the_asset_in_a_better_quote', () => {
    const results = rankResults([binance('BTC', 'USDT'), binance('BTC', 'EUR')], 'btceur');
    expect(symbols(results)).toEqual(['BTCEUR', 'BTCUSDT']);
  });

  it('exchanges_keep_the_order_they_were_asked_in_within_a_tier', () => {
    const results = mergeRanked([[coinbase('ETH', 'USD')], [binance('ETH', 'USDT')]], 'eth');
    expect(symbols(results)).toEqual(['ETH-USD', 'ETHUSDT']);
  });

  it('a_coin_or_a_share_with_the_queried_ticker_ranks_with_the_dollar_markets', () => {
    const gecko: SearchResult = {
      market: { source: 'coin_gecko', symbol: 'bitcoin' },
      symbol: 'BTC',
      kind: 'aggregate',
    };
    const share: SearchResult = {
      market: { source: 'alpaca', symbol: 'AAPL' },
      symbol: 'AAPL',
      name: 'Apple Inc.',
      kind: 'stock',
    };
    const cryptoResults = mergeRanked(
      [[binance('BTC', 'TRY'), binance('BTC', 'USDT')], [gecko]],
      'btc',
    );
    expect(symbols(cryptoResults)).toEqual(['BTCUSDT', 'BTC', 'BTCTRY']);

    const equityResults = mergeRanked([[binance('AAPL', 'USDT')], [share]], 'aapl');
    expect(symbols(equityResults)[0]).toBe('AAPLUSDT');
    expect(equityResults).toHaveLength(2);
  });

  it('a_company_name_finds_its_shares', () => {
    const apple: SearchResult = {
      market: { source: 'alpaca', symbol: 'AAPL' },
      symbol: 'AAPL',
      name: 'Apple Inc.',
      kind: 'stock',
    };
    const pineapple: SearchResult = {
      market: { source: 'alpaca', symbol: 'PAPL' },
      symbol: 'PAPL',
      name: 'Pineapple Holdings',
      kind: 'stock',
    };
    const results = rankResults([pineapple, apple], 'apple');
    expect(results[0]?.market.symbol).toBe('AAPL');
  });

  it('a_dex_pair_in_a_volatile_quote_trails_the_dollar_markets', () => {
    const dex = (quote: string): SearchResult => ({
      market: { source: 'dex_screener', symbol: '0xpair' },
      symbol: `PEPE/${quote}`,
      base: 'PEPE',
      quote,
      kind: 'dex_pool',
    });
    const results = rankResults([dex('WETH'), dex('USDC')], 'pepe');
    expect(symbols(results)).toEqual(['PEPE/USDC', 'PEPE/WETH']);
  });

  it('each_exchange_leads_with_its_main_dollar_quote', () => {
    const results = mergeRanked(
      [
        [binance('BTC', 'USD'), binance('BTC', 'USDC'), binance('BTC', 'USDT')],
        [coinbase('BTC', 'USDT'), coinbase('BTC', 'USD')],
      ],
      'btc',
    );
    expect(symbols(results)).toEqual(['BTCUSDT', 'BTCUSD', 'BTCUSDC', 'BTC-USD', 'BTC-USDT']);
  });

  it('an_empty_query_keeps_the_providers_order', () => {
    const results = mergeRanked([[binance('ETH', 'BTC'), binance('BTC', 'USDT')]], ' ');
    expect(symbols(results)).toEqual(['ETHBTC', 'BTCUSDT']);
  });

  it('dollar_quotes_are_recognised_in_any_case', () => {
    expect(isDollarQuote('usdt')).toBe(true);
    expect(isDollarQuote('USD')).toBe(true);
    expect(isDollarQuote('EUR')).toBe(false);
    expect(isDollarQuote('BTC')).toBe(false);
  });
});

describe('market/search edge cases and helpers', () => {
  it('ranks every exchange home dollar quote before secondary dollar quotes', () => {
    const usdtVenues: readonly SourceId[] = ['binance', 'okx', 'bybit', 'gate', 'mexc'];
    for (const source of usdtVenues) {
      expect(homeDollarQuote(source), source).toBe('USDT');
      const ranked = rankResults(
        [spot(source, 'BTC-USD', 'BTC', 'USD'), spot(source, 'BTC-USDT', 'BTC', 'USDT')],
        'btc',
      );
      expect(symbols(ranked), source).toEqual(['BTC-USDT', 'BTC-USD']);
    }

    const usdVenues: readonly SourceId[] = ['coinbase', 'kraken'];
    for (const source of usdVenues) {
      expect(homeDollarQuote(source), source).toBe('USD');
      const ranked = rankResults(
        [spot(source, 'BTC/USDT', 'BTC', 'USDT'), spot(source, 'BTC/USD', 'BTC', 'USD')],
        'btc',
      );
      expect(symbols(ranked), source).toEqual(['BTC/USD', 'BTC/USDT']);
    }

    expect(homeDollarQuote('dex_screener')).toBeUndefined();
    expect(homeDollarQuote('coin_gecko')).toBeUndefined();
    expect(homeDollarQuote('alpaca')).toBeUndefined();
  });

  it('orders all nine dollar quotes, then quoteless coins/shares, then non-dollar quotes in one group', () => {
    const dex = (quote: string): SearchResult => ({
      market: { source: 'dex_screener', symbol: `0x${quote}` },
      symbol: `BTC/${quote}`,
      base: 'BTC',
      quote,
      kind: 'dex_pool',
    });
    const coin: SearchResult = {
      market: { source: 'coin_gecko', symbol: 'bitcoin' },
      symbol: 'BTC',
      kind: 'aggregate',
    };
    const reversed = [...DOLLAR_QUOTES].reverse().map(dex);
    const ranked = rankResults([dex('WETH'), coin, ...reversed], 'btc');
    expect(symbols(ranked)).toEqual([
      ...DOLLAR_QUOTES.map((quote) => `BTC/${quote}`),
      'BTC',
      'BTC/WETH',
    ]);
  });

  it('reads ticker and company from protocol name or DegenView separator labels identically', () => {
    const protocolShare: SearchResult = {
      market: { source: 'alpaca', symbol: 'AAPL' },
      symbol: 'AAPL',
      name: 'Apple Inc.',
      kind: 'stock',
    };
    const combinedShare: SearchResult = {
      market: { source: 'alpaca', symbol: 'AAPL' },
      symbol: 'AAPL — Apple Inc.',
      kind: 'stock',
    };
    for (const share of [protocolShare, combinedShare]) {
      expect(searchResultTicker(share)).toBe('AAPL');
      expect(searchResultCompany(share)).toBe('Apple Inc.');
      expect(searchResultBaseAsset(share)).toBe('AAPL');
    }
    expect(
      searchResultCompany({
        market: { source: 'alpaca', symbol: 'AAPL' },
        symbol: 'AAPL —   ',
        kind: 'stock',
      }),
    ).toBeUndefined();
    expect(searchResultPairLabel(binance('BTC', 'USDT'))).toBe('BTC/USDT');
    expect(searchResultPairLabel(protocolShare)).toBe('AAPL');
  });

  it('normalizes separators, whitespace, underscores and Unicode letters', () => {
    expect(normalizeSearchText('btc/usd')).toBe('BTCUSD');
    expect(normalizeSearchText('BTC-USD')).toBe('BTCUSD');
    expect(normalizeSearchText('BTC_USD')).toBe('BTCUSD');
    expect(normalizeSearchText('  btc   usd  ')).toBe('BTCUSD');
    expect(normalizeSearchText('---///...')).toBe('');
    expect(normalizeSearchText('Apple Inc.')).toBe('APPLEINC');
    expect(normalizeSearchText('café 42')).toBe('CAFÉ42');
    expect(normalizeSearchText('straße')).toBe('STRASSE');
  });

  it('handles empty groups, punctuation-only queries and leaves inputs untouched', () => {
    const group0 = [binance('ETH', 'BTC'), binance('BTC', 'USDT')];
    const group1 = [coinbase('SOL', 'USD')];
    const snap0 = [...group0];
    const snap1 = [...group1];

    expect(mergeRanked([], 'btc')).toEqual([]);
    expect(mergeRanked([[], []], 'btc')).toEqual([]);
    expect(symbols(mergeRanked([group0, [], group1], '--- / '))).toEqual([
      'ETHBTC',
      'BTCUSDT',
      'SOL-USD',
    ]);
    expect(group0).toEqual(snap0);
    expect(group1).toEqual(snap1);
  });
});

describe('market/search properties', () => {
  const tokenArb = fc.stringMatching(/^[A-Za-z0-9]{1,6}$/);
  const quoteArb = fc.oneof(
    fc.constantFrom(...DOLLAR_QUOTES, 'usdt', 'usd', 'EUR', 'TRY', 'BTC', 'WETH'),
    tokenArb,
  );
  const sourceArb = fc.constantFrom<SourceId>(...SOURCE_IDS);

  const pairHitArb: fc.Arbitrary<SearchResult> = fc
    .record({
      source: fc.constantFrom<SourceId>(
        'binance',
        'coinbase',
        'okx',
        'kraken',
        'bybit',
        'gate',
        'mexc',
        'dex_screener',
      ),
      base: tokenArb,
      quote: quoteArb,
      sep: fc.constantFrom('', '-', '/', '_'),
    })
    .map(({ source, base, quote, sep }) => {
      const symbol = `${base}${sep}${quote}`;
      return {
        market: { source, symbol },
        symbol,
        base,
        quote,
        kind: source === 'dex_screener' ? 'dex_pool' : 'spot',
      };
    });

  const equityHitArb: fc.Arbitrary<SearchResult> = fc
    .record({
      ticker: tokenArb,
      company: fc.option(fc.stringMatching(/^[A-Za-z0-9 .&-]{1,16}$/), { nil: undefined }),
    })
    .map(({ ticker, company }) => ({
      market: { source: 'alpaca' as const, symbol: ticker },
      symbol: ticker,
      ...(company !== undefined && company.trim().length > 0 ? { name: company } : {}),
      kind: 'stock' as const,
    }));

  const coinHitArb: fc.Arbitrary<SearchResult> = fc
    .record({
      source: sourceArb,
      symbol: tokenArb,
    })
    .map(({ source, symbol }) => ({
      market: { source, symbol },
      symbol,
      kind: 'aggregate' as const,
    }));

  const hitArb: fc.Arbitrary<SearchResult> = fc.oneof(pairHitArb, equityHitArb, coinHitArb);
  const groupsArb = fc.array(fc.array(hitArb, { maxLength: 10 }), { maxLength: 5 });
  const queryArb = fc.oneof(
    fc.constant(''),
    fc.constant('   / - _ '),
    fc.stringMatching(/^[A-Za-z0-9 /\-_]{0,12}$/),
  );

  it('mergeRanked returns a permutation of the flattened groups without mutating inputs', () => {
    fc.assert(
      fc.property(groupsArb, queryArb, (groups, query) => {
        const flat = groups.flat();
        const snapshots = groups.map((group) => [...group]);
        const ranked = mergeRanked(groups, query);

        expect(ranked).toHaveLength(flat.length);
        // Every object reference appears with the exact same multiplicity.
        const counts = new Map<SearchResult, number>();
        for (const item of flat) counts.set(item, (counts.get(item) ?? 0) + 1);
        for (const item of ranked) {
          const remaining = counts.get(item) ?? 0;
          expect(remaining).toBeGreaterThan(0);
          counts.set(item, remaining - 1);
        }
        expect(groups).toEqual(snapshots);
      }),
    );
  });

  it('rankResults matches single-group mergeRanked and is idempotent', () => {
    fc.assert(
      fc.property(fc.array(hitArb, { maxLength: 20 }), queryArb, (hits, query) => {
        const once = rankResults(hits, query);
        const viaMerge = mergeRanked([hits], query);
        const twice = rankResults(once, query);

        expect(once).toEqual(viaMerge);
        expect(twice).toEqual(once);
      }),
    );
  });

  it('query normalization invariance: ASCII case and separators do not change ranking', () => {
    const sepArb = fc.constantFrom('', '/', '-', '_', ' ', '.');
    fc.assert(
      fc.property(
        groupsArb,
        fc.array(fc.tuple(tokenArb, sepArb), { minLength: 1, maxLength: 3 }),
        (groups, parts) => {
          const plain = parts.map(([token]) => token.toUpperCase()).join('');
          const decorated = parts
            .map(([token, sep], index) => `${index % 2 === 0 ? token.toLowerCase() : token}${sep}`)
            .join('');
          expect(mergeRanked(groups, decorated)).toEqual(mergeRanked(groups, plain));
        },
      ),
    );
  });

  it('an empty or separator-only query preserves exact group-then-provider order', () => {
    const blankArb = fc.stringMatching(/^[ /\-_.]{0,8}$/);
    fc.assert(
      fc.property(groupsArb, blankArb, (groups, query) => {
        expect(mergeRanked(groups, query)).toEqual(groups.flat());
      }),
    );
  });

  it('dollar markets for an exact base always outrank non-dollar markets for the same base across groups', () => {
    const nonDollarQuoteArb = fc.constantFrom('EUR', 'TRY', 'GBP', 'JPY', 'WETH', 'SOL');
    const dollarQuoteArb = fc.constantFrom(...DOLLAR_QUOTES);
    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Z]{2,5}$/),
        dollarQuoteArb,
        nonDollarQuoteArb,
        (base, dollarQuote, otherQuote) => {
          // Even when the non-dollar hit is in an earlier group, the dollar hit wins (tier 0 vs tier 2).
          const nonDollarHit = spot('binance', `${base}${otherQuote}`, base, otherQuote);
          const dollarHit = spot('coinbase', `${base}-${dollarQuote}`, base, dollarQuote);
          const ranked = mergeRanked([[nonDollarHit], [dollarHit]], base.toLowerCase());
          expect(ranked[0]).toBe(dollarHit);
          expect(ranked[1]).toBe(nonDollarHit);
        },
      ),
    );
  });

  it('home dollar quote beats every other dollar quote for the same asset within one exchange', () => {
    const exchangeArb = fc.constantFrom<SourceId>(
      'binance',
      'coinbase',
      'okx',
      'kraken',
      'bybit',
      'gate',
      'mexc',
    );
    fc.assert(
      fc.property(
        exchangeArb,
        fc.stringMatching(/^[A-Z]{2,5}$/),
        fc.shuffledSubarray([...DOLLAR_QUOTES], { minLength: 2 }),
        (source, base, quotes) => {
          const home = homeDollarQuote(source);
          if (home === undefined || !quotes.includes(home as (typeof DOLLAR_QUOTES)[number])) {
            return;
          }
          const hits = quotes.map((quote) => spot(source, `${base}${quote}`, base, quote));
          const ranked = rankResults(hits, base);
          expect(ranked[0]?.quote).toBe(home);
        },
      ),
    );
  });

  it('orders all six tiers strictly from 0 to 5 regardless of provider group order', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Z]{2,4}$/),
        fc.shuffledSubarray([0, 1, 2, 3, 4, 5] as const, { minLength: 6, maxLength: 6 }),
        (asset, order) => {
          // One unambiguous hit per tier (0..5) for query `${asset}US`:
          // - tier 0: exact pair `${asset}US` (pair === needle)
          // - tier 1: `${asset}USDT` (dollar, needle startsWith base, pair startsWith needle)
          // - tier 2: `${asset}US` in non-dollar quote EUR (base === needle)
          // - tier 3: `${asset}USB/EUR` (base startsWith needle)
          // - tier 4: `X${asset}US/EUR` (pair contains needle, does not start with it)
          // - tier 5: `ZZZ/EUR` (no match)
          const t0 = spot('binance', `${asset}US`, asset, 'US');
          const t1 = spot('binance', `${asset}USDT`, asset, 'USDT');
          const t2 = spot('binance', `${asset}USEUR`, `${asset}US`, 'EUR');
          const t3 = spot('binance', `${asset}USBEUR`, `${asset}USB`, 'EUR');
          const t4 = spot('binance', `X${asset}USEUR`, `X${asset}US`, 'EUR');
          const t5 = spot('binance', 'ZZZEUR', 'ZZZ', 'EUR');
          // Put tiers in arbitrary group order to prove tier beats provider order.
          const items = [t0, t1, t2, t3, t4, t5] as const;
          const shuffledGroups = order.map((idx) => [items[idx]]);
          const ranked = mergeRanked(shuffledGroups, `${asset}US`);
          expect(ranked).toEqual([t0, t1, t2, t3, t4, t5]);
        },
      ),
    );
  });
});
