// Ported from DegenView src/service/net/http.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import { otherError, statusError, unknownMarketError } from '../provider/index.ts';
import { ManualClock } from './clock.ts';
import {
  DEFAULT_MAX_BODY_BYTES,
  type FetchLike,
  getBytes,
  getJson,
  getText,
  parseRetryAfterMs,
  retryDelayMs,
} from './http.ts';
import { createSpacingLimiter } from './rate-limit.ts';

interface MockReply {
  readonly status: number;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

/** Deterministic fake fetch serving a fixed sequence of replies without opening a socket. */
function serve(replies: readonly MockReply[]): {
  readonly fetch: FetchLike;
  readonly count: () => number;
} {
  let index = 0;
  const fetch: FetchLike = async () => {
    const reply = replies[index];
    if (reply === undefined) {
      throw new Error(`unexpected request #${index + 1}`);
    }
    index += 1;
    const body = reply.body ?? (reply.status === 200 ? 'ok' : 'error');
    return new Response(body, {
      status: reply.status,
      headers: reply.headers,
    });
  };
  return { fetch, count: () => index };
}

describe('http (ported from service/net/http.rs)', () => {
  it('transient_server_error_gets_one_more_attempt', async () => {
    const clock = new ManualClock(0);
    const server = serve([{ status: 503 }, { status: 200 }]);
    const pending = getText('https://example.test/klines', {
      source: 'binance',
      retry: 'transient',
      clock,
      fetch: server.fetch,
      random: () => 0,
    });
    await clock.advance(1_000);
    const result = await pending;
    expect(result).toEqual({ ok: true, value: 'ok' });
    expect(server.count()).toBe(2);
  });

  it('rate_limit_is_left_to_caller_with_no_retry', async () => {
    const clock = new ManualClock(0);
    const server = serve([{ status: 429 }]);
    const result = await getText('https://example.test/klines', {
      source: 'binance',
      retry: 'never',
      clock,
      fetch: server.fetch,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('rate_limited');
    }
    expect(server.count()).toBe(1);
  });

  it('transient_rate_limit_uses_retry_after', async () => {
    const clock = new ManualClock(0);
    const delays: number[] = [];
    const spyClock = {
      now: () => clock.now(),
      after: (delayMs: number, cb: () => void) => clock.after(delayMs, cb),
      sleep: (delayMs: number, signal?: AbortSignal) => {
        delays.push(delayMs);
        return clock.sleep(delayMs, signal);
      },
    };
    const server = serve([{ status: 429, headers: { 'Retry-After': '2' } }, { status: 200 }]);
    const pending = getText('https://example.test/klines', {
      source: 'binance',
      retry: 'transient',
      clock: spyClock,
      fetch: server.fetch,
    });
    await clock.advance(2_000);
    const result = await pending;
    expect(result).toEqual({ ok: true, value: 'ok' });
    expect(server.count()).toBe(2);
    expect(delays).toEqual([2_000]);
  });

  it('response_body_limit_is_enforced', async () => {
    const clock = new ManualClock(0);
    const server = serve([{ status: 200 }]);
    const result = await getText('https://example.test/klines', {
      source: 'binance',
      retry: 'never',
      maxBodyBytes: 1,
      clock,
      fetch: server.fetch,
    });
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'network',
        source: 'binance',
        message: 'Network error: response exceeds 1 bytes',
      },
    });
  });

  it('bytes_are_read_whole_and_bounded', async () => {
    const clock = new ManualClock(0);
    const okServer = serve([{ status: 200 }]);
    const okResult = await getBytes('https://example.test/img', {
      source: 'binance',
      retry: 'never',
      maxBodyBytes: DEFAULT_MAX_BODY_BYTES,
      clock,
      fetch: okServer.fetch,
    });
    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(Array.from(okResult.value)).toEqual([0x6f, 0x6b]); // "ok"
    }

    const cappedServer = serve([{ status: 200 }]);
    const cappedResult = await getBytes('https://example.test/img', {
      source: 'binance',
      retry: 'never',
      maxBodyBytes: 1,
      clock,
      fetch: cappedServer.fetch,
    });
    expect(cappedResult).toEqual({
      ok: false,
      error: {
        kind: 'network',
        source: 'binance',
        message: 'Network error: response exceeds 1 bytes',
      },
    });
  });

  it('stalled_response_obeys_request_deadline', async () => {
    const clock = new ManualClock(0);
    const stalledFetch: FetchLike = (_url, init) =>
      new Promise((resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        const timer = clock.after(100, () => {
          resolve(new Response('ok', { status: 200 }));
        });
        signal?.addEventListener(
          'abort',
          () => {
            timer.cancel();
            reject(signal.reason);
          },
          { once: true },
        );
      });

    const pending = getText('https://example.test/stalled', {
      source: 'binance',
      retry: 'never',
      timeoutMs: 30,
      clock,
      fetch: stalledFetch,
    });
    await clock.advance(30);
    const result = await pending;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('network');
      expect(result.error.message).toContain('timed out');
    }
  });

  it('jitter_and_retry_after_are_bounded', () => {
    expect(retryDelayMs('999', 0, 0)).toBe(5_000);
    expect(retryDelayMs(undefined, 0, 0)).toBe(187);
    expect(retryDelayMs(undefined, 0, 50)).toBe(312);
  });
});

describe('http status mapping, body hooks and cancellation', () => {
  it('maps 429 and 418 to rate_limited with retryAfterMs from Retry-After', async () => {
    const clock = new ManualClock(Date.UTC(2026, 0, 1, 0, 0, 0));
    const server = serve([
      { status: 429, headers: { 'Retry-After': '12' } },
      { status: 418, headers: { 'Retry-After': '30' } },
      { status: 429, headers: { 'Retry-After': 'Thu, 01 Jan 2026 00:00:45 GMT' } },
    ]);

    const r1 = await getText('https://example.test/1', {
      source: 'binance',
      clock,
      fetch: server.fetch,
    });
    expect(r1).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'binance',
        message: 'Network error: HTTP 429',
        retryAfterMs: 12_000,
      },
    });

    const r2 = await getText('https://example.test/2', {
      source: 'binance',
      clock,
      fetch: server.fetch,
    });
    expect(r2).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'binance',
        message: 'Network error: HTTP 418',
        retryAfterMs: 30_000,
      },
    });

    const r3 = await getText('https://example.test/3', {
      source: 'binance',
      clock,
      fetch: server.fetch,
    });
    expect(r3).toEqual({
      ok: false,
      error: {
        kind: 'rate_limited',
        source: 'binance',
        message: 'Network error: HTTP 429',
        retryAfterMs: 45_000,
      },
    });
    expect(parseRetryAfterMs('not-a-date', clock.now())).toBeUndefined();
  });

  it('maps 451 and geo-blocked 403s to region_blocked, leaving non-geo 403 as network', async () => {
    const clock = new ManualClock(0);
    const server = serve([{ status: 451 }, { status: 403 }, { status: 403 }, { status: 403 }]);

    const binance451 = await getText('https://example.test/a', {
      source: 'binance',
      clock,
      fetch: server.fetch,
    });
    expect(binance451.ok).toBe(false);
    if (!binance451.ok) expect(binance451.error.kind).toBe('region_blocked');

    const bybit403 = await getText('https://example.test/b', {
      source: 'bybit',
      clock,
      fetch: server.fetch,
    });
    expect(bybit403.ok).toBe(false);
    if (!bybit403.ok) expect(bybit403.error.kind).toBe('region_blocked');

    const mexc403 = await getText('https://example.test/c', {
      source: 'mexc',
      clock,
      fetch: server.fetch,
    });
    expect(mexc403.ok).toBe(false);
    if (!mexc403.ok) expect(mexc403.error.kind).toBe('region_blocked');

    const alpaca403 = await getText('https://example.test/d', {
      source: 'alpaca',
      clock,
      fetch: server.fetch,
    });
    expect(alpaca403).toEqual({
      ok: false,
      error: {
        kind: 'network',
        source: 'alpaca',
        message: 'Alpaca error: HTTP 403',
        status: 403,
      },
    });
  });

  it('supports custom mapStatus overrides (such as Gate.io 400 unknown_market)', async () => {
    const server = serve([{ status: 400 }]);
    const result = await getText('https://example.test/gate', {
      source: 'gate',
      fetch: server.fetch,
      mapStatus: (status) =>
        status === 400
          ? unknownMarketError('gate', 'Gate.io refused the request (HTTP 400): unknown market')
          : undefined,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('unknown_market');
    }
  });

  it('runs checkBody hook on HTTP 200 JSON responses (Kraken and Bybit) and reports invalid JSON as data error', async () => {
    const server = serve([
      { status: 200, body: JSON.stringify({ error: ['EGeneral:Too many requests'], result: {} }) },
      { status: 200, body: JSON.stringify({ retCode: 10006, retMsg: 'Too many visits' }) },
      { status: 200, body: JSON.stringify({ retCode: 10001, retMsg: 'Invalid symbol' }) },
      { status: 200, body: JSON.stringify({ retCode: 0, result: { list: [1, 2] } }) },
      { status: 200, body: '{broken json' },
    ]);

    const kraken = await getJson('https://example.test/kraken', {
      source: 'kraken',
      fetch: server.fetch,
      checkBody: (body) => {
        const errors = (body as { error?: string[] }).error;
        if (errors?.[0]?.startsWith('EGeneral:Too many requests')) {
          return statusError('kraken', 429);
        }
        return undefined;
      },
    });
    expect(kraken.ok).toBe(false);
    if (!kraken.ok) expect(kraken.error.kind).toBe('rate_limited');

    const bybitCheck = (body: unknown) => {
      const { retCode, retMsg } = body as { retCode?: number; retMsg?: string };
      if (retCode === 10006 || retCode === 10018) return statusError('bybit', 429);
      if (retCode !== 0) return otherError('bybit', `Bybit: ${retMsg ?? 'failed'}`);
      return undefined;
    };

    const bybitLimited = await getJson('https://example.test/bybit1', {
      source: 'bybit',
      fetch: server.fetch,
      checkBody: bybitCheck,
    });
    expect(bybitLimited.ok).toBe(false);
    if (!bybitLimited.ok) expect(bybitLimited.error.kind).toBe('rate_limited');

    const bybitErr = await getJson('https://example.test/bybit2', {
      source: 'bybit',
      fetch: server.fetch,
      checkBody: bybitCheck,
    });
    expect(bybitErr).toEqual({
      ok: false,
      error: { kind: 'other', source: 'bybit', message: 'Bybit: Invalid symbol' },
    });

    const bybitOk = await getJson<{ retCode: number; result: { list: number[] } }>(
      'https://example.test/bybit3',
      {
        source: 'bybit',
        fetch: server.fetch,
        checkBody: bybitCheck,
      },
    );
    expect(bybitOk).toEqual({ ok: true, value: { retCode: 0, result: { list: [1, 2] } } });

    const broken = await getJson('https://example.test/bad', {
      source: 'binance',
      fetch: server.fetch,
    });
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.error.kind).toBe('data');
  });

  it('rejects with signal.reason on caller abort without retrying', async () => {
    const clock = new ManualClock(0);
    const controller = new AbortController();
    let calls = 0;
    const fetch: FetchLike = (_url, init) => {
      calls += 1;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      });
    };

    const pending = getText('https://example.test/abort', {
      source: 'binance',
      retry: 'transient',
      clock,
      fetch,
      signal: controller.signal,
    });
    const reason = new Error('user cancelled');
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(calls).toBe(1);
  });

  it('enforces maxBodyBytes across streaming chunks and does not retry body-too-large', async () => {
    let calls = 0;
    const fetch: FetchLike = async () => {
      calls += 1;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          controller.enqueue(new Uint8Array([4, 5, 6]));
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    };
    const result = await getBytes('https://example.test/stream', {
      source: 'binance',
      retry: 'transient',
      maxBodyBytes: 4,
      fetch,
    });
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'network',
        source: 'binance',
        message: 'Network error: response exceeds 4 bytes',
      },
    });
    expect(calls).toBe(1);
  });

  it('waits on an injected RateLimiter before sending each attempt', async () => {
    const clock = new ManualClock(0);
    const limiter = createSpacingLimiter(1_000, clock);
    const timestamps: number[] = [];
    const fetch: FetchLike = async () => {
      timestamps.push(clock.now());
      return new Response('ok', { status: 200 });
    };

    const p1 = getText('https://example.test/1', {
      source: 'kraken',
      clock,
      fetch,
      limiter,
      lane: 'background',
    });
    const p2 = getText('https://example.test/2', {
      source: 'kraken',
      clock,
      fetch,
      limiter,
      lane: 'interactive',
    });
    await clock.advance(1_000);
    expect(await p1).toEqual({ ok: true, value: 'ok' });
    expect(await p2).toEqual({ ok: true, value: 'ok' });
    expect(timestamps).toEqual([0, 1_000]);
  });
});
