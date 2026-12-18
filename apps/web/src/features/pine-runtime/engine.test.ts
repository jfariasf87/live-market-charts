// What the page's engine reads through the server, and how it starts its worker: `request.security`
// series from `GET /market/candles` (P-10's `CandleFetcher`), and
// `import`s from the saved libraries.

import { createSecurityDataSource, IncompleteCoverageError } from '@md/pine-bridge/data';
import { attachPineWorker } from '@md/pine-bridge/host';
import type { MessagePortLike, WorkerInitOptions } from '@md/pine-bridge/worker';
import { BAR_STRIDE, type Candle } from '@md/protocol/base';
import { MAX_CANDLE_LIMIT } from '@md/protocol/market';
import type { SecurityRequest } from '@md/protocol/pine';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiClient } from '../../api/client.ts';
import { problemOf } from '../../app/testing.tsx';
import { pageEngine, savedLibraries, serverCandles, socketBars } from './engine.ts';
import { hourly } from './testing.ts';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': status < 400 ? 'application/json' : 'application/problem+json' },
  });
}

/** A client over `answer`, keeping every URL asked for. */
function client(answer: (url: URL) => Response) {
  const asked: URL[] = [];
  const api = new ApiClient({
    fetch: async (input) => {
      const url = new URL(String(input), 'http://localhost');
      asked.push(url);
      return answer(url);
    },
  });
  return { api, asked };
}

describe('the server’s candles for request.security', () => {
  it('asks for the newest bars, or a range, within the route’s limit', async () => {
    const { api, asked } = client(() =>
      json(200, { candles: hourly(3), historyExhausted: false, oldestCompleteOpenTime: 0 }),
    );
    const candles = serverCandles(api);
    const latest = await candles.fetchLatest({
      source: 'binance',
      symbol: 'ETHUSDT',
      timeframe: '1h',
      limit: 800,
    });
    expect(latest).toEqual(hourly(3));
    await candles.fetchRange?.({
      source: 'kraken',
      symbol: 'XBTUSD',
      timeframe: '5m',
      startMs: 1_000,
      endMs: 2_000,
      limit: 60_000,
    });
    expect(asked.map((url) => [url.pathname, Object.fromEntries(url.searchParams)])).toEqual([
      [
        '/api/market/candles',
        { source: 'binance', symbol: 'ETHUSDT', timeframe: '1h', limit: '800' },
      ],
      [
        '/api/market/candles',
        {
          source: 'kraken',
          symbol: 'XBTUSD',
          timeframe: '5m',
          from: '1000',
          to: '2000',
          limit: '5000',
        },
      ],
    ]);
  });

  it('a market the server refuses has no series', async () => {
    const { api } = client(() => json(404, problemOf('unknown_market')));
    expect(
      await serverCandles(api).fetchLatest({
        source: 'binance',
        symbol: 'NOPE',
        timeframe: '1h',
        limit: 500,
      }),
    ).toBeNull();
  });
});

describe('intrabar series through the server (the chart accuracy review)', () => {
  const MINUTE = 60_000;

  /** One-minute candles `0..count - 1`, each closing at its index. */
  function minutes(count: number): Candle[] {
    return Array.from({ length: count }, (_, index) => ({
      openTime: index * MINUTE,
      closeTime: (index + 1) * MINUTE - 1,
      open: index,
      high: index,
      low: index,
      close: index,
      volume: 1,
    }));
  }

  /**
   * The route over `available` candles: a range answers the newest `limit` that open in
   * `[from, to)`, as the server does; past `answered` calls, every call fails.
   */
  function rest(available: readonly Candle[], answered = Number.POSITIVE_INFINITY) {
    const calls: { readonly from: number; readonly to: number; readonly limit: number }[] = [];
    const { api } = client((url) => {
      const query = Object.fromEntries(url.searchParams);
      const from = Number(query.from);
      const to = Number(query.to);
      const limit = Number(query.limit);
      calls.push({ from, to, limit });
      if (calls.length > answered) return json(503, problemOf('internal_error'));
      const inRange = available.filter((c) => c.openTime >= from && c.openTime < to);
      const candles = inRange.slice(Math.max(0, inRange.length - limit));
      return json(200, {
        candles,
        historyExhausted: false,
        ...(candles[0] === undefined ? {} : { oldestCompleteOpenTime: candles[0].openTime }),
      });
    });
    return { api, calls };
  }

  /** `request.security_lower_tf`'s request for one-minute bars under 100 hourly bars. */
  const REQUEST: SecurityRequest = {
    symbol: 'ETHUSDT',
    intervalSeconds: 60,
    timeframe: '1m',
    recentBars: 0,
    span: { startMs: 0, endMs: 100 * 60 * MINUTE, spacingMs: 60 * MINUTE },
  };

  function minutesOf(block: Float64Array | null): number[] {
    const out: number[] = [];
    if (block === null) return out;
    for (let at = 0; at < block.length; at += BAR_STRIDE) out.push((block[at] ?? 0) / MINUTE);
    return out;
  }

  it('R5: pages a range longer than one request allows, in order and without repeats', async () => {
    const { api, calls } = rest(minutes(6_000));
    const source = createSecurityDataSource(serverCandles(api));
    const got = minutesOf(await source.candles(REQUEST));
    expect(got).toEqual(Array.from({ length: 6_000 }, (_, index) => index));
    expect(calls.length).toBe(2);
    expect(calls.every((call) => call.limit <= MAX_CANDLE_LIMIT)).toBe(true);
  });

  it('R5: says when a page fails and the series stays short', async () => {
    const { api } = rest(minutes(12_000), 1);
    const gaps: unknown[] = [];
    const source = createSecurityDataSource(serverCandles(api), {
      onError: (error) => gaps.push(error),
    });
    const request: SecurityRequest = {
      ...REQUEST,
      span: { startMs: 0, endMs: 200 * 60 * MINUTE, spacingMs: 60 * MINUTE },
    };
    const got = minutesOf(await source.candles(request));
    // The newest page came; the older ones did not, and the source says so.
    expect(got[0]).toBe(12_000 - MAX_CANDLE_LIMIT);
    expect(got).toHaveLength(MAX_CANDLE_LIMIT);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toBeInstanceOf(IncompleteCoverageError);
    expect(gaps).toEqual([
      expect.objectContaining({
        kind: 'incomplete_coverage',
        requestedFromMs: 0,
        coveredFromMs: (12_000 - MAX_CANDLE_LIMIT) * MINUTE,
      }),
    ]);
  });
});

describe('the saved libraries for import', () => {
  it('finds a library by its name, with its source, and nothing else', async () => {
    const library = {
      id: 'l',
      name: 'Helpers',
      kind: 'library',
      source: '//@version=6\nlibrary("Helpers")\nexport f() => 1\n',
      createdAt: 1,
      updatedAt: 1,
      revision: 0,
    };
    const { api, asked } = client((url) => {
      if (url.pathname === '/api/scripts') {
        const { source: _source, ...summary } = library;
        return json(200, {
          scripts: [summary, { ...summary, id: 'i', name: 'Plain', kind: 'indicator' }],
        });
      }
      return json(200, library);
    });
    const libraries = savedLibraries(api);
    expect(await libraries.source('user/Helpers/1')).toBe(library.source);
    expect(await libraries.source('user/Missing/1')).toBeNull();
    expect(asked.map((url) => url.pathname)).not.toContain('/api/scripts/i');
  });
});

/** Workers over message channels, each running the bridge's worker loop, and what they were sent. */
function workers() {
  const inits: WorkerInitOptions[] = [];
  const channels: MessageChannel[] = [];
  return {
    inits,
    channels,
    spawnWorker(): MessagePortLike {
      const channel = new MessageChannel();
      channels.push(channel);
      // What the worker is sent, read beside the worker loop on its own end of the channel.
      channel.port2.addEventListener('message', (event: MessageEvent) => {
        const request = event.data as { readonly method?: string; readonly args?: unknown[] };
        if (request.method === 'init') inits.push(request.args?.[0] as WorkerInitOptions);
      });
      attachPineWorker(channel.port2 as unknown as MessagePortLike);
      return channel.port1 as unknown as MessagePortLike;
    },
    close(): void {
      for (const channel of channels) {
        channel.port1.close();
        channel.port2.close();
      }
    },
  };
}

const SCRIPT = '//@version=6\nindicator("T")\nplot(close)';

describe("the page's worker", () => {
  let rig = workers();

  afterEach(() => {
    rig.close();
    rig = workers();
  });

  it("starts on the first call, once, with the pointer's coalescing", async () => {
    const engine = pageEngine({
      api: client(() => json(404, problemOf('not_found'))).api,
      coarsePointer: true,
      spawnWorker: rig.spawnWorker,
    });
    expect(rig.channels).toHaveLength(0);
    expect((await engine.compile(SCRIPT)).diagnostics).toEqual([]);
    expect((await engine.compile(SCRIPT)).diagnostics).toEqual([]);
    expect(rig.channels).toHaveLength(1);
    expect(rig.inits).toEqual([{ coarsePointer: true, hasSecurity: true, hasLibraries: true }]);
  });
});

describe('the second charts review', () => {
  it('R15: a request.security series follows the page socket’s live bars of its market', () => {
    const asked: string[] = [];
    const heard: string[] = [];
    let stopped = 0;
    const socket = {
      subscribeBars(
        market: { source: string; symbol: string },
        timeframe: string,
        handlers: {
          bar(candle: Candle, final: boolean): void;
          reset(reason: 'upstream_gap', since: number | undefined): void;
          error(code: 'unknown_market', message: string): void;
        },
      ) {
        asked.push(`${market.source}:${market.symbol} ${timeframe}`);
        handlers.bar(hourly(1)[0] as Candle, false);
        handlers.reset('upstream_gap', undefined);
        handlers.error('unknown_market', 'Gone.');
        return () => {
          stopped += 1;
        };
      },
    };
    const live = socketBars(() => socket as never);
    const stop = live({ source: 'binance', symbol: 'ETHUSDT' }, '1h', {
      bar: (candle) => heard.push(`bar ${candle.close}`),
      reset: () => heard.push('reset'),
      end: () => heard.push('end'),
    });
    expect(asked).toEqual(['binance:ETHUSDT 1h']);
    expect(heard).toEqual(['bar 100', 'reset', 'end']);
    stop?.();
    expect(stopped).toBe(1);
    // A page with no socket yet follows nothing: the series goes stale as before.
    expect(
      socketBars(() => undefined)({ source: 'binance', symbol: 'ETHUSDT' }, '1h', {
        bar: () => {},
        reset: () => {},
        end: () => {},
      }),
    ).toBeNull();
  });
});
