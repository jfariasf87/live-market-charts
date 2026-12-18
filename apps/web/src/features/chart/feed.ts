// The data behind one chart of one market and timeframe: its history over REST, then its live bars
// over the socket, folded into the forming bar or opening the next; older pages as the view nears
// the oldest bar held; and a fetch again after the socket says bars were missed. The candles held
// are the market's own: a price-based chart type builds its bars from them inside the chart.
//
// Framework-free: the page hands it the chart, the REST call, the socket and a clock, and hears its
// state. Every answer that comes back after the feed moved on (another fetch began, the market
// changed, the page went) is dropped.

import type { ChartHandle } from '@md/chart/api';
import {
  INITIAL_OLDER_HISTORY,
  type OlderHistoryState,
  prependPage,
  stepOlderHistory,
} from '@md/core/market/history';
import { applyLive, replayLive } from '@md/core/market/live';
import { supportsOlderHistory } from '@md/core/market/natives';
import { nominalMs } from '@md/core/market/timeframe';
import type { Candle, EpochMs, MarketRef, Timeframe } from '@md/protocol/base';
import { type CandlesPage, type CandlesQuery, MAX_CANDLE_LIMIT } from '@md/protocol/market';
import type { SeriesResetReason } from '@md/protocol/ws';
import { isApiFailure } from '../../api/client.ts';
import { describeError, describeErrorCode, en, type Messages } from '../../i18n/index.ts';
import type { BarHandlers } from '../../ws/socket.ts';
import { barBlock, firstFrom } from './bars.ts';

/** What of the chart the feed drives. */
export type FeedChart = Pick<
  ChartHandle,
  'setMarket' | 'setBars' | 'spliceBars' | 'prependBars' | 'on'
>;

/** Candles from `GET /market/candles`. */
export type FetchCandles = (query: CandlesQuery, signal: AbortSignal) => Promise<CandlesPage>;

/** Follows a market's live bars; the function returned ends it (`LiveSocket.subscribeBars`). */
export type SubscribeBars = (
  market: MarketRef,
  timeframe: Timeframe,
  handlers: BarHandlers,
) => () => void;

/**
 * Where the chart's history is:
 *
 * - `loading`: the first page is on its way;
 * - `ready`: bars are held, live ones join them;
 * - `empty`: the market has no bars at this timeframe yet; the first live one makes it `ready`;
 * - `failed`: the history did not load (`problem` says why); `retry` starts over.
 */
export const FEED_PHASES = ['loading', 'ready', 'empty', 'failed'] as const;
export type FeedPhase = (typeof FEED_PHASES)[number];

/** Why the history did not load, written for the person. */
export interface FeedProblem {
  readonly title: string;
  readonly message: string;
}

/**
 * Something wrong while the chart shows, each with its own retry:
 *
 * - `live`: the subscription ended (the server refused it); no live bar comes;
 * - `gap`: the bars missed while the feed was down did not load;
 * - `older`: an older page did not load; scrolling back tries again after a wait.
 */
export const NOTICE_KINDS = ['live', 'gap', 'older'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export interface FeedNotice {
  readonly kind: NoticeKind;
  /** The failure in the server's or the client's words. */
  readonly message: string;
}

/** What the page shows of the feed. */
export interface FeedState {
  readonly phase: FeedPhase;
  readonly problem: FeedProblem | null;
  readonly notices: readonly FeedNotice[];
}

/** A feed before its first answer. */
export const LOADING: FeedState = { phase: 'loading', problem: null, notices: [] };

/** What a feed is made with. */
export interface FeedOptions {
  readonly market: MarketRef;
  readonly timeframe: Timeframe;
  readonly chart: FeedChart;
  readonly fetchCandles: FetchCandles;
  readonly subscribeBars: SubscribeBars;
  /** The wall clock, in epoch milliseconds. */
  readonly now: () => number;
  /** Hears every change of the state. */
  readonly onState: (state: FeedState) => void;
  /** The chart's bars changed: a frame's axes may be wider or narrower. */
  readonly onBars: () => void;
  /** Active message catalog reader; defaults to English. */
  readonly messages?: () => Messages;
}

/** What a failed request tells the person. */
function problemOf(error: unknown, m: Messages): FeedProblem {
  const message = describeError(error, m);
  if (!isApiFailure(error)) {
    return { title: m.chart.feedProblems.loadFailed, message };
  }
  if (error.kind === 'network') {
    return { title: m.chart.feedProblems.unreachable, message };
  }
  switch (error.code) {
    case 'unknown_market':
      return { title: m.chart.feedProblems.unknownMarket, message };
    case 'unsupported_timeframe':
      return { title: m.chart.feedProblems.unsupportedTimeframe, message };
    case 'provider_rate_limited':
      return { title: m.chart.feedProblems.rateLimited, message };
    case 'provider_region_blocked':
      return { title: m.chart.feedProblems.regionBlocked, message };
    case 'provider_missing_key':
      return { title: m.chart.feedProblems.missingKey, message };
    default:
      return { title: m.chart.feedProblems.loadFailed, message };
  }
}

function messageOf(error: unknown, m: Messages): string {
  return describeError(error, m);
}

/** A request in flight. */
interface InFlight {
  readonly controller: AbortController;
}

/** One chart's data. */
export class SeriesFeed {
  readonly #options: FeedOptions;
  /** The market's candles, oldest first, as the chart holds them. */
  #candles: Candle[] = [];
  #state: FeedState = LOADING;
  #older: OlderHistoryState = INITIAL_OLDER_HISTORY;
  /** No page is in yet: live bars wait in `#meanwhile` for the first, and are drawn with it. */
  #first = false;
  /**
   * The newest state of each live bar that came while the newest page or a refill was out, by open
   * time: laid over its answer (`replayLive`), so no bar the socket delivered meanwhile is lost.
   * Each request starts it afresh: the live bars from before it are no fresher than its answer.
   */
  readonly #meanwhile = new Map<EpochMs, Candle>();
  #unsubscribe: (() => void) | null = null;
  /** The first page, or every bar again (`reload`). */
  #load: InFlight | null = null;
  /** The bars from `from` on again, after a gap. */
  #refill: (InFlight & { readonly from: number }) | null = null;
  #olderRequest: InFlight | null = null;
  /** Where the failed fetch after a gap would have started; `null` for every bar. */
  #gapFrom: number | null = null;
  #stopListening: (() => void) | null = null;
  #disposed = false;

  constructor(options: FeedOptions) {
    this.#options = options;
  }

  get state(): FeedState {
    return this.#state;
  }

  /** Puts the market on the chart and starts loading it. */
  start(): void {
    const { chart, market, timeframe } = this.#options;
    chart.setMarket({ market, timeframe });
    this.#stopListening = chart.on('olderHistoryNeeded', () => this.#olderNeeded());
    this.#begin();
  }

  /** Starts over after the history failed. */
  retry(): void {
    if (this.#disposed || this.#state.phase !== 'failed') return;
    this.#begin();
  }

  /** Tries again what `kind`'s notice is about. */
  retryNotice(kind: NoticeKind): void {
    if (this.#disposed || !this.#state.notices.some((notice) => notice.kind === kind)) return;
    this.#dropNotice(kind);
    switch (kind) {
      case 'live':
        // Bars may have come and gone while it was stopped.
        this.#subscribe();
        this.#reset('upstream_gap', undefined);
        return;
      case 'gap':
        if (this.#gapFrom === null) this.#reload();
        else this.#refillFrom(this.#gapFrom);
        return;
      case 'older':
        this.#older = { ...this.#older, retryAtMs: null };
        this.#olderNeeded();
        return;
    }
  }

  /** Stops everything: the subscription, the requests, the chart's events. */
  dispose(): void {
    this.#disposed = true;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#stopListening?.();
    this.#stopListening = null;
    this.#load?.controller.abort();
    this.#refill?.controller.abort();
    this.#olderRequest?.controller.abort();
    this.#load = null;
    this.#refill = null;
    this.#olderRequest = null;
  }

  // MARK: The first page

  #begin(): void {
    this.#candles = [];
    this.#older = INITIAL_OLDER_HISTORY;
    this.#first = true;
    this.#setState(LOADING);
    // Subscribed first, so no bar falls between the page and the stream.
    this.#subscribe();
    this.#fetchNewest(true);
  }

  #subscribe(): void {
    const { market, timeframe, subscribeBars } = this.#options;
    this.#unsubscribe?.();
    this.#unsubscribe = subscribeBars(market, timeframe, {
      bar: (candle) => this.#bar(candle),
      reset: (reason, since) => this.#reset(reason, since),
      error: (code) => {
        // The socket has dropped it already.
        this.#unsubscribe = null;
        this.#addNotice({ kind: 'live', message: describeErrorCode(code, this.#messages()) });
      },
    });
  }

  /** The newest page: the first (`first`), or every bar again. */
  #fetchNewest(first: boolean): void {
    const { market, timeframe } = this.#options;
    this.#load?.controller.abort();
    const request = { controller: new AbortController() };
    this.#load = request;
    // The live bars from before it are no fresher than its answer.
    this.#meanwhile.clear();
    this.#options
      .fetchCandles(
        { source: market.source, symbol: market.symbol, timeframe },
        request.controller.signal,
      )
      .then(
        (page) => {
          if (this.#disposed || this.#load !== request) return;
          this.#load = null;
          if (first) this.#arrived(page);
          else this.#replaced(page);
        },
        (error: unknown) => {
          if (this.#disposed || this.#load !== request) return;
          this.#load = null;
          if (first) this.#failed(error);
          else this.#gapFailed(null, error);
        },
      );
  }

  #arrived(page: CandlesPage): void {
    const candles = replayLive(page.candles, this.#meanwhile);
    this.#first = false;
    this.#candles = candles;
    this.#older = this.#historyOf(page);
    // The chart asks for older bars as the first ones arrive: the state is set before it does.
    this.#setPhase(candles.length === 0 ? 'empty' : 'ready');
    this.#options.chart.setBars(barBlock(candles));
    this.#options.onBars();
  }

  #failed(error: unknown): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#setState({ phase: 'failed', problem: problemOf(error, this.#messages()), notices: [] });
  }

  /** What is known of the history behind a newest page. */
  #historyOf(page: CandlesPage): OlderHistoryState {
    return page.historyExhausted
      ? { ...INITIAL_OLDER_HISTORY, exhausted: true }
      : INITIAL_OLDER_HISTORY;
  }

  // MARK: Live bars

  #bar(candle: Candle): void {
    if (this.#first) {
      this.#meanwhile.set(candle.openTime, { ...candle });
      return;
    }
    if (this.#state.phase === 'failed') return;
    if (this.#load !== null || this.#refill !== null) {
      this.#meanwhile.set(candle.openTime, { ...candle });
    }
    const held = this.#candles.length;
    if (!applyLive(this.#candles, candle)) return;
    const grew = this.#candles.length > held;
    if (this.#state.phase === 'empty') this.#setPhase('ready');
    this.#options.chart.spliceBars(grew ? held : held - 1, barBlock([candle]));
    this.#options.onBars();
  }

  /**
   * The bars from `since` on may be wrong. Without `since`, a gap (the socket was down) means the
   * bars after the last one held, and a revision means all of them.
   */
  #reset(reason: SeriesResetReason, since: number | undefined): void {
    if (this.#state.phase === 'failed') return;
    if (this.#first) {
      // The first page is still out, and may be from before the gap: ask again.
      this.#fetchNewest(true);
      return;
    }
    const from = since ?? (reason === 'upstream_gap' ? this.#candles.at(-1)?.openTime : undefined);
    if (from === undefined) this.#reload();
    else this.#refillFrom(from);
  }

  /** Every bar again: the older pages held go, and paging starts over. */
  #reload(): void {
    this.#refill?.controller.abort();
    this.#refill = null;
    this.#fetchNewest(false);
  }

  #replaced(page: CandlesPage): void {
    // An empty answer replaces nothing: what is held stays, the live bars with it.
    if (page.candles.length === 0) return;
    this.#olderRequest?.controller.abort();
    this.#olderRequest = null;
    this.#candles = replayLive(page.candles, this.#meanwhile);
    this.#older = this.#historyOf(page);
    this.#setPhase('ready');
    this.#options.chart.setBars(barBlock(this.#candles));
    this.#options.onBars();
  }

  /** The bars from `from` on again, replacing what is held from there. */
  #refillFrom(from: number): void {
    const start = Math.min(from, this.#refill?.from ?? from);
    const oldest = this.#candles[0]?.openTime;
    // Every bar is being fetched again, from before the gap: it is asked for again instead.
    if (this.#load !== null || oldest === undefined || start <= oldest) {
      this.#reload();
      return;
    }
    this.#refill?.controller.abort();
    const { market, timeframe, now } = this.#options;
    const startedAt = now();
    const request = { controller: new AbortController(), from: start };
    this.#refill = request;
    // The live bars from before it are no fresher than its answer.
    this.#meanwhile.clear();
    this.#options
      .fetchCandles(
        {
          source: market.source,
          symbol: market.symbol,
          timeframe,
          from: start,
          // Past the forming bar: the range ends before `to`.
          to: Math.max(startedAt, start) + nominalMs(timeframe),
          limit: MAX_CANDLE_LIMIT,
        },
        request.controller.signal,
      )
      .then(
        (page) => {
          if (this.#disposed || this.#refill !== request) return;
          this.#refill = null;
          this.#refilled(start, page);
        },
        (error: unknown) => {
          if (this.#disposed || this.#refill !== request) return;
          this.#refill = null;
          this.#gapFailed(start, error);
        },
      );
  }

  #refilled(from: number, page: CandlesPage): void {
    const fetched = page.candles;
    const first = fetched[0];
    // Nothing from there on: what is held stays, the live bars with it.
    if (first === undefined) return;
    if (fetched.length >= MAX_CANDLE_LIMIT && first.openTime > from) {
      // The gap is longer than a page: the answer does not meet what is held. Older bars go.
      this.#olderRequest?.controller.abort();
      this.#olderRequest = null;
      this.#candles = replayLive(fetched, this.#meanwhile);
      this.#older = INITIAL_OLDER_HISTORY;
      this.#options.chart.setBars(barBlock(this.#candles));
      this.#options.onBars();
      return;
    }
    const kept = firstFrom(this.#candles, from);
    const tail = replayLive(fetched, this.#meanwhile);
    this.#candles = [...this.#candles.slice(0, kept), ...tail];
    this.#options.chart.spliceBars(kept, barBlock(tail));
    this.#options.onBars();
  }

  #gapFailed(from: number | null, error: unknown): void {
    this.#gapFrom = from;
    this.#addNotice({ kind: 'gap', message: messageOf(error, this.#messages()) });
  }

  // MARK: Older history

  /** The chart is near its oldest bar, or its first bars arrived. */
  #olderNeeded(): void {
    if (this.#state.phase !== 'ready' || this.#first) return;
    const { market, timeframe, now } = this.#options;
    const step = stepOlderHistory(this.#older, {
      type: 'tick',
      nowMs: now(),
      context: {
        supported: supportsOlderHistory(market.source, timeframe),
        nearOldest: true,
        heldCount: this.#candles.length,
        oldestOpenTime: this.#candles[0]?.openTime ?? null,
      },
    });
    this.#older = step.state;
    if (step.request === null) return;
    const request = { controller: new AbortController() };
    this.#olderRequest = request;
    this.#options
      .fetchCandles(
        {
          source: market.source,
          symbol: market.symbol,
          timeframe,
          before: step.request.before,
          limit: step.request.limit,
        },
        request.controller.signal,
      )
      .then(
        (page) => {
          if (this.#disposed || this.#olderRequest !== request) return;
          this.#olderRequest = null;
          this.#olderArrived(page);
        },
        (error: unknown) => {
          if (this.#disposed || this.#olderRequest !== request) return;
          this.#olderRequest = null;
          this.#older = stepOlderHistory(this.#older, { type: 'failed', nowMs: now() }).state;
          this.#addNotice({ kind: 'older', message: messageOf(error, this.#messages()) });
        },
      );
  }

  #olderArrived(page: CandlesPage): void {
    const { candles, added } = prependPage(this.#candles, page.candles);
    this.#older = stepOlderHistory(this.#older, {
      type: 'arrived',
      added,
      historyExhausted: page.historyExhausted,
    }).state;
    this.#candles = candles;
    this.#dropNotice('older');
    if (added === 0) return;
    this.#options.chart.prependBars(barBlock(candles.slice(0, added)));
    this.#options.onBars();
  }

  // MARK: State

  #messages(): Messages {
    return this.#options.messages?.() ?? en;
  }

  #setState(state: FeedState): void {
    this.#state = state;
    this.#options.onState(state);
  }

  #setPhase(phase: FeedPhase): void {
    if (this.#state.phase === phase) return;
    this.#setState({ ...this.#state, phase, problem: null });
  }

  #addNotice(notice: FeedNotice): void {
    const others = this.#state.notices.filter((held) => held.kind !== notice.kind);
    this.#setState({ ...this.#state, notices: [...others, notice] });
  }

  #dropNotice(kind: NoticeKind): void {
    if (!this.#state.notices.some((notice) => notice.kind === kind)) return;
    this.#setState({
      ...this.#state,
      notices: this.#state.notices.filter((notice) => notice.kind !== kind),
    });
  }
}
