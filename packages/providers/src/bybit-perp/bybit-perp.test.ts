import { SearchResult } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import { type FetchLike, ManualClock } from '../shared/index.ts';
import {
  BYBIT_PERP_CANDLE_STREAM_SPEC,
  BYBIT_PERP_QUOTE_STREAM_SPEC,
  bybitPerpLinearStreamUrl,
  classifyBybitPerpRetCode,
  classifyBybitPerpStatus,
  createBybitPerpProvider,
  parseBybitPerpInstruments,
  parseBybitPerpKlineFrame,
  parseBybitPerpQuoteFrame,
  parseBybitPerpQuotes,
} from './index.ts';

const LIVE = process.env.MD_LIVE_TESTS === '1';

it('subscribes and unsubscribes one linear candle or ticker topic per frame', () => {
  const quotes = [{ symbol: 'BTC/USDT' }, { symbol: 'ETHUSDT' }];
  const candles = quotes.map((sub) => ({ ...sub, base: '1m' as const }));
  const decode = (frame: string | Uint8Array) => JSON.parse(String(frame));
  const messages = (op: string, prefix: string) =>
    ['BTCUSDT', 'ETHUSDT'].map((symbol) => ({ op, args: [`${prefix}.${symbol}`] }));

  expect(BYBIT_PERP_CANDLE_STREAM_SPEC.subscribeFrames(candles).map(decode)).toEqual(
    messages('subscribe', 'kline.1'),
  );
  expect(BYBIT_PERP_CANDLE_STREAM_SPEC.unsubscribeFrames?.(candles).map(decode)).toEqual(
    messages('unsubscribe', 'kline.1'),
  );
  expect(BYBIT_PERP_QUOTE_STREAM_SPEC.subscribeFrames(quotes).map(decode)).toEqual(
    messages('subscribe', 'tickers'),
  );
  expect(BYBIT_PERP_QUOTE_STREAM_SPEC.unsubscribeFrames?.(quotes).map(decode)).toEqual(
    messages('unsubscribe', 'tickers'),
  );
});

const INSTRUMENTS_PAGE_1 = JSON.stringify({
  retCode: 0,
  retMsg: 'OK',
  result: {
    category: 'linear',
    nextPageCursor: 'page2',
    list: [
      {
        symbol: 'BTCUSDT',
        contractType: 'LinearPerpetual',
        status: 'Trading',
        baseCoin: 'BTC',
        quoteCoin: 'USDT',
      },
      {
        symbol: 'NVDAUSDT',
        contractType: 'LinearPerpetual',
        status: 'Trading',
        baseCoin: 'NVDA',
        quoteCoin: 'USDT',
        symbolType: 'stock',
      },
      {
        symbol: 'BTC-26SEP26',
        contractType: 'LinearFutures',
        status: 'Trading',
        baseCoin: 'BTC',
        quoteCoin: 'USDT',
      },
    ],
  },
});

const INSTRUMENTS_PAGE_2 = JSON.stringify({
  retCode: 0,
  retMsg: 'OK',
  result: {
    category: 'linear',
    nextPageCursor: '',
    list: [
      {
        symbol: 'QQQUSDT',
        contractType: 'LinearPerpetual',
        status: 'Trading',
        baseCoin: 'QQQ',
        quoteCoin: 'USDT',
        symbolType: 'ETF',
      },
      {
        symbol: 'XAUUSDT',
        contractType: 'LinearPerpetual',
        status: 'Trading',
        baseCoin: 'XAU',
        quoteCoin: 'USDT',
        symbolType: 'commodity',
      },
      {
        symbol: 'EURUSDT',
        contractType: 'LinearPerpetual',
        status: 'Trading',
        baseCoin: 'EUR',
        quoteCoin: 'USDT',
        symbolType: 'forex',
      },
    ],
  },
});

const KLINES_FIXTURE = JSON.stringify({
  retCode: 0,
  retMsg: 'OK',
  result: {
    symbol: 'BTCUSDT',
    category: 'linear',
    list: [
      ['1700003600000', '36250', '36800', '36100', '36700', '980', '35966000'],
      ['1700000000000', '36000', '36500', '35800', '36250', '1234', '44732500'],
    ],
  },
});

const TICKERS_FIXTURE = JSON.stringify({
  retCode: 0,
  retMsg: 'OK',
  result: {
    category: 'linear',
    list: [
      {
        symbol: 'BTCUSDT',
        lastPrice: '91000.5',
        prevPrice24h: '90000.0',
        volume24h: '12000',
        turnover24h: '1092006000',
      },
      {
        symbol: 'NVDAUSDT',
        lastPrice: '142.5',
        prevPrice24h: '140.0',
        volume24h: '50000',
        turnover24h: '7125000',
      },
    ],
  },
});

describe('bybit-perp parsers and classification', () => {
  it('filters to Trading LinearPerpetual and classifies crypto, stock, ETF, commodity, forex', () => {
    const p1 = parseBybitPerpInstruments(INSTRUMENTS_PAGE_1);
    expect(p1.ok).toBe(true);
    if (!p1.ok) return;
    expect(p1.value.nextCursor).toBe('page2');
    expect(p1.value.listings).toHaveLength(2);
    expect(p1.value.listings[0]).toMatchObject({
      market: { source: 'bybit_perp', symbol: 'BTCUSDT' },
      assetClass: 'crypto',
      kind: 'perp',
      trades24_7: true,
    });
    expect(p1.value.listings[1]).toMatchObject({
      market: { source: 'bybit_perp', symbol: 'NVDAUSDT' },
      assetClass: 'stock',
      country: 'US',
      kind: 'perp',
    });

    const p2 = parseBybitPerpInstruments(INSTRUMENTS_PAGE_2);
    expect(p2.ok).toBe(true);
    if (!p2.ok) return;
    expect(p2.value.nextCursor).toBeUndefined();
    const classes = p2.value.listings.map((item) => [item.base, item.assetClass]);
    expect(classes).toEqual([
      ['QQQ', 'etf'],
      ['XAU', 'commodity'],
      ['EUR', 'forex'],
    ]);
    for (const listing of [...p1.value.listings, ...p2.value.listings]) {
      expect(SearchResult.parse(listing)).toEqual(listing);
    }
  });

  it('classifies HTTP 403/451 region blocks and JSON retCode errors', () => {
    expect(classifyBybitPerpStatus(403).kind).toBe('region_blocked');
    expect(classifyBybitPerpStatus(451).kind).toBe('region_blocked');
    expect(classifyBybitPerpRetCode(10006, 'Too many visits').kind).toBe('rate_limited');
    expect(classifyBybitPerpRetCode(10001, 'Invalid symbol').kind).toBe('unknown_market');
  });

  it('parses REST tickers and WS kline + ticker frames on /v5/public/linear', () => {
    expect(bybitPerpLinearStreamUrl()).toBe('wss://stream.bybit.com/v5/public/linear');
    expect(BYBIT_PERP_CANDLE_STREAM_SPEC.url([])).toBe('wss://stream.bybit.com/v5/public/linear');
    expect(
      BYBIT_PERP_QUOTE_STREAM_SPEC.subscribeFrames([{ symbol: 'BTC/USDT' }]).map((f) =>
        JSON.parse(f as string),
      ),
    ).toEqual([{ op: 'subscribe', args: ['tickers.BTCUSDT'] }]);

    const quotes = parseBybitPerpQuotes(
      TICKERS_FIXTURE,
      ['BTC/USDT', 'NVDAUSDT'],
      1_700_010_000_000,
    );
    expect(quotes.ok).toBe(true);
    if (quotes.ok) {
      expect(quotes.value.get('BTC/USDT')).toEqual({
        price: 91_000.5,
        referencePrice: 90_000,
        volume24h: 1_092_006_000,
        volumeUnit: 'quote',
        time: 1_700_010_000_000,
      });
    }

    const kline = parseBybitPerpKlineFrame(
      JSON.stringify({
        topic: 'kline.60.BTCUSDT',
        type: 'snapshot',
        data: [
          {
            start: 1_700_000_000_000,
            end: 1_700_003_599_999,
            open: '90000',
            high: '91000',
            low: '89000',
            close: '90500',
            volume: '120',
          },
        ],
      }),
    );
    expect(kline).toHaveLength(1);
    expect(kline[0]?.base).toBe('1h');

    const tick = parseBybitPerpQuoteFrame(
      JSON.stringify({
        topic: 'tickers.BTCUSDT',
        ts: 1_700_010_000_000,
        type: 'snapshot',
        data: {
          symbol: 'BTCUSDT',
          lastPrice: '91000.5',
          prevPrice24h: '90000.0',
          volume24h: '100',
          turnover24h: '9100050',
        },
      }),
    );
    expect(tick).toHaveLength(1);
    expect(tick[0]?.quote.price).toBe(91_000.5);
  });
});

describe('BybitPerpProvider with fake fetch', () => {
  it('paginates linear instruments-info, sorts klines oldest-first, and fetches quotes', async () => {
    const urls: string[] = [];
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      if (url.includes('cursor=page2')) return new Response(INSTRUMENTS_PAGE_2);
      if (url.includes('/instruments-info')) return new Response(INSTRUMENTS_PAGE_1);
      if (url.includes('/kline')) return new Response(KLINES_FIXTURE);
      if (url.includes('/tickers')) return new Response(TICKERS_FIXTURE);
      return new Response('', { status: 404 });
    };

    const provider = createBybitPerpProvider({ fetch, clock: new ManualClock(1_700_010_000_000) });
    expect(provider.source).toBe('bybit_perp');

    const candles = await provider.fetchCandles(
      { symbol: 'BTC/USDT', timeframe: '1h', limit: 2 },
      { lane: 'interactive' },
    );
    expect(candles.ok).toBe(true);
    if (candles.ok) {
      expect(candles.value.map((c) => c.openTime)).toEqual([1_700_000_000_000, 1_700_003_600_000]);
    }

    if (provider.markets.kind === 'listed') {
      const listed = await provider.markets.list({ lane: 'background' });
      expect(listed.ok).toBe(true);
      if (listed.ok) expect(listed.value).toHaveLength(5);
    }

    const quotes = await provider.quotes.fetch(['BTCUSDT', 'NVDAUSDT'], { lane: 'interactive' });
    expect(quotes.ok).toBe(true);
    if (quotes.ok) expect(quotes.value.quotes.size).toBe(2);
    expect(urls).toHaveLength(4);
  });

  it.skipIf(!LIVE)('live smoke: fetches linear instruments and BTCUSDT klines', async () => {
    const provider = createBybitPerpProvider();
    const res = await provider.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '1h', limit: 5 },
      { lane: 'interactive' },
    );
    expect(res.ok).toBe(true);
  });
});
