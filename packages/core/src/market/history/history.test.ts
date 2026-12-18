// Ported from DegenView src/model/market/history/tests.rs (GPL-3.0-only).
import type { Candle, EpochMs } from '@md/protocol/base';
import type { CandlesPage } from '@md/protocol/market';
import { fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import {
  applyOlderPage,
  HISTORY_PAGE_SIZE,
  HISTORY_RETRY_AFTER_MS,
  INITIAL_OLDER_HISTORY,
  isLoadingOlder,
  isUntouched,
  keepsOlder,
  MAX_HISTORY_CANDLES,
  type OlderHistoryContext,
  type OlderHistoryState,
  olderPageArrived,
  olderRequestAbandoned,
  olderRequestFailed,
  olderRequestStarted,
  pageEnd,
  prependPage,
  shouldRequestOlder,
  stepOlderHistory,
  withOlder,
} from './index.ts';

const HOUR_MS = 3_600_000;

function bars(startHour: number, endHour: number): Candle[] {
  const out: Candle[] = [];
  for (let hour = startHour; hour < endHour; hour += 1) {
    out.push({
      openTime: hour * HOUR_MS,
      closeTime: (hour + 1) * HOUR_MS - 1,
      open: 1.0,
      high: 2.0,
      low: 0.5,
      close: 1.5,
      volume: 1.0,
    });
  }
  return out;
}

function times(candles: readonly Candle[]): number[] {
  return candles.map((bar) => bar.openTime / HOUR_MS);
}

function range(start: number, end: number): number[] {
  return Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i);
}

describe('history (DegenView port)', () => {
  it('a_page_is_asked_for_only_near_the_oldest_candle', () => {
    const history = INITIAL_OLDER_HISTORY;
    const now = 1_000_000;
    expect(shouldRequestOlder(history, true, true, 500, now)).toBe(true);
    expect(shouldRequestOlder(history, true, false, 500, now)).toBe(false);
    expect(
      shouldRequestOlder(history, false, true, 500, now),
      'a provider that cannot serve a range is never asked',
    ).toBe(false);
  });

  it('the_first_page_is_fetched_ahead_of_the_user_once', () => {
    let history = INITIAL_OLDER_HISTORY;
    const now = 1_000_000;
    expect(isUntouched(history)).toBe(true);
    expect(shouldRequestOlder(history, true, isUntouched(history), 500, now)).toBe(true);
    history = olderRequestStarted(history);
    expect(isUntouched(history), 'while a page is out').toBe(false);
    history = olderPageArrived(history, 40);
    expect(isUntouched(history), 'once a page is held').toBe(false);

    let failing = INITIAL_OLDER_HISTORY;
    failing = olderRequestStarted(failing);
    failing = olderRequestFailed(failing, now);
    expect(isUntouched(failing), 'a failure waits for the user to get there').toBe(false);

    let empty = INITIAL_OLDER_HISTORY;
    empty = olderRequestStarted(empty);
    empty = olderPageArrived(empty, 0);
    expect(isUntouched(empty), 'nothing older exists').toBe(false);
  });

  it('only_one_request_is_out_at_a_time', () => {
    let history = INITIAL_OLDER_HISTORY;
    const now = 1_000_000;
    history = olderRequestStarted(history);
    expect(isLoadingOlder(history)).toBe(true);
    expect(shouldRequestOlder(history, true, true, 500, now)).toBe(false);
    history = olderPageArrived(history, 10);
    expect(shouldRequestOlder(history, true, true, 510, now)).toBe(true);
  });

  it('an_empty_page_is_the_start_of_history', () => {
    let history = INITIAL_OLDER_HISTORY;
    history = olderRequestStarted(history);
    history = olderPageArrived(history, 0);
    expect(shouldRequestOlder(history, true, true, 500, 1_000_000)).toBe(false);
    expect(keepsOlder(history), 'nothing was added to keep').toBe(false);
  });

  it('a_failure_waits_before_the_next_try', () => {
    let history = INITIAL_OLDER_HISTORY;
    const now = 1_000_000;
    history = olderRequestStarted(history);
    history = olderRequestFailed(history, now);
    expect(shouldRequestOlder(history, true, true, 500, now)).toBe(false);
    expect(shouldRequestOlder(history, true, true, 500, now + HISTORY_RETRY_AFTER_MS / 2)).toBe(
      false,
    );
    expect(shouldRequestOlder(history, true, true, 500, now + HISTORY_RETRY_AFTER_MS)).toBe(true);
  });

  it('a_dropped_request_can_be_made_again_at_once', () => {
    let history = INITIAL_OLDER_HISTORY;
    history = olderRequestStarted(history);
    history = olderRequestAbandoned(history);
    expect(shouldRequestOlder(history, true, true, 500, 1_000_000)).toBe(true);
  });

  it('paging_stops_at_the_most_a_chart_keeps', () => {
    const history = INITIAL_OLDER_HISTORY;
    expect(shouldRequestOlder(history, true, true, MAX_HISTORY_CANDLES, 1_000_000)).toBe(false);
  });

  it('a_page_goes_in_front_in_order_without_a_repeated_candle', () => {
    const held = bars(100, 120);
    const page = bars(90, 101).reverse();
    const { candles, added } = prependPage(held, page);
    expect(added, 'the candle both have is kept once').toBe(10);
    expect(times(candles)).toEqual(range(90, 120));
  });

  it('a_page_of_nothing_new_changes_nothing', () => {
    let held = bars(100, 120);
    const dup = prependPage(held, bars(105, 110));
    expect(dup.added).toBe(0);
    held = dup.candles;
    const empty = prependPage(held, []);
    expect(empty.added).toBe(0);
    held = empty.candles;
    expect(times(held)).toEqual(range(100, 120));
  });

  it('a_refresh_keeps_the_older_candles_it_did_not_bring', () => {
    const held = bars(50, 120);
    const fresh = bars(80, 125);
    const merged = withOlder(held, fresh, true);
    expect(times(merged)).toEqual(range(50, 125));
  });

  it('a_refresh_replaces_everything_while_no_history_was_loaded', () => {
    const held = bars(50, 120);
    const merged = withOlder(held, bars(80, 125), false);
    expect(times(merged)).toEqual(range(80, 125));
  });

  it('a_refresh_with_nothing_is_nothing', () => {
    expect(withOlder(bars(0, 10), [], true)).toEqual([]);
  });

  it('kept_history_is_bounded', () => {
    const held = bars(0, MAX_HISTORY_CANDLES + 50);
    const fresh = bars(MAX_HISTORY_CANDLES + 40, MAX_HISTORY_CANDLES + 60);
    const merged = withOlder(held, fresh, true);
    expect(merged).toHaveLength(MAX_HISTORY_CANDLES);
    expect(merged.at(-1)?.openTime, 'the newest candles are the ones that stay').toBe(
      (MAX_HISTORY_CANDLES + 59) * HOUR_MS,
    );
  });

  it('a_refresh_during_the_first_page_does_not_drop_the_bar_the_page_ends_before', () => {
    let history = INITIAL_OLDER_HISTORY;
    let held = bars(10, 20);
    const end = pageEnd(held);
    expect(end).not.toBeNull();
    if (end === null) return;
    history = olderRequestStarted(history);
    expect(keepsOlder(history), 'a page is on its way').toBe(true);

    // A bar opened while the page was out: the refresh brings the newest ten, 11..21.
    held = withOlder(held, bars(11, 21), keepsOlder(history));
    expect(times(held)).toEqual(range(10, 21));

    // The page was asked for with the old end and stops before hour 10.
    const page = bars(5, 10).filter((b) => b.openTime < end);
    const prepended = prependPage(held, page);
    held = prepended.candles;
    history = olderPageArrived(history, prepended.added);
    expect(times(held), 'hour 10 is still there').toEqual(range(5, 21));
  });

  it('a_refresh_replaces_the_candles_when_nothing_is_loaded_or_on_its_way', () => {
    let history = INITIAL_OLDER_HISTORY;
    expect(keepsOlder(history)).toBe(false);
    history = olderRequestStarted(history);
    history = olderRequestFailed(history, 1_000_000);
    expect(keepsOlder(history)).toBe(false);
  });
});

describe('history state machine', () => {
  const baseContext: OlderHistoryContext = {
    supported: true,
    nearOldest: false,
    heldCount: 500,
    oldestOpenTime: 100 * HOUR_MS,
  };

  it('prefetches the first page once, then waits for nearOldest, backs off on failure and stops on exhaustion', () => {
    // Untouched series prefetches even when nearOldest is false.
    const step1 = stepOlderHistory(INITIAL_OLDER_HISTORY, {
      type: 'tick',
      nowMs: 10_000,
      context: baseContext,
    });
    expect(step1.request).toEqual({ before: 100 * HOUR_MS, limit: HISTORY_PAGE_SIZE });
    expect(step1.state.inFlight).toBe(true);

    // Second tick while in flight issues nothing.
    const step2 = stepOlderHistory(step1.state, {
      type: 'tick',
      nowMs: 11_000,
      context: { ...baseContext, nearOldest: true },
    });
    expect(step2.request).toBeNull();
    expect(step2.state).toEqual(step1.state);

    // Page arrives; now not untouched, so nearOldest=false issues nothing.
    const step3 = stepOlderHistory(step2.state, {
      type: 'arrived',
      added: 200,
      nowMs: 12_000,
      context: { ...baseContext, heldCount: 700, oldestOpenTime: 80 * HOUR_MS },
    });
    expect(step3.request).toBeNull();
    expect(step3.state.loaded).toBe(true);
    expect(step3.state.inFlight).toBe(false);

    // Scrolling near oldest starts the next page.
    const step4 = stepOlderHistory(step3.state, {
      type: 'tick',
      nowMs: 13_000,
      context: { ...baseContext, nearOldest: true, heldCount: 700, oldestOpenTime: 80 * HOUR_MS },
    });
    expect(step4.request).toEqual({ before: 80 * HOUR_MS, limit: HISTORY_PAGE_SIZE });

    // Failure backs off for 15 s.
    const step5 = stepOlderHistory(step4.state, { type: 'failed', nowMs: 14_000 });
    expect(step5.request).toBeNull();
    expect(step5.state.retryAtMs).toBe(14_000 + HISTORY_RETRY_AFTER_MS);

    const tooSoon = stepOlderHistory(step5.state, {
      type: 'tick',
      nowMs: 14_000 + HISTORY_RETRY_AFTER_MS - 1,
      context: { ...baseContext, nearOldest: true, heldCount: 700, oldestOpenTime: 80 * HOUR_MS },
    });
    expect(tooSoon.request).toBeNull();

    const retry = stepOlderHistory(step5.state, {
      type: 'tick',
      nowMs: 14_000 + HISTORY_RETRY_AFTER_MS,
      context: { ...baseContext, nearOldest: true, heldCount: 700, oldestOpenTime: 80 * HOUR_MS },
    });
    expect(retry.request).toEqual({ before: 80 * HOUR_MS, limit: HISTORY_PAGE_SIZE });

    // Empty page marks exhaustion; reset clears it.
    const exhausted = stepOlderHistory(retry.state, { type: 'arrived', added: 0 });
    expect(exhausted.state.exhausted).toBe(true);
    expect(
      stepOlderHistory(exhausted.state, {
        type: 'tick',
        nowMs: 99_999,
        context: { ...baseContext, nearOldest: true },
      }).request,
    ).toBeNull();

    const reset = stepOlderHistory(exhausted.state, { type: 'reset' });
    expect(reset.state).toEqual(INITIAL_OLDER_HISTORY);
    expect(reset.request).toBeNull();
  });

  it('applyOlderPage merges a protocol CandlesPage and respects historyExhausted even when candles were added', () => {
    const held = bars(100, 110);
    const inFlight = olderRequestStarted(INITIAL_OLDER_HISTORY);
    const page: CandlesPage = {
      candles: bars(90, 100),
      historyExhausted: true,
      oldestCompleteOpenTime: 90 * HOUR_MS,
    };
    const applied = applyOlderPage(inFlight, held, page);
    expect(applied.added).toBe(10);
    expect(times(applied.candles)).toEqual(range(90, 110));
    expect(applied.state.loaded).toBe(true);
    expect(applied.state.exhausted).toBe(true);
    expect(applied.state.inFlight).toBe(false);
    expect(keepsOlder(applied.state)).toBe(true);

    // Stray page when nothing is in flight is ignored.
    const stray = applyOlderPage(INITIAL_OLDER_HISTORY, held, page);
    expect(stray.added).toBe(0);
    expect(stray.state).toEqual(INITIAL_OLDER_HISTORY);
    expect(stray.candles).toEqual(held);
  });
});

describe('history properties', () => {
  type Action =
    | {
        readonly type: 'tick';
        readonly dtMs: number;
        readonly supported: boolean;
        readonly nearOldest: boolean;
        readonly heldCount: number;
        readonly hasCandles: boolean;
        readonly prefetchFirst: boolean;
      }
    | {
        readonly type: 'arrived';
        readonly dtMs: number;
        readonly added: number;
        readonly historyExhausted: boolean;
        readonly withContext: boolean;
        readonly supported: boolean;
        readonly nearOldest: boolean;
        readonly heldCount: number;
      }
    | { readonly type: 'failed'; readonly dtMs: number }
    | { readonly type: 'abandoned'; readonly dtMs: number }
    | { readonly type: 'reset'; readonly dtMs: number };

  const actionArb: fc.Arbitrary<Action> = fc.oneof(
    {
      weight: 6,
      arbitrary: fc.record({
        type: fc.constant('tick' as const),
        dtMs: fc.integer({ min: 0, max: 20_000 }),
        supported: fc.oneof(
          { weight: 4, arbitrary: fc.constant(true) },
          { weight: 1, arbitrary: fc.constant(false) },
        ),
        nearOldest: fc.oneof(
          { weight: 3, arbitrary: fc.constant(true) },
          { weight: 1, arbitrary: fc.constant(false) },
        ),
        heldCount: fc.oneof(
          { weight: 4, arbitrary: fc.integer({ min: 0, max: 2_000 }) },
          {
            weight: 1,
            arbitrary: fc.integer({
              min: MAX_HISTORY_CANDLES - 10,
              max: MAX_HISTORY_CANDLES + 10,
            }),
          },
        ),
        hasCandles: fc.oneof(
          { weight: 4, arbitrary: fc.constant(true) },
          { weight: 1, arbitrary: fc.constant(false) },
        ),
        prefetchFirst: fc.boolean(),
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        type: fc.constant('arrived' as const),
        dtMs: fc.integer({ min: 0, max: 20_000 }),
        added: fc.integer({ min: 0, max: HISTORY_PAGE_SIZE }),
        historyExhausted: fc.oneof(
          { weight: 1, arbitrary: fc.constant(true) },
          { weight: 4, arbitrary: fc.constant(false) },
        ),
        withContext: fc.boolean(),
        supported: fc.oneof(
          { weight: 4, arbitrary: fc.constant(true) },
          { weight: 1, arbitrary: fc.constant(false) },
        ),
        nearOldest: fc.boolean(),
        heldCount: fc.integer({ min: 1, max: MAX_HISTORY_CANDLES + 10 }),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        type: fc.constant('failed' as const),
        dtMs: fc.integer({ min: 0, max: 20_000 }),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        type: fc.constant('abandoned' as const),
        dtMs: fc.integer({ min: 0, max: 20_000 }),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        type: fc.constant('reset' as const),
        dtMs: fc.integer({ min: 0, max: 20_000 }),
      }),
    },
  );

  it('paging never has two requests in flight for one series', () => {
    fc.assert(
      fc.property(fc.array(actionArb, { minLength: 1, maxLength: 100 }), (actions) => {
        let state: OlderHistoryState = INITIAL_OLDER_HISTORY;
        let inFlightCount = 0;
        let nowMs: EpochMs = 1_000_000;

        for (const action of actions) {
          nowMs += action.dtMs;
          const wasInFlight = state.inFlight;
          const wasExhausted = state.exhausted;
          const retryAt = state.retryAtMs;

          if (action.type === 'tick') {
            const step = stepOlderHistory(state, {
              type: 'tick',
              nowMs,
              context: {
                supported: action.supported,
                nearOldest: action.nearOldest,
                heldCount: action.heldCount,
                oldestOpenTime: action.hasCandles ? 100 * HOUR_MS : null,
                prefetchFirst: action.prefetchFirst,
              },
            });
            if (step.request !== null) {
              // Must never launch while one is already in flight, exhausted, capped, or backing off.
              expect(wasInFlight).toBe(false);
              expect(wasExhausted).toBe(false);
              expect(action.heldCount).toBeLessThan(MAX_HISTORY_CANDLES);
              if (retryAt !== null) expect(nowMs).toBeGreaterThanOrEqual(retryAt);
              inFlightCount += 1;
            }
            state = step.state;
          } else if (action.type === 'arrived') {
            const step = stepOlderHistory(state, {
              type: 'arrived',
              added: action.added,
              historyExhausted: action.historyExhausted,
              nowMs,
              context: action.withContext
                ? {
                    supported: action.supported,
                    nearOldest: action.nearOldest,
                    heldCount: action.heldCount,
                    oldestOpenTime: 90 * HOUR_MS,
                  }
                : undefined,
            });
            if (wasInFlight) inFlightCount -= 1;
            if (step.request !== null) {
              expect(wasInFlight).toBe(true);
              inFlightCount += 1;
            }
            state = step.state;
          } else if (action.type === 'failed') {
            const step = stepOlderHistory(state, { type: 'failed', nowMs });
            if (wasInFlight) inFlightCount -= 1;
            expect(step.request).toBeNull();
            state = step.state;
          } else if (action.type === 'abandoned') {
            const step = stepOlderHistory(state, { type: 'abandoned' });
            if (wasInFlight) inFlightCount -= 1;
            expect(step.request).toBeNull();
            state = step.state;
          } else {
            const step = stepOlderHistory(state, { type: 'reset' });
            inFlightCount = 0;
            expect(step.request).toBeNull();
            state = step.state;
          }

          expect(inFlightCount).toBeGreaterThanOrEqual(0);
          expect(inFlightCount).toBeLessThanOrEqual(1);
          expect(state.inFlight).toBe(inFlightCount === 1);
        }
      }),
      { numRuns: 200 },
    );
  });
});
