import { SearchResult } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import { type FetchLike, ManualClock } from '../shared/index.ts';
import {
  BINANCE_FUTURES_CANDLE_STREAM_SPEC,
  BINANCE_FUTURES_LIMITS,
  BINANCE_FUTURES_QUOTE_STREAM_SPEC,
  classifyBinanceFuturesContract,
  classifyBinanceFuturesStatus,
  createBinanceFuturesProvider,
  parseBinanceFuturesExchangeInfo,
  parseBinanceFuturesKlineFrame,
  parseBinanceFuturesKlines,
  parseBinanceFuturesQuoteFrame,
  parseBinanceFuturesQuotes,
} from './index.ts';

const LIVE = process.env.MD_LIVE_TESTS === '1';

// Contracts as `/fapi/v1/exchangeInfo` sent them on 2026-11-24: crypto perpetuals, the
// `TRADIFI_PERPETUAL` shares (US, Korea, Hong Kong, China), a commodity, a currency, a company
// before its listing, a token before its launch, an index, a quarterly future and a settling one.
const EXCHANGE_INFO_FIXTURE = JSON.stringify({
  symbols: [
    {
      symbol: 'BTCUSDT',
      contractType: 'PERPETUAL',
      status: 'TRADING',
      baseAsset: 'BTC',
      quoteAsset: 'USDT',
      underlyingType: 'COIN',
      underlyingSubType: ['PoW', 'Crypto'],
    },
    {
      symbol: 'TSLAUSDT',
      contractType: 'TRADIFI_PERPETUAL',
      status: 'TRADING',
      baseAsset: 'TSLA',
      quoteAsset: 'USDT',
      underlyingType: 'EQUITY',
      underlyingSubType: ['TradFi'],
    },
    {
      symbol: 'SPYUSDT',
      contractType: 'TRADIFI_PERPETUAL',
      status: 'TRADING',
      baseAsset: 'SPY',
      quoteAsset: 'USDT',
      underlyingType: 'EQUITY',
      underlyingSubType: ['TradFi'],
    },
    {
      symbol: 'SAMSUNGUSDT',
      contractType: 'TRADIFI_PERPETUAL',
      status: 'TRADING',
      baseAsset: 'SAMSUNG',
      quoteAsset: 'USDT',
      underlyingType: 'KR_EQUITY',
      underlyingSubType: ['TradFi'],
    },
    {
      symbol: 'HK0700USDT',
      contractType: 'TRADIFI_PERPETUAL',
      status: 'TRADING',
      baseAsset: 'HK0700',
      quoteAsset: 'USDT',
      underlyingType: 'HK_EQUITY',
      underlyingSubType: ['TradFi'],
    },
    {
      symbol: 'CXMTUSDT',
      contractType: 'TRADIFI_PERPETUAL',
      status: 'TRADING',
      baseAsset: 'CXMT',
      quoteAsset: 'USDT',
      underlyingType: 'CN_EQUITY',
      underlyingSubType: ['TradFi'],
    },
    {
      symbol: 'XAUUSDT',
      contractType: 'TRADIFI_PERPETUAL',
      status: 'TRADING',
      baseAsset: 'XAU',
      quoteAsset: 'USDT',
      underlyingType: 'COMMODITY',
      underlyingSubType: ['TradFi'],
    },
    {
      symbol: 'USDBRLUSDT',
      contractType: 'TRADIFI_PERPETUAL',
      status: 'TRADING',
      baseAsset: 'USDBRL',
      quoteAsset: 'USDT',
      underlyingType: 'FX',
      underlyingSubType: ['TradFi'],
    },
    {
      symbol: 'OPENAIUSDT',
      contractType: 'TRADIFI_PERPETUAL',
      status: 'TRADING',
      baseAsset: 'OPENAI',
      quoteAsset: 'USDT',
      underlyingType: 'PREMARKET',
      underlyingSubType: ['Pre-IPO', 'TradFi'],
    },
    {
      symbol: 'PREDICTUSDT',
      contractType: 'PERPETUAL',
      status: 'TRADING',
      baseAsset: 'PREDICT',
      quoteAsset: 'USDT',
      underlyingType: 'PREMARKET',
      underlyingSubType: ['Pre-Market'],
    },
    {
      symbol: 'BTCDOMUSDT',
      contractType: 'PERPETUAL',
      status: 'TRADING',
      baseAsset: 'BTCDOM',
      quoteAsset: 'USDT',
      underlyingType: 'INDEX',
      underlyingSubType: ['Index', 'Crypto'],
    },
    {
      symbol: 'BTCUSDT_261225',
      contractType: 'CURRENT_QUARTER',
      status: 'TRADING',
      baseAsset: 'BTC',
      quoteAsset: 'USDT',
      underlyingType: 'COIN',
      underlyingSubType: [],
    },
    {
      symbol: 'OMGUSDT',
      contractType: 'PERPETUAL',
      status: 'SETTLING',
      baseAsset: 'OMG',
      quoteAsset: 'USDT',
      underlyingType: 'COIN',
      underlyingSubType: ['Layer-2'],
    },
  ],
});

const KLINES_FIXTURE = JSON.stringify([
  [1_700_000_000_000, '36000.5', '36500.0', '35800.0', '36250.25', '1234.5', 1_700_003_599_999],
  [1_700_003_600_000, '36250.25', '36800.0', '36100.0', '36700.0', '980.0', 1_700_007_199_999],
]);

const TICKERS_FIXTURE = JSON.stringify([
  {
    symbol: 'BTCUSDT',
    lastPrice: '91250.5',
    openPrice: '90000.0',
    volume: '15000.0',
    quoteVolume: '1368757500.0',
    closeTime: 1_700_010_000_000,
  },
  {
    symbol: 'XAUUSDT',
    lastPrice: '2680.2',
    openPrice: '2660.0',
    volume: '500.0',
    quoteVolume: '1340100.0',
    closeTime: 1_700_010_000_000,
  },
]);

describe('binance-futures parsers and classification', () => {
  it('parses exchangeInfo keeping only trading perpetuals and classifies crypto & TradFi perps', () => {
    const parsed = parseBinanceFuturesExchangeInfo(EXCHANGE_INFO_FIXTURE);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.map((item) => item.market.symbol)).toEqual([
      'BTCUSDT',
      'TSLAUSDT',
      'SPYUSDT',
      'SAMSUNGUSDT',
      'HK0700USDT',
      'CXMTUSDT',
      'XAUUSDT',
      'USDBRLUSDT',
      'OPENAIUSDT',
      'PREDICTUSDT',
      'BTCDOMUSDT',
    ]);
    for (const listing of parsed.value) {
      expect(SearchResult.parse(listing)).toEqual(listing);
      expect(listing.kind).toBe('perp');
      expect(listing.trades24_7).toBe(true);
    }
    const bySymbol = new Map(parsed.value.map((item) => [item.market.symbol, item]));
    expect(bySymbol.get('BTCUSDT')).toMatchObject({ assetClass: 'crypto', symbol: 'BTC/USDT' });
    expect(bySymbol.get('TSLAUSDT')).toMatchObject({ assetClass: 'stock', country: 'US' });
    expect(bySymbol.get('SPYUSDT')).toMatchObject({ assetClass: 'etf', country: 'US' });
    expect(bySymbol.get('SAMSUNGUSDT')).toMatchObject({
      assetClass: 'stock',
      country: 'KR',
      exchange: 'KRX',
    });
    expect(bySymbol.get('HK0700USDT')).toMatchObject({
      assetClass: 'stock',
      country: 'HK',
      exchange: 'HKEX',
    });
    expect(bySymbol.get('CXMTUSDT')).toMatchObject({ assetClass: 'stock', country: 'CN' });
    expect(bySymbol.get('XAUUSDT')).toMatchObject({ assetClass: 'commodity' });
    expect(bySymbol.get('USDBRLUSDT')).toMatchObject({ assetClass: 'forex' });
    expect(bySymbol.get('OPENAIUSDT')?.assetClass).toBe('stock');
    expect(bySymbol.get('OPENAIUSDT')?.country).toBeUndefined();
    expect(bySymbol.get('PREDICTUSDT')).toMatchObject({ assetClass: 'crypto' });
    expect(bySymbol.get('BTCDOMUSDT')).toMatchObject({ assetClass: 'index' });
  });

  it('classifies indices, HK stocks, and commodity fallback bases', () => {
    expect(classifyBinanceFuturesContract('DEFI', 'INDEX', ['Index'])).toEqual({
      assetClass: 'index',
    });
    expect(classifyBinanceFuturesContract('HK0700', 'HK_EQUITY', ['TradFi'])).toEqual({
      assetClass: 'stock',
      country: 'HK',
      exchange: 'HKEX',
    });
    expect(classifyBinanceFuturesContract('XAG', undefined, [])).toEqual({
      assetClass: 'commodity',
    });
  });

  it('parses klines and 24hr quotes and classifies HTTP error statuses', () => {
    const klines = parseBinanceFuturesKlines(KLINES_FIXTURE);
    expect(klines.ok).toBe(true);
    if (klines.ok) {
      expect(klines.value).toHaveLength(2);
      expect(klines.value[0]).toMatchObject({
        openTime: 1_700_000_000_000,
        closeTime: 1_700_003_599_999,
        open: 36_000.5,
        close: 36_250.25,
      });
    }

    const quotes = parseBinanceFuturesQuotes(TICKERS_FIXTURE, ['BTC/USDT', 'XAUUSDT', 'MISSING']);
    expect(quotes.ok).toBe(true);
    if (quotes.ok) {
      expect(quotes.value.get('BTC/USDT')).toEqual({
        price: 91_250.5,
        referencePrice: 90_000,
        volume24h: 1_368_757_500,
        volumeUnit: 'quote',
        time: 1_700_010_000_000,
      });
      expect(quotes.value.get('XAUUSDT')?.price).toBe(2_680.2);
      expect(quotes.value.has('MISSING')).toBe(false);
    }

    expect(classifyBinanceFuturesStatus(400).kind).toBe('unknown_market');
    expect(classifyBinanceFuturesStatus(429, 3_000).kind).toBe('rate_limited');
    expect(classifyBinanceFuturesStatus(451).kind).toBe('region_blocked');
  });
});

describe('binance-futures streams', () => {
  it('batches kline and miniTicker subscriptions and removals on the market endpoint', () => {
    const candles = BINANCE_FUTURES_CANDLE_STREAM_SPEC;
    const quotes = BINANCE_FUTURES_QUOTE_STREAM_SPEC;
    const candleSubs = [
      { symbol: 'BTC/USDT', base: '1h' },
      { symbol: 'XAUUSDT', base: '15m' },
    ] as const;
    const quoteSubs = [{ symbol: 'BTC/USDT' }, { symbol: 'AAPLUSDT' }];
    expect(candles.url(candleSubs)).toBe('wss://fstream.binance.com/market/stream');
    expect(quotes.url(quoteSubs)).toBe(candles.url([]));
    expect(candles.minFrameIntervalMs).toBe(250);
    expect(quotes.minFrameIntervalMs).toBe(250);
    const candleParams = ['btcusdt@kline_1h', 'xauusdt@kline_15m'];
    const quoteParams = ['btcusdt@miniTicker', 'aaplusdt@miniTicker'];
    const decode = (frame: string | Uint8Array) => JSON.parse(String(frame));
    expect(candles.subscribeFrames(candleSubs).map(decode)).toEqual([
      { method: 'SUBSCRIBE', params: candleParams, id: expect.any(Number) },
    ]);
    expect(candles.unsubscribeFrames?.(candleSubs).map(decode)).toEqual([
      { method: 'UNSUBSCRIBE', params: candleParams, id: expect.any(Number) },
    ]);
    expect(quotes.subscribeFrames(quoteSubs).map(decode)).toEqual([
      { method: 'SUBSCRIBE', params: quoteParams, id: expect.any(Number) },
    ]);
    expect(quotes.unsubscribeFrames?.(quoteSubs).map(decode)).toEqual([
      { method: 'UNSUBSCRIBE', params: quoteParams, id: expect.any(Number) },
    ]);
  });

  it('parses combined kline and miniTicker frames', () => {
    const klineFrame = JSON.stringify({
      stream: 'btcusdt@kline_1h',
      data: {
        e: 'kline',
        k: {
          t: 1_700_000_000_000,
          T: 1_700_003_599_999,
          o: '90000',
          h: '91000',
          l: '89500',
          c: '90500',
          v: '42.5',
        },
      },
    });
    expect(parseBinanceFuturesKlineFrame(klineFrame)).toEqual([
      {
        symbol: 'BTCUSDT',
        base: '1h',
        candle: {
          openTime: 1_700_000_000_000,
          closeTime: 1_700_003_599_999,
          open: 90_000,
          high: 91_000,
          low: 89_500,
          close: 90_500,
          volume: 42.5,
        },
      },
    ]);

    const tickerFrame = JSON.stringify({
      stream: 'btcusdt@miniTicker',
      data: {
        e: '24hrMiniTicker',
        E: 1_700_010_000_000,
        s: 'BTCUSDT',
        c: '91250.5',
        o: '90000.0',
        v: '100',
        q: '9125050',
      },
    });
    expect(parseBinanceFuturesQuoteFrame(tickerFrame)).toEqual([
      {
        symbol: 'BTCUSDT',
        quote: {
          price: 91_250.5,
          referencePrice: 90_000,
          volume24h: 9_125_050,
          volumeUnit: 'quote',
          time: 1_700_010_000_000,
        },
      },
    ]);

    expect(BINANCE_FUTURES_CANDLE_STREAM_SPEC.keepalive).toEqual({ kind: 'protocol-ping' });
    expect(BINANCE_FUTURES_QUOTE_STREAM_SPEC.keepalive).toEqual({ kind: 'protocol-ping' });
  });
});

describe('BinanceFuturesProvider with fake fetch', () => {
  it('fetches candles, catalog and quotes against fapi.binance.com', async () => {
    const urls: string[] = [];
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      if (url.includes('/exchangeInfo')) return new Response(EXCHANGE_INFO_FIXTURE);
      if (url.includes('/klines')) return new Response(KLINES_FIXTURE);
      if (url.includes('/ticker/24hr')) return new Response(TICKERS_FIXTURE);
      return new Response('', { status: 404 });
    };

    const provider = createBinanceFuturesProvider({ fetch, clock: new ManualClock(0) });
    expect(provider.source).toBe('binance_futures');
    expect(provider.limits).toEqual(BINANCE_FUTURES_LIMITS);
    expect(provider.limits.pageSize).toBe(1_500);

    const candles = await provider.fetchCandles(
      { symbol: 'BTC/USDT', timeframe: '1h', limit: 2 },
      { lane: 'interactive' },
    );
    expect(candles.ok).toBe(true);
    if (candles.ok) expect(candles.value).toHaveLength(2);

    expect(provider.markets.kind).toBe('listed');
    if (provider.markets.kind === 'listed') {
      const listed = await provider.markets.list({ lane: 'background' });
      expect(listed.ok).toBe(true);
      if (listed.ok) expect(listed.value).toHaveLength(11);
    }

    const quotes = await provider.quotes.fetch(['BTCUSDT', 'XAUUSDT'], { lane: 'interactive' });
    expect(quotes.ok).toBe(true);
    if (quotes.ok) {
      expect(quotes.value.quotes.size).toBe(2);
    }
    expect(urls).toEqual([
      'https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=2',
      'https://fapi.binance.com/fapi/v1/exchangeInfo',
      'https://fapi.binance.com/fapi/v1/ticker/24hr',
    ]);
  });

  it.skipIf(!LIVE)('live smoke: fetches exchangeInfo and BTCUSDT klines', async () => {
    const provider = createBinanceFuturesProvider();
    const res = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(res.ok).toBe(true);
  });
});
