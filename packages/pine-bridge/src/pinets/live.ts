// Ported from DegenView src/pine/runtime/execution.rs (`ExecutionController::update`,
// `rebuild`, `can_apply_incrementally`, `is_closed`) (GPL-3.0-only).
// What a run of one instance is (docs/pine-ts.md §4.h.1): nothing, an empty output, a rebuild, or
// an incremental update, decided from the feed's bars, the bars the instance last ran on, the
// clock and the visible range. Pure: the engine carries the state from one run to the next.
import type { VisibleRange } from '@md/protocol/pine';

/** The fields of a bar the decision compares (a feed's `Kline` has them all). */
export interface LiveBar {
  readonly openTime: number;
  readonly closeTime: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
}

/** What one instance keeps between runs. */
export interface LiveState {
  /** The bars it last ran on. */
  readonly bars: readonly LiveBar[];
  /** The open time of the bar it ran as forming (realtime, not closed), if any. */
  readonly live: number | null;
  /** The visible range of the last run (always `null` for a script that does not read it). */
  readonly visibleRange: VisibleRange;
  /** §4.f's `R`: the open times of the bars run as realtime since the last rebuild. */
  readonly realtime: ReadonlySet<number>;
}

/** An instance that has not run yet. */
export const INITIAL_LIVE_STATE: LiveState = {
  bars: [],
  live: null,
  visibleRange: null,
  realtime: new Set(),
};

export type LiveDecision =
  /** Same bars, same range, and no live bar has closed: nothing runs. */
  | { readonly kind: 'none' }
  /** The feed has no bars: the output is empty. */
  | { readonly kind: 'empty' }
  /** Everything runs again; `emit` holds the forming bar's index, if there is one. */
  | { readonly kind: 'rebuild'; readonly emit: ReadonlySet<number> }
  | {
      readonly kind: 'incremental';
      /** The forming bar ticked: same open time, still open. The one case `updateTail` covers. */
      readonly tick: boolean;
      /** Every bar this update runs is an unconfirmed realtime tick (no close, no new history). */
      readonly onlyTicks: boolean;
      /** The indexes of the bars this update runs as realtime: their alerts notify (§4.f). */
      readonly emit: ReadonlySet<number>;
      /** The open times of the bars this update runs again that ran live before (§4.f's `seen`). */
      readonly seen: ReadonlySet<number>;
    };

/** `is_closed`: a bar has closed once the clock reaches its close time. */
export function isClosed(bar: LiveBar, nowMs: number): boolean {
  return bar.closeTime <= nowMs;
}

function sameBar(a: LiveBar, b: LiveBar): boolean {
  return (
    a.openTime === b.openTime &&
    a.closeTime === b.closeTime &&
    a.open === b.open &&
    a.high === b.high &&
    a.low === b.low &&
    a.close === b.close &&
    a.volume === b.volume
  );
}

function sameBars(a: readonly LiveBar[], b: readonly LiveBar[], count: number): boolean {
  for (let i = 0; i < count; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x === undefined || y === undefined || !sameBar(x, y)) return false;
  }
  return true;
}

function sameRange(a: VisibleRange, b: VisibleRange): boolean {
  if (a === null || b === null) return a === b;
  return a[0] === b[0] && a[1] === b[1];
}

/**
 * `can_apply_incrementally`: the same bars before the last, and either the last bar replaced while
 * it is live, or exactly one bar appended after a last bar that was live or is unchanged.
 */
function canApplyIncrementally(state: LiveState, next: readonly LiveBar[]): boolean {
  const old = state.bars;
  const oldLast = old.at(-1);
  const newLast = next.at(-1);
  if (oldLast === undefined || newLast === undefined) return false;
  if (oldLast.openTime === newLast.openTime) {
    return (
      old.length === next.length &&
      sameBars(old, next, old.length - 1) &&
      state.live === oldLast.openTime
    );
  }
  const previous = next[next.length - 2];
  return (
    next.length === old.length + 1 &&
    sameBars(old, next, old.length - 1) &&
    previous !== undefined &&
    previous.openTime === oldLast.openTime &&
    (state.live === oldLast.openTime || sameBar(previous, oldLast))
  );
}

/** The run `bars` calls for, and the state the instance holds once it has run. */
export function decide(
  state: LiveState,
  bars: readonly LiveBar[],
  visibleRange: VisibleRange,
  nowMs: number,
): { readonly decision: LiveDecision; readonly next: LiveState } {
  const last = bars.at(-1);
  const liveBarHasClosed = state.live !== null && last !== undefined && isClosed(last, nowMs);
  if (
    state.bars.length === bars.length &&
    sameBars(state.bars, bars, bars.length) &&
    sameRange(state.visibleRange, visibleRange) &&
    !liveBarHasClosed
  ) {
    return { decision: { kind: 'none' }, next: state };
  }
  if (last === undefined) {
    return {
      decision: { kind: 'empty' },
      next: { bars: [], live: null, visibleRange, realtime: new Set() },
    };
  }

  const kept = [...bars];
  if (
    state.bars.length === 0 ||
    !sameRange(state.visibleRange, visibleRange) ||
    !canApplyIncrementally(state, bars)
  ) {
    const forming = !isClosed(last, nowMs);
    return {
      decision: { kind: 'rebuild', emit: new Set(forming ? [bars.length - 1] : []) },
      next: {
        bars: kept,
        live: forming ? last.openTime : null,
        visibleRange,
        realtime: new Set(forming ? [last.openTime] : []),
      },
    };
  }

  const oldLast = state.bars[state.bars.length - 1] as LiveBar;
  const realtime = new Set(state.realtime);
  if (oldLast.openTime === last.openTime) {
    const closes = isClosed(last, nowMs);
    return {
      decision: {
        kind: 'incremental',
        tick: !closes,
        onlyTicks: !closes,
        emit: new Set([bars.length - 1]),
        seen: new Set([last.openTime]),
      },
      next: { bars: kept, live: closes ? null : state.live, visibleRange, realtime },
    };
  }

  const emit = new Set<number>();
  const seen = new Set<number>();
  const oldWasLive = state.live === oldLast.openTime;
  if (oldWasLive) {
    emit.add(bars.length - 2);
    seen.add(oldLast.openTime);
  }
  const newIsLive = !isClosed(last, nowMs);
  if (newIsLive) {
    emit.add(bars.length - 1);
    realtime.add(last.openTime);
  }
  return {
    decision: {
      kind: 'incremental',
      tick: false,
      onlyTicks: !oldWasLive && newIsLive,
      emit,
      seen,
    },
    next: { bars: kept, live: newIsLive ? last.openTime : null, visibleRange, realtime },
  };
}
