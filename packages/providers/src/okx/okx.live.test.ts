// Ported from DegenView src/service/market/okx.rs (`live_okx_serves_candles_pairs_and_a_chart_of_every_native`,
// GPL-3.0-only).
// Live network smoke test for OKX: runs only when `MD_LIVE_TESTS=1`.
import { compareTimeframes } from '@md/core/market/timeframe';
import { describe, expect, it } from 'vitest';
import { createOkxProvider, OKX_NATIVES } from './index.ts';

const describeLive = process.env.MD_LIVE_TESTS === '1' ? describe : describe.skip;

describeLive('okx live smoke (MD_LIVE_TESTS=1)', () => {
  it('live_okx_serves_candles_pairs_and_a_chart_of_every_native', {
    timeout: 120_000,
  }, async () => {
    const provider = createOkxProvider();
    expect(provider.markets.kind).toBe('listed');
    if (provider.markets.kind !== 'listed') return;

    const listings = await provider.markets.list({ lane: 'interactive' });
    expect(listings.ok).toBe(true);
    if (!listings.ok) return;
    const btc = listings.value.find((item) => item.symbol === 'BTC-USDT');
    expect(btc).toBeDefined();
    expect(btc?.quote).toBe('USDT');

    for (const native of OKX_NATIVES) {
      const result = await provider.fetchCandles(
        { symbol: 'BTC-USDT', timeframe: native, limit: 350 },
        { lane: 'interactive' },
      );
      expect(result.ok, native).toBe(true);
      if (!result.ok) continue;
      // Months and quarters reach back only to the market's listing.
      if (compareTimeframes(native, '1M') >= 0) {
        expect(result.value.length, native).toBeGreaterThan(30);
      } else {
        expect(result.value, native).toHaveLength(350);
      }
      for (let i = 1; i < result.value.length; i += 1) {
        const prev = result.value[i - 1];
        const curr = result.value[i];
        expect(prev && curr && prev.openTime < curr.openTime, native).toBe(true);
      }
    }

    // A 22-minute chart of 500 candles is eleven thousand one-minute ones: 37 pages.
    const folded = await provider.fetchCandles(
      { symbol: 'BTC-USDT', timeframe: '22m', limit: 500 },
      { lane: 'interactive' },
    );
    expect(folded.ok).toBe(true);
    if (folded.ok) {
      expect(folded.value).toHaveLength(500);
    }

    const unknown = await provider.fetchCandles(
      { symbol: 'NOPE-USDT', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.error.kind).toBe('unknown_market');
      expect(unknown.error.message).toBe(
        "OKX: Instrument ID, Instrument ID code, or Spread ID doesn't exist.",
      );
    }

    const quotes = await provider.quotes.fetch(['BTC-USDT'], { lane: 'interactive' });
    expect(quotes.ok).toBe(true);
    if (quotes.ok) {
      expect(quotes.value.quotes.get('BTC-USDT')?.price).toBeGreaterThan(0);
    }
  });
});
