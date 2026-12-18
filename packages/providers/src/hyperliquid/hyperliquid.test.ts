import { SearchResult } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import { type FetchLike, ManualClock } from '../shared/index.ts';
import {
  classifyHyperliquidCoin,
  createHyperliquidProvider,
  HYPERLIQUID_CANDLE_STREAM_SPEC,
  HYPERLIQUID_LIMITS,
  HYPERLIQUID_QUOTE_STREAM_SPEC,
  hyperliquidCoin,
  parseHyperliquidAssetCtxs,
  parseHyperliquidCandles,
  parseHyperliquidKlineFrame,
  parseHyperliquidMeta,
  parseHyperliquidPerpDexs,
  parseHyperliquidQuoteFrame,
} from './index.ts';

const LIVE = process.env.MD_LIVE_TESTS === '1';

const MAIN_META_FIXTURE = JSON.stringify({
  universe: [
    { name: 'BTC', szDecimals: 5 },
    { name: 'ETH', szDecimals: 4 },
    { name: 'OLD', szDecimals: 2, isDelisted: true },
  ],
});

const PERP_DEXS_FIXTURE = JSON.stringify([
  null,
  { name: 'xyz', fullName: 'TradeXYZ' },
  { name: 'km', fullName: 'Kinetiq Markets' },
]);

const XYZ_META_FIXTURE = JSON.stringify({
  universe: [
    { name: 'xyz:NVDA', szDecimals: 2 },
    { name: 'xyz:GOLD', szDecimals: 2 },
    { name: 'xyz:SPY', szDecimals: 2 },
    { name: 'xyz:XYZ100', szDecimals: 2 },
    { name: 'xyz:EUR', szDecimals: 2 },
  ],
});

const KM_META_FIXTURE = JSON.stringify({
  universe: [
    { name: 'SAMSUNG', szDecimals: 2 },
    { name: 'TOYOTA', szDecimals: 2 },
  ],
});

const CANDLES_FIXTURE = JSON.stringify([
  {
    t: 1_700_000_000_000,
    T: 1_700_003_599_999,
    s: 'BTC',
    i: '1h',
    o: '90000.0',
    h: '91000.0',
    l: '89500.0',
    c: '90500.0',
    v: '125.4',
    n: 420,
  },
]);

const MAIN_CTXS_FIXTURE = JSON.stringify([
  { universe: [{ name: 'BTC' }, { name: 'ETH' }] },
  [
    { markPx: '91000.5', midPx: '91000.0', prevDayPx: '90000.0', dayNtlVlm: '1500000000.0' },
    { markPx: '3200.0', midPx: '3200.5', prevDayPx: '3100.0', dayNtlVlm: '500000000.0' },
  ],
]);

const XYZ_CTXS_FIXTURE = JSON.stringify([
  { universe: [{ name: 'xyz:NVDA' }] },
  [{ markPx: '142.5', midPx: '142.4', prevDayPx: '140.0', dayNtlVlm: '25000000.0' }],
]);

describe('hyperliquid parsers and HIP-3 classification', () => {
  it('preserves lowercase dex prefixes and classifies main and HIP-3 coins', () => {
    expect(hyperliquidCoin('btc')).toBe('BTC');
    expect(hyperliquidCoin('XYZ:nvda')).toBe('xyz:NVDA');
    expect(classifyHyperliquidCoin('BTC')).toEqual({ assetClass: 'crypto' });
    expect(classifyHyperliquidCoin('xyz:NVDA')).toEqual({ assetClass: 'stock', country: 'US' });
    expect(classifyHyperliquidCoin('xyz:GOLD')).toEqual({ assetClass: 'commodity' });
    expect(classifyHyperliquidCoin('xyz:SPY')).toEqual({ assetClass: 'etf', country: 'US' });
    expect(classifyHyperliquidCoin('xyz:XYZ100')).toEqual({ assetClass: 'index' });
    expect(classifyHyperliquidCoin('xyz:EUR')).toEqual({ assetClass: 'forex' });
    expect(classifyHyperliquidCoin('km:SAMSUNG')).toEqual({
      assetClass: 'stock',
      country: 'KR',
      exchange: 'KRX',
      name: 'Samsung Electronics',
    });
  });

  it('parses perpDexs, meta, candles, assetCtxs, and WebSocket frames', () => {
    const dexs = parseHyperliquidPerpDexs(PERP_DEXS_FIXTURE);
    expect(dexs.ok).toBe(true);
    if (dexs.ok) {
      expect(dexs.value).toEqual([
        { name: 'xyz', fullName: 'TradeXYZ' },
        { name: 'km', fullName: 'Kinetiq Markets' },
      ]);
    }

    const main = parseHyperliquidMeta(MAIN_META_FIXTURE);
    expect(main.ok).toBe(true);
    if (main.ok) {
      expect(main.value).toHaveLength(2);
      for (const listing of main.value) {
        expect(SearchResult.parse(listing)).toEqual(listing);
      }
    }

    const candles = parseHyperliquidCandles(CANDLES_FIXTURE);
    expect(candles.ok).toBe(true);
    if (candles.ok) {
      expect(candles.value[0]).toEqual({
        openTime: 1_700_000_000_000,
        closeTime: 1_700_003_599_999,
        open: 90_000,
        high: 91_000,
        low: 89_500,
        close: 90_500,
        volume: 125.4,
      });
    }

    const ctxs = parseHyperliquidAssetCtxs(
      MAIN_CTXS_FIXTURE,
      ['BTC'],
      undefined,
      1_700_010_000_000,
    );
    expect(ctxs.ok).toBe(true);
    if (ctxs.ok) {
      expect(ctxs.value.get('BTC')).toEqual({
        price: 91_000.5,
        referencePrice: 90_000,
        volume24h: 1_500_000_000,
        volumeUnit: 'quote',
        time: 1_700_010_000_000,
      });
    }

    expect(
      HYPERLIQUID_CANDLE_STREAM_SPEC.subscribeFrames([{ symbol: 'xyz:NVDA', base: '1h' }]).map(
        (frame) => JSON.parse(frame as string),
      ),
    ).toEqual([
      {
        method: 'subscribe',
        subscription: { type: 'candle', coin: 'xyz:NVDA', interval: '1h' },
      },
    ]);

    expect(
      parseHyperliquidKlineFrame(
        JSON.stringify({
          channel: 'candle',
          data: {
            t: 1_700_000_000_000,
            T: 1_700_003_599_999,
            s: 'xyz:NVDA',
            i: '1h',
            o: '140',
            h: '143',
            l: '139',
            c: '142.5',
            v: '500',
          },
        }),
      ),
    ).toHaveLength(1);

    expect(
      HYPERLIQUID_QUOTE_STREAM_SPEC.subscribeFrames([{ symbol: 'BTC' }]).map((frame) =>
        JSON.parse(frame as string),
      ),
    ).toEqual([{ method: 'subscribe', subscription: { type: 'activeAssetCtx', coin: 'BTC' } }]);

    expect(
      parseHyperliquidQuoteFrame(
        JSON.stringify({
          channel: 'activeAssetCtx',
          data: {
            coin: 'BTC',
            ctx: { markPx: '91000.5', prevDayPx: '90000', dayNtlVlm: '1000000' },
          },
        }),
      ),
    ).toEqual([
      {
        symbol: 'BTC',
        quote: {
          price: 91_000.5,
          referencePrice: 90_000,
          volume24h: 1_000_000,
          volumeUnit: 'quote',
        },
      },
    ]);
  });
});

describe('HyperliquidProvider with fake fetch', () => {
  it('merges main DEX + HIP-3 builder DEXs in catalog and routes quotes by DEX', async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetch: FetchLike = async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      bodies.push(parsed);
      if (parsed.type === 'meta' && parsed.dex === undefined) {
        return new Response(MAIN_META_FIXTURE);
      }
      if (parsed.type === 'perpDexs') return new Response(PERP_DEXS_FIXTURE);
      if (parsed.type === 'meta' && parsed.dex === 'xyz') return new Response(XYZ_META_FIXTURE);
      if (parsed.type === 'meta' && parsed.dex === 'km') return new Response(KM_META_FIXTURE);
      if (parsed.type === 'candleSnapshot') return new Response(CANDLES_FIXTURE);
      if (parsed.type === 'metaAndAssetCtxs' && parsed.dex === undefined) {
        return new Response(MAIN_CTXS_FIXTURE);
      }
      if (parsed.type === 'metaAndAssetCtxs' && parsed.dex === 'xyz') {
        return new Response(XYZ_CTXS_FIXTURE);
      }
      return new Response('', { status: 404 });
    };

    const provider = createHyperliquidProvider({
      fetch,
      clock: new ManualClock(1_700_010_000_000),
    });
    expect(provider.source).toBe('hyperliquid');
    expect(provider.limits).toEqual(HYPERLIQUID_LIMITS);
    expect(provider.limits.history).toEqual({ kind: 'candles', count: 5_000 });

    if (provider.markets.kind === 'listed') {
      const listed = await provider.markets.list({ lane: 'background' });
      expect(listed.ok).toBe(true);
      if (listed.ok) {
        expect(listed.value).toHaveLength(9);
        const bySym = new Map(listed.value.map((m) => [m.market.symbol, m]));
        expect(bySym.get('BTC')?.assetClass).toBe('crypto');
        expect(bySym.get('xyz:NVDA')).toMatchObject({ assetClass: 'stock', country: 'US' });
        expect(bySym.get('xyz:GOLD')?.assetClass).toBe('commodity');
        expect(bySym.get('km:SAMSUNG')).toMatchObject({
          assetClass: 'stock',
          country: 'KR',
          exchange: 'KRX',
        });
        expect(bySym.get('km:TOYOTA')).toMatchObject({
          assetClass: 'stock',
          country: 'JP',
          exchange: 'TSE',
        });
      }
    }

    const candles = await provider.fetchCandles(
      { symbol: 'BTC', timeframe: '1h', limit: 10 },
      { lane: 'interactive' },
    );
    expect(candles.ok).toBe(true);
    if (candles.ok) expect(candles.value).toHaveLength(1);

    const quotes = await provider.quotes.fetch(['BTC', 'xyz:NVDA'], { lane: 'interactive' });
    expect(quotes.ok).toBe(true);
    if (quotes.ok) {
      expect(quotes.value.quotes.get('BTC')?.price).toBe(91_000.5);
      expect(quotes.value.quotes.get('xyz:NVDA')?.price).toBe(142.5);
    }
    expect(bodies.length).toBe(7);
  });

  it.skipIf(!LIVE)('live smoke: fetches Hyperliquid meta and BTC candles', async () => {
    const provider = createHyperliquidProvider();
    const res = await provider.fetchCandles(
      { symbol: 'BTC', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(res.ok).toBe(true);
  });
});
