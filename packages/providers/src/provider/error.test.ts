// Ported from DegenView src/service/market/error.rs (GPL-3.0-only).
import { PROVIDER_ERROR_KINDS, type ProviderErrorKind, ProviderFailure } from '@md/protocol/market';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  ALPACA_MISSING_KEY,
  dataError,
  disabledError,
  missingKeyError,
  networkError,
  otherError,
  type ProviderError,
  type ProviderErrorOf,
  providerFailure,
  regionBlockedError,
  statusError,
  unknownMarketError,
  unsupportedTimeframe,
} from './error.ts';

describe('ProviderError', () => {
  // The Rust test builds each variant from `http::Error::Status(429)`; here the source names who
  // failed, as the variant did.
  it('messages_name_who_failed', () => {
    expect(statusError('binance', 429).message).toBe('Network error: HTTP 429');
    expect(statusError('alpaca', 429).message).toBe('Alpaca error: HTTP 429');
    expect(statusError('coin_market_cap', 429).message).toBe('CoinMarketCap error: HTTP 429');
    expect(dataError('binance', 'expected a candle array').message).toBe(
      'Data error: expected a candle array',
    );
    expect(missingKeyError('alpaca').message).toBe(ALPACA_MISSING_KEY);
    expect(otherError('coin_market_cap', 'No CoinMarketCap data').message).toBe(
      'No CoinMarketCap data',
    );
    expect(unsupportedTimeframe('polymarket', '1m').message).toBe('Polymarket has no 1m history');
  });

  it('only_an_unsupported_interval_is_one', () => {
    const unsupported = unsupportedTimeframe('coin_gecko', '1m');
    expect(unsupported.kind).toBe('unsupported_timeframe');
    expect(unsupported.kind).not.toBe('rate_limited');
    // A message that happens to read like one is not.
    expect(otherError('coin_gecko', 'CoinGecko has no 1m history').kind).not.toBe(
      'unsupported_timeframe',
    );
    expect(missingKeyError('alpaca').kind).not.toBe('unsupported_timeframe');
  });

  it('only_a_429_is_a_rate_limit', () => {
    expect(statusError('binance', 429).kind).toBe('rate_limited');
    expect(statusError('alpaca', 429).kind).toBe('rate_limited');
    expect(statusError('binance', 500).kind).not.toBe('rate_limited');
    // A message that happens to hold the digits is not a rate limit.
    expect(otherError('binance', 'No data for 429 days').kind).not.toBe('rate_limited');
    expect(missingKeyError('alpaca').kind).not.toBe('rate_limited');
  });

  it('has exactly the protocol’s kinds', () => {
    expectTypeOf<ProviderError['kind']>().toEqualTypeOf<ProviderErrorKind>();
    // One variant per kind: a kind without a variant would make its entry `never`.
    const one: { readonly [K in ProviderErrorKind]: ProviderErrorOf<K> } = {
      network: networkError('kraken', 'connection refused'),
      data: dataError('okx', 'expected a candle array'),
      missing_key: missingKeyError('alpaca'),
      unsupported_timeframe: unsupportedTimeframe('kraken', '3m'),
      rate_limited: { kind: 'rate_limited', source: 'bybit', message: 'Network error: HTTP 429' },
      region_blocked: regionBlockedError('bybit', 'Bybit refused the request (HTTP 403)'),
      unknown_market: unknownMarketError('gate', 'Gate.io does not list this market'),
      disabled: disabledError('hyperliquid'),
      other: otherError('coin_gecko', 'No prices for this range'),
    };
    expect(Object.keys(one).sort()).toEqual([...PROVIDER_ERROR_KINDS].sort());
    for (const [kind, error] of Object.entries(one)) {
      expect(error.kind).toBe(kind);
    }
  });

  it('keeps the status of an error answer, and a rate limit’s wait', () => {
    expect(statusError('coinbase', 503)).toEqual({
      kind: 'network',
      source: 'coinbase',
      message: 'Network error: HTTP 503',
      status: 503,
    });
    expect(statusError('kraken', 429, 6_000)).toEqual({
      kind: 'rate_limited',
      source: 'kraken',
      message: 'Network error: HTTP 429',
      retryAfterMs: 6_000,
    });
    expect(statusError('kraken', 429)).not.toHaveProperty('retryAfterMs');
    expect(networkError('alpaca', 'connection refused').message).toBe(
      'Alpaca error: connection refused',
    );
    expect(unsupportedTimeframe('alpaca', '3m')).toMatchObject({
      timeframe: '3m',
      message: 'Alpaca (IEX) has no 3m history',
    });
  });

  it('reports a failure the wire accepts, however long the provider’s words', () => {
    const short = providerFailure(regionBlockedError('gate', 'Gate.io refused the request'));
    expect(short).toEqual({
      source: 'gate',
      kind: 'region_blocked',
      message: 'Gate.io refused the request',
    });
    const long = providerFailure(otherError('kraken', `EGeneral:${'😀'.repeat(400)}`));
    expect(ProviderFailure.safeParse(long).success).toBe(true);
    expect(long.message.length).toBeLessThanOrEqual(500);
    expect(long.message.endsWith('😀…')).toBe(true);
    expect(providerFailure(otherError('mexc', '  ')).message).toBe('MEXC gave no reason');
  });
});
