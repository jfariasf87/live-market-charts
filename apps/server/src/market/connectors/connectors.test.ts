import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Quote } from '@md/protocol/market';
import { createFixtureProvider } from '@md/providers/fixture';
import { createKalshiProvider } from '@md/providers/kalshi';
import type { FetchLike } from '@md/providers/shared';
import { describe, expect, it } from 'vitest';
import { composeMarket } from '../../compose/market.ts';
import { ManualClock } from '../../contracts/testing/clock.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { openDataStore } from '../../db/index.ts';
import { openSecretVault } from '../../secrets/index.ts';
import { signedInApp } from '../quotes/testing.ts';
import { createSearchService } from '../search/service.ts';
import { createProviderKeyService } from './keys.ts';

function setupEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'md-connectors-'));
  const clock = new ManualClock(1_700_000_000_000);
  const logger = new RecordingLogger();
  const opened = openDataStore(join(dir, 'data.sqlite'), logger);
  if (!opened.ok) throw new Error('failed to open data store');
  const vaultRes = openSecretVault({ dataDir: dir, env: {}, logger });
  if (!vaultRes.ok) throw new Error('failed to open vault');
  return {
    dir,
    clock,
    logger,
    store: opened.store,
    vault: vaultRes.vault,
    cleanup() {
      opened.store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('connectors controller, keys, live disable, and grouped search', () => {
  it('toggles connectors via PUT /market/providers/:source, persists to settings, and stops streams/quotes/candles/search live', async () => {
    const env = setupEnv();
    try {
      const binance = createFixtureProvider({
        source: 'binance',
        clock: env.clock,
        markets: [
          {
            market: { source: 'binance', symbol: 'BTCUSDT' },
            symbol: 'BTC/USDT',
            base: 'BTC',
            quote: 'USDT',
            kind: 'spot',
            assetClass: 'crypto',
          },
        ],
      });
      const perp = createFixtureProvider({
        source: 'binance_futures',
        clock: env.clock,
        markets: [
          {
            market: { source: 'binance_futures', symbol: 'BTCUSDT' },
            symbol: 'BTC/USDT',
            base: 'BTC',
            quote: 'USDT',
            kind: 'perp',
            assetClass: 'crypto',
            trades24_7: true,
          },
          {
            market: { source: 'binance_futures', symbol: 'AAPLUSDT' },
            symbol: 'AAPL/USDT',
            base: 'AAPL',
            quote: 'USDT',
            kind: 'perp',
            assetClass: 'stock',
            country: 'US',
            exchange: 'NASDAQ',
            trades24_7: true,
          },
        ],
      });

      const composed = composeMarket({
        providers: [binance, perp],
        cacheFile: join(env.dir, 'candles.sqlite'),
        store: env.store,
        clock: env.clock,
        logger: env.logger,
        vault: env.vault,
      });
      expect(composed.ok).toBe(true);
      if (!composed.ok) return;
      const { market } = composed;

      const server = await signedInApp(env.clock, {
        vault: env.vault,
        settings: env.store.settings,
        watchlists: env.store.watchlists,
        layouts: env.store.layouts,
        drawings: env.store.drawings,
        scripts: env.store.scripts,
        ...market.deps,
      });

      const seenQuotes: Quote[] = [];
      const barLease = market.deps.marketBus.bars(
        { market: { source: 'binance_futures', symbol: 'BTCUSDT' }, timeframe: '1h' },
        () => {},
      );
      const quoteLease = market.deps.marketBus.quotes(
        [{ source: 'binance_futures', symbol: 'BTCUSDT' }],
        (event) => seenQuotes.push(event.quote),
      );
      try {
        // Initially available.
        const initial = await server.app.inject({
          method: 'GET',
          url: '/api/market/providers',
          headers: server.headers,
        });
        expect(initial.statusCode).toBe(200);
        const list = initial.json().providers as Array<{ source: string; state: string }>;
        expect(list.find((p) => p.source === 'binance_futures')?.state).toBe('available');
        expect(list.find((p) => p.source === 'alpaca')?.state).toBe('missing_key');
        // The open chart holds Binance Futures' live candle topic upstream.
        const liveTopics = (): number =>
          market.deps.streams.poolStats('binance_futures', 'candles')?.topicCount ?? 0;
        await expect.poll(liveTopics).toBe(1);

        // Turn Binance Futures OFF.
        const off = await server.app.inject({
          method: 'PUT',
          url: '/api/market/providers/binance_futures',
          headers: server.headers,
          payload: { enabled: false },
        });
        expect(off.statusCode).toBe(200);
        const offList = off.json().providers as Array<{ source: string; state: string }>;
        expect(offList.find((p) => p.source === 'binance_futures')?.state).toBe('disabled');
        // Its socket topic is let go at once.
        expect(liveTopics()).toBe(0);

        // Persisted in settings.
        expect(env.store.settings.read().settings.disabledProviders).toContain('binance_futures');

        // Candle requests fail immediately with the user-facing off-state message.
        const candles = await market.deps.candles.candles(
          { source: 'binance_futures', symbol: 'BTCUSDT', timeframe: '1h', limit: 10 },
          { lane: 'interactive' },
        );
        expect(candles.ok).toBe(false);
        if (!candles.ok) {
          expect(candles.error.kind).toBe('disabled');
          expect(candles.error.message).toBe('Binance Futures is turned off in Settings.');
        }

        // Stream validation rejects disabled source with clear message.
        const validation = market.deps.streams.validateBars({
          market: { source: 'binance_futures', symbol: 'BTCUSDT' },
          timeframe: '1h',
        });
        expect(validation.ok).toBe(false);
        if (!validation.ok) {
          expect(validation.message).toBe('Binance Futures is turned off in Settings.');
        }

        // Active quote watchers received the off-state note immediately, and HTTP quotes report it too.
        expect(seenQuotes.at(-1)).toMatchObject({
          freshness: 'unsupported',
          note: 'Binance Futures is turned off in Settings.',
        });
        const reqQuotes = await market.deps.quotes.request(
          [{ source: 'binance_futures', symbol: 'BTCUSDT' }],
          { lane: 'interactive' },
        );
        expect(reqQuotes[0]).toMatchObject({
          freshness: 'unsupported',
          note: 'Binance Futures is turned off in Settings.',
        });

        // Search omits disabled provider completely.
        const searchOff = await market.deps.search.search(
          { q: 'BTC', scope: 'crypto' },
          { lane: 'interactive' },
        );
        expect(searchOff.results.every((r) => r.market.source !== 'binance_futures')).toBe(true);

        // Re-enable Binance Futures and verify it serves again.
        const on = await server.app.inject({
          method: 'PUT',
          url: '/api/market/providers/binance_futures',
          headers: server.headers,
          payload: { enabled: true },
        });
        expect(on.statusCode).toBe(200);
        const onList = on.json().providers as Array<{ source: string; state: string }>;
        expect(onList.find((p) => p.source === 'binance_futures')?.state).toBe('available');
        // The chart still open picks its live candles up again.
        await expect.poll(liveTopics).toBe(1);
        const searchOn = await market.deps.search.search(
          { q: 'BTC', scope: 'crypto', kind: 'perp' },
          { lane: 'interactive' },
        );
        expect(searchOn.results.map((r) => r.market.source)).toEqual(['binance_futures']);
      } finally {
        barLease.release();
        quoteLease.release();
        await server.close();
        await market.close();
      }
    } finally {
      env.cleanup();
    }
  });

  it('stores write-only sealed provider keys and toggles Kalshi WS capability live', async () => {
    const env = setupEnv();
    try {
      const fetch: FetchLike = async (url) => {
        if (url.includes('alpaca')) return new Response('{}', { status: 200 });
        if (url.includes('coinmarketcap')) return new Response('{}', { status: 200 });
        if (url.includes('kalshi')) return new Response('{}', { status: 200 });
        return new Response('', { status: 404 });
      };

      let refreshedKalshi = 0;
      const keyService = createProviderKeyService({
        settings: env.store.settings,
        vault: env.vault,
        clock: env.clock,
        fetch,
        onKalshiChanged: () => {
          refreshedKalshi += 1;
        },
      });
      const kalshi = createKalshiProvider({
        getCredentials: () => keyService.getKalshiCredentials(),
        clock: env.clock,
        fetch,
      });

      expect(kalshi.quoteStream).toBeUndefined();
      expect(keyService.states()).toEqual({
        alpaca: { isSet: false },
        coin_market_cap: { isSet: false },
        kalshi: { isSet: false },
      });

      const { privateKey } = generateKeyPairSync('ed25519');
      const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();

      // Reject malformed PEM.
      expect(keyService.setKalshi({ keyId: 'k-id', privateKey: 'not-a-pem' }).ok).toBe(false);

      // Save valid Kalshi key: sealed at rest, never echoed back, enables WS immediately.
      const saved = keyService.setKalshi({ keyId: 'k-id', privateKey: pem });
      expect(saved.ok).toBe(true);
      expect(refreshedKalshi).toBe(1);
      expect(kalshi.quoteStream).toBeDefined();
      expect(JSON.stringify(keyService.states())).not.toContain('k-id');
      expect(JSON.stringify(keyService.states())).not.toContain('PRIVATE KEY');

      const tested = await keyService.testKalshi();
      expect(tested.ok).toBe(true);

      // Remove Kalshi key: reverts to keyless REST polling and clears persisted secret.
      keyService.removeKalshi();
      expect(refreshedKalshi).toBe(2);
      expect(kalshi.quoteStream).toBeUndefined();
      expect(keyService.states().kalshi.isSet).toBe(false);
      const reloaded = createProviderKeyService({
        settings: env.store.settings,
        vault: env.vault,
        clock: env.clock,
        fetch,
      });
      expect(reloaded.getKalshiCredentials()).toBeUndefined();

      // Alpaca and CoinMarketCap save, test, remove.
      keyService.setAlpaca({ keyId: 'PK123', secretKey: 'SEC456' });
      expect((await keyService.testAlpaca()).ok).toBe(true);
      expect(keyService.states().alpaca.isSet).toBe(true);
      keyService.removeAlpaca();
      expect(keyService.states().alpaca.isSet).toBe(false);

      keyService.setCoinMarketCap({ apiKey: 'CMC789' });
      expect((await keyService.testCoinMarketCap()).ok).toBe(true);
      keyService.removeCoinMarketCap();
      expect(keyService.states().coin_market_cap.isSet).toBe(false);
    } finally {
      env.cleanup();
    }
  });

  it('filters grouped search across stocks, ETFs, commodities, forex, country, and spot/perp', async () => {
    const clock = new ManualClock(1_700_000_000_000);
    const hl = createFixtureProvider({
      source: 'hyperliquid',
      clock,
      markets: [
        {
          market: { source: 'hyperliquid', symbol: 'xyz:NVDA' },
          symbol: 'xyz:NVDA/USD',
          base: 'NVDA',
          quote: 'USD',
          kind: 'perp',
          assetClass: 'stock',
          country: 'US',
          trades24_7: true,
        },
        {
          market: { source: 'hyperliquid', symbol: 'km:SAMSUNG' },
          symbol: 'km:SAMSUNG/USD',
          base: 'SAMSUNG',
          quote: 'USD',
          name: 'Samsung Electronics',
          kind: 'perp',
          assetClass: 'stock',
          country: 'KR',
          exchange: 'KRX',
          trades24_7: true,
        },
        {
          market: { source: 'hyperliquid', symbol: 'xyz:SPY' },
          symbol: 'xyz:SPY/USD',
          base: 'SPY',
          quote: 'USD',
          kind: 'perp',
          assetClass: 'etf',
          country: 'US',
          trades24_7: true,
        },
        {
          market: { source: 'hyperliquid', symbol: 'xyz:GOLD' },
          symbol: 'xyz:GOLD/USD',
          base: 'GOLD',
          quote: 'USD',
          kind: 'perp',
          assetClass: 'commodity',
          trades24_7: true,
        },
      ],
    });
    const fx = createFixtureProvider({
      source: 'frankfurter',
      clock,
      markets: [
        {
          market: { source: 'frankfurter', symbol: 'EUR/USD' },
          symbol: 'EUR/USD',
          base: 'EUR',
          quote: 'USD',
          name: 'Euro / US Dollar',
          kind: 'reference',
          assetClass: 'forex',
          currency: 'USD',
          trades24_7: false,
        },
        {
          market: { source: 'frankfurter', symbol: 'XAU/USD' },
          symbol: 'XAU/USD',
          base: 'XAU',
          quote: 'USD',
          name: 'Gold / US Dollar',
          kind: 'reference',
          assetClass: 'commodity',
          currency: 'USD',
          trades24_7: false,
        },
      ],
    });
    const kraken = createFixtureProvider({
      source: 'kraken',
      clock,
      markets: [
        {
          market: { source: 'kraken', symbol: 'EUR/USD' },
          symbol: 'EUR/USD',
          base: 'EUR',
          quote: 'USD',
          kind: 'spot',
          assetClass: 'forex',
          currency: 'USD',
          trades24_7: true,
        },
      ],
    });
    const poly = createFixtureProvider({
      source: 'polymarket',
      clock,
      markets: [
        {
          market: { source: 'polymarket', symbol: 'tok-fed' },
          symbol: 'Cut 25 bps',
          kind: 'prediction',
          assetClass: 'prediction',
          price: 0.62,
          event: { title: 'Fed June decision', stats: { volume: 1_000_000 } },
        },
      ],
    });

    const search = createSearchService({
      providers: [hl, fx, kraken, poly],
      clock,
      logger: new RecordingLogger(),
    });

    // Multi-asset provider (`hyperliquid`) has stocks, ETFs and commodities all containing `USD`:
    // each tab returns strictly its own asset class.
    const usdStocks = await search.search({ q: 'USD', scope: 'stocks' }, { lane: 'interactive' });
    expect(usdStocks.results.map((r) => r.market.symbol).sort()).toEqual([
      'km:SAMSUNG',
      'xyz:NVDA',
    ]);
    const usdEtfs = await search.search({ q: 'USD', scope: 'etfs' }, { lane: 'interactive' });
    expect(usdEtfs.results.map((r) => r.market.symbol)).toEqual(['xyz:SPY']);

    const krStocks = await search.search(
      { q: 'samsung', scope: 'stocks', country: 'KR' },
      { lane: 'interactive' },
    );
    expect(krStocks.results.map((r) => r.market.symbol)).toEqual(['km:SAMSUNG']);

    const usStocks = await search.search(
      { q: 'samsung', scope: 'stocks', country: 'US' },
      { lane: 'interactive' },
    );
    expect(usStocks.results).toEqual([]);

    const etfs = await search.search({ q: 'SPY', scope: 'etfs' }, { lane: 'interactive' });
    expect(etfs.results.map((r) => r.market.symbol)).toEqual(['xyz:SPY']);

    const commodities = await search.search(
      { q: 'gold', scope: 'commodities' },
      { lane: 'interactive' },
    );
    expect(commodities.results.map((r) => r.market.source).sort()).toEqual([
      'frankfurter',
      'hyperliquid',
    ]);

    const forex = await search.search({ q: 'EUR', scope: 'forex' }, { lane: 'interactive' });
    expect(forex.results.map((r) => r.market.source).sort()).toEqual(['frankfurter', 'kraken']);

    // Predictions tab returns only prediction markets and never leaks into `all`.
    const preds = await search.search({ q: 'Cut', scope: 'predictions' }, { lane: 'interactive' });
    expect(preds.results.map((r) => r.market.source)).toEqual(['polymarket']);
    const allCut = await search.search({ q: 'Cut', scope: 'all' }, { lane: 'interactive' });
    expect(allCut.results).toEqual([]);
  });
});
