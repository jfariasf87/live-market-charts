// The live socket: subscriptions sent and answered, a lost connection made again later each time
// with every subscription sent again and the bars told to refetch, the two close codes, the
// keepalive, and what it cannot read.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeTimers, FakeWebSocket } from '../app/testing.tsx';
import { KEEPALIVE, LiveSocket, RECONNECT_DELAY, socketUrl } from './socket.ts';

const MARKET = { source: 'binance', symbol: 'BTCUSDT' } as const;
const CANDLE = {
  openTime: 0,
  closeTime: 59_999,
  open: 1,
  high: 2,
  low: 0.5,
  close: 1.5,
  volume: 10,
};

function socket(options: { onSignedOut?: () => void; onOutdated?: () => void } = {}) {
  const timers = new FakeTimers();
  const live = new LiveSocket({
    url: 'ws://localhost/api/ws?v=1',
    WebSocket: FakeWebSocket as unknown as typeof WebSocket,
    timer: timers.timer,
    random: () => 0,
    ...options,
  });
  return { live, timers };
}

function bars() {
  return { bar: vi.fn(), reset: vi.fn(), error: vi.fn() };
}

afterEach(() => FakeWebSocket.reset());

describe('LiveSocket', () => {
  it('connects to the app’s own host on the version it speaks', () => {
    expect(socketUrl({ protocol: 'https:', host: 'charts.example:8443' })).toBe(
      'wss://charts.example:8443/api/ws?v=1',
    );
    expect(socketUrl({ protocol: 'http:', host: 'localhost:5173' })).toBe(
      'ws://localhost:5173/api/ws?v=1',
    );
  });

  it('sends its subscriptions once open and hands each its messages', () => {
    const { live } = socket();
    const handlers = bars();
    const stop = live.subscribeBars(MARKET, '1m', handlers);
    live.connect();
    expect(live.state).toBe('connecting');
    const ws = FakeWebSocket.last();
    expect(ws.sent, 'nothing before it opens').toEqual([]);
    ws.open();
    expect(live.state).toBe('open');
    expect(ws.sent).toEqual([
      { type: 'subscribe_bars', id: 'b1', market: MARKET, timeframe: '1m' },
    ]);
    ws.receive({ type: 'bar', id: 'b1', candle: CANDLE, final: true });
    ws.receive({ type: 'series_reset', id: 'b1', reason: 'revised', since: 0 });
    expect(handlers.bar).toHaveBeenCalledWith(CANDLE, true);
    expect(handlers.reset).toHaveBeenCalledWith('revised', 0);
    stop();
    expect(ws.sent.at(-1)).toEqual({ type: 'unsubscribe', id: 'b1' });
    ws.receive({ type: 'bar', id: 'b1', candle: CANDLE, final: false });
    expect(handlers.bar, 'nothing after it ends').toHaveBeenCalledTimes(1);
  });

  it('changes a quote subscription’s markets under the same id', () => {
    const { live } = socket();
    live.connect();
    FakeWebSocket.last().open();
    const quotes = { quotes: vi.fn(), error: vi.fn() };
    const subscription = live.subscribeQuotes([MARKET], quotes);
    subscription.update([MARKET, { source: 'binance', symbol: 'ETHUSDT' }]);
    const ws = FakeWebSocket.last();
    expect(ws.sent.map((message) => (message as { id: string }).id)).toEqual(['q1', 'q1']);
    const quote = { market: MARKET, freshness: 'live', last: 64_000.5 };
    ws.receive({ type: 'quotes', id: 'q1', quotes: [quote] });
    expect(quotes.quotes).toHaveBeenCalledWith([quote]);
    subscription.close();
    expect(ws.sent.at(-1)).toEqual({ type: 'unsubscribe', id: 'q1' });
  });

  it('reconnects later each time, sends its subscriptions again, and tells the bars to refetch', () => {
    const { live, timers } = socket();
    const handlers = bars();
    live.subscribeBars(MARKET, '1h', handlers);
    live.connect();
    FakeWebSocket.last().open();
    FakeWebSocket.last().closeWith(1006);
    expect(live.state).toBe('reconnecting');
    // Half the delay at the low end of the spread: 0.5 s, then 1 s, then 2 s.
    timers.advance(RECONNECT_DELAY.firstMs / 2 - 1);
    expect(FakeWebSocket.made).toHaveLength(1);
    timers.advance(1);
    expect(FakeWebSocket.made).toHaveLength(2);
    FakeWebSocket.last().closeWith(1006);
    timers.advance(RECONNECT_DELAY.firstMs - 1);
    expect(FakeWebSocket.made).toHaveLength(2);
    timers.advance(1);
    const again = FakeWebSocket.last();
    again.open();
    expect(again.sent).toEqual([
      { type: 'subscribe_bars', id: 'b1', market: MARKET, timeframe: '1h' },
    ]);
    expect(handlers.reset).toHaveBeenCalledWith('upstream_gap', undefined);
    // Open again, the delay starts over.
    again.closeWith(1006);
    timers.advance(RECONNECT_DELAY.firstMs / 2);
    expect(FakeWebSocket.made).toHaveLength(4);
  });

  it('never waits more than the longest delay', () => {
    const { live, timers } = socket();
    live.connect();
    for (let attempt = 0; attempt < 12; attempt += 1) {
      FakeWebSocket.last().closeWith(1006);
      timers.advance(RECONNECT_DELAY.maxMs / 2);
    }
    expect(FakeWebSocket.made).toHaveLength(13);
  });

  it('stops for a session that ended, and reloads for another version', () => {
    const onSignedOut = vi.fn();
    const { live, timers } = socket({ onSignedOut });
    live.connect();
    FakeWebSocket.last().open();
    FakeWebSocket.last().closeWith(4401);
    expect(live.state).toBe('signed_out');
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    timers.advance(60_000);
    expect(FakeWebSocket.made, 'no reconnect without a session').toHaveLength(1);
    // Signed in again, it starts once more.
    live.connect();
    expect(FakeWebSocket.made).toHaveLength(2);

    const onOutdated = vi.fn();
    const outdated = socket({ onOutdated });
    outdated.live.connect();
    FakeWebSocket.last().closeWith(4426);
    expect(outdated.live.state).toBe('outdated');
    expect(onOutdated).toHaveBeenCalledTimes(1);
  });

  it('pings, and drops a server that does not answer', () => {
    const { live, timers } = socket();
    live.connect();
    const ws = FakeWebSocket.last();
    ws.open();
    timers.advance(KEEPALIVE.everyMs);
    expect(ws.sent.at(-1)).toEqual({ type: 'ping', nonce: 'n1' });
    ws.receive({ type: 'pong', nonce: 'n1', serverTime: 1 });
    timers.advance(KEEPALIVE.timeoutMs);
    expect(live.state, 'an answer keeps it').toBe('open');
    timers.advance(KEEPALIVE.everyMs - KEEPALIVE.timeoutMs);
    timers.advance(KEEPALIVE.timeoutMs);
    expect(live.state).toBe('reconnecting');
    expect(ws.readyState).toBe(FakeWebSocket.CLOSED);
  });

  it('forgets a subscription the server refused, and does not send it again', () => {
    const { live, timers } = socket();
    const handlers = bars();
    live.subscribeBars(MARKET, '1m', handlers);
    live.connect();
    const ws = FakeWebSocket.last();
    ws.open();
    ws.receive({
      type: 'subscription_error',
      id: 'b1',
      code: 'unknown_market',
      message: 'No such market.',
    });
    expect(handlers.error).toHaveBeenCalledWith('unknown_market', 'No such market.');
    expect(live.subscriptionCount).toBe(0);
    ws.closeWith(1006);
    timers.advance(RECONNECT_DELAY.firstMs);
    FakeWebSocket.last().open();
    expect(FakeWebSocket.last().sent).toEqual([]);
  });

  it('passes alerts on and ignores what it cannot read', () => {
    const { live } = socket();
    const alerts = vi.fn();
    live.onAlert(alerts);
    live.connect();
    const ws = FakeWebSocket.last();
    ws.open();
    ws.receive('not json');
    ws.receive({ type: 'bar', id: 'nobody' });
    ws.receive({ type: 'something_new' });
    expect(live.ignored).toBe(3);
    expect(alerts).not.toHaveBeenCalled();
  });

  it('tries again at once when asked, and stays closed once closed', () => {
    const { live, timers } = socket();
    live.connect();
    FakeWebSocket.last().closeWith(1006);
    live.retryNow();
    expect(FakeWebSocket.made).toHaveLength(2);
    live.close();
    expect(live.state).toBe('closed');
    timers.advance(60_000);
    expect(FakeWebSocket.made).toHaveLength(2);
  });
});

describe('the second charts review', () => {
  it('R13: each pong sets how far the server’s clock is from the device’s', () => {
    const device = { now: 1_000_000 };
    const timers = new FakeTimers();
    const live = new LiveSocket({
      url: 'ws://localhost/api/ws?v=1',
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      timer: timers.timer,
      random: () => 0,
      now: () => device.now,
    });
    live.connect();
    const ws = FakeWebSocket.last();
    ws.open();
    expect(live.clockOffset).toBe(0);
    timers.advance(KEEPALIVE.everyMs);
    // The ping left at 1,000,000; its pong came 200 ms later, the server 45 s ahead of its middle.
    device.now += 200;
    ws.receive({ type: 'pong', nonce: 'n1', serverTime: 1_000_100 + 45_000 });
    expect(live.clockOffset).toBe(45_000);
    // A pong of a ping that is not the last one's says nothing of the clock.
    timers.advance(KEEPALIVE.everyMs);
    ws.receive({ type: 'pong', nonce: 'n1', serverTime: 0 });
    expect(live.clockOffset).toBe(45_000);
    live.close();
  });
});
