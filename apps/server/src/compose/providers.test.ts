import { FixtureProvider } from '@md/providers/fixture';
import { ManualClock } from '@md/providers/shared';
import { describe, expect, it } from 'vitest';
import { createProviderRegistry, FIXTURE_SOURCE, MARKET_SOURCES } from './providers.ts';

describe('createProviderRegistry', () => {
  it('builds one provider per exchange, in search order', () => {
    const providers = createProviderRegistry({ clock: new ManualClock() });
    expect(providers.map((provider) => provider.source)).toEqual([...MARKET_SOURCES]);
    expect(MARKET_SOURCES).toEqual([
      'binance',
      'binance_futures',
      'coinbase',
      'okx',
      'kraken',
      'bybit',
      'bybit_perp',
      'hyperliquid',
      'gate',
      'mexc',
      'dex_screener',
      'coin_gecko',
      'frankfurter',
      'polymarket',
      'kalshi',
    ]);
  });

  it('leaves out the disabled providers', () => {
    const providers = createProviderRegistry({
      clock: new ManualClock(),
      disabled: ['mexc', 'coin_gecko', 'binance', 'kalshi'],
    });
    expect(providers.map((provider) => provider.source)).toEqual(
      MARKET_SOURCES.filter(
        (s) => s !== 'mexc' && s !== 'coin_gecko' && s !== 'binance' && s !== 'kalshi',
      ),
    );
  });

  it('serves only the fixture in fixture mode, whatever is disabled', () => {
    const providers = createProviderRegistry({
      clock: new ManualClock(),
      fixture: true,
      disabled: [...MARKET_SOURCES],
    });
    expect(providers).toHaveLength(1);
    expect(providers[0]).toBeInstanceOf(FixtureProvider);
    expect(providers[0]?.source).toBe(FIXTURE_SOURCE);
  });
});
