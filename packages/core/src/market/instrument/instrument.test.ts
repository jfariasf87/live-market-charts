// Ported from DegenView src/model/market/instrument.rs (GPL-3.0-only).
import type { MarketRef, SourceId } from '@md/protocol/base';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  apiSymbol,
  canonicalMarket,
  marketKey,
  marketRef,
  rekeyMarket,
  sameMarket,
} from './instrument.ts';
import { BINANCE_QUOTES, MEXC_QUOTES } from './source.ts';

describe('market/instrument/instrument', () => {
  it('identity_is_source_qualified_and_case_normalized', () => {
    const binance = marketRef('binance', 'btcusdt');
    const binanceUpper = marketRef('binance', 'BTCUSDT');
    const coinbase = marketRef('coinbase', 'BTCUSDT');
    expect(marketKey(binance)).toBe(marketKey(binanceUpper));
    expect(marketKey(binance)).not.toBe(marketKey(coinbase));

    const coingecko = marketRef('coin_gecko', 'Bitcoin');
    expect(marketKey(coingecko)).toBe('COINGECKO:bitcoin');
  });

  it('spellings_of_one_market_share_a_key', () => {
    const key = (source: SourceId, symbol: string) => marketKey(marketRef(source, symbol));
    for (const symbol of ['BTC', 'btc', 'BTCUSDT', 'btcusdt', 'BTC/USDT']) {
      expect(key('binance', symbol), symbol).toBe('BINANCE:BTCUSDT');
    }
    for (const symbol of ['ETH', 'eth-usd', 'ETH/USD', 'ETH-USD']) {
      expect(key('coinbase', symbol), symbol).toBe('COINBASE:ETH-USD');
    }
    for (const symbol of ['BTC', 'btc', 'BTCUSDT', 'btc-usdt', 'BTC/USDT']) {
      expect(key('bybit', symbol), symbol).toBe('BYBIT:BTCUSDT');
    }
    for (const symbol of ['BTC', 'btc_usdt', 'BTC/USDT', 'btc-usdt']) {
      expect(key('gate', symbol), symbol).toBe('GATEIO:BTC_USDT');
    }
    for (const symbol of ['BTC', 'btcusdt', 'btc-usdt', 'BTC/USDT']) {
      expect(key('mexc', symbol), symbol).toBe('MEXC:BTCUSDT');
    }
    // Ids MEXC lists as they are: a quote that is not Binance's, a one-letter base.
    for (const [symbol, id] of [
      ['BTCUSD1', 'BTCUSD1'],
      ['btc/usd1', 'BTCUSD1'],
      ['SUSDT', 'SUSDT'],
      ['s-usdt', 'SUSDT'],
      ['ETHUSDE', 'ETHUSDE'],
      ['ETHBTC', 'ETHBTC'],
      ['SOLEUR', 'SOLEUR'],
      // A bare asset is quoted in USDT, a wrapped one included.
      ['WBTC', 'WBTCUSDT'],
      ['S', 'SUSDT'],
      ['USD1', 'USD1USDT'],
    ] as const) {
      expect(key('mexc', symbol), symbol).toBe(`MEXC:${id}`);
    }
    for (const symbol of ['BTC', 'btc-usdt', 'BTC/USDT', 'BTC-USDT']) {
      expect(key('okx', symbol), symbol).toBe('OKX:BTC-USDT');
    }
    for (const symbol of ['BTC', 'btc/usd', 'XBT/USD', 'xbt-usd', 'BTC USD']) {
      expect(key('kraken', symbol), symbol).toBe('KRAKEN:BTC/USD');
    }
    expect(key('kraken', 'xdg/eur')).toBe('KRAKEN:DOGE/EUR');
    // A different quote is a different market.
    expect(key('binance', 'BTC')).not.toBe(key('binance', 'BTCFDUSD'));
    expect(key('coinbase', 'BTC-USD')).not.toBe(key('coinbase', 'BTC-EUR'));
    // Case-sensitive providers keep their case.
    expect(key('dex_screener', 'AbC')).not.toBe(key('dex_screener', 'abc'));
    expect(key('alpaca', 'aapl')).toBe('ALPACA:AAPL');
  });

  it('a_stored_key_is_respelled_as_the_market_it_names', () => {
    expect(rekeyMarket('BINANCE:BTC')).toBe('BINANCE:BTCUSDT');
    expect(rekeyMarket('COINBASE:ETH/USD')).toBe('COINBASE:ETH-USD');
    expect(rekeyMarket('COINGECKO:bitcoin')).toBe('COINGECKO:bitcoin');
    expect(rekeyMarket('nonsense')).toBeUndefined();
    expect(rekeyMarket('NOPE:BTC')).toBeUndefined();
  });

  it('api_symbol_quotes_bare_binance_and_coinbase', () => {
    expect(apiSymbol(marketRef('binance', 'BTC'))).toBe('BTCUSDT');
    expect(apiSymbol(marketRef('binance', 'ETHUSDT'))).toBe('ETHUSDT');
    expect(apiSymbol(marketRef('coinbase', 'BTC'))).toBe('BTC-USD');
    expect(apiSymbol(marketRef('coinbase', 'ETH/USD'))).toBe('ETH-USD');
  });

  it('api_symbol_keeps_any_quoted_binance_pair', () => {
    for (const pair of ['SOLBNB', 'XRPBTC', 'ETHFDUSD', 'sol/bnb']) {
      const api = apiSymbol(marketRef('binance', pair));
      expect(api).toBe(pair.toUpperCase().replace('/', ''));
    }
    expect(apiSymbol(marketRef('binance', 'WBTC'))).toBe('WBTCUSDT');
  });

  it('same_market_compares_by_api_symbol', () => {
    const bare = marketRef('binance', 'BTC');
    const quoted = marketRef('binance', 'BTCUSDT');
    expect(sameMarket(bare, quoted)).toBe(true);
    expect(sameMarket(bare, marketRef('coinbase', 'BTC'))).toBe(false);
  });
});

describe('market/instrument/instrument properties', () => {
  const upperAlpha = fc.stringMatching(/^[A-Z]{2,6}$/);
  /** A base that no quote list ends in, so `base + quote` splits back into the same two parts. */
  const base = upperAlpha.filter(
    (text) =>
      !BINANCE_QUOTES.some((quote) => text.endsWith(quote)) &&
      !MEXC_QUOTES.some((quote) => text.endsWith(quote)),
  );
  /** Upper or lower case per character, as a user might type it. */
  const caseMask = fc.array(fc.boolean(), { minLength: 16, maxLength: 16 });
  /** Stray whitespace around a pasted symbol. */
  const pad = fc.constantFrom('', ' ', '  ', '\t');

  function respell(text: string, mask: readonly boolean[], left: string, right: string): string {
    const cased = Array.from(text)
      .map((char, index) => (mask[index % mask.length] ? char.toLowerCase() : char.toUpperCase()))
      .join('');
    return `${left}${cased}${right}`;
  }

  /** Asserts every spelling in `variants` keys, and compares, as `canonical` does. */
  function expectOneMarket(
    source: SourceId,
    canonical: string,
    variants: readonly string[],
    mask: readonly boolean[],
    left: string,
    right: string,
  ): void {
    const expected = marketKey({ source, symbol: canonical });
    for (const variant of variants) {
      const spelled: MarketRef = { source, symbol: respell(variant, mask, left, right) };
      expect(marketKey(spelled), spelled.symbol).toBe(expected);
      expect(sameMarket(spelled, { source, symbol: canonical }), spelled.symbol).toBe(true);
      expect(marketKey(canonicalMarket(spelled))).toBe(expected);
    }
  }

  it('marketKey is invariant under Binance and Bybit re-spellings', () => {
    fc.assert(
      fc.property(
        base,
        fc.constantFrom(...BINANCE_QUOTES),
        caseMask,
        pad,
        pad,
        (asset, quote, mask, left, right) => {
          for (const source of ['binance', 'bybit'] as const) {
            const variants = [`${asset}${quote}`, `${asset}/${quote}`, `${asset}-${quote}`];
            if (quote === 'USDT') variants.push(asset);
            expectOneMarket(source, `${asset}${quote}`, variants, mask, left, right);
          }
        },
      ),
    );
  });

  it('marketKey is invariant under MEXC re-spellings', () => {
    fc.assert(
      fc.property(
        base,
        fc.constantFrom(...MEXC_QUOTES),
        caseMask,
        pad,
        pad,
        (asset, quote, mask, left, right) => {
          const variants = [
            `${asset}${quote}`,
            `${asset}/${quote}`,
            `${asset}-${quote}`,
            `${asset}_${quote}`,
            `${asset} ${quote}`,
          ];
          if (quote === 'USDT') variants.push(asset);
          expectOneMarket('mexc', `${asset}${quote}`, variants, mask, left, right);
        },
      ),
    );
  });

  it('marketKey is invariant under Coinbase, OKX, Gate.io and Kraken re-spellings', () => {
    fc.assert(
      fc.property(
        upperAlpha,
        fc.constantFrom('USD', 'USDT', 'EUR', 'BTC'),
        caseMask,
        pad,
        pad,
        (asset, quote, mask, left, right) => {
          for (const source of ['coinbase', 'okx'] as const) {
            const variants = [`${asset}-${quote}`, `${asset}/${quote}`];
            if (quote === (source === 'okx' ? 'USDT' : 'USD')) variants.push(asset);
            expectOneMarket(source, `${asset}-${quote}`, variants, mask, left, right);
          }
          const gate = [
            `${asset}_${quote}`,
            `${asset}/${quote}`,
            `${asset}-${quote}`,
            `${asset} ${quote}`,
          ];
          if (quote === 'USDT') gate.push(asset);
          expectOneMarket('gate', `${asset}_${quote}`, gate, mask, left, right);
          const kraken = [`${asset}/${quote}`, `${asset}-${quote}`, `${asset} ${quote}`];
          if (quote === 'USD') kraken.push(asset);
          expectOneMarket('kraken', `${asset}/${quote}`, kraken, mask, left, right);
        },
      ),
    );
  });

  it('marketKey reads Kraken legacy assets as their common tickers', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(['XBT', 'BTC'], ['XDG', 'DOGE']),
        fc.constantFrom('USD', 'EUR', 'USDT'),
        fc.constantFrom('/', '-', ' '),
        caseMask,
        ([legacy, common], quote, separator, mask) => {
          expectOneMarket(
            'kraken',
            `${common}/${quote}`,
            [`${legacy}${separator}${quote}`, `${common}${separator}${quote}`],
            mask,
            '',
            '',
          );
        },
      ),
    );
  });

  it('marketKey ignores case where the provider does and keeps it where it does not', () => {
    fc.assert(
      fc.property(upperAlpha, caseMask, pad, pad, (ticker, mask, left, right) => {
        expectOneMarket('alpaca', ticker, [ticker], mask, left, right);
        expectOneMarket('coin_gecko', ticker.toLowerCase(), [ticker], mask, left, right);
        const spelled = respell(ticker, mask, left, right);
        for (const source of ['dex_screener', 'polymarket', 'kalshi'] as const) {
          expect(marketKey({ source, symbol: spelled })).toBe(
            marketKey({ source, symbol: spelled.trim() }),
          );
          expect(
            marketKey({ source, symbol: spelled }) === marketKey({ source, symbol: ticker }),
          ).toBe(spelled.trim() === ticker);
        }
      }),
    );
  });
});
