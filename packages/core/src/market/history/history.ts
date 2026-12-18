// Ported from DegenView src/model/market/history/mod.rs (GPL-3.0-only).
// Older candles for a chart or series that is scrolled back toward the start of what it holds.
//
// A refresh brings the newest candles; scrolling back asks the provider for the page before the
// oldest one held. The rules here are pure: when to ask, how long to wait after a failure, and how
// pages and refreshes merge without a candle twice or out of order. The caller owns the request
// and the clock.
import type { Candle, EpochMs } from '@md/protocol/base';
import type { CandlesPage } from '@md/protocol/market';

/** Candles asked for at once (DegenView's `history::PAGE`). */
export const HISTORY_PAGE_SIZE = 1_000;
/** The most candles a chart keeps; paging stops there rather than growing without bound. */
export const MAX_HISTORY_CANDLES = 100_000;
/** How long a failed request waits before the next one: scrolling must not hammer a provider. */
export const HISTORY_RETRY_AFTER_MS = 15_000;

/** What a chart or series knows about the history behind its oldest candle (`OlderHistory`). */
export interface OlderHistoryState {
  /** A page has been merged: refreshes must keep what they did not bring back. */
  readonly loaded: boolean;
  /** The provider has nothing older. */
  readonly exhausted: boolean;
  /** A page request is currently in flight. */
  readonly inFlight: boolean;
  /** Earliest timestamp at which a retry may start after a failure, or `null`. */
  readonly retryAtMs: EpochMs | null;
}

/** Initial state for a newly loaded or reset series (`OlderHistory::default()`). */
export const INITIAL_OLDER_HISTORY: OlderHistoryState = Object.freeze({
  loaded: false,
  exhausted: false,
  inFlight: false,
  retryAtMs: null,
});

/** What the state machine reads from the series to decide whether to ask for another page. */
export interface OlderHistoryContext {
  /** Whether the provider can serve older history for this timeframe (`supportsOlderHistory`). */
  readonly supported: boolean;
  /** Whether the view is near the oldest candle held. */
  readonly nearOldest: boolean;
  /** How many candles are currently held. */
  readonly heldCount: number;
  /** Open time of the oldest candle held (`pageEnd`), or `null` when no candles are held. */
  readonly oldestOpenTime: EpochMs | null;
  /**
   * Whether the first page is fetched ahead of the user while untouched (DegenView's default:
   * `true`). Set `false` to page only when `nearOldest` is `true`.
   */
  readonly prefetchFirst?: boolean;
}

/** A request for the next older page of a series (`before` and `limit`, matching `CandlesQuery`). */
export interface OlderPageRequest {
  /** Fetch candles that open strictly before this timestamp. */
  readonly before: EpochMs;
  /** Maximum candles to ask for (`HISTORY_PAGE_SIZE`). */
  readonly limit: number;
}

/** Input event for the pure paging state machine (`stepOlderHistory`). */
export type OlderHistoryEvent =
  | {
      readonly type: 'tick';
      readonly nowMs: EpochMs;
      readonly context: OlderHistoryContext;
    }
  | {
      readonly type: 'arrived';
      readonly added: number;
      /** Also mark history exhausted when the provider reported it (`CandlesPage.historyExhausted`). */
      readonly historyExhausted?: boolean;
      readonly nowMs?: EpochMs;
      readonly context?: OlderHistoryContext;
    }
  | {
      readonly type: 'failed';
      readonly nowMs: EpochMs;
    }
  | { readonly type: 'abandoned' }
  | { readonly type: 'reset' };

/** Next state and optional request returned by `stepOlderHistory`. */
export interface OlderHistoryStep {
  readonly state: OlderHistoryState;
  readonly request: OlderPageRequest | null;
}

/**
 * Whether the chart should ask for a page now: the view is near the oldest candle held and nothing
 * else is in the way.
 */
export function shouldRequestOlder(
  state: OlderHistoryState,
  supported: boolean,
  nearOldest: boolean,
  held: number,
  nowMs: EpochMs,
): boolean {
  return (
    supported &&
    nearOldest &&
    !state.exhausted &&
    !state.inFlight &&
    held < MAX_HISTORY_CANDLES &&
    (state.retryAtMs === null || nowMs >= state.retryAtMs)
  );
}

/**
 * Whether nothing has been asked of the provider yet for the candles held: the first page is worth
 * fetching ahead of the user, so scrolling back finds it already there.
 */
export function isUntouched(state: OlderHistoryState): boolean {
  return !state.loaded && !state.exhausted && !state.inFlight && state.retryAtMs === null;
}

/** Whether a request is currently in flight (`OlderHistory::is_loading`). */
export function isLoadingOlder(state: OlderHistoryState): boolean {
  return state.inFlight;
}

/**
 * Whether a refresh must keep the older candles it did not bring back: a page is held, or one is on
 * its way. The page ends before the oldest candle held when it was asked for, so a refresh that
 * dropped that candle in the meantime would leave a hole.
 */
export function keepsOlder(state: OlderHistoryState): boolean {
  return state.loaded || state.inFlight;
}

/** Marks a page request as started (`OlderHistory::started`). */
export function olderRequestStarted(state: OlderHistoryState): OlderHistoryState {
  return { ...state, inFlight: true };
}

/**
 * A page arrived (`OlderHistory::arrived`). An empty one (`added === 0`) or a page marked
 * `historyExhausted` is the start of the provider's history.
 */
export function olderPageArrived(
  state: OlderHistoryState,
  added: number,
  historyExhausted = false,
): OlderHistoryState {
  return {
    loaded: state.loaded || added > 0,
    exhausted: state.exhausted || added === 0 || historyExhausted,
    inFlight: false,
    retryAtMs: null,
  };
}

/** Marks a page request as failed at `nowMs`, backing off for `HISTORY_RETRY_AFTER_MS`. */
export function olderRequestFailed(state: OlderHistoryState, nowMs: EpochMs): OlderHistoryState {
  return {
    ...state,
    inFlight: false,
    retryAtMs: nowMs + HISTORY_RETRY_AFTER_MS,
  };
}

/** A request was dropped (the market or timeframe changed under it). */
export function olderRequestAbandoned(state: OlderHistoryState): OlderHistoryState {
  return { ...state, inFlight: false };
}

function maybeStartRequest(
  state: OlderHistoryState,
  context: OlderHistoryContext,
  nowMs: EpochMs,
): OlderHistoryStep {
  const near = context.nearOldest || ((context.prefetchFirst ?? true) && isUntouched(state));
  if (
    context.oldestOpenTime === null ||
    !shouldRequestOlder(state, context.supported, near, context.heldCount, nowMs)
  ) {
    return { state, request: null };
  }
  return {
    state: olderRequestStarted(state),
    request: {
      before: context.oldestOpenTime,
      limit: HISTORY_PAGE_SIZE,
    },
  };
}

/**
 * Advances the older-history paging state machine by one event, returning the next state and the
 * next page request to issue (if any). At most one request is ever in flight per series.
 */
export function stepOlderHistory(
  state: OlderHistoryState,
  event: OlderHistoryEvent,
): OlderHistoryStep {
  switch (event.type) {
    case 'tick':
      return maybeStartRequest(state, event.context, event.nowMs);
    case 'arrived': {
      if (!state.inFlight) return { state, request: null };
      const next = olderPageArrived(state, event.added, event.historyExhausted ?? false);
      if (event.context !== undefined && event.nowMs !== undefined) {
        return maybeStartRequest(next, event.context, event.nowMs);
      }
      return { state: next, request: null };
    }
    case 'failed':
      if (!state.inFlight) return { state, request: null };
      return { state: olderRequestFailed(state, event.nowMs), request: null };
    case 'abandoned':
      if (!state.inFlight) return { state, request: null };
      return { state: olderRequestAbandoned(state), request: null };
    case 'reset':
      return { state: INITIAL_OLDER_HISTORY, request: null };
  }
}

/** The open time before which a page is wanted: the oldest candle held (`history::page_end`). */
export function pageEnd(held: readonly Candle[]): EpochMs | null {
  return held[0]?.openTime ?? null;
}

/**
 * Puts `page` in front of `held`, dropping what `held` already has and anything out of order.
 * Returns the merged candles and how many were added. Neither input array is mutated.
 */
export function prependPage(
  held: readonly Candle[],
  page: readonly Candle[],
): { readonly candles: Candle[]; readonly added: number } {
  const oldest = pageEnd(held);
  if (oldest === null) {
    const candles = page.map((candle) => ({ ...candle }));
    return { candles, added: candles.length };
  }
  const sorted = page.map((candle) => ({ ...candle })).sort((a, b) => a.openTime - b.openTime);
  const kept: Candle[] = [];
  for (const candle of sorted) {
    if (candle.openTime >= oldest) break;
    const prev = kept.at(-1);
    if (prev === undefined || prev.openTime !== candle.openTime) {
      kept.push(candle);
    }
  }
  if (kept.length === 0) {
    return { candles: held.map((candle) => ({ ...candle })), added: 0 };
  }
  return {
    candles: [...kept, ...held.map((candle) => ({ ...candle }))],
    added: kept.length,
  };
}

/**
 * Applies a protocol `CandlesPage` to `state` and `held`: prepends the page's candles and updates
 * `state` with both `added` and `page.historyExhausted`. Ignored when no request is in flight.
 */
export function applyOlderPage(
  state: OlderHistoryState,
  held: readonly Candle[],
  page: CandlesPage,
): { readonly state: OlderHistoryState; readonly candles: Candle[]; readonly added: number } {
  if (!state.inFlight) {
    return { state, candles: held.map((candle) => ({ ...candle })), added: 0 };
  }
  const { candles, added } = prependPage(held, page.candles);
  return {
    state: olderPageArrived(state, added, page.historyExhausted),
    candles,
    added,
  };
}

/** First index in ascending `candles` whose `openTime >= threshold` (`slice::partition_point`). */
function lowerBoundOpenTime(candles: readonly Candle[], threshold: EpochMs): number {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = lo + ((hi - lo) >>> 1);
    const bar = candles[mid];
    if (bar !== undefined && bar.openTime < threshold) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * What a refresh leaves on the chart: the candles it brought, with the older ones the chart
 * already held in front. Without loaded history the refresh simply replaces them. Bounded to at
 * most `MAX_HISTORY_CANDLES`, keeping the newest candles.
 */
export function withOlder(
  held: readonly Candle[],
  fresh: readonly Candle[],
  keepOlder: boolean,
): Candle[] {
  const first = fresh[0]?.openTime;
  if (first === undefined || !keepOlder) {
    return fresh.map((candle) => ({ ...candle }));
  }
  const older = lowerBoundOpenTime(held, first);
  if (older === 0) {
    return fresh.map((candle) => ({ ...candle }));
  }
  const total = older + fresh.length;
  const skip = total > MAX_HISTORY_CANDLES ? total - MAX_HISTORY_CANDLES : 0;
  const merged: Candle[] = [];
  for (let i = skip; i < older; i += 1) {
    const bar = held[i];
    if (bar !== undefined) merged.push({ ...bar });
  }
  const freshStart = skip > older ? skip - older : 0;
  for (let i = freshStart; i < fresh.length; i += 1) {
    const bar = fresh[i];
    if (bar !== undefined) merged.push({ ...bar });
  }
  return merged;
}
