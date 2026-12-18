// Ported from DegenView src/service/net/ws.rs, src/service/market/live/mod.rs,
// src/service/stream/mod.rs, and src/service/stream/retry.rs (GPL-3.0-only).
// Tests for Backoff, LiveInbox, TimedLease/LeasedStream, UpstreamSession, TopicPool, and
// StreamManager (MarketBus).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Candle } from '@md/protocol/base';
import { Quote } from '@md/protocol/market';
import { createBinanceCandleStreamSpec } from '@md/providers/binance';
import { BINANCE_FUTURES_CANDLE_STREAM_SPEC } from '@md/providers/binance-futures';
import {
  createFixtureCandleStreamSpec,
  createFixtureProvider,
  DEFAULT_FIXTURE_START_MS,
} from '@md/providers/fixture';
import { createPolymarketProvider } from '@md/providers/polymarket';
import {
  type CandleSubscription,
  type MarketProvider,
  PING_AFTER_QUIET_MS,
  PONG_TIMEOUT_MS,
  type StreamFrame,
  type StreamKline,
  type StreamSpec,
} from '@md/providers/provider';
import type { FetchLike } from '@md/providers/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  BarEvent,
  QuoteEvent,
  QuotesService,
  SeriesResetEvent,
} from '../../contracts/market.ts';
import { ManualClock } from '../../contracts/testing/clock.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { openCandleCache } from '../../db/index.ts';
import { CANDLE_MIGRATIONS, createCandleService } from '../candles/index.ts';
import {
  BACKOFF_INITIAL_MS,
  BACKOFF_MAX_MS,
  Backoff,
  createStreamManager,
  INBOX_CAPACITY,
  jitteredDelay,
  LeasedStream,
  LiveInbox,
  retryUntilStopped,
  sleepUnlessStopped,
  TimedLease,
  TopicPool,
  UpstreamSession,
  type UpstreamSocket,
  type UpstreamSocketFactory,
} from './index.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

interface FakeSocket extends UpstreamSocket {
  readonly url: string;
  readonly sent: StreamFrame[];
  pings: number;
  closed: boolean;
  emitOpen(): void;
  emitMessage(frame: StreamFrame): void;
  emitPong(): void;
  emitClose(): void;
  emitError(error: unknown): void;
}

function createFakeSocketHub(options?: { readonly autoOpen?: boolean }): {
  readonly sockets: FakeSocket[];
  readonly factory: UpstreamSocketFactory;
} {
  const autoOpen = options?.autoOpen ?? true;
  const sockets: FakeSocket[] = [];

  const factory: UpstreamSocketFactory = (url: string): UpstreamSocket => {
    const openListeners: Array<() => void> = [];
    const messageListeners: Array<(frame: StreamFrame) => void> = [];
    const pongListeners: Array<() => void> = [];
    const closeListeners: Array<() => void> = [];
    const errorListeners: Array<(error: unknown) => void> = [];

    const sock: FakeSocket = {
      url,
      sent: [],
      pings: 0,
      closed: false,
      send(frame: StreamFrame): void {
        if (sock.closed) throw new Error('socket closed');
        sock.sent.push(frame);
      },
      ping(): void {
        if (sock.closed) throw new Error('socket closed');
        sock.pings += 1;
      },
      close(): void {
        if (sock.closed) return;
        sock.closed = true;
        for (const fn of [...closeListeners]) fn();
      },
      onOpen(listener: () => void): void {
        openListeners.push(listener);
      },
      onMessage(listener: (frame: StreamFrame) => void): void {
        messageListeners.push(listener);
      },
      onPong(listener: () => void): void {
        pongListeners.push(listener);
      },
      onClose(listener: () => void): void {
        closeListeners.push(listener);
      },
      onError(listener: (error: unknown) => void): void {
        errorListeners.push(listener);
      },
      emitOpen(): void {
        if (sock.closed) return;
        for (const fn of [...openListeners]) fn();
      },
      emitMessage(frame: StreamFrame): void {
        if (sock.closed) return;
        for (const fn of [...messageListeners]) fn(frame);
      },
      emitPong(): void {
        if (sock.closed) return;
        for (const fn of [...pongListeners]) fn();
      },
      emitClose(): void {
        sock.close();
      },
      emitError(error: unknown): void {
        if (sock.closed) return;
        for (const fn of [...errorListeners]) fn(error);
      },
    };

    sockets.push(sock);
    if (autoOpen) {
      queueMicrotask(() => sock.emitOpen());
    }
    return sock;
  };

  return { sockets, factory };
}

function makeKline(
  openTime: number,
  close: number,
  overrides?: Partial<Candle>,
  durationMs: number = MINUTE_MS,
): Candle {
  const open = overrides?.open ?? close;
  const high = overrides?.high ?? Math.max(open, close);
  const low = overrides?.low ?? Math.min(open, close);
  return {
    openTime,
    closeTime: overrides?.closeTime ?? openTime + durationMs - 1,
    open,
    high,
    low,
    close,
    volume: overrides?.volume ?? 1,
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

// MARK: Ported from DegenView src/service/net/ws.rs

describe('DegenView ws.rs ports', () => {
  it('reconnect_delay_has_bounded_jitter', () => {
    expect(jitteredDelay(4_000, 0)).toBe(3_000);
    expect(jitteredDelay(4_000, 50)).toBe(5_000);
  });

  it('a_session_sends_every_subscribe_message_in_order_after_each_connect', async () => {
    const clock = new ManualClock(1_000);
    const hub = createFakeSocketHub();
    const session = new UpstreamSession({
      url: 'ws://127.0.0.1:9001',
      subscribeFrames: ['one', 'two', 'three'],
      keepalive: { kind: 'protocol-ping' },
      maxSilenceMs: 60_000,
      clock,
      socketFactory: hub.factory,
      onFrame: () => false,
    });
    session.start();
    await flushMicrotasks();

    const first = hub.sockets[0];
    expect(first?.sent).toEqual(['one', 'two', 'three']);
    first?.emitMessage('tick');
    expect(first?.closed).toBe(true);
  });

  it('a paced session sends its subscriptions at once on a new connection', async () => {
    const clock = new ManualClock(1_000);
    const hub = createFakeSocketHub();
    const session = new UpstreamSession({
      url: 'ws://127.0.0.1:9010',
      subscribeFrames: ['sub'],
      minFrameIntervalMs: 250,
      keepalive: { kind: 'protocol-ping' },
      maxSilenceMs: 60_000,
      clock,
      socketFactory: hub.factory,
      onFrame: () => true,
    });
    session.start();
    await flushMicrotasks();
    expect(hub.sockets[0]?.sent).toEqual(['sub']);

    // The pace is per connection: 10 ms later a new one owes the old one's 240 ms nothing.
    await clock.advance(10);
    session.reconfigure('ws://127.0.0.1:9010', ['sub', 'more']);
    await flushMicrotasks();
    expect(hub.sockets[1]?.sent).toEqual(['sub']);
    await clock.advance(250);
    expect(hub.sockets[1]?.sent).toEqual(['sub', 'more']);
    session.stop();
  });

  it('a paced session holds a keepalive ping until the pace allows another frame', async () => {
    const clock = new ManualClock(1_000);
    const hub = createFakeSocketHub();
    const session = new UpstreamSession({
      url: 'ws://127.0.0.1:9011',
      subscribeFrames: ['sub'],
      minFrameIntervalMs: 250,
      keepalive: { kind: 'protocol-ping' },
      maxSilenceMs: 60_000,
      pingAfterQuietMs: 100,
      pongTimeoutMs: 10_000,
      clock,
      socketFactory: hub.factory,
      onFrame: () => true,
    });
    session.start();
    await flushMicrotasks();
    const sock = hub.sockets[0];
    expect(sock?.sent).toEqual(['sub']);
    await clock.advance(100);
    expect(sock?.pings).toBe(0);
    await clock.advance(150);
    expect(sock?.pings).toBe(1);
    session.stop();
  });

  it('a_session_subscribes_and_hands_over_what_it_reads', async () => {
    const clock = new ManualClock(1_000);
    const hub = createFakeSocketHub();
    const seen: StreamFrame[] = [];
    const session = new UpstreamSession({
      url: 'ws://127.0.0.1:9002',
      subscribeFrames: ['subscribe'],
      keepalive: { kind: 'protocol-ping' },
      maxSilenceMs: 60_000,
      clock,
      socketFactory: hub.factory,
      onFrame: (frame) => {
        seen.push(frame);
        return false;
      },
    });
    session.start();
    await flushMicrotasks();

    const sock = hub.sockets[0];
    expect(sock?.sent).toEqual(['subscribe']);
    sock?.emitMessage('tick');
    expect(seen).toEqual(['tick']);
  });

  it('a_binary_message_is_a_frame_and_text_only_callers_skip_it', async () => {
    const clock = new ManualClock(1_000);
    const hub = createFakeSocketHub();
    const seenBinary: number[][] = [];
    const session = new UpstreamSession({
      url: 'ws://127.0.0.1:9003',
      subscribeFrames: ['subscribe'],
      keepalive: { kind: 'protocol-ping' },
      maxSilenceMs: 60_000,
      clock,
      socketFactory: hub.factory,
      onFrame: (frame) => {
        if (frame instanceof Uint8Array) {
          seenBinary.push([...frame]);
        }
        return false;
      },
    });
    session.start();
    await flushMicrotasks();
    hub.sockets[0]?.emitMessage(new Uint8Array([1, 2, 3]));
    expect(seenBinary).toEqual([[1, 2, 3]]);

    // Text-only caller ignores binary frames without ending the session.
    const hub2 = createFakeSocketHub();
    let texts = 0;
    const textOnly = new UpstreamSession({
      url: 'ws://127.0.0.1:9004',
      subscribeFrames: ['subscribe'],
      keepalive: { kind: 'protocol-ping' },
      maxSilenceMs: 400,
      clock,
      socketFactory: hub2.factory,
      onFrame: (frame) => {
        if (typeof frame === 'string') texts += 1;
        return true;
      },
    });
    textOnly.start();
    await flushMicrotasks();
    hub2.sockets[0]?.emitMessage(new Uint8Array([9]));
    await clock.advance(250);
    textOnly.stop();
    expect(texts).toBe(0);
  });

  it('a_text_heartbeat_answer_is_not_data', async () => {
    const clock = new ManualClock(1_000);
    const hub = createFakeSocketHub();
    const seen: StreamFrame[] = [];
    const session = new UpstreamSession({
      url: 'ws://127.0.0.1:9005',
      subscribeFrames: ['subscribe'],
      keepalive: { kind: 'text', frame: 'ping', pongPrefix: 'pong' },
      maxSilenceMs: 60_000,
      clock,
      socketFactory: hub.factory,
      onFrame: (frame) => {
        seen.push(frame);
        return false;
      },
    });
    session.start();
    await flushMicrotasks();
    hub.sockets[0]?.emitMessage('pong');
    hub.sockets[0]?.emitMessage('tick');
    expect(seen).toEqual(['tick']);
  });

  it('a_text_heartbeat_answer_is_recognised_by_its_start', async () => {
    const clock = new ManualClock(1_000);
    const hub = createFakeSocketHub();
    const seen: StreamFrame[] = [];
    const session = new UpstreamSession({
      url: 'ws://127.0.0.1:9006',
      subscribeFrames: ['subscribe'],
      keepalive: {
        kind: 'text',
        frame: '{"op":"ping"}',
        pongPrefix: '{"success":true,"ret_msg":"pong"',
      },
      maxSilenceMs: 60_000,
      clock,
      socketFactory: hub.factory,
      onFrame: (frame) => {
        seen.push(frame);
        return false;
      },
    });
    session.start();
    await flushMicrotasks();
    hub.sockets[0]?.emitMessage('{"success":true,"ret_msg":"pong","conn_id":"abc-1","op":"ping"}');
    hub.sockets[0]?.emitMessage('{"topic":"tickers.BTCUSDT","data":{}}');
    expect(seen).toEqual(['{"topic":"tickers.BTCUSDT","data":{}}']);
  });

  it('silent_socket_reaches_heartbeat_deadline', async () => {
    const clock = new ManualClock(1_000);
    const hub = createFakeSocketHub();
    const linkEvents: boolean[] = [];
    const session = new UpstreamSession({
      url: 'ws://127.0.0.1:9007',
      subscribeFrames: [],
      keepalive: { kind: 'protocol-ping' },
      maxSilenceMs: 0,
      clock,
      socketFactory: hub.factory,
      onLink: (up) => linkEvents.push(up),
      onFrame: () => true,
    });
    session.start();
    await flushMicrotasks();
    expect(linkEvents).toEqual([true]);

    await clock.advance(0);
    expect(linkEvents).toEqual([true, false]);
    expect(hub.sockets[0]?.closed).toBe(true);
    session.stop();
  });
});

// MARK: Ported from DegenView src/service/market/live/mod.rs

describe('DegenView live/mod.rs ports', () => {
  const hourly = (openTime: number, close: number): Candle => ({
    openTime,
    closeTime: openTime + HOUR_MS - 1,
    open: 1,
    high: 2,
    low: 0.5,
    close,
    volume: 1,
  });

  it('the_inbox_keeps_only_the_latest_update_of_a_bar', () => {
    const inbox = new LiveInbox();
    for (let tick = 0; tick < 10_000; tick += 1) {
      inbox.push('BTCUSDT', hourly(1_000, tick));
    }
    const drained = inbox.drain();
    expect(drained).toHaveLength(1);
    expect(drained[0]?.candle.close).toBe(9_999);
    expect(inbox.drain()).toHaveLength(0);
  });

  it('the_inbox_hands_over_older_bars_first', () => {
    const inbox = new LiveInbox();
    inbox.push('ETHUSDT', hourly(2_000, 1));
    inbox.push('BTCUSDT', hourly(2_000, 2));
    inbox.push('BTCUSDT', hourly(1_000, 3));
    const order = inbox.drain().map((item) => [item.candle.openTime, item.symbol]);
    expect(order).toEqual([
      [1_000, 'BTCUSDT'],
      [2_000, 'BTCUSDT'],
      [2_000, 'ETHUSDT'],
    ]);
  });

  it('an_unread_inbox_stops_growing_at_its_capacity', () => {
    const inbox = new LiveInbox();
    for (let bar = 0; bar < INBOX_CAPACITY + 500; bar += 1) {
      inbox.push('BTCUSDT', hourly(bar * HOUR_MS, 1));
    }
    const drained = inbox.drain();
    expect(drained).toHaveLength(INBOX_CAPACITY);
    expect(drained.at(-1)?.candle.openTime).toBe((INBOX_CAPACITY + 499) * HOUR_MS);
  });

  it('a_source_without_a_candle_stream_opens_none', () => {
    const clock = new ManualClock(DEFAULT_FIXTURE_START_MS);
    const logger = new RecordingLogger();
    const coinbaseFixture = createFixtureProvider({
      source: 'coinbase',
      natives: ['1m', '5m', '15m', '1h', '6h', '1D'],
    });
    const coinbaseNoStream: MarketProvider = {
      source: coinbaseFixture.source,
      natives: coinbaseFixture.natives,
      limits: coinbaseFixture.limits,
      fetchCandles: (req, opts) => coinbaseFixture.fetchCandles(req, opts),
      markets: coinbaseFixture.markets,
      // Coinbase has no candle stream.
    };
    const okxNo8h = createFixtureProvider({
      source: 'okx',
      // OKX serves 1m..4h, 6h, 12h, 1D (no 8h native; with natives=['1D'], 8h cannot fold).
      natives: ['1D'],
    });

    const manager = createStreamManager({
      providers: [coinbaseNoStream, okxNo8h],
      clock,
      logger,
    });
    const lease1 = manager.bars(
      { market: { source: 'coinbase', symbol: 'BTC-USD' }, timeframe: '1m' },
      () => {},
    );
    expect(manager.poolStats('coinbase', 'candles')).toBeUndefined();
    lease1.release();

    const validation = manager.validateBars({
      market: { source: 'okx', symbol: 'BTC-USDT' },
      timeframe: '8h',
    });
    expect(validation.ok).toBe(false);
    if (!validation.ok) {
      expect(validation.code).toBe('unsupported_timeframe');
    }
    manager.close();
  });
});

// MARK: Ported from DegenView src/service/stream/mod.rs & retry.rs

describe('DegenView stream/mod.rs and retry.rs ports', () => {
  it('a_feed_is_wanted_only_while_its_lease_is_held', () => {
    const clock = new ManualClock(10_000);
    const lease = new TimedLease(clock);
    const stream = new LeasedStream(lease, clock, () => {});
    expect(stream.worker.isWanted()).toBe(false);
    lease.renew(5_000);
    expect(stream.worker.isWanted()).toBe(true);
    lease.renew(0);
    expect(stream.worker.isWanted()).toBe(false);
    stream.stop();
  });

  it('a_burst_asks_for_one_repaint', () => {
    const clock = new ManualClock(10_000);
    let asked = 0;
    const stream = new LeasedStream(new TimedLease(clock), clock, () => {
      asked += 1;
    });
    for (let i = 0; i < 50; i += 1) {
      stream.worker.wake();
    }
    expect(asked).toBe(1);
    stream.stop();
  });

  it('dropping_the_stream_shuts_its_threads_down', () => {
    const clock = new ManualClock(10_000);
    const lease = new TimedLease(clock);
    lease.renew(60_000);
    const stream = new LeasedStream(lease, clock, () => {});
    expect(stream.worker.stopped).toBe(false);
    stream.stop();
    expect(stream.worker.stopped).toBe(true);
  });

  it('a_lapsed_lease_shuts_every_thread_down_without_a_message', async () => {
    const clock = new ManualClock(10_000);
    const lease = new TimedLease(clock);
    lease.renew(100);
    const stream = new LeasedStream(lease, clock, () => {});
    expect(stream.worker.stopped).toBe(false);
    await clock.advance(300);
    expect(stream.worker.stopped).toBe(true);
  });

  it('a_renewed_lease_keeps_the_threads', async () => {
    const clock = new ManualClock(10_000);
    const lease = new TimedLease(clock);
    lease.renew(400);
    const stream = new LeasedStream(lease, clock, () => {});
    for (let i = 0; i < 6; i += 1) {
      lease.renew(400);
      await clock.advance(150);
    }
    expect(stream.worker.stopped).toBe(false);
    stream.stop();
  });

  it('a_stream_whose_one_thread_ended_is_not_running', async () => {
    const clock = new ManualClock(10_000);
    const lease = new TimedLease(clock);
    lease.renew(60_000);
    const stream = new LeasedStream(lease, clock, () => {});
    expect(stream.isRunning()).toBe(false);

    let releaseOne!: () => void;
    let releaseTwo!: () => void;
    const waitOne = new Promise<void>((resolve) => {
      releaseOne = resolve;
    });
    const waitTwo = new Promise<void>((resolve) => {
      releaseTwo = resolve;
    });

    stream.spawn(async () => {
      await waitOne;
    });
    stream.spawn(async () => {
      await waitTwo;
    });
    await flushMicrotasks();
    expect(stream.isRunning()).toBe(true);

    releaseOne();
    await flushMicrotasks();
    expect(stream.worker.runningCount).toBe(1);
    expect(stream.isRunning()).toBe(false);

    releaseTwo();
    await flushMicrotasks();
    stream.stop();
  });

  it('a_wait_ends_early_when_the_stream_is_stopped', async () => {
    const clock = new ManualClock(10_000);
    const stopped = new AbortController();
    stopped.abort();
    expect(await sleepUnlessStopped(clock, stopped.signal, 60_000)).toBe(false);

    const running = new AbortController();
    const wait = sleepUnlessStopped(clock, running.signal, 10);
    await clock.advance(10);
    expect(await wait).toBe(true);
  });

  it('a_lookup_is_tried_again_until_it_answers', async () => {
    const clock = new ManualClock(10_000);
    const running = new AbortController();
    let calls = 0;
    const lookup = retryUntilStopped(clock, running.signal, 10, () => {
      calls += 1;
      return calls === 3 ? 'done' : undefined;
    });
    await clock.advance(25);
    expect(await lookup).toBe('done');
    expect(calls).toBe(3);
  });

  it('a_lookup_gives_up_when_the_stream_is_stopped', async () => {
    const clock = new ManualClock(10_000);
    const stopped = new AbortController();
    stopped.abort();
    let calls = 0;
    const immediate = await retryUntilStopped(clock, stopped.signal, 10, () => {
      calls += 1;
      return undefined;
    });
    expect(immediate).toBeUndefined();
    expect(calls).toBe(0);

    const running = new AbortController();
    const whileWaiting = retryUntilStopped(clock, running.signal, 10, () => {
      running.abort();
      return undefined;
    });
    expect(await whileWaiting).toBeUndefined();
  });
});

// MARK: D-11 Acceptance & StreamManager behavior

describe('StreamManager, TopicPool, keepalives, backoff, folding and leases', () => {
  it('folds the fixture provider stream into 3 timeframes from one shared upstream topic', async () => {
    const t0 = DEFAULT_FIXTURE_START_MS;
    const clock = new ManualClock(t0);
    const logger = new RecordingLogger();
    const fixture = createFixtureProvider({
      source: 'binance',
      natives: ['1m'],
      clock,
    });
    const manager = createStreamManager({
      providers: [fixture],
      clock,
      logger,
    });

    const market = { source: 'binance', symbol: 'BTCUSDT' } as const;
    const events1m: Array<BarEvent | SeriesResetEvent> = [];
    const events5m: Array<BarEvent | SeriesResetEvent> = [];
    const events15m: Array<BarEvent | SeriesResetEvent> = [];

    const l1 = manager.bars({ market, timeframe: '1m' }, (ev) => events1m.push(ev));
    const l5 = manager.bars({ market, timeframe: '5m' }, (ev) => events5m.push(ev));
    const l15 = manager.bars({ market, timeframe: '15m' }, (ev) => events15m.push(ev));
    await flushMicrotasks();

    // All 3 timeframes share ONE base topic (BTCUSDT @ 1m) and ONE upstream connection.
    expect(manager.poolStats('binance', 'candles')).toEqual({
      topicCount: 1,
      connectionCount: 1,
      totalLeases: 3,
    });
    expect(fixture.stream.subscribers).toBe(1);

    // Push 6 consecutive 1m bars so:
    // - 1m closes 5 bars and opens bar #6,
    // - 5m folds bars 0..4 into bucket [t0, t0+5m-1], then closes it when bar #5 opens [t0+5m, ...],
    // - 15m folds all 6 bars into bucket [t0, t0+15m-1] (still forming).
    const prices = [
      { open: 100, high: 105, low: 98, close: 102, volume: 10 },
      { open: 102, high: 108, low: 101, close: 107, volume: 20 },
      { open: 107, high: 112, low: 104, close: 106, volume: 15 },
      { open: 106, high: 109, low: 95, close: 99, volume: 25 },
      { open: 99, high: 104, low: 97, close: 103, volume: 30 },
      { open: 103, high: 120, low: 102, close: 118, volume: 40 },
    ];

    for (let i = 0; i < prices.length; i += 1) {
      const p = prices[i];
      if (p === undefined) continue;
      const openTime = t0 + i * MINUTE_MS;
      // Advance in 30 s steps (well inside the 60 s silence timeout) and emit a mid-bar forming
      // tick followed by the bar's latest tick so forming replacements are exercised too.
      await clock.advance(30_000);
      fixture.push({
        symbol: 'BTCUSDT',
        base: '1m',
        candle: makeKline(
          openTime,
          p.open,
          { open: p.open, high: p.open, low: p.open, volume: p.volume / 2 },
          MINUTE_MS,
        ),
      });
      await clock.advance(25_000);
      fixture.push({
        symbol: 'BTCUSDT',
        base: '1m',
        candle: makeKline(openTime, p.close, p, MINUTE_MS),
      });
      await clock.advance(5_000);
    }

    // 1m: 6 bars, with bar 0..4 emitted as final on rollover and bar 5 forming.
    const bars1m = events1m.filter((e): e is BarEvent => e.type === 'bar');
    const finals1m = bars1m.filter((e) => e.final);
    expect(finals1m).toHaveLength(5);
    expect(bars1m.at(-1)?.candle.openTime).toBe(t0 + 5 * MINUTE_MS);
    expect(bars1m.at(-1)?.candle.close).toBe(118);
    expect(bars1m.at(-1)?.final).toBe(false);

    // 5m: first bucket [t0, t0+300_000-1] rolled over and closed with exact OHLCV fold of bars 0..4.
    const bars5m = events5m.filter((e): e is BarEvent => e.type === 'bar');
    const closed5m = bars5m.find((e) => e.final && e.candle.openTime === t0);
    expect(closed5m).toBeDefined();
    expect(closed5m?.candle).toEqual({
      openTime: t0,
      closeTime: t0 + 5 * MINUTE_MS - 1,
      open: 100,
      high: 112,
      low: 95,
      close: 103,
      volume: 100,
    });
    const forming5m = bars5m.at(-1);
    expect(forming5m?.final).toBe(false);
    expect(forming5m?.candle).toEqual({
      openTime: t0 + 5 * MINUTE_MS,
      closeTime: t0 + 10 * MINUTE_MS - 1,
      open: 103,
      high: 120,
      low: 102,
      close: 118,
      volume: 40,
    });

    // 15m: all 6 bars folded into one forming bucket [t0, t0+900_000-1].
    const bars15m = events15m.filter((e): e is BarEvent => e.type === 'bar');
    expect(bars15m.some((e) => e.final)).toBe(false);
    expect(bars15m.at(-1)?.candle).toEqual({
      openTime: t0,
      closeTime: t0 + 15 * MINUTE_MS - 1,
      open: 100,
      high: 120,
      low: 95,
      close: 118,
      volume: 140,
    });

    l1.release();
    l5.release();
    l15.release();
    manager.close();
  });

  it('folds 3 non-native timeframes on default fixture natives (1m, 2m, 3m)', async () => {
    const t0 = DEFAULT_FIXTURE_START_MS;
    const clock = new ManualClock(t0);
    const fixture = createFixtureProvider({ source: 'binance', clock });
    const manager = createStreamManager({
      providers: [fixture],
      clock,
      logger: new RecordingLogger(),
    });

    const market = { source: 'binance', symbol: 'BTCUSDT' } as const;
    const out: Record<'1m' | '2m' | '3m', BarEvent[]> = { '1m': [], '2m': [], '3m': [] };
    const leases = (['1m', '2m', '3m'] as const).map((tf) =>
      manager.bars({ market, timeframe: tf }, (ev) => {
        if (ev.type === 'bar') out[tf].push(ev);
      }),
    );
    await flushMicrotasks();

    expect(manager.poolStats('binance', 'candles')).toEqual({
      topicCount: 1,
      connectionCount: 1,
      totalLeases: 3,
    });

    for (let i = 0; i < 3; i += 1) {
      fixture.push({
        symbol: 'BTCUSDT',
        base: '1m',
        candle: makeKline(t0 + i * MINUTE_MS, 100 + i * 10, {
          open: 100 + i * 10,
          high: 105 + i * 10,
          low: 95 + i * 10,
          volume: 5,
        }),
      });
    }

    expect(out['1m'].at(-1)?.candle.openTime).toBe(t0 + 2 * MINUTE_MS);
    expect(out['2m'].find((b) => b.final && b.candle.openTime === t0)?.candle.volume).toBe(10);
    expect(out['2m'].at(-1)?.candle.openTime).toBe(t0 + 2 * MINUTE_MS);
    expect(out['3m'].at(-1)?.candle).toMatchObject({
      openTime: t0,
      closeTime: t0 + 3 * MINUTE_MS - 1,
      open: 100,
      high: 125,
      low: 95,
      close: 120,
      volume: 15,
    });

    for (const lease of leases) lease.release();
    manager.close();
  });

  it('reconnects with exponential backoff after drop() and emits upstream_gap reset', async () => {
    const t0 = DEFAULT_FIXTURE_START_MS;
    const clock = new ManualClock(t0);
    const fixture = createFixtureProvider({ source: 'binance', clock });
    // Fixed randomInt = 25 => jitter factor (75 + 25) / 100 = 1.0x for exact schedule checks.
    const manager = createStreamManager({
      providers: [fixture],
      clock,
      logger: new RecordingLogger(),
      randomInt: () => 25,
    });

    const events: Array<BarEvent | SeriesResetEvent> = [];
    const lease = manager.bars(
      { market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1m' },
      (ev) => events.push(ev),
    );
    await flushMicrotasks();
    expect(fixture.stream.subscribers).toBe(1);

    // Deliver initial bar.
    fixture.push({
      symbol: 'BTCUSDT',
      base: '1m',
      candle: makeKline(t0, 100),
    });
    expect(events).toHaveLength(1);

    // First drop -> disconnects immediately, schedules 1_000 ms backoff.
    fixture.drop();
    expect(fixture.stream.subscribers).toBe(0);

    await clock.advance(999);
    expect(fixture.stream.subscribers).toBe(0);

    await clock.advance(1);
    expect(fixture.stream.subscribers).toBe(1);

    // Reconnect triggers `SeriesResetEvent { reason: 'upstream_gap', since: t0 }`.
    const reset = events.at(-1);
    expect(reset).toEqual({
      type: 'reset',
      market: { source: 'binance', symbol: 'BTCUSDT' },
      timeframe: '1m',
      reason: 'upstream_gap',
      since: t0,
    });

    // Second drop without data in between -> backoff doubles to 2_000 ms.
    fixture.drop();
    expect(fixture.stream.subscribers).toBe(0);
    await clock.advance(1_999);
    expect(fixture.stream.subscribers).toBe(0);
    await clock.advance(1);
    expect(fixture.stream.subscribers).toBe(1);

    // Receiving a data bar resets backoff back to 1_000 ms.
    fixture.push({
      symbol: 'BTCUSDT',
      base: '1m',
      candle: makeKline(t0 + MINUTE_MS, 105),
    });
    fixture.drop();
    await clock.advance(1_000);
    expect(fixture.stream.subscribers).toBe(1);

    lease.release();
    manager.close();
  });

  it('caps exponential backoff at BACKOFF_MAX_MS and applies ±25% jitter', () => {
    const low = new Backoff({ randomInt: () => 0 });
    const high = new Backoff({ randomInt: () => 50 });

    const lows = Array.from({ length: 8 }, () => low.nextDelayMs());
    const highs = Array.from({ length: 8 }, () => high.nextDelayMs());

    expect(lows).toEqual([750, 1_500, 3_000, 6_000, 12_000, 22_500, 22_500, 22_500]);
    expect(highs).toEqual([1_250, 2_500, 5_000, 10_000, 20_000, 37_500, 37_500, 37_500]);
    expect(low.currentMs).toBe(BACKOFF_MAX_MS);
    low.reset();
    expect(low.currentMs).toBe(BACKOFF_INITIAL_MS);
  });

  it('closes the upstream topic when the last subscriber releases its lease', async () => {
    const t0 = DEFAULT_FIXTURE_START_MS;
    const clock = new ManualClock(t0);
    const fixture = createFixtureProvider({ source: 'binance', clock });
    const manager = createStreamManager({
      providers: [fixture],
      clock,
      logger: new RecordingLogger(),
    });

    const market = { source: 'binance', symbol: 'BTCUSDT' } as const;
    const seenA: BarEvent[] = [];
    const seenB: BarEvent[] = [];

    const leaseA = manager.bars({ market, timeframe: '1m' }, (e) => {
      if (e.type === 'bar') seenA.push(e);
    });
    const leaseB = manager.bars({ market, timeframe: '1m' }, (e) => {
      if (e.type === 'bar') seenB.push(e);
    });
    await flushMicrotasks();

    expect(fixture.stream.subscribers).toBe(1);
    expect(manager.poolStats('binance', 'candles')).toEqual({
      topicCount: 1,
      connectionCount: 1,
      totalLeases: 1, // One series holds one topic lease; two listeners share the series.
    });

    // Releasing first subscriber keeps upstream open and stops delivery to A.
    leaseA.release();
    // Releasing twice is idempotent and does not affect B.
    leaseA.release();
    expect(fixture.stream.subscribers).toBe(1);

    fixture.push({ symbol: 'BTCUSDT', base: '1m', candle: makeKline(t0, 101) });
    expect(seenA).toHaveLength(0);
    expect(seenB).toHaveLength(1);

    // Releasing last subscriber closes the upstream topic and socket immediately.
    leaseB.release();
    expect(fixture.stream.subscribers).toBe(0);
    expect(manager.poolStats('binance', 'candles')).toEqual({
      topicCount: 0,
      connectionCount: 0,
      totalLeases: 0,
    });

    fixture.push({ symbol: 'BTCUSDT', base: '1m', candle: makeKline(t0 + MINUTE_MS, 102) });
    expect(seenB).toHaveLength(1);
    manager.close();
  });

  it('enforces per-connection topic caps and uses incremental subscribe/unsubscribe when supported', async () => {
    const clock = new ManualClock(1_000);
    const hub = createFakeSocketHub();
    const spec: StreamSpec<CandleSubscription, StreamKline> = {
      url: () => 'wss://exchange.test/ws',
      maxTopicsPerConnection: 2,
      subscribeFrames: (subs) => [JSON.stringify({ op: 'sub', subs })],
      unsubscribeFrames: (subs) => [JSON.stringify({ op: 'unsub', subs })],
      keepalive: { kind: 'none' },
      maxSilenceMs: 60_000,
      parse: () => [],
    };

    const pool = new TopicPool({
      spec,
      keyOf: (sub) => `${sub.symbol}:${sub.base}`,
      clock,
      socketFactory: hub.factory,
      onMessage: () => {},
    });

    const l1 = pool.acquire({ symbol: 'BTCUSDT', base: '1m' });
    await flushMicrotasks();
    expect(pool.stats()).toEqual({ topicCount: 1, connectionCount: 1, totalLeases: 1 });

    // Second topic fits on connection 1 via incremental subscribe (no second socket).
    const l2 = pool.acquire({ symbol: 'ETHUSDT', base: '1m' });
    expect(pool.stats()).toEqual({ topicCount: 2, connectionCount: 1, totalLeases: 2 });
    expect(hub.sockets).toHaveLength(1);
    expect(hub.sockets[0]?.sent).toHaveLength(2);

    // Third topic exceeds cap (2) -> opens connection 2.
    const l3 = pool.acquire({ symbol: 'SOLUSDT', base: '1m' });
    await flushMicrotasks();
    expect(pool.stats()).toEqual({ topicCount: 3, connectionCount: 2, totalLeases: 3 });
    expect(hub.sockets).toHaveLength(2);

    // Releasing topic 2 sends incremental unsubscribe on connection 1 while keeping it open.
    l2.release();
    expect(pool.stats()).toEqual({ topicCount: 2, connectionCount: 2, totalLeases: 2 });
    expect(hub.sockets[0]?.closed).toBe(false);
    expect(hub.sockets[0]?.sent.at(-1)).toContain('"op":"unsub"');

    // Releasing topic 3 closes connection 2 completely.
    l3.release();
    expect(pool.stats()).toEqual({ topicCount: 1, connectionCount: 1, totalLeases: 1 });
    expect(hub.sockets[1]?.closed).toBe(true);

    l1.release();
    expect(pool.stats()).toEqual({ topicCount: 0, connectionCount: 0, totalLeases: 0 });
    expect(hub.sockets[0]?.closed).toBe(true);
    pool.close();
  });

  it('reopens connection when URL changes or unsubscribeFrames is absent', async () => {
    const clock = new ManualClock(1_000);
    const hub = createFakeSocketHub();
    const baseSpec = createFixtureCandleStreamSpec({ maxTopicsPerConnection: 10 });
    const urlEncodedSpec: StreamSpec<CandleSubscription, StreamKline> = {
      url: baseSpec.url,
      maxTopicsPerConnection: baseSpec.maxTopicsPerConnection,
      subscribeFrames: () => [],
      keepalive: { kind: 'none' },
      maxSilenceMs: 60_000,
      parse: baseSpec.parse,
    };

    const pool = new TopicPool({
      spec: urlEncodedSpec,
      keyOf: (sub) => `${sub.symbol}:${sub.base}`,
      clock,
      socketFactory: hub.factory,
      onMessage: () => {},
    });

    const l1 = pool.acquire({ symbol: 'BTCUSDT', base: '1m' });
    await flushMicrotasks();
    const l2 = pool.acquire({ symbol: 'ETHUSDT', base: '1m' });
    await flushMicrotasks();

    // First socket was closed and replaced with a combined-URL socket.
    expect(hub.sockets).toHaveLength(2);
    expect(hub.sockets[0]?.closed).toBe(true);
    expect(hub.sockets[1]?.url).toContain('BTCUSDT');
    expect(hub.sockets[1]?.url).toContain('ETHUSDT');

    l1.release();
    l2.release();
    pool.close();
  });

  it('reopens a fixed URL when the spec cannot unsubscribe', () => {
    const hub = createFakeSocketHub({ autoOpen: false });
    const pool = new TopicPool({
      spec: {
        url: () => 'wss://exchange.test/ws',
        maxTopicsPerConnection: 2,
        subscribeFrames: (subs: readonly string[]) => [...subs],
        keepalive: { kind: 'none' },
        maxSilenceMs: 60_000,
        parse: () => [],
      },
      keyOf: (sub) => sub,
      clock: new ManualClock(0),
      socketFactory: hub.factory,
      onMessage: () => {},
    });

    pool.acquire('BTCUSDT');
    hub.sockets[0]?.emitOpen();
    pool.acquire('ETHUSDT').release();
    expect(hub.sockets).toHaveLength(2);
    expect(hub.sockets[0]?.closed).toBe(true);
    hub.sockets[1]?.emitOpen();
    expect(hub.sockets[1]?.sent).toEqual(['BTCUSDT']);
    pool.close();
  });

  it('paces 100 Binance topic changes on one open socket and drops a late kline', async () => {
    const clock = new ManualClock(0);
    const hub = createFakeSocketHub({ autoOpen: false });
    const listened: StreamKline[] = [];
    const pool = new TopicPool({
      spec: createBinanceCandleStreamSpec(),
      clock,
      socketFactory: hub.factory,
      keyOf: (sub) => `${sub.symbol}:${sub.base}`,
      onMessage: (msg) => listened.push(msg),
    });

    pool.acquire({ symbol: 'BTCUSDT', base: '1m' });
    const socket = hub.sockets[0];
    if (socket === undefined) throw new Error('Missing Binance socket');
    socket.emitOpen();
    for (let i = 0; i < 50; i += 1) {
      pool.acquire({ symbol: `COIN${i}USDT`, base: '1m' }).release();
    }
    expect(hub.sockets).toEqual([socket]);
    for (let i = 0; i < 100; i += 1) {
      await clock.advance(249);
      expect(socket.sent).toHaveLength(i + 1);
      await clock.advance(1);
      expect(socket.sent).toHaveLength(i + 2);
      socket.emitMessage(`{"result":null,"id":${i + 2}}`);
    }
    expect(socket.sent.slice(1).map((frame) => JSON.parse(String(frame)))).toEqual(
      Array.from({ length: 100 }, (_, i) => ({
        method: i % 2 === 0 ? 'SUBSCRIBE' : 'UNSUBSCRIBE',
        params: [`coin${Math.floor(i / 2)}usdt@kline_1m`],
        id: i + 2,
      })),
    );
    const kline = { t: 1_700_000_000_000, o: '1', h: '2', l: '1', c: '2', v: '3' };
    for (const stream of ['coin49usdt@kline_1m', 'btcusdt@kline_1m']) {
      socket.emitMessage(JSON.stringify({ stream, data: { k: kline } }));
    }
    expect(listened.map((msg) => msg.symbol)).toEqual(['BTCUSDT']);
    expect(socket.closed).toBe(false);
    pool.close();
  });

  it('resubscribes the current topic set at the same pace after reconnecting', async () => {
    const clock = new ManualClock(0);
    const hub = createFakeSocketHub({ autoOpen: false });
    const binance = createBinanceCandleStreamSpec();
    const pool = new TopicPool({
      spec: {
        ...binance,
        // Split the batch to exercise pacing across the initial and reconnect frames.
        subscribeFrames: (subs: readonly CandleSubscription[]) =>
          subs.flatMap((sub) => binance.subscribeFrames([sub])),
      },
      clock,
      randomInt: () => 25,
      socketFactory: hub.factory,
      keyOf: (sub) => `${sub.symbol}:${sub.base}`,
      onMessage: () => {},
    });

    const acquire = (symbol: string) => pool.acquire({ symbol, base: '1m' });
    acquire('BTCUSDT');
    const eth = acquire('ETHUSDT');
    const first = hub.sockets[0];
    if (first === undefined) throw new Error('Missing first Binance socket');
    expect(hub.sockets).toHaveLength(1);
    first.emitOpen();
    expect(first.sent).toHaveLength(1);
    await clock.advance(250);
    expect(first.sent).toHaveLength(2);
    eth.release();
    first.emitClose();
    acquire('SOLUSDT');
    expect(hub.sockets).toHaveLength(1);

    await clock.advance(BACKOFF_INITIAL_MS);
    const second = hub.sockets[1];
    if (second === undefined) throw new Error('Missing reconnected Binance socket');
    second.emitOpen();
    expect(second.sent).toHaveLength(1);
    await clock.advance(249);
    expect(second.sent).toHaveLength(1);
    await clock.advance(1);
    expect(second.sent.map((frame) => JSON.parse(String(frame)).params)).toEqual([
      ['btcusdt@kline_1m'],
      ['solusdt@kline_1m'],
    ]);
    expect(first.sent).toHaveLength(2);
    pool.close();
  });

  it.each([
    ['spot', createBinanceCandleStreamSpec()],
    ['futures', BINANCE_FUTURES_CANDLE_STREAM_SPEC],
  ])(
    'ignores Binance %s acknowledgements and reports errors without treating either as candles',
    async (_market, binance) => {
      const clock = new ManualClock(0);
      const hub = createFakeSocketHub({ autoOpen: false });
      const errors: unknown[] = [];
      const messages: StreamKline[] = [];
      const pool = new TopicPool({
        spec: { ...binance, maxSilenceMs: 1_000 },
        keyOf: (sub) => `${sub.symbol}:${sub.base}`,
        clock,
        socketFactory: hub.factory,
        onMessage: (msg) => messages.push(msg),
        onError: (error, subs) => errors.push({ error, subs }),
      });

      const sub = { symbol: 'BTCUSDT', base: '1m' } as const;
      pool.acquire(sub);
      const socket = hub.sockets[0];
      if (socket === undefined) throw new Error('Missing Binance socket');
      socket.emitOpen();
      await clock.advance(500);
      socket.emitMessage('{"result":null,"id":1}');
      expect(errors).toEqual([]);
      socket.emitMessage('{"error":{"code":2,"msg":"Invalid request"},"id":2}');
      expect(errors).toMatchObject([
        { error: { kind: 'error', id: 2, code: 2, message: 'Invalid request' }, subs: [sub] },
      ]);
      expect(messages).toEqual([]);
      await clock.advance(500);
      expect(socket.closed).toBe(true);
      pool.close();
    },
  );

  it('sends protocol and text keepalives after quiet period and reconnects on pong timeout', async () => {
    const clock = new ManualClock(1_000);
    const hub = createFakeSocketHub();
    const session = new UpstreamSession({
      url: 'wss://probe.test/ws',
      subscribeFrames: [],
      keepalive: { kind: 'protocol-ping' },
      maxSilenceMs: 60_000,
      clock,
      socketFactory: hub.factory,
      randomInt: () => 25,
      onFrame: () => true,
    });
    session.start();
    await flushMicrotasks();

    const sock1 = hub.sockets[0];
    expect(sock1).toBeDefined();
    if (sock1 === undefined) return;
    await clock.advance(PING_AFTER_QUIET_MS);
    expect(sock1.pings).toBe(1);

    // Answering with a pong resets the ping timer without dropping the socket.
    sock1.emitPong();
    await clock.advance(PONG_TIMEOUT_MS);
    expect(sock1.closed).toBe(false);

    // Next quiet period sends a second ping; ignoring it drops the socket after PONG_TIMEOUT_MS.
    await clock.advance(PING_AFTER_QUIET_MS - PONG_TIMEOUT_MS);
    expect(sock1.pings).toBe(2);
    await clock.advance(PONG_TIMEOUT_MS);
    expect(sock1.closed).toBe(true);

    // Backoff reconnect opens a new socket.
    await clock.advance(1_000);
    expect(hub.sockets).toHaveLength(2);
    session.stop();

    // Text keepalive sends configured text frame and drops on silence even if pongs arrive.
    const hub2 = createFakeSocketHub();
    const textSession = new UpstreamSession({
      url: 'wss://text-probe.test/ws',
      subscribeFrames: [],
      keepalive: { kind: 'text', frame: 'ping', pongPrefix: 'pong' },
      maxSilenceMs: 20_000,
      clock,
      socketFactory: hub2.factory,
      onFrame: () => true,
    });
    textSession.start();
    await flushMicrotasks();
    const sock2 = hub2.sockets[0];
    expect(sock2).toBeDefined();
    if (sock2 === undefined) return;
    await clock.advance(PING_AFTER_QUIET_MS);
    expect(sock2.sent).toEqual(['ping']);
    // Text pong keeps keepalive alive, but does NOT reset maxSilenceMs (20_000 ms).
    sock2.emitMessage('pong');
    await clock.advance(5_000);
    expect(sock2.closed).toBe(true);
    textSession.stop();
  });

  it('publishes live quotes on MarketBus and releases quote topics when unsubscribed', async () => {
    const t0 = DEFAULT_FIXTURE_START_MS;
    const clock = new ManualClock(t0);
    const fixture = createFixtureProvider({ source: 'binance', clock });
    const manager = createStreamManager({
      providers: [fixture],
      clock,
      logger: new RecordingLogger(),
    });

    const received: QuoteEvent[] = [];
    const lease = manager.quotes([{ source: 'binance', symbol: 'BTCUSDT' }], (event) => {
      received.push(event);
    });
    await flushMicrotasks();

    expect(manager.poolStats('binance', 'quotes')).toEqual({
      topicCount: 1,
      connectionCount: 1,
      totalLeases: 1,
    });

    fixture.pushQuote({
      symbol: 'BTCUSDT',
      quote: {
        price: 105,
        referencePrice: 100,
        volume24h: 12_345,
        volumeUnit: 'base',
        time: t0 + 1_000,
      },
    });

    expect(received).toHaveLength(1);
    const parsed = Quote.parse(received[0]?.quote);
    expect(parsed.last).toBe(105);
    expect(parsed.change).toBe(5);
    expect(parsed.changePercent).toBe(5);
    expect(parsed.reference).toEqual({ kind: 'rolling_24h', price: 100 });
    expect(parsed.freshness).toBe('live');

    lease.release();
    expect(manager.poolStats('binance', 'quotes')).toEqual({
      topicCount: 0,
      connectionCount: 0,
      totalLeases: 0,
    });
    manager.close();
  });

  it('polls non-streamed providers through CandleService and stops on lease release', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'md-d11-poll-'));
    tempDirs.push(dir);
    const t0 = DEFAULT_FIXTURE_START_MS + 100 * MINUTE_MS;
    const clock = new ManualClock(t0);
    const logger = new RecordingLogger();

    const backing = createFixtureProvider({ source: 'coinbase', clock });
    const pollOnlyProvider: MarketProvider = {
      source: 'coinbase',
      natives: backing.natives,
      limits: backing.limits,
      fetchCandles: (req, opts) => backing.fetchCandles(req, opts),
      fetchCandlesRange: (req, opts) => backing.fetchCandlesRange(req, opts),
      markets: backing.markets,
    };

    const cacheOpened = openCandleCache(join(dir, 'candles.sqlite'), CANDLE_MIGRATIONS, logger);
    if (!cacheOpened.ok) throw new Error(`openCandleCache failed: ${cacheOpened.error.kind}`);

    const candleService = createCandleService({
      providers: [pollOnlyProvider],
      cache: cacheOpened.database,
      clock,
      logger,
      limits: { freshMs: 0 },
    });

    const manager = createStreamManager({
      providers: [pollOnlyProvider],
      candles: candleService,
      clock,
      logger,
      restPollIntervalMs: 5_000,
    });

    const bars: BarEvent[] = [];
    const lease = manager.bars(
      { market: { source: 'coinbase', symbol: 'BTC-USD' }, timeframe: '1m' },
      (ev) => {
        if (ev.type === 'bar') bars.push(ev);
      },
    );

    await clock.advance(5_000);
    expect(bars.length).toBeGreaterThanOrEqual(1);

    const countBeforeRelease = bars.length;
    lease.release();
    await clock.advance(MINUTE_MS);
    expect(bars).toHaveLength(countBeforeRelease);

    manager.close();
    cacheOpened.database.close();
  });
});

describe('the second charts review', () => {
  it('R9: an open hourly prediction-market line asks upstream once a point, its newest point following the quotes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'md-r9-'));
    tempDirs.push(dir);
    const token = '7132104567925221259462638553270691275033272857194253228963137931245558399256';
    const t0 = Date.UTC(2026, 10, 20, 10, 40, 12);
    const clock = new ManualClock(t0);
    const logger = new RecordingLogger();
    const upstream = { history: 0, price: 0 };
    let ask = 0.42;
    // Polymarket's history: a point an hour over the 30 days before now, then the current ask.
    const fetch: FetchLike = async (url) => {
      if (url.includes('/prices-history')) {
        upstream.history += 1;
        const now = Math.trunc(clock.now() / HOUR_MS) * HOUR_MS;
        const history = Array.from({ length: 720 }, (_, n) => ({
          t: (now - (719 - n) * HOUR_MS) / 1_000,
          p: 0.3 + (n % 10) / 100,
        }));
        return new Response(JSON.stringify({ history }), { status: 200 });
      }
      upstream.price += 1;
      return new Response(JSON.stringify({ price: ask.toFixed(2) }), { status: 200 });
    };
    const provider = createPolymarketProvider({ clock, fetch });
    const opened = openCandleCache(join(dir, 'candles.sqlite'), CANDLE_MIGRATIONS, logger);
    if (!opened.ok) throw new Error(`openCandleCache failed: ${opened.error.kind}`);
    const candles = createCandleService({
      providers: [provider],
      cache: opened.database,
      clock,
      logger,
    });
    // The chart's first page.
    const first = await candles.candles(
      { source: 'polymarket', symbol: token, timeframe: '1h', limit: 500 },
      { lane: 'interactive' },
    );
    expect(first.ok).toBe(true);
    expect(upstream).toEqual({ history: 1, price: 1 });
    // Asked again ten minutes on (another chart, a reload), the line is served as it is held.
    await clock.advance(10 * 60_000);
    const again = await candles.candles(
      { source: 'polymarket', symbol: token, timeframe: '1h', limit: 500 },
      { lane: 'interactive' },
    );
    expect(again.ok).toBe(true);
    expect(upstream).toEqual({ history: 1, price: 1 });

    const leases = { taken: 0, released: 0 };
    const quotes: QuotesService = {
      lease: () => {
        leases.taken += 1;
        return {
          release: () => {
            leases.released += 1;
          },
        };
      },
      current: () => [],
      request: async () => [],
    };
    // The stream's polls, counted: each one hands the series the line as the cache holds it.
    let polls = 0;
    const manager = createStreamManager({
      providers: [provider],
      candles: {
        candles: (query, options) => {
          polls += 1;
          return candles.candles(query, options);
        },
      },
      clock,
      logger,
      quotesService: quotes,
    });
    const bars: BarEvent[] = [];
    const lease = manager.bars(
      { market: { source: 'polymarket', symbol: token }, timeframe: '1h' },
      (event) => {
        if (event.type === 'bar') bars.push(event);
      },
    );
    // An hour open, a quote every 30 s.
    for (let step = 0; step < 120; step += 1) {
      await clock.advance(30_000);
      ask = 0.42 + (step % 5) / 100;
      manager.publishQuote({
        market: { source: 'polymarket', symbol: token },
        freshness: 'live',
        last: ask,
        time: clock.now(),
      });
    }
    // The poll a point after the first: one more download of the line, not 720 of them, and
    // no poll in between to put the held point back over the quotes.
    expect(upstream).toEqual({ history: 2, price: 2 });
    expect(polls).toBe(2);
    // The newest point moved with the quotes in between, on its own instant.
    expect(bars.at(-1)?.candle.close).toBe(ask);
    expect(new Set(bars.map((event) => event.candle.close)).size).toBeGreaterThan(3);
    // A quote that is not live, or older than the newest point, leaves the point as it is.
    const held = bars.length;
    const market = { source: 'polymarket' as const, symbol: token };
    manager.publishQuote({ market, freshness: 'stale', last: 0.99, time: clock.now() });
    const newest = bars.at(-1)?.candle.openTime ?? 0;
    manager.publishQuote({ market, freshness: 'live', last: 0.98, time: newest - 1 });
    expect(bars).toHaveLength(held);
    // The series goes, and its quotes with it.
    expect(leases.taken).toBeGreaterThan(0);
    lease.release();
    expect(leases.released).toBe(leases.taken);
    manager.close();
    opened.database.close();
  });
});
