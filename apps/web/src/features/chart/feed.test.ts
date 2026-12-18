// SeriesFeed alone: a chart, a candle fetch, a socket and a clock that the test drives by hand, so
// each branch of the feed's loading, live folding, refilling and paging is pinned without a page.
// The page's own tests (chart.test.tsx) cover the feed as a person sees it; these hold the edges.
import { HISTORY_PAGE_SIZE, HISTORY_RETRY_AFTER_MS } from '@md/core/market/history';
import type { Candle, MarketRef, Timeframe } from '@md/protocol/base';
import { type CandlesPage, type CandlesQuery, MAX_CANDLE_LIMIT } from '@md/protocol/market';
import { fromBarBlock } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../api/client.ts';
import type { BarHandlers } from '../../ws/socket.ts';
import { type FeedChart, type FeedState, SeriesFeed } from './feed.ts';

const HOUR = 3_600_000;
const START = 1_699_999_200_000;
const MARKET: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
const TIMEFRAME: Timeframe = '1h';

/** Bar `index` of an hourly series: its prices climb by one a bar, so every bar reads apart. */
function bar(index: number, change: Partial<Candle> = {}): Candle {
  return {
    openTime: START + index * HOUR,
    closeTime: START + (index + 1) * HOUR - 1,
    open: 100 + index,
    high: 102 + index,
    low: 99 + index,
    close: 101 + index,
    volume: 10 + index,
    ...change,
  };
}

/** Bars `from` up to `to` (not included). */
function bars(from: number, to: number): Candle[] {
  return Array.from({ length: to - from }, (_, offset) => bar(from + offset));
}

function pageOf(candles: readonly Candle[], historyExhausted = false): CandlesPage {
  return { candles: [...candles], historyExhausted };
}

/** What the chart was told, and the bars it would hold after it. */
type ChartCall =
  | { readonly kind: 'setMarket' }
  | { readonly kind: 'setBars'; readonly bars: Candle[] }
  | { readonly kind: 'spliceBars'; readonly from: number; readonly bars: Candle[] }
  | { readonly kind: 'prependBars'; readonly bars: Candle[] };

/** A request for candles, waiting for the test's answer. */
interface Request {
  readonly query: CandlesQuery;
  readonly signal: AbortSignal;
  readonly resolve: (page: CandlesPage) => void;
  readonly reject: (error: unknown) => void;
}

/** A socket subscription the feed made. */
interface Subscription {
  readonly handlers: BarHandlers;
  ended: boolean;
}

/** Lets every promise the feed waits on settle. */
async function flush(): Promise<void> {
  for (let round = 0; round < 6; round += 1) await Promise.resolve();
}

function rig() {
  const calls: ChartCall[] = [];
  const held: Candle[] = [];
  const listeners: (() => void)[] = [];
  const chart: FeedChart = {
    setMarket: () => {
      calls.push({ kind: 'setMarket' });
    },
    setBars: (block) => {
      const next = fromBarBlock(block);
      calls.push({ kind: 'setBars', bars: next });
      held.splice(0, held.length, ...next);
    },
    spliceBars: (from, block) => {
      const next = fromBarBlock(block);
      calls.push({ kind: 'spliceBars', from, bars: next });
      held.splice(from, held.length - from, ...next);
    },
    prependBars: (block) => {
      const next = fromBarBlock(block);
      calls.push({ kind: 'prependBars', bars: next });
      held.splice(0, 0, ...next);
    },
    on: ((_name: string, listener: () => void) => {
      listeners.push(listener);
      return () => {
        listeners.splice(listeners.indexOf(listener), 1);
      };
    }) as FeedChart['on'],
  };
  const requests: Request[] = [];
  const subscriptions: Subscription[] = [];
  const states: FeedState[] = [];
  let clock = START + 100 * HOUR;
  let barsChanged = 0;
  const feed = new SeriesFeed({
    market: MARKET,
    timeframe: TIMEFRAME,
    chart,
    fetchCandles: (query, signal) =>
      new Promise<CandlesPage>((resolve, reject) => {
        requests.push({ query, signal, resolve, reject });
      }),
    subscribeBars: (_market, _timeframe, handlers) => {
      const subscription: Subscription = { handlers, ended: false };
      subscriptions.push(subscription);
      return () => {
        subscription.ended = true;
      };
    },
    now: () => clock,
    onState: (state) => states.push(state),
    onBars: () => {
      barsChanged += 1;
    },
  });
  const rigged = {
    feed,
    calls,
    /** The bars the chart holds. */
    held,
    requests,
    subscriptions,
    states,
    get barsChanged() {
      return barsChanged;
    },
    advance(ms: number) {
      clock += ms;
    },
    /** The handlers of the newest subscription. */
    get live(): BarHandlers {
      const newest = subscriptions.at(-1);
      if (newest === undefined) throw new Error('The feed never subscribed.');
      return newest.handlers;
    },
    /** The request made last. */
    get last(): Request {
      const newest = requests.at(-1);
      if (newest === undefined) throw new Error('The feed asked for nothing.');
      return newest;
    },
    async answer(request: Request, candles: readonly Candle[], exhausted = false) {
      request.resolve(pageOf(candles, exhausted));
      await flush();
    },
    async fail(request: Request, message = 'The server is down.') {
      request.reject(new ApiFailure('network', message));
      await flush();
    },
    /** The chart reports its view near the oldest bar. */
    older() {
      for (const listener of [...listeners]) listener();
    },
    /** The state the page last heard. */
    get state(): FeedState {
      return feed.state;
    },
    /** Starts the feed and answers its first page. */
    async loaded(history: readonly Candle[] = bars(0, 10), exhausted = true) {
      feed.start();
      await rigged.answer(requests[0] as Request, history, exhausted);
      calls.length = 0;
      return rigged;
    },
  };
  return rigged;
}

describe('SeriesFeed first page', () => {
  it('puts the market on the chart, subscribes, and shows the page with the early live bars', async () => {
    const r = rig();
    r.feed.start();
    expect(r.calls).toEqual([{ kind: 'setMarket' }]);
    expect(r.state.phase).toBe('loading');
    expect(r.subscriptions).toHaveLength(1);
    expect(r.last.query).toEqual({ source: 'binance', symbol: 'BTCUSDT', timeframe: '1h' });
    // A live bar that comes before the page is folded into it, not drawn on its own.
    r.live.bar(bar(5), false);
    expect(r.calls).toHaveLength(1);
    await r.answer(r.last, bars(0, 5));
    expect(r.state.phase).toBe('ready');
    expect(r.held).toEqual(bars(0, 6));
  });

  it('lays the live bars that came before the page over it by open time, whatever their order', async () => {
    const r = rig();
    r.feed.start();
    const corrected = bar(3, { close: 900, volume: 99 });
    r.live.bar(bar(6), false);
    r.live.bar(bar(5), false);
    r.live.bar(corrected, false);
    // Older than the page's first bar: the page is where the series starts.
    r.live.bar(bar(-2), false);
    // A live copy that traded less than the page's is an earlier account of the bar.
    r.live.bar(bar(4, { close: 1, volume: 0 }), false);
    await r.answer(r.last, bars(0, 5));
    expect(r.held).toEqual([...bars(0, 3), corrected, bar(4), bar(5), bar(6)]);
  });

  it('asks again when the socket reports a gap before the first page came', async () => {
    const r = rig();
    r.feed.start();
    const first = r.last;
    r.live.bar(bar(5), false);
    r.live.reset('upstream_gap', undefined);
    expect(first.signal.aborted).toBe(true);
    expect(r.requests).toHaveLength(2);
    expect(r.last.query.from).toBeUndefined();
    // The answer to the stale request is dropped, and the bar from before the gap with it.
    await r.answer(first, bars(0, 3));
    expect(r.state.phase).toBe('loading');
    await r.answer(r.last, bars(0, 5));
    expect(r.held).toEqual(bars(0, 5));
  });

  it('is empty when the market has no bars, and the first live bar makes it ready', async () => {
    const r = rig();
    await r.loaded([]);
    expect(r.state.phase).toBe('empty');
    r.live.bar(bar(0), false);
    expect(r.state.phase).toBe('ready');
    expect(r.held).toEqual([bar(0)]);
  });

  it('fails with a reason, stops listening to the socket, and starts over on retry', async () => {
    const r = rig();
    r.feed.start();
    await r.fail(r.last, 'No route to the server.');
    expect(r.state.phase).toBe('failed');
    expect(r.state.problem).toEqual({
      title: 'The server can’t be reached',
      message: 'The server can’t be reached. Check the connection and try again.',
    });
    expect(r.subscriptions[0]?.ended).toBe(true);
    r.feed.retry();
    expect(r.state.phase).toBe('loading');
    expect(r.subscriptions).toHaveLength(2);
    expect(r.requests).toHaveLength(2);
    await r.answer(r.last, bars(0, 3));
    expect(r.state.phase).toBe('ready');
  });

  it('changes nothing on the chart for a live bar after the first page failed', async () => {
    const r = rig();
    r.feed.start();
    await r.fail(r.last);
    const callsBefore = r.calls.length;
    const changesBefore = r.barsChanged;
    r.live.bar(bar(7), false);
    expect(r.calls).toHaveLength(callsBefore);
    expect(r.held).toEqual([]);
    expect(r.barsChanged).toBe(changesBefore);
    expect(r.state.phase).toBe('failed');
  });

  it('stops everything on dispose: the subscription, the request, and its answer', async () => {
    const r = rig();
    r.feed.start();
    r.feed.dispose();
    expect(r.subscriptions[0]?.ended).toBe(true);
    expect(r.last.signal.aborted).toBe(true);
    await r.answer(r.last, bars(0, 5));
    expect(r.held).toEqual([]);
    expect(r.state.phase).toBe('loading');
  });
});

describe('SeriesFeed live bars', () => {
  it('replaces the forming bar in place and appends a new one', async () => {
    const r = await rig().loaded(bars(0, 10));
    r.live.bar(bar(9, { close: 500 }), false);
    expect(r.calls).toEqual([{ kind: 'spliceBars', from: 9, bars: [bar(9, { close: 500 })] }]);
    r.live.bar(bar(10), false);
    expect(r.calls.at(-1)).toEqual({ kind: 'spliceBars', from: 10, bars: [bar(10)] });
    expect(r.held).toEqual([...bars(0, 9), bar(9, { close: 500 }), bar(10)]);
  });

  it('ignores a bar older than the newest held and one that changes nothing', async () => {
    const r = await rig().loaded(bars(0, 10));
    r.live.bar(bar(3, { close: 1 }), false);
    r.live.bar(bar(9), false);
    expect(r.calls).toEqual([]);
  });
});

describe('SeriesFeed refilling after a gap', () => {
  it('asks for the bars from the last one held to past the forming bar, and splices them in', async () => {
    const r = await rig().loaded(bars(0, 10));
    r.live.reset('upstream_gap', undefined);
    expect(r.last.query).toEqual({
      source: 'binance',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      from: bar(9).openTime,
      to: START + 100 * HOUR + HOUR,
      limit: MAX_CANDLE_LIMIT,
    });
    await r.answer(r.last, [bar(9, { close: 321 }), ...bars(10, 13)]);
    expect(r.calls).toEqual([
      { kind: 'spliceBars', from: 9, bars: [bar(9, { close: 321 }), ...bars(10, 13)] },
    ]);
    expect(r.held).toEqual([...bars(0, 9), bar(9, { close: 321 }), ...bars(10, 13)]);
  });

  it('refills from the revision’s own start when the server names one', async () => {
    const r = await rig().loaded(bars(0, 10));
    r.live.reset('revised', bar(4).openTime);
    expect(r.last.query.from).toBe(bar(4).openTime);
    await r.answer(r.last, [bar(4, { close: 9 }), ...bars(5, 10)]);
    expect(r.held).toEqual([...bars(0, 4), bar(4, { close: 9 }), ...bars(5, 10)]);
  });

  it('replaces everything held when a long gap is answered with a full page that starts after it', async () => {
    const r = await rig().loaded(bars(0, 10), true);
    // History was exhausted: nothing older is asked for.
    r.older();
    expect(r.requests).toHaveLength(1);
    r.live.reset('upstream_gap', undefined);
    const refill = r.last;
    // A live bar arrives while the refill is on its way: it stays after the answer.
    r.live.bar(bar(20 + MAX_CANDLE_LIMIT), false);
    const answer = bars(20, 20 + MAX_CANDLE_LIMIT);
    await r.answer(refill, answer);
    const call = r.calls.at(-1);
    expect(call?.kind).toBe('setBars');
    expect(r.held.length).toBe(MAX_CANDLE_LIMIT + 1);
    expect(r.held[0]).toEqual(bar(20));
    expect(r.held.at(-2)).toEqual(bar(19 + MAX_CANDLE_LIMIT));
    expect(r.held.at(-1)).toEqual(bar(20 + MAX_CANDLE_LIMIT));
    // Paging back starts over from the new oldest bar.
    r.older();
    expect(r.requests).toHaveLength(3);
    expect(r.last.query.before).toBe(bar(20).openTime);
    expect(r.last.query.limit).toBe(HISTORY_PAGE_SIZE);
  });

  it('cancels the older page on its way when a long gap drops the older bars', async () => {
    const r = await rig().loaded(bars(0, 10), false);
    r.older();
    const older = r.last;
    expect(older.query.before).toBe(bar(0).openTime);
    r.live.reset('upstream_gap', undefined);
    await r.answer(r.last, bars(20, 20 + MAX_CANDLE_LIMIT));
    expect(older.signal.aborted).toBe(true);
  });

  it('splices a full page that starts at the gap’s start, keeping the older bars', async () => {
    const r = await rig().loaded(bars(0, 10));
    r.live.reset('upstream_gap', undefined);
    await r.answer(r.last, bars(9, 9 + MAX_CANDLE_LIMIT));
    expect(r.calls.at(-1)).toMatchObject({ kind: 'spliceBars', from: 9 });
    expect(r.held).toEqual(bars(0, 9 + MAX_CANDLE_LIMIT));
  });

  it('keeps every live bar that came while the refill was out, not only the newest', async () => {
    // The review's case: three bars, a gap at the third, two live bars, then an answer ending at
    // the third.
    const r = await rig().loaded(bars(0, 3));
    r.live.reset('upstream_gap', undefined);
    r.live.bar(bar(3), false);
    r.live.bar(bar(4), false);
    expect(r.held).toEqual(bars(0, 5));
    await r.answer(r.last, [bar(2)]);
    expect(r.held).toEqual(bars(0, 5));
    expect(r.state.phase).toBe('ready');
    expect(r.state.notices).toEqual([]);
  });

  it('keeps a live correction to a bar the refill’s answer also holds, and the bars after it', async () => {
    const r = await rig().loaded(bars(0, 3));
    r.live.reset('upstream_gap', undefined);
    const corrected = bar(2, { close: 500, volume: 40 });
    r.live.bar(corrected, false);
    r.live.bar(bar(3), false);
    r.live.bar(bar(4), false);
    await r.answer(r.last, [bar(2), bar(3, { close: 7 })]);
    expect(r.held).toEqual([...bars(0, 2), corrected, bar(3), bar(4)]);
  });

  it('takes the answer’s copy of a bar that traded more than the live one, a later account of it', async () => {
    const r = await rig().loaded(bars(0, 3));
    r.live.reset('upstream_gap', undefined);
    r.live.bar(bar(2, { close: 500, volume: 1 }), false);
    const final = bar(2, { close: 321, volume: 90 });
    await r.answer(r.last, [final, bar(3)]);
    expect(r.held).toEqual([...bars(0, 2), final, bar(3)]);
  });

  it('forgets the live bars of a refill that was started over: the new answer is fresher', async () => {
    const r = await rig().loaded(bars(0, 10));
    r.live.reset('revised', bar(8).openTime);
    r.live.bar(bar(9, { close: 1, volume: 50 }), false);
    r.live.reset('revised', bar(7).openTime);
    const answer = [bar(7), bar(8), bar(9, { close: 2, volume: 30 })];
    await r.answer(r.last, answer);
    expect(r.held).toEqual([...bars(0, 7), ...answer]);
  });

  it('leaves what is held alone when the refill answers no bars', async () => {
    const r = await rig().loaded(bars(0, 10));
    r.live.reset('upstream_gap', undefined);
    await r.answer(r.last, []);
    expect(r.calls).toEqual([]);
    expect(r.held).toEqual(bars(0, 10));
  });

  it('restarts the refill from the earlier start when a second gap comes while it is on its way', async () => {
    const r = await rig().loaded(bars(0, 10));
    r.live.reset('revised', bar(7).openTime);
    const first = r.last;
    expect(first.query.from).toBe(bar(7).openTime);
    r.live.reset('revised', bar(9).openTime);
    expect(first.signal.aborted).toBe(true);
    expect(r.requests).toHaveLength(3);
    expect(r.last.query.from).toBe(bar(7).openTime);
    // The later start is the same refill once more: a start before the earlier one moves it back.
    r.live.reset('revised', bar(5).openTime);
    expect(r.last.query.from).toBe(bar(5).openTime);
  });

  it('asks for every bar instead when a refill would start at or before the oldest held', async () => {
    const r = await rig().loaded(bars(5, 10));
    r.live.reset('revised', bar(5).openTime);
    expect(r.last.query.from).toBeUndefined();
    expect(r.last.query.limit).toBeUndefined();
  });
});

describe('SeriesFeed reloading every bar', () => {
  it('replaces the held bars with the answer and starts paging over', async () => {
    const r = await rig().loaded(bars(0, 5), true);
    r.live.reset('revised', undefined);
    expect(r.last.query).toEqual({ source: 'binance', symbol: 'BTCUSDT', timeframe: '1h' });
    await r.answer(r.last, bars(0, 3), false);
    expect(r.calls).toEqual([{ kind: 'setBars', bars: bars(0, 3) }]);
    // The history is not known to be exhausted any more.
    r.older();
    expect(r.last.query.before).toBe(bar(0).openTime);
  });

  it('keeps the held bars when the answer has no candles', async () => {
    const r = await rig().loaded(bars(0, 5));
    r.live.reset('revised', undefined);
    await r.answer(r.last, []);
    expect(r.calls).toEqual([]);
    expect(r.held).toEqual(bars(0, 5));
    expect(r.state.phase).toBe('ready');
  });

  it('stays empty when a market with no bars answers none after a gap', async () => {
    const r = await rig().loaded([]);
    r.live.reset('upstream_gap', undefined);
    expect(r.last.query.from).toBeUndefined();
    await r.answer(r.last, []);
    expect(r.calls).toEqual([]);
    expect(r.state.phase).toBe('empty');
  });

  it('keeps the live bars that arrive while it is on its way over its answer', async () => {
    const r = await rig().loaded(bars(0, 5));
    r.live.reset('revised', undefined);
    r.live.bar(bar(5), false);
    r.live.bar(bar(5, { close: 888 }), false);
    await r.answer(r.last, [...bars(0, 4), bar(4, { close: 777 })]);
    expect(r.held).toEqual([...bars(0, 4), bar(4, { close: 777 }), bar(5, { close: 888 })]);
  });

  it('keeps every live bar that came while it was out over an answer that ends before them', async () => {
    const r = await rig().loaded(bars(0, 5));
    r.live.reset('revised', undefined);
    r.live.bar(bar(5), false);
    r.live.bar(bar(6), false);
    r.live.bar(bar(7), false);
    await r.answer(r.last, bars(0, 5));
    expect(r.calls.at(-1)).toEqual({ kind: 'setBars', bars: bars(0, 8) });
    expect(r.held).toEqual(bars(0, 8));
  });
});

describe('SeriesFeed gap notices', () => {
  it('reloads everything on "Try again" when the full reload had failed', async () => {
    const r = await rig().loaded(bars(0, 5));
    r.live.reset('revised', undefined);
    await r.fail(r.last, 'Too slow.');
    expect(r.state.notices).toEqual([
      { kind: 'gap', message: 'The server can’t be reached. Check the connection and try again.' },
    ]);
    r.feed.retryNotice('gap');
    expect(r.state.notices).toEqual([]);
    expect(r.requests).toHaveLength(3);
    expect(r.last.query.from).toBeUndefined();
    await r.answer(r.last, bars(0, 7));
    expect(r.held).toEqual(bars(0, 7));
  });

  it('refills from the same start on "Try again" when the refill had failed', async () => {
    const r = await rig().loaded(bars(0, 10));
    r.live.reset('revised', bar(6).openTime);
    await r.fail(r.last);
    expect(r.state.notices.map((notice) => notice.kind)).toEqual(['gap']);
    r.feed.retryNotice('gap');
    expect(r.requests).toHaveLength(3);
    expect(r.last.query.from).toBe(bar(6).openTime);
    expect(r.last.query.limit).toBe(MAX_CANDLE_LIMIT);
  });

  it('does nothing for a notice that is not shown', async () => {
    const r = await rig().loaded(bars(0, 5));
    r.feed.retryNotice('gap');
    expect(r.requests).toHaveLength(1);
  });
});

describe('SeriesFeed live notice', () => {
  it('subscribes again and refills from the last bar on "Try again"', async () => {
    const r = await rig().loaded(bars(0, 5));
    r.live.error('forbidden' as never, 'The server refused.');
    expect(r.state.notices).toEqual([
      { kind: 'live', message: 'Something went wrong. Try again.' },
    ]);
    r.feed.retryNotice('live');
    expect(r.state.notices).toEqual([]);
    expect(r.subscriptions).toHaveLength(2);
    expect(r.last.query.from).toBe(bar(4).openTime);
  });
});

describe('SeriesFeed older history', () => {
  it('asks for nothing while loading, while empty and after failing', async () => {
    const loading = rig();
    loading.feed.start();
    loading.older();
    expect(loading.requests).toHaveLength(1);

    const empty = await rig().loaded([]);
    empty.older();
    expect(empty.requests).toHaveLength(1);

    const failed = rig();
    failed.feed.start();
    await failed.fail(failed.last);
    failed.older();
    expect(failed.requests).toHaveLength(1);
  });

  it('asks for nothing when the history is exhausted, and for the page before the oldest when not', async () => {
    const exhausted = await rig().loaded(bars(0, 5), true);
    exhausted.older();
    expect(exhausted.requests).toHaveLength(1);

    const open = await rig().loaded(bars(0, 5), false);
    open.older();
    expect(open.last.query).toEqual({
      source: 'binance',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      before: bar(0).openTime,
      limit: HISTORY_PAGE_SIZE,
    });
    await open.answer(open.last, bars(-3, 0));
    expect(open.calls).toEqual([{ kind: 'prependBars', bars: bars(-3, 0) }]);
    expect(open.held).toEqual(bars(-3, 5));
  });

  it('shows a notice when an older page fails, waits to try again, and clears it on the next success', async () => {
    const r = await rig().loaded(bars(0, 10), false);
    r.older();
    await r.fail(r.last, 'Rate limited.');
    expect(r.state.notices).toEqual([
      {
        kind: 'older',
        message: 'The server can’t be reached. Check the connection and try again.',
      },
    ]);
    // Scrolling again at once asks for nothing: the retry waits.
    r.older();
    expect(r.requests).toHaveLength(2);
    r.advance(HISTORY_RETRY_AFTER_MS);
    r.older();
    expect(r.requests).toHaveLength(3);
    // The notice stays until a page arrives.
    expect(r.state.notices).toHaveLength(1);
    await r.answer(r.last, bars(-4, 0));
    expect(r.state.notices).toEqual([]);
    expect(r.held).toEqual(bars(-4, 10));
  });

  it('asks at once on "Try again" for an older page', async () => {
    const r = await rig().loaded(bars(0, 10), false);
    r.older();
    await r.fail(r.last);
    r.feed.retryNotice('older');
    expect(r.requests).toHaveLength(3);
    expect(r.state.notices).toEqual([]);
  });
});
