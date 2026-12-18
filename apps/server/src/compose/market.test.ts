// One composition of the market services behind a real Fastify app: candles, live bars on the
// browser socket, quotes, search, a price alert reaching the banner, and a shutdown that stops
// everything. The fixture provider, a manual clock and fake fetch stand in for the network.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AlertEventPage, PineAlert, PriceAlert } from '@md/protocol/alert';
import type { MarketRef } from '@md/protocol/base';
import type { CandlesPage, QuotesResponse, SearchResponse } from '@md/protocol/market';
import { WS_CLOSE } from '@md/protocol/ws';
import {
  createFixtureProvider,
  DEFAULT_FIXTURE_START_MS,
  type FixtureProvider,
} from '@md/providers/fixture';
import type { MarketProvider } from '@md/providers/provider';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../config.ts';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { type DataStore, dataFiles, openDataStore } from '../db/index.ts';
import { buildApp } from '../http/app.ts';
import { composeMarket, type MarketComposition } from './market.ts';
import { createProviderRegistry, MARKET_SOURCES } from './providers.ts';
import { type Browser, signIn } from './testing.ts';

const MINUTE = 60_000;
/** The fixture's own default "now": 2,000 one-minute bars after its history starts. */
const T0 = DEFAULT_FIXTURE_START_MS + 2_000 * MINUTE;
const BTC: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
/** One run of the quotes service's loop (`QUOTE_TICK_MS`). */
const QUOTE_TICK = 250;

interface Harness {
  readonly clock: ManualClock;
  readonly store: DataStore;
  readonly market: MarketComposition;
  readonly app: FastifyInstance;
  readonly browser: Browser;
  stop(): Promise<void>;
}

const running: Harness[] = [];

afterEach(async () => {
  for (const harness of running.splice(0)) await harness.stop();
});

async function compose(providersFor: (clock: ManualClock) => MarketProvider[]): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'md-wire-'));
  const files = dataFiles(join(root, 'data'));
  const clock = new ManualClock(T0);
  const logger = new RecordingLogger();
  const opened = openDataStore(files.data, logger);
  if (!opened.ok) throw new Error(`data store: ${opened.error.kind}`);
  const { store } = opened;
  const composed = composeMarket({
    providers: providersFor(clock),
    cacheFile: files.candles,
    store,
    clock,
    logger,
  });
  if (!composed.ok) throw new Error(`cache: ${composed.error.kind}`);
  const { market } = composed;
  const config: ServerConfig = {
    dataDir: join(root, 'data'),
    host: '127.0.0.1',
    port: 0,
    trustProxy: false,
    webRoot: join(root, 'web'),
    logLevel: 'info',
  };
  const app = await buildApp({
    config,
    clock,
    logger,
    auth: store.auth,
    settings: store.settings,
    ...market.deps,
  });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  market.start();
  const browser = await signIn(app, address);
  let stopped = false;
  const harness: Harness = {
    clock,
    store,
    market,
    app,
    browser,
    async stop() {
      if (stopped) return;
      stopped = true;
      await app.close();
      await market.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
  running.push(harness);
  return harness;
}

function withFixture(): Promise<Harness & { readonly fixture: FixtureProvider }> {
  let fixture: FixtureProvider | undefined;
  return compose((clock) => {
    fixture = createFixtureProvider({ source: 'binance', clock });
    return [fixture];
  }).then((harness) => {
    if (fixture === undefined) throw new Error('no fixture');
    return { ...harness, fixture };
  });
}

function bar(openTime: number, close: number) {
  return {
    openTime,
    closeTime: openTime + MINUTE - 1,
    open: 100,
    high: Math.max(100, close),
    low: Math.min(100, close),
    close,
    volume: 10,
  };
}

function quote(price: number, time: number) {
  return { symbol: 'BTCUSDT', quote: { price, referencePrice: 100, time } };
}

describe('the composed market services', () => {
  it('serves GET /api/market/candles from the provider and keeps them in the cache', async () => {
    const h = await withFixture();
    const res = await h.browser.request(
      'GET',
      '/api/market/candles?source=binance&symbol=BTCUSDT&timeframe=5m&limit=10',
    );
    expect(res.statusCode).toBe(200);
    const page = res.json<CandlesPage>();
    const direct = await h.fixture.fetchCandles(
      { symbol: 'BTCUSDT', timeframe: '5m', limit: 10 },
      { lane: 'interactive' },
    );
    expect(direct.ok).toBe(true);
    expect(page.candles).toEqual(direct.ok ? direct.value : []);
    const stored = h.market.cache.get('SELECT COUNT(*) AS n FROM candle');
    expect(Number(stored?.n)).toBeGreaterThan(0);
  });

  it('streams the bars of a subscribe_bars, and closes the socket when its session ends', async () => {
    const h = await withFixture();
    const socket = await h.browser.openSocket();
    socket.send({ type: 'subscribe_bars', id: 'm1', market: BTC, timeframe: '1m' });
    socket.send({ type: 'subscribe_bars', id: 'm3', market: BTC, timeframe: '3m' });
    socket.send({ type: 'ping', nonce: 'ready' });
    await vi.waitFor(() => expect(socket.received.some((m) => m.type === 'pong')).toBe(true));
    // 3m is no fixture native: both series fold from the one upstream 1m topic.
    expect(h.fixture.stream.subscribers).toBe(1);

    h.fixture.push({ symbol: 'BTCUSDT', base: '1m', candle: bar(T0, 123.5) });
    await vi.waitFor(() => {
      const bars = socket.received.filter((m) => m.type === 'bar');
      expect(new Set(bars.map((m) => m.id))).toEqual(new Set(['m1', 'm3']));
      for (const m of bars) expect(m.candle.close).toBe(123.5);
    });

    const logout = await h.browser.request('POST', '/api/auth/logout');
    expect(logout.statusCode).toBe(204);
    expect(await socket.closed).toBe(WS_CLOSE.unauthenticated);
    expect(h.fixture.stream.subscribers).toBe(0);
  });

  it('answers POST /api/market/quotes and streams ticks through the quotes service', async () => {
    const h = await withFixture();
    const res = await h.browser.request('POST', '/api/market/quotes', { markets: [BTC] });
    expect(res.statusCode).toBe(200);
    const [answered] = res.json<QuotesResponse>().quotes;
    expect(answered?.market).toEqual(BTC);
    expect(typeof answered?.last).toBe('number');

    const socket = await h.browser.openSocket();
    socket.send({ type: 'subscribe_quotes', id: 'wl', markets: [BTC] });
    socket.send({ type: 'ping', nonce: 'ready' });
    await vi.waitFor(() => expect(socket.received.some((m) => m.type === 'pong')).toBe(true));
    // The quotes service holds the one ticker socket; the stream manager opens none of its own.
    expect(h.fixture.stream.subscribers).toBe(1);
    expect(h.market.deps.streams.poolStats('binance', 'quotes')).toBeUndefined();

    h.fixture.pushQuote(quote(4_321, h.clock.now()));
    await h.clock.advance(QUOTE_TICK);
    await vi.waitFor(() => {
      const ticks = socket.received.flatMap((m) => (m.type === 'quotes' ? m.quotes : []));
      expect(ticks.some((q) => q.last === 4_321)).toBe(true);
    });
    expect(h.market.deps.quotes.current([BTC])[0]?.last).toBe(4_321);
  });

  it('searches the listed markets and keeps the catalog in the cache', async () => {
    const h = await withFixture();
    const res = await h.browser.request('GET', '/api/market/search?q=eth');
    expect(res.statusCode).toBe(200);
    const body = res.json<SearchResponse>();
    expect(body.failures).toEqual([]);
    expect(body.results[0]?.market).toEqual({ source: 'binance', symbol: 'ETHUSDT' });
    const saved = h.market.cache.get('SELECT COUNT(*) AS n FROM market_catalog');
    expect(Number(saved?.n)).toBe(1);
  });

  it('puts every service in front of the one limiter of a provider', async () => {
    let fixture: FixtureProvider | undefined;
    const h = await compose((clock) => {
      fixture = createFixtureProvider({
        source: 'binance',
        clock,
        limits: { rate: { kind: 'spacing', gapMs: MINUTE } },
      });
      return [fixture];
    });
    const candles = await h.browser.request(
      'GET',
      '/api/market/candles?source=binance&symbol=BTCUSDT&timeframe=1m&limit=5',
    );
    expect(candles.statusCode).toBe(200);

    let searched = false;
    const search = h.browser.request('GET', '/api/market/search?q=btc').then((res) => {
      searched = true;
      return res;
    });
    await h.clock.advance(MINUTE - 1);
    expect(searched).toBe(false);
    await h.clock.advance(1);
    expect((await search).statusCode).toBe(200);
  });

  it('fires a price alert once the price crosses, records it and shows its banner', async () => {
    const h = await withFixture();
    const socket = await h.browser.openSocket();
    const created = await h.browser.request('POST', '/api/alerts/price', {
      market: BTC,
      symbol: 'BTC',
      condition: { kind: 'crossing_up', level: 1_000 },
      currency: 'usd',
      frequency: 'once',
      delivery: { push: false, webhookIds: [] },
    });
    expect(created.statusCode).toBe(200);
    const alert = created.json<PriceAlert>();

    h.fixture.pushQuote(quote(500, h.clock.now()));
    await h.clock.advance(QUOTE_TICK);
    h.fixture.pushQuote(quote(1_500, h.clock.now()));
    await h.clock.advance(QUOTE_TICK);

    await vi.waitFor(() => {
      const banners = socket.received.filter((m) => m.type === 'alert');
      expect(banners).toHaveLength(1);
      expect(banners[0]?.event).toMatchObject({ kind: 'price', alertId: alert.id });
    });
    const events = await h.browser.request('GET', '/api/alerts/events');
    expect(events.statusCode).toBe(200);
    expect(events.json<AlertEventPage>().items).toHaveLength(1);
    const after = await h.browser.request('GET', `/api/alerts/price/${alert.id}`);
    expect(after.json<PriceAlert>().state).toBe('triggered');
  });

  it('runs a Pine alert armed over REST in the engine thread and fires it at the bar close', async () => {
    const h = await withFixture();
    const socket = await h.browser.openSocket();
    const created = await h.browser.request('POST', '/api/alerts/pine', {
      scriptName: 'Close watch',
      source:
        '//@version=6\nindicator("Close watch")\nalert("closed", alert.freq_once_per_bar_close)',
      inputs: {},
      market: BTC,
      timeframe: '1m',
      delivery: { push: false, webhookIds: [] },
    });
    expect(created.statusCode).toBe(200);
    const alert = created.json<PineAlert>();
    const runner = h.market.deps.pineAlertRunner;
    await runner.idle();
    expect(h.fixture.stream.subscribers).toBe(1);

    // The bar after the fixture's history forms; no tick follows it, as in a quiet market.
    h.fixture.push({ symbol: 'BTCUSDT', base: '1m', candle: bar(T0, 123.5) });
    await runner.idle();
    await h.clock.advance(MINUTE + 250);
    await runner.idle();

    await vi.waitFor(() => {
      const banners = socket.received.filter((m) => m.type === 'alert');
      expect(banners).toHaveLength(1);
      expect(banners[0]?.event).toMatchObject({
        kind: 'pine',
        alertId: alert.id,
        message: 'closed',
        title: 'Close watch · BTCUSDT · 1m',
        barTime: T0,
      });
    });
    const events = await h.browser.request('GET', '/api/alerts/events?kind=pine');
    expect(events.json<AlertEventPage>().items).toHaveLength(1);

    await h.app.close();
    await h.market.close();
    // The engine's thread has ended: the runner no longer compiles.
    await expect(runner.compile('//@version=6\nindicator("S")\nalert("x")')).rejects.toThrow();
  }, 60_000);

  it('closes leaving no timer, socket, lease or open cache behind', async () => {
    const h = await withFixture();
    const socket = await h.browser.openSocket();
    socket.send({ type: 'subscribe_bars', id: 'm1', market: BTC, timeframe: '1m' });
    socket.send({ type: 'subscribe_quotes', id: 'wl', markets: [BTC] });
    await h.browser.request('POST', '/api/alerts/price', {
      market: BTC,
      symbol: 'BTC',
      condition: { kind: 'crossing_down', level: 1 },
      currency: 'usd',
      frequency: 'every_time',
      delivery: { push: false, webhookIds: [] },
    });
    socket.send({ type: 'ping', nonce: 'ready' });
    await vi.waitFor(() => expect(socket.received.some((m) => m.type === 'pong')).toBe(true));
    await h.clock.advance(QUOTE_TICK);
    expect(h.fixture.stream.subscribers).toBeGreaterThan(0);
    expect(h.clock.pending).toBeGreaterThan(0);

    await h.app.close();
    await h.market.close();
    expect(await socket.closed).toBe(1001);
    expect(h.market.deps.ws.clientCount).toBe(0);
    expect(h.fixture.stream.subscribers).toBe(0);
    expect(h.clock.pending).toBe(0);
    expect(() => h.market.cache.get('SELECT 1')).toThrow();
    // Nothing starts again: a late subscriber opens no upstream socket and arms no timer.
    h.market.deps.streams.bars({ market: BTC, timeframe: '1m' }, () => {});
    h.market.deps.quotes.lease([BTC]);
    await h.clock.advance(QUOTE_TICK);
    expect(h.fixture.stream.subscribers).toBe(0);
    expect(h.clock.pending).toBe(0);
    // A second close waits for the first and does nothing more.
    await expect(h.market.close()).resolves.toBeUndefined();
  });
});

describe('the exchanges composed for real', () => {
  it('asks all providers through the one injected fetch, never the network', async () => {
    const asked: string[] = [];
    const fetch = async (input: string): Promise<Response> => {
      asked.push(new URL(input).host);
      return new Response('not found', { status: 404 });
    };
    const h = await compose((clock) => createProviderRegistry({ clock, fetch }));
    const res = await h.browser.request('GET', '/api/market/search?q=btc');
    expect(res.statusCode).toBe(200);
    const body = res.json<SearchResponse>();
    expect(body.results).toEqual([]);
    const nonPrediction = MARKET_SOURCES.filter(
      (source) => source !== 'polymarket' && source !== 'kalshi',
    );
    expect(body.failures.map((failure) => failure.source).sort()).toEqual(
      [...nonPrediction].sort(),
    );

    const predRes = await h.browser.request('GET', '/api/market/search?scope=predictions&q=fed');
    expect(predRes.statusCode).toBe(200);
    const predBody = predRes.json<SearchResponse>();
    expect(predBody.failures.map((failure) => failure.source).sort()).toEqual([
      'kalshi',
      'polymarket',
    ]);
    // Binance Spot & Futures use different hosts; Bybit Spot & Perp share api.bybit.com.
    expect(new Set(asked).size).toBeGreaterThanOrEqual(MARKET_SOURCES.length - 1);
  });
});
