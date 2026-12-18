// `startServer` with the market services: fixture mode end to end, a clean stop, and a candle cache
// that cannot be opened.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CandlesPage } from '@md/protocol/market';
import { FixtureProvider } from '@md/providers/fixture';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signIn } from './compose/testing.ts';
import { ManualClock } from './contracts/testing/clock.ts';
import { RecordingLogger } from './contracts/testing/logger.ts';
import { dataFiles } from './db/index.ts';
import { startServer } from './main.ts';

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function scratch(): string {
  const folder = mkdtempSync(join(tmpdir(), 'md-main-'));
  folders.push(folder);
  return folder;
}

function env(root: string): Record<string, string> {
  return {
    MD_DATA_DIR: join(root, 'data'),
    MD_HOST: '127.0.0.1',
    MD_PORT: '0',
    MD_WEB_ROOT: join(root, 'web'),
    MD_MARKET_FIXTURE: '1',
  };
}

describe('startServer with market data', () => {
  it('serves the fixture market in fixture mode and stops leaving nothing running', async () => {
    const root = scratch();
    const clock = new ManualClock(Date.UTC(2025, 0, 6));
    const server = await startServer({
      env: env(root),
      clock,
      logger: new RecordingLogger(),
      installSignalHandlers: false,
      onFatal: (code) => {
        throw new Error(`fatal ${code}`);
      },
    });
    if (server === undefined) throw new Error('server did not start');
    const [fixture] = server.market.providers;
    expect(server.market.providers).toHaveLength(1);
    expect(fixture).toBeInstanceOf(FixtureProvider);
    if (!(fixture instanceof FixtureProvider)) return;

    const browser = await signIn(server.app, server.address);
    const candles = await browser.request(
      'GET',
      '/api/market/candles?source=binance&symbol=BTCUSDT&timeframe=1h&limit=24',
    );
    expect(candles.statusCode).toBe(200);
    expect(candles.json<CandlesPage>().candles).toHaveLength(24);

    const socket = await browser.openSocket();
    const market = { source: 'binance', symbol: 'BTCUSDT' };
    socket.send({ type: 'subscribe_bars', id: 'chart', market, timeframe: '1m' });
    socket.send({ type: 'ping', nonce: 'ready' });
    await vi.waitFor(() => expect(socket.received.some((m) => m.type === 'pong')).toBe(true));
    const openTime = clock.now();
    fixture.push({
      symbol: 'BTCUSDT',
      base: '1m',
      candle: {
        openTime,
        closeTime: openTime + 59_999,
        open: 1,
        high: 2,
        low: 1,
        close: 2,
        volume: 3,
      },
    });
    await vi.waitFor(() =>
      expect(socket.received.some((m) => m.type === 'bar' && m.id === 'chart')).toBe(true),
    );

    // A quote subscription opened once a price is held is sent it at once, with no new change:
    // the bus sends changes only, and a daily rate would otherwise reach it the next day.
    const quoted = (id: string) =>
      socket.received.some(
        (m) => m.type === 'quotes' && m.id === id && m.quotes.some((q) => q.last === 123.5),
      );
    socket.send({ type: 'subscribe_quotes', id: 'first', markets: [market] });
    await vi.waitFor(async () => {
      // The quotes service and the socket's coalescing run on the test's clock.
      await clock.advance(250);
      fixture.pushQuote({ symbol: 'BTCUSDT', quote: { price: 123.5, time: clock.now() } });
      expect(quoted('first')).toBe(true);
    });
    // At once: no time passes, so no poll or tick can be what brings it.
    socket.send({ type: 'subscribe_quotes', id: 'later', markets: [market] });
    await vi.waitFor(() => expect(quoted('later')).toBe(true));

    const alert = await browser.request('POST', '/api/alerts/price', {
      market,
      symbol: 'BTC',
      condition: { kind: 'crossing_up', level: 1_000_000 },
      currency: 'usd',
      frequency: 'once',
      delivery: { push: false, webhookIds: [] },
    });
    expect(alert.statusCode).toBe(200);

    await server.stop();
    expect(await socket.closed).toBe(1001);
    expect(fixture.stream.subscribers).toBe(0);
    expect(clock.pending).toBe(0);
    expect(() => server.market.cache.get('SELECT 1')).toThrow();
    expect(() => server.store.database.get('SELECT 1')).toThrow();

    // Started again, the server arms the saved alert: its market is quoted with nobody looking.
    const again = await startServer({
      env: env(root),
      clock,
      logger: new RecordingLogger(),
      installSignalHandlers: false,
    });
    if (again === undefined) throw new Error('server did not start again');
    const [rearmed] = again.market.providers;
    expect(rearmed instanceof FixtureProvider && rearmed.stream.subscribers).toBe(1);
    await again.stop();
    expect(clock.pending).toBe(0);
  });

  it('refuses to start when the candle cache cannot be opened', async () => {
    const root = scratch();
    // A folder where the cache file goes: SQLite cannot open it, and it is not deleted.
    mkdirSync(dataFiles(join(root, 'data')).candles, { recursive: true });
    const clock = new ManualClock(Date.UTC(2025, 0, 6));
    const logger = new RecordingLogger();
    let exitCode: number | undefined;
    const server = await startServer({
      env: env(root),
      clock,
      logger,
      installSignalHandlers: false,
      onFatal: (code) => {
        exitCode = code;
      },
    });
    expect(server).toBeUndefined();
    expect(exitCode).toBe(1);
    expect(
      logger.entries.some(
        (e) => e.level === 'fatal' && e.message === 'Failed to open candle cache',
      ),
    ).toBe(true);
    // The backup timer is cancelled with the data store.
    expect(clock.pending).toBe(0);
  });
});
