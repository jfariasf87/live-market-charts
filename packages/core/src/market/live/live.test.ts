// Ported from DegenView src/model/market/live/tests.rs (GPL-3.0-only).
import {
  type Candle,
  type EpochMs,
  type Timeframe,
  UNCONFIRMED_CLOSE_TIME,
} from '@md/protocol/base';
import { candleSeries, canonicalTimeframe, fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import { daysFromCivil } from '../../format/index.ts';
import { foldBase, foldCandles } from '../bucket/index.ts';
import { parseTimeframe } from '../timeframe/index.ts';
import {
  applyLive,
  isBarFinal,
  isLastBarClosed,
  LiveFold,
  liveMark,
  liveMarkGuardFor,
  mergeFetched,
} from './index.ts';

function candle(openTime: EpochMs, close: number): Candle {
  return {
    openTime,
    closeTime: openTime + 59_999,
    open: close,
    high: close,
    low: close,
    close,
    volume: 1.0,
  };
}

function tf(text: string): Timeframe {
  const parsed = parseTimeframe(text);
  if (!parsed.ok) throw new Error(`not a timeframe: ${text}`);
  return parsed.value;
}

const MINUTE = 60_000;
const DAY = 86_400_000;

function bar(openTime: EpochMs, close: number, volume: number): Candle {
  return {
    openTime,
    closeTime: openTime + MINUTE - 1,
    open: close - 1.0,
    high: close + 2.0,
    low: close - 3.0,
    close,
    volume,
  };
}

function fiveMinutes(): Timeframe {
  return tf('5m');
}

function foldInto(fold: LiveFold, candles: Candle[], kline: Candle): EpochMs | null {
  return fold.apply(fiveMinutes(), '1m', candles, kline)?.openTime ?? null;
}

function heldBucket(): Candle {
  return {
    openTime: 0,
    closeTime: 5 * MINUTE - 1,
    open: 100.0,
    high: 120.0,
    low: 90.0,
    close: 110.0,
    volume: 10.0,
  };
}

/** The base bars of the first bucket as REST reports them: minutes 0 to 2 trade 2, 3 and 2. */
function restBars(): Candle[] {
  return [bar(0, 100.0, 2.0), bar(MINUTE, 101.0, 3.0), bar(2 * MINUTE, 102.0, 2.0)];
}

/** A REST answer for the first bucket through `fold`, over `candles`. */
function mergeRest(
  fold: LiveFold,
  fetched: readonly Candle[],
  bars: readonly Candle[],
  candles: readonly Candle[],
  liveOpen: EpochMs | null,
): Candle[] {
  return fold.mergeFetched(fiveMinutes(), fetched, bars, candles, liveOpen, 500);
}

/** The bar at `index`, which the test knows is there. */
function nth(candles: readonly Candle[], index: number): Candle {
  const found = candles[index];
  if (found === undefined) throw new Error(`no candle ${index} of ${candles.length}`);
  return found;
}

describe('live (DegenView port)', () => {
  it('a_live_kline_replaces_the_forming_bar', () => {
    const candles = [candle(1, 10.0), candle(2, 20.0)];
    expect(applyLive(candles, candle(2, 25.0))).toBe(true);
    expect(candles).toEqual([candle(1, 10.0), candle(2, 25.0)]);
  });

  it('a_live_kline_of_a_new_bar_follows_the_last', () => {
    const candles = [candle(1, 10.0)];
    expect(applyLive(candles, candle(2, 20.0))).toBe(true);
    expect(candles).toEqual([candle(1, 10.0), candle(2, 20.0)]);
    const empty: Candle[] = [];
    expect(applyLive(empty, candle(2, 20.0))).toBe(true);
    expect(empty).toEqual([candle(2, 20.0)]);
  });

  it('a_late_kline_of_an_older_bar_is_ignored', () => {
    const candles = [candle(1, 10.0), candle(2, 20.0)];
    expect(applyLive(candles, candle(1, 11.0))).toBe(false);
    expect(candles).toEqual([candle(1, 10.0), candle(2, 20.0)]);
  });

  it('an_identical_kline_changes_nothing', () => {
    const candles = [candle(1, 10.0)];
    expect(applyLive(candles, candle(1, 10.0))).toBe(false);
  });

  it('live_bars_win_over_an_older_rest_snapshot', () => {
    const fetched = [candle(1, 10.0), candle(2, 20.0)];
    const live = [candle(1, 10.0), candle(2, 25.0), candle(3, 30.0)];
    expect(mergeFetched(fetched, live, 2, 500)).toEqual(live);
  });

  it('without_a_live_mark_the_snapshot_replaces_the_forming_bar', () => {
    const fetched = [candle(1, 10.0), candle(2, 20.0)];
    const live = [candle(1, 10.0), candle(2, 25.0), candle(3, 30.0)];
    expect(mergeFetched(fetched, live, null, 500)).toEqual(fetched);
  });

  it('the_merge_keeps_the_newest_candles_up_to_the_limit', () => {
    const fetched = [candle(1, 1.0), candle(2, 2.0), candle(3, 3.0)];
    expect(mergeFetched(fetched, [], null, 2)).toEqual([candle(2, 2.0), candle(3, 3.0)]);
  });

  it('a_mark_guards_only_requests_begun_before_it_arrived', () => {
    const begun = 1_000_000;
    const arrived = begun + 1_000;
    const mark = liveMark(7, arrived);
    expect(liveMarkGuardFor(mark, begun)).toBe(7);
    expect(liveMarkGuardFor(mark, arrived)).toBe(7);
    expect(
      liveMarkGuardFor(mark, arrived + 1_000),
      'the socket went quiet before this request began',
    ).toBeNull();
  });

  it('a_base_bar_resent_as_it_grows_is_counted_once', () => {
    const fold = new LiveFold();
    const candles: Candle[] = [];
    for (const volume of [1.0, 2.5, 4.0]) {
      foldInto(fold, candles, bar(0, 10.0, volume));
    }
    expect(candles).toHaveLength(1);
    expect(nth(candles, 0).volume).toBe(4.0);
  });

  it('the_bars_of_a_bucket_make_one_candle', () => {
    const fold = new LiveFold();
    const candles: Candle[] = [];
    foldInto(fold, candles, bar(0, 10.0, 2.0));
    foldInto(fold, candles, bar(MINUTE, 14.0, 3.0));
    foldInto(fold, candles, bar(2 * MINUTE, 8.0, 1.0));
    foldInto(fold, candles, bar(2 * MINUTE, 9.0, 1.5));
    expect(candles).toHaveLength(1);
    const merged = nth(candles, 0);
    expect([merged.openTime, merged.closeTime]).toEqual([0, 5 * MINUTE - 1]);
    expect(merged.open, "the first bar's open").toBe(9.0);
    expect([merged.high, merged.low]).toEqual([16.0, 6.0]);
    expect(merged.close, "the last bar's close").toBe(9.0);
    expect(merged.volume).toBe(6.5);
  });

  it('the_next_bucket_follows_the_last_and_the_old_one_stays', () => {
    const fold = new LiveFold();
    const candles: Candle[] = [];
    foldInto(fold, candles, bar(4 * MINUTE, 10.0, 2.0));
    const changed = foldInto(fold, candles, bar(5 * MINUTE, 20.0, 3.0));
    expect(changed).toBe(5 * MINUTE);
    expect(candles).toHaveLength(2);
    expect([nth(candles, 0).openTime, nth(candles, 0).volume]).toEqual([0, 2.0]);
    expect([nth(candles, 1).openTime, nth(candles, 1).volume]).toEqual([5 * MINUTE, 3.0]);
  });

  it('a_late_bar_of_an_older_bucket_is_ignored', () => {
    const fold = new LiveFold();
    const candles: Candle[] = [];
    foldInto(fold, candles, bar(5 * MINUTE, 20.0, 3.0));
    const before = candles.map((c) => ({ ...c }));
    expect(foldInto(fold, candles, bar(MINUTE, 10.0, 9.0))).toBeNull();
    expect(candles).toEqual(before);
  });

  it('an_unchanged_kline_changes_nothing', () => {
    const fold = new LiveFold();
    const candles: Candle[] = [];
    expect(foldInto(fold, candles, bar(0, 10.0, 2.0))).not.toBeNull();
    expect(foldInto(fold, candles, bar(0, 10.0, 2.0))).toBeNull();
  });

  it('a_twenty_two_minute_day_ends_in_a_shorter_bucket_that_midnight_cuts', () => {
    const midnight = daysFromCivil(2026, 10, 5) * DAY;
    const target = tf('22m');
    const fold = new LiveFold();
    const candles: Candle[] = [];
    // 23:59 belongs to the 23:50 bucket, which closes at midnight.
    fold.apply(target, '1m', candles, bar(midnight - MINUTE, 10.0, 1.0));
    expect(nth(candles, 0).openTime).toBe(midnight - 10 * MINUTE);
    expect(nth(candles, 0).closeTime).toBe(midnight - 1);
    // 00:00 starts a bucket of its own, not a continuation of it.
    fold.apply(target, '1m', candles, bar(midnight, 11.0, 1.0));
    expect(candles).toHaveLength(2);
    expect(nth(candles, 1).openTime).toBe(midnight);
    expect(nth(candles, 1).closeTime).toBe(midnight + 22 * MINUTE - 1);
    expect(nth(candles, 0).volume).toBe(1.0);
  });

  it('what_the_series_held_of_the_bucket_is_kept_and_its_open_bar_is_not_counted_twice', () => {
    const fold = new LiveFold();
    const candles = [heldBucket()];
    // The bar open when the socket connected is already in the held volume (10 includes the 3
    // it had traded): only what it trades from here counts.
    foldInto(fold, candles, bar(3 * MINUTE, 112.0, 3.0));
    expect(nth(candles, 0).volume).toBe(10.0);
    foldInto(fold, candles, bar(3 * MINUTE, 113.0, 5.0));
    expect(nth(candles, 0).volume).toBe(12.0);
    foldInto(fold, candles, bar(4 * MINUTE, 114.0, 2.0));
    const merged = nth(candles, 0);
    expect(merged.volume).toBe(14.0);
    expect(merged.open, 'the held open').toBe(100.0);
    expect([merged.high, merged.low]).toEqual([120.0, 90.0]);
    expect(merged.close).toBe(114.0);
  });

  it('a_reset_starts_the_bucket_again_from_what_the_series_holds', () => {
    const fold = new LiveFold();
    let candles: Candle[] = [];
    foldInto(fold, candles, bar(0, 10.0, 4.0));
    fold.reset();
    // A refresh replaced the candle with its own account, which has the bar at 6.
    candles = [{ ...nth(candles, 0), volume: 6.0 }];
    foldInto(fold, candles, bar(0, 10.0, 7.0));
    expect(nth(candles, 0).volume).toBe(6.0);
    foldInto(fold, candles, bar(0, 10.0, 8.0));
    expect(nth(candles, 0).volume).toBe(7.0);
  });

  it('a_new_timeframe_starts_a_new_bucket', () => {
    const fold = new LiveFold();
    const candles: Candle[] = [];
    foldInto(fold, candles, bar(0, 10.0, 2.0));
    const ten = tf('10m');
    const other: Candle[] = [];
    fold.apply(ten, '1m', other, bar(MINUTE, 11.0, 5.0));
    expect(nth(other, 0).volume, 'nothing of the five-minute bucket carries over').toBe(5.0);
  });

  it('a_kline_of_the_timeframe_itself_replaces_the_candle', () => {
    const hour: Timeframe = '1h';
    const fold = new LiveFold();
    const candles = [candle(1, 10.0)];
    expect(fold.apply(hour, hour, candles, candle(1, 12.0))?.openTime).toBe(1);
    expect(candles).toEqual([candle(1, 12.0)]);
    expect(fold.apply(hour, hour, candles, candle(2, 13.0))?.openTime).toBe(2);
    expect(candles).toHaveLength(2);
  });

  it('a_bar_the_socket_has_further_along_than_rest_keeps_the_socket_volume', () => {
    const fold = new LiveFold();
    let candles: Candle[] = [];
    foldInto(fold, candles, bar(3 * MINUTE, 112.0, 8.0));
    // The answer was cut before the bar traded more than 3.
    const bars = [...restBars(), bar(3 * MINUTE, 103.0, 3.0)];
    candles = mergeRest(fold, [heldBucket()], bars, candles, 0);
    expect(candles).toHaveLength(1);
    expect(nth(candles, 0).volume, "2 + 3 + 2 and the socket's 8").toBe(15.0);
    expect(nth(candles, 0).close).toBe(112.0);
    foldInto(fold, candles, bar(3 * MINUTE, 113.0, 9.0));
    expect(nth(candles, 0).volume).toBe(16.0);
    foldInto(fold, candles, bar(4 * MINUTE, 114.0, 2.0));
    expect(nth(candles, 0).volume).toBe(18.0);
  });

  it('a_minute_the_answer_already_has_is_not_counted_again_when_the_socket_reaches_it', () => {
    const fold = new LiveFold();
    let candles: Candle[] = [];
    // The answer came after the minute began: its candle and its bars both hold the 3 it traded.
    const bars = [...restBars(), bar(3 * MINUTE, 103.0, 3.0)];
    const fetched: Candle = { ...heldBucket(), volume: 10.0 };
    candles = mergeRest(fold, [fetched], bars, candles, null);
    expect(nth(candles, 0).volume).toBe(10.0);
    foldInto(fold, candles, bar(3 * MINUTE, 103.0, 3.0));
    expect(nth(candles, 0).volume, 'not 13').toBe(10.0);
    foldInto(fold, candles, bar(3 * MINUTE, 104.0, 4.0));
    expect(nth(candles, 0).volume).toBe(11.0);
  });

  it('the_socket_first_and_the_answer_after_make_the_whole_bucket', () => {
    const fold = new LiveFold();
    let candles: Candle[] = [];
    foldInto(fold, candles, bar(3 * MINUTE, 112.0, 3.0));
    expect(nth(candles, 0).volume).toBe(3.0);
    candles = mergeRest(fold, [heldBucket()], restBars(), candles, 0);
    expect(nth(candles, 0).volume).toBe(10.0);
    expect(nth(candles, 0).open, "the first bar's open").toBe(99.0);
    expect(nth(candles, 0).close, "the socket's latest close").toBe(112.0);
    foldInto(fold, candles, bar(3 * MINUTE, 113.0, 5.0));
    expect(nth(candles, 0).volume).toBe(12.0);
  });

  it('a_finished_bucket_the_answer_holds_is_not_replaced_by_the_sockets_account_of_it', () => {
    const fold = new LiveFold();
    const candles: Candle[] = [];
    foldInto(fold, candles, bar(2 * MINUTE, 20.0, 1.0));
    const finished: Candle = { ...heldBucket(), close: 25.0 };
    const next: Candle = {
      ...heldBucket(),
      openTime: 5 * MINUTE,
      closeTime: 10 * MINUTE - 1,
    };
    const merged = mergeRest(fold, [finished, next], [bar(5 * MINUTE, 105.0, 4.0)], candles, 0);
    expect(merged).toHaveLength(2);
    expect(nth(merged, 0), "REST's close of 25, not the socket's 20").toEqual(finished);
    expect(nth(merged, 1).openTime).toBe(5 * MINUTE);
    expect(nth(merged, 1).volume, 'the new bucket is its bars').toBe(4.0);
  });

  it('an_answer_with_no_bars_leaves_the_held_candle_rule_as_it_was', () => {
    const fold = new LiveFold();
    let candles: Candle[] = [];
    candles = mergeRest(fold, [heldBucket()], [], candles, null);
    expect(candles).toEqual([heldBucket()]);
    foldInto(fold, candles, bar(3 * MINUTE, 112.0, 3.0));
    expect(nth(candles, 0).volume).toBe(10.0);
    foldInto(fold, candles, bar(3 * MINUTE, 113.0, 5.0));
    expect(nth(candles, 0).volume).toBe(12.0);
  });

  it('an_answer_with_no_bars_and_no_newer_socket_bar_starts_the_bucket_again', () => {
    const fold = new LiveFold();
    let candles: Candle[] = [];
    foldInto(fold, candles, bar(0, 10.0, 4.0));
    const refreshed: Candle = { ...nth(candles, 0), volume: 6.0 };
    candles = mergeRest(fold, [refreshed], [], candles, null);
    foldInto(fold, candles, bar(0, 10.0, 7.0));
    expect(nth(candles, 0).volume).toBe(6.0);
  });

  it('a_bar_state_with_less_volume_than_the_stored_one_is_dropped_and_a_tie_replaces_it', () => {
    const fold = new LiveFold();
    const candles: Candle[] = [];
    foldInto(fold, candles, bar(0, 10.0, 5.0));
    foldInto(fold, candles, bar(0, 11.0, 4.0));
    expect([nth(candles, 0).close, nth(candles, 0).volume]).toEqual([10.0, 5.0]);
    foldInto(fold, candles, bar(0, 12.0, 5.0));
    expect([nth(candles, 0).close, nth(candles, 0).volume]).toEqual([12.0, 5.0]);
  });

  it('bars_of_a_bucket_older_than_the_forming_one_are_ignored', () => {
    const fold = new LiveFold();
    const candles: Candle[] = [];
    foldInto(fold, candles, bar(5 * MINUTE, 20.0, 3.0));
    const merged = mergeRest(fold, [heldBucket()], restBars(), candles, 5 * MINUTE);
    expect(merged).toHaveLength(2);
    expect(nth(merged, 0)).toEqual(heldBucket());
    expect(nth(merged, 1)).toEqual(nth(candles, 0));
  });
});

describe('live bar finality and rollover', () => {
  it('decides finality from closeTime against nowMs and never finalizes unconfirmed bars', () => {
    const forming = heldBucket();
    expect(isBarFinal(forming, forming.closeTime - 1)).toBe(false);
    expect(isBarFinal(forming, forming.closeTime)).toBe(true);
    expect(isBarFinal(forming, forming.closeTime + 1)).toBe(true);

    const unconfirmed: Candle = { ...forming, closeTime: UNCONFIRMED_CLOSE_TIME };
    expect(isBarFinal(unconfirmed, UNCONFIRMED_CLOSE_TIME)).toBe(false);
    expect(isLastBarClosed([], forming.closeTime)).toBe(false);
    expect(isLastBarClosed([forming], forming.closeTime)).toBe(true);
    expect(isLastBarClosed([unconfirmed], UNCONFIRMED_CLOSE_TIME)).toBe(false);
  });

  it('reports final and closed previous bar on LiveFold.apply', () => {
    const fold = new LiveFold();
    const candles: Candle[] = [];
    const first = fold.apply('5m', '1m', candles, bar(0, 10.0, 2.0), 30_000);
    expect(first).not.toBeNull();
    expect(first?.final).toBe(false);
    expect(first?.closed).toBeNull();

    const atClose = fold.apply('5m', '1m', candles, bar(4 * MINUTE, 12.0, 3.0), 5 * MINUTE - 1);
    expect(atClose?.final).toBe(true);
    expect(atClose?.closed).toBeNull();
    expect(atClose?.candle.volume).toBe(5.0);

    const rolled = fold.apply('5m', '1m', candles, bar(5 * MINUTE, 15.0, 1.0), 5 * MINUTE + 1_000);
    expect(rolled?.openTime).toBe(5 * MINUTE);
    expect(rolled?.final).toBe(false);
    expect(rolled?.closed).toEqual(atClose?.candle);
  });
});

describe('live properties', () => {
  it('folding base klines one at a time equals foldCandles over all of them', () => {
    const bases: readonly [Timeframe, number][] = [
      ['1m', MINUTE],
      ['1h', 3_600_000],
      ['1D', DAY],
    ];
    for (const [base, spacingMs] of bases) {
      fc.assert(
        fc.property(
          canonicalTimeframe(),
          candleSeries({ spacingMs, minLength: 1, maxLength: 300 }),
          fc.boolean(),
          (target, baseCandles, withPartialTicks) => {
            fc.pre(foldBase(target, [base]) !== null);
            const fold = new LiveFold();
            const live: Candle[] = [];
            for (const kline of baseCandles) {
              if (withPartialTicks && kline.volume > 0) {
                // Simulate an earlier in-progress update of the same base bar with smaller volume.
                const partial: Candle = {
                  ...kline,
                  close: kline.open,
                  high: Math.max(kline.open, kline.low),
                  low: kline.low,
                  volume: kline.volume * 0.5,
                };
                fold.apply(target, base, live, partial);
              }
              fold.apply(target, base, live, kline);
            }
            expect(live).toEqual(foldCandles(baseCandles, target, false));
          },
        ),
        { numRuns: 80 },
      );
    }
  });
});
