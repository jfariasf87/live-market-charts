// Tests for the server test-hooks module (`MD_TEST_HOOKS=1`): disabled by default, advances the
// fixture clock, pushes live quotes/klines, flushes alert deliveries, and reports what was delivered.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RecordingLogger } from '../contracts/testing/index.ts';
import { type RunningServer, startServer } from '../main.ts';
import { isTestHooksEnabled } from './index.ts';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn !== undefined) await fn();
  }
});

async function bootServer(extraEnv: Readonly<Record<string, string>>): Promise<RunningServer> {
  const dir = mkdtempSync(join(tmpdir(), 'md-testhooks-'));
  const server = await startServer({
    env: {
      MD_DATA_DIR: dir,
      MD_HOST: '127.0.0.1',
      MD_PORT: '0',
      MD_WEB_ROOT: dir,
      MD_MARKET_FIXTURE: '1',
      ...extraEnv,
    },
    logger: new RecordingLogger(),
    installSignalHandlers: false,
    onFatal: (code) => {
      throw new Error(`Unexpected fatal exit ${code}`);
    },
  });
  if (server === undefined) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error('Server failed to start');
  }
  cleanups.push(async () => {
    await server.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return server;
}

describe('isTestHooksEnabled', () => {
  it('stays off unless MD_TEST_HOOKS is 1 or true', () => {
    expect(isTestHooksEnabled({})).toBe(false);
    expect(isTestHooksEnabled({ MD_TEST_HOOKS: '0' })).toBe(false);
    expect(isTestHooksEnabled({ MD_TEST_HOOKS: 'false' })).toBe(false);
    expect(isTestHooksEnabled({ MD_TEST_HOOKS: '1' })).toBe(true);
    expect(isTestHooksEnabled({ MD_TEST_HOOKS: 'true' })).toBe(true);
  });
});

describe('test-hooks routes', () => {
  it('are not registered when MD_TEST_HOOKS is unset', async () => {
    const server = await bootServer({});
    const res = await server.app.inject({ method: 'GET', url: '/api/_test/state' });
    expect(res.statusCode).toBe(404);
  });

  it('advance the fixture clock, push quotes, and report delivered alerts', async () => {
    const server = await bootServer({ MD_TEST_HOOKS: '1' });
    const origin = server.address;

    const before = await server.app.inject({ method: 'GET', url: '/api/_test/state' });
    expect(before.statusCode).toBe(200);
    const initial = before.json<{ nowMs: number; offsetMs: number; fixture: boolean }>();
    expect(initial.fixture).toBe(true);
    expect(initial.offsetMs).toBe(0);

    const moved = await server.app.inject({
      method: 'POST',
      url: '/api/_test/clock',
      headers: { host: new URL(origin).host, origin },
      payload: { advanceMs: 3_600_000 },
    });
    expect(moved.statusCode).toBe(200);
    const after = moved.json<{ nowMs: number; offsetMs: number }>();
    expect(after.offsetMs).toBe(3_600_000);
    expect(after.nowMs).toBeGreaterThanOrEqual(initial.nowMs + 3_600_000);

    // Setup password to create a price alert and observe its delivery via the test hooks.
    const setup = await server.app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      headers: { host: new URL(origin).host, origin },
      payload: {
        password: 'testhooks-password-1234',
        confirmation: 'testhooks-password-1234',
      },
    });
    expect(setup.statusCode).toBe(200);
    const cookie = setup.headers['set-cookie'];
    expect(cookie).toBeDefined();
    const cookieHeader = Array.isArray(cookie) ? (cookie[0] ?? '') : (cookie ?? '');

    const created = await server.app.inject({
      method: 'POST',
      url: '/api/alerts/price',
      headers: { host: new URL(origin).host, origin, cookie: cookieHeader },
      payload: {
        market: { source: 'binance', symbol: 'BTCUSDT' },
        symbol: 'BTC',
        condition: { kind: 'crossing_up', level: 250 },
        currency: 'usd',
        frequency: 'once',
        message: '{{ticker}} crossed 250',
        delivery: { push: false, webhookIds: [] },
      },
    });
    expect(created.statusCode).toBe(200);

    // First quote arms below 250; second crosses above 250 and fires the alert.
    const lowQuote = await server.app.inject({
      method: 'POST',
      url: '/api/_test/quote',
      headers: { host: new URL(origin).host, origin },
      payload: { symbol: 'BTCUSDT', price: 200 },
    });
    expect(lowQuote.statusCode).toBe(200);

    // Wait past one QuotesService tick (250 ms) so the arming quote is absorbed.
    await new Promise((resolve) => setTimeout(resolve, 350));

    const highQuote = await server.app.inject({
      method: 'POST',
      url: '/api/_test/quote',
      headers: { host: new URL(origin).host, origin },
      payload: { symbol: 'BTCUSDT', price: 300 },
    });
    expect(highQuote.statusCode).toBe(200);

    await new Promise((resolve) => setTimeout(resolve, 350));

    const flushed = await server.app.inject({
      method: 'POST',
      url: '/api/_test/flush',
      headers: { host: new URL(origin).host, origin },
    });
    expect(flushed.statusCode).toBe(200);

    const deliveries = await server.app.inject({ method: 'GET', url: '/api/_test/deliveries' });
    expect(deliveries.statusCode).toBe(200);
    const body = deliveries.json<{
      recorded: Array<{ event: { kind: string; message: string } }>;
      events: Array<{ kind: string; message: string }>;
    }>();
    expect(body.recorded.length).toBeGreaterThanOrEqual(1);
    expect(body.events.some((event) => event.message.includes('BTCUSDT crossed 250'))).toBe(true);
  });
});
