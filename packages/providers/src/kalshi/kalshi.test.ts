// Ported from DegenView src/service/market/kalshi.rs (GPL-3.0-only).
import { constants, generateKeyPairSync, verify } from 'node:crypto';
import { PRESET_TIMEFRAMES, parseTimeframe } from '@md/core/market/timeframe';
import { SearchResult } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import { parseIsoTimestampMs } from '../polymarket/parse.ts';
import { type FetchLike, ManualClock } from '../shared/index.ts';
import {
  buildKalshiAuthHeaders,
  createKalshiProvider,
  isValidKalshiPrivateKey,
  KALSHI_PERIODS,
  type KalshiCredentials,
  type KalshiSeries,
  kalshiEventStats,
  kalshiWindow,
  parseKalshiCandlesticks,
  parseKalshiQuoteFrame,
  rankKalshiSeries,
  testKalshiCredentials,
} from './index.ts';

const LIVE = process.env.MD_LIVE_TESTS === '1';

function windowOf(timeframe: string): readonly [number, number] {
  const parsed = parseTimeframe(timeframe);
  if (!parsed.ok) throw new Error(`invalid timeframe: ${timeframe}`);
  return kalshiWindow(parsed.value);
}

describe('kalshi (ported from DegenView src/service/market/kalshi.rs)', () => {
  it('the_period_is_the_longest_that_fits_a_point_of_the_line', () => {
    expect(windowOf('1h')).toEqual([60, 30 * 86_400]);
    expect(windowOf('3h')).toEqual([60, 30 * 86_400]);
    expect(windowOf('1d')).toEqual([1_440, 60 * 86_400]);
    expect(windowOf('1Y')).toEqual([1_440, 364 * 86_400]);
    // Between the periods the finer one serves, over fewer hours.
    expect(windowOf('22m')).toEqual([1, 1_000 * 60]);
    expect(windowOf('1m')).toEqual([1, 1_000 * 60]);
  });

  it('every_timeframe_has_a_period_and_a_span', () => {
    for (const timeframe of PRESET_TIMEFRAMES) {
      const [period, span] = kalshiWindow(timeframe);
      expect(KALSHI_PERIODS, timeframe).toContain(period);
      expect(span, timeframe).toBeGreaterThanOrEqual(period * 60);
    }
  });

  it('ranks_series_by_prefix_then_length', () => {
    const series: KalshiSeries[] = [
      { ticker: 'KXFEDDEC26', title: 'Fed decision', category: 'Economics', tags: [] },
      { ticker: 'KXBTCDEC26', title: 'Bitcoin above $100k', category: 'Crypto', tags: [] },
    ];
    const ranked = rankKalshiSeries(series, 'fed', 8);
    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.ticker).toBe('KXFEDDEC26');
  });

  it('an_events_figures_add_up_over_its_open_markets_and_end_at_the_first_close', () => {
    const event = { category: 'Economics' };
    const a = {
      volume_fp: '100.5',
      volume_24h_fp: '10',
      open_interest_fp: '40',
      close_time: '2026-12-10T04:59:00Z',
    };
    const b = {
      volume_fp: '200',
      close_time: '2026-11-30T00:00:00Z',
    };
    const stats = kalshiEventStats(event, [a, b]);
    expect(stats).toEqual({
      volume: 301,
      volume24h: 10,
      openInterest: 40,
      category: 'Economics',
      endsAt: parseIsoTimestampMs('2026-11-30 00:00'),
    });
  });
});

describe('Kalshi signing, authenticated WS stream, and provider with fake fetch', () => {
  it('signs with RSA-PSS (SHA-256, digest-length salt) over the timestamp, method and bare path', () => {
    // Kalshi issues RSA keys; it checks the signature of `<ms><METHOD><path without the query>`.
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privateKeyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    expect(isValidKalshiPrivateKey(privateKeyPem)).toBe(true);
    const headers = buildKalshiAuthHeaders(
      { keyId: 'key-rsa', privateKeyPem },
      'get',
      '/trade-api/v2/portfolio/balance?limit=5',
      1_700_000_000_000,
    );
    expect(headers['KALSHI-ACCESS-KEY']).toBe('key-rsa');
    expect(headers['KALSHI-ACCESS-TIMESTAMP']).toBe('1700000000000');
    const signature = Buffer.from(headers['KALSHI-ACCESS-SIGNATURE'] ?? '', 'base64');
    const checks = (message: string): boolean =>
      verify(
        'sha256',
        Buffer.from(message, 'utf8'),
        {
          key: publicKey,
          padding: constants.RSA_PKCS1_PSS_PADDING,
          saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
        },
        signature,
      );
    expect(checks('1700000000000GET/trade-api/v2/portfolio/balance')).toBe(true);
    expect(checks('1700000000000GET/trade-api/v2/portfolio/balance?limit=5')).toBe(false);
  });

  it('signs requests with Ed25519 and exposes quoteStream only when credentials exist', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const privateKeyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    expect(isValidKalshiPrivateKey(privateKeyPem)).toBe(true);
    expect(isValidKalshiPrivateKey('not a pem')).toBe(false);

    let creds: KalshiCredentials | undefined;
    const provider = createKalshiProvider({
      getCredentials: () => creds,
      clock: new ManualClock(1_700_000_000_000),
    });
    expect(provider.quoteStream).toBeUndefined();

    creds = { keyId: 'key-123', privateKeyPem };
    expect(provider.quoteStream).toBeDefined();
    const headers = provider.quoteStream?.headers?.();
    expect(headers?.['KALSHI-ACCESS-KEY']).toBe('key-123');
    expect(headers?.['KALSHI-ACCESS-TIMESTAMP']).toBe('1700000000000');
    const sig = Buffer.from(headers?.['KALSHI-ACCESS-SIGNATURE'] ?? '', 'base64');
    const ok = verify(
      null,
      Buffer.from('1700000000000GET/trade-api/ws/v2', 'utf8'),
      publicKey,
      sig,
    );
    expect(ok).toBe(true);

    const subFrames =
      provider.quoteStream?.subscribeFrames([{ symbol: 'KXFED/KXFED-26DEC' }]) ?? [];
    expect(subFrames.map((f) => JSON.parse(f as string))).toEqual([
      {
        id: 1,
        cmd: 'subscribe',
        params: { channels: ['ticker'], market_tickers: ['KXFED-26DEC'] },
      },
    ]);

    const parsed = provider.quoteStream?.parse(
      JSON.stringify({
        type: 'ticker',
        msg: { market_ticker: 'KXFED-26DEC', yes_ask_dollars: '0.62', ts: 1_700_000_000 },
      }),
    );
    expect(parsed).toEqual([
      { symbol: 'KXFED/KXFED-26DEC', quote: { price: 0.62, time: 1_700_000_000_000 } },
    ]);

    expect(
      parseKalshiQuoteFrame(
        JSON.stringify({
          type: 'ticker',
          msg: { market_ticker: 'KXFED-26DEC', yes_ask: 58, ts: 1_700_000_001 },
        }),
      ),
    ).toEqual([{ symbol: 'KXFED-26DEC', quote: { price: 0.58, time: 1_700_000_001_000 } }]);
  });

  it('fetches candlesticks, caches /series for search, polls keyless quotes, and tests credentials', async () => {
    const nowMs = 1_700_100_000_000;
    let seriesCalls = 0;
    const fetch: FetchLike = async (url) => {
      if (url.endsWith('/series')) {
        seriesCalls += 1;
        return new Response(
          JSON.stringify({
            series: [{ ticker: 'KXFED', title: 'Fed decision', category: 'Economics', tags: [] }],
          }),
        );
      }
      if (url.includes('/events?')) {
        return new Response(
          JSON.stringify({
            events: [
              {
                series_ticker: 'KXFED',
                title: 'Fed December Meeting',
                category: 'Economics',
                markets: [
                  {
                    ticker: 'KXFED-HOLD',
                    status: 'active',
                    yes_sub_title: 'Hold',
                    yes_ask_dollars: '0.6100',
                    volume_fp: '500',
                  },
                  {
                    ticker: 'KXFED-CUT',
                    status: 'active',
                    yes_sub_title: 'Cut 25bps',
                    yes_ask_dollars: '0.3900',
                    volume_fp: '300',
                  },
                ],
              },
            ],
          }),
        );
      }
      if (url.includes('/candlesticks?')) {
        return new Response(
          JSON.stringify({
            candlesticks: [
              {
                end_period_ts: Math.trunc(nowMs / 1_000) - 7_200,
                price: { close_dollars: '0.55' },
              },
              {
                end_period_ts: Math.trunc(nowMs / 1_000) - 3_600,
                price: { close_dollars: '0.58' },
              },
            ],
          }),
        );
      }
      if (url.includes('/markets/KXFED-HOLD')) {
        return new Response(JSON.stringify({ market: { yes_ask_dollars: '0.61' } }));
      }
      if (url.endsWith('/portfolio/balance')) {
        return new Response(JSON.stringify({ balance: 0 }), { status: 200 });
      }
      return new Response('', { status: 404 });
    };

    const provider = createKalshiProvider({ fetch, clock: new ManualClock(nowMs) });
    const line = await provider.fetchCandles(
      { symbol: 'KXFED/KXFED-HOLD', timeframe: '1h', limit: 10 },
      { lane: 'interactive' },
    );
    expect(line.ok).toBe(true);
    if (line.ok) {
      expect(line.value).toHaveLength(2);
      expect(line.value[1]?.close).toBe(0.61);
    }

    if (provider.markets.kind === 'searched') {
      const s1 = await provider.markets.search('fed', { lane: 'interactive' });
      const s2 = await provider.markets.search('fed', { lane: 'interactive' });
      expect(s1.ok).toBe(true);
      expect(s2.ok).toBe(true);
      expect(seriesCalls).toBe(1);
      if (s1.ok) {
        expect(s1.value).toHaveLength(2);
        expect(SearchResult.parse(s1.value[0])).toEqual(s1.value[0]);
      }
    }

    const quotes = await provider.quotes.fetch(['KXFED/KXFED-HOLD'], { lane: 'interactive' });
    expect(quotes.ok).toBe(true);
    if (quotes.ok) expect(quotes.value.quotes.get('KXFED/KXFED-HOLD')?.price).toBe(0.61);

    const { privateKey } = generateKeyPairSync('ed25519');
    const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    const authHeaders = buildKalshiAuthHeaders(
      { keyId: 'k1', privateKeyPem: pem },
      'GET',
      '/trade-api/v2/portfolio/balance',
      nowMs,
    );
    expect(authHeaders['KALSHI-ACCESS-KEY']).toBe('k1');
    const tested = await testKalshiCredentials(
      { keyId: 'k1', privateKeyPem: pem },
      { fetch, clock: new ManualClock(nowMs) },
    );
    expect(tested.ok).toBe(true);
  });

  it.skipIf(!LIVE)('live smoke: fetches open Kalshi events', async () => {
    const provider = createKalshiProvider();
    if (provider.markets.kind === 'searched') {
      const res = await provider.markets.search('', { lane: 'interactive' });
      expect(res.ok).toBe(true);
    }
  });
});

describe('the second charts review', () => {
  it('R8 fixture: an hour’s candlestick is a point at its end, as the chart’s R8 test compares it', () => {
    const six = Date.UTC(2026, 10, 20, 6) / 1_000;
    const body = JSON.stringify({
      candlesticks: Array.from({ length: 6 }, (_, n) => ({
        end_period_ts: six + (n + 1) * 3_600,
        price: { close_dollars: ((6 + n) / 100).toFixed(2) },
      })),
    });
    const parsed = parseKalshiCandlesticks(body);
    if (!parsed.ok) throw new Error(parsed.error.message);
    expect(parsed.value[0]).toEqual({
      openTime: (six + 3_600) * 1_000,
      closeTime: (six + 3_600) * 1_000,
      open: 0.06,
      high: 0.06,
      low: 0.06,
      close: 0.06,
      volume: 0,
    });
    expect(parsed.value.map((point) => point.openTime === point.closeTime)).toEqual(
      Array(6).fill(true),
    );
  });
});
