// Ported from DegenView src/model/chart/sync/tests.rs (GPL-3.0-only).
import type { Candle } from '@md/protocol/base';
import {
  DEFAULT_TIME_SYNC,
  MIN_VISIBLE_BARS,
  TimeSync,
  type TimeSync as TimeSyncType,
} from '@md/protocol/layout';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { roundHalfAway } from '../canvas/numbers.ts';
import { clampHorizontal, DEFAULT_HORIZONTAL, type HorizontalViewport } from '../viewport/index.ts';
import {
  decodeTimeSync,
  type Followed,
  follow,
  type HorizontalChange,
  horizontalChangeBetween,
  isLinked,
  SyncHub,
  TimeAxis,
  UNLINKED_TIME_SYNC,
  type ZoomFollow,
} from './index.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A Monday midnight, UTC. */
const T0 = 1_704_067_200_000;

function bar(openTime: number, step: number): Candle {
  return {
    openTime,
    closeTime: openTime + step - 1,
    open: 1,
    high: 2,
    low: 0.5,
    close: 1.5,
    volume: 1,
  };
}

/** `count` bars `step` long starting at `start`. */
function bars(start: number, step: number, count: number): Candle[] {
  return Array.from({ length: count }, (_, index) => bar(start + index * step, step));
}

/**
 * `count` bars `step` apart that close the instant they open, as a prediction market's price
 * points or a raw pool trade do.
 */
function points(start: number, step: number, count: number): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const openTime = start + index * step;
    return { ...bar(openTime, step), closeTime: openTime };
  });
}

/** `count` daily bars that skip every Saturday and Sunday. */
function weekdays(count: number): Candle[] {
  const out: Candle[] = [];
  for (let day = 0; out.length < count; day += 1) {
    if (day % 7 < 5) {
      out.push(bar(T0 + day * DAY, DAY));
    }
  }
  return out;
}

function view(visible: number, rightOffset: number): HorizontalViewport {
  return { visible, rightOffset };
}

const POSITION: TimeSyncType = { horizontalPosition: true, horizontalZoom: false };
const ZOOM: TimeSyncType = { horizontalPosition: false, horizontalZoom: true };
const BOTH: TimeSyncType = { horizontalPosition: true, horizontalZoom: true };

/** The change a leader's navigation from `before` to `after` makes. */
function change(
  data: readonly Candle[],
  before: HorizontalViewport,
  after: HorizontalViewport,
): HorizontalChange {
  const result = horizontalChangeBetween(before, after, new TimeAxis(data));
  if (result === null) {
    throw new Error('expected something to have changed');
  }
  return result;
}

function follower(
  settings: TimeSyncType,
  leaderChange: HorizontalChange,
  data: readonly Candle[],
  current: HorizontalViewport,
): Followed {
  const zoom: ZoomFollow | null =
    leaderChange.zoom !== null
      ? {
          factor: leaderChange.zoom.to / leaderChange.zoom.from,
          startVisible: current.visible,
        }
      : null;
  return follow(settings, leaderChange, zoom, new TimeAxis(data), current);
}

function rightTime(data: readonly Candle[], viewport: HorizontalViewport): number {
  const range = new TimeAxis(data).rangeOf(viewport);
  if (range === null) {
    throw new Error('expected bars');
  }
  return range.right;
}

function panBy(offset: number): HorizontalChange {
  const data = bars(T0, HOUR, 600);
  return change(data, view(100, 0), view(100, offset));
}

describe('sync — time axis', () => {
  it('the_time_scale_round_trips_inside_and_beyond_the_bars', () => {
    const data = bars(T0, HOUR, 50);
    const axis = new TimeAxis(data);
    for (const x of [-30, -0.5, 0, 0.25, 7, 31.75, 49.99, 50, 53.5, 90]) {
      const time = axis.timeAt(x);
      expect(time).not.toBeNull();
      const back = axis.xAt(time as number);
      expect(back).not.toBeNull();
      expect(Math.abs((back as number) - x)).toBeLessThan(1e-9);
    }
  });

  it('the_end_of_the_newest_bar_is_the_edge_of_the_data', () => {
    const data = bars(T0, HOUR, 10);
    const axis = new TimeAxis(data);
    expect(axis.timeAt(10)).toBe(T0 + 10 * HOUR);
    expect(axis.timeAt(0)).toBe(T0);
  });

  it('empty_space_continues_at_the_length_of_the_edge_bars', () => {
    const data = bars(T0, HOUR, 10);
    const axis = new TimeAxis(data);
    expect(axis.timeAt(12)).toBe(T0 + 12 * HOUR);
    expect(axis.timeAt(-3)).toBe(T0 - 3 * HOUR);
  });

  it('bars_that_close_as_they_open_last_as_long_as_their_spacing', () => {
    const data = points(T0, HOUR, 10);
    const axis = new TimeAxis(data);
    expect(axis.timeAt(10)).toBe(T0 + 10 * HOUR);
    expect(axis.timeAt(13)).toBe(T0 + 13 * HOUR);
    expect(axis.timeAt(-3)).toBe(T0 - 3 * HOUR);
    for (const x of [-30, -0.5, 0, 0.25, 7, 9.99, 10, 53.5]) {
      const time = axis.timeAt(x);
      expect(time).not.toBeNull();
      const back = axis.xAt(time as number);
      expect(back).not.toBeNull();
      expect(Math.abs((back as number) - x)).toBeLessThan(1e-9);
    }
  });

  it('the_first_point_takes_the_spacing_to_the_next_and_the_last_the_one_before', () => {
    const data = [T0, T0 + 5 * MINUTE, T0 + 20 * MINUTE].map((openTime) => ({
      ...bar(openTime, 1),
      closeTime: openTime,
    }));
    const axis = new TimeAxis(data);
    expect(axis.timeAt(-1)).toBe(T0 - 5 * MINUTE);
    expect(axis.timeAt(3)).toBe(T0 + 35 * MINUTE);
    expect(axis.timeAt(4)).toBe(T0 + 50 * MINUTE);
    let last = Number.NEGATIVE_INFINITY;
    for (let step = -8; step < 24; step += 1) {
      const time = axis.timeAt(step * 0.5);
      expect(time).not.toBeNull();
      expect(time as number).toBeGreaterThan(last);
      last = time as number;
    }
  });

  it('a_single_point_still_has_a_time_scale', () => {
    const data = points(T0, HOUR, 1);
    const axis = new TimeAxis(data);
    expect(axis.timeAt(1)).toBe(T0 + 1);
    expect(axis.xAt(T0 + 1)).toBe(1);
  });

  it('a_bar_with_a_real_close_keeps_its_own_length', () => {
    const data = bars(T0, HOUR, 10);
    const axis = new TimeAxis(data);
    expect(axis.span(9)).toBe(HOUR);
  });

  it('a_gap_in_the_data_is_one_slot_and_time_never_runs_backwards', () => {
    const data = weekdays(30);
    const axis = new TimeAxis(data);
    let last = Number.NEGATIVE_INFINITY;
    for (let x = -2; x < 34; x += 0.125) {
      const time = axis.timeAt(x);
      expect(time).not.toBeNull();
      expect(time as number).toBeGreaterThan(last);
      const back = axis.xAt(time as number);
      expect(back).not.toBeNull();
      expect(Math.abs((back as number) - x)).toBeLessThan(1e-9);
      last = time as number;
    }
    // Friday's slot covers the weekend: the next bar is Monday.
    expect(axis.timeAt(5)).toBe(T0 + 7 * DAY);
  });

  it('an_empty_chart_has_no_time_scale', () => {
    const axis = new TimeAxis([]);
    expect(axis.timeAt(0)).toBeNull();
    expect(axis.xAt(1)).toBeNull();
    expect(axis.rangeOf(view(120, 0))).toBeNull();
  });

  it('charts_of_different_timeframes_agree_on_the_present', () => {
    const hourly = bars(T0, HOUR, 200);
    const quarter = bars(T0 + 100 * HOUR, 15 * MINUTE, 400);
    // Both end at the same instant: T0 + 200 h.
    const a = new TimeAxis(hourly).rangeOf(view(50, 0));
    const b = new TimeAxis(quarter).rangeOf(view(50, 0));
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a?.right).toBe(b?.right);
  });
});

describe('sync — detecting a change', () => {
  it('nothing_shared_changed_when_the_viewport_did_not', () => {
    const data = bars(T0, HOUR, 200);
    const same = view(120, 4);
    expect(horizontalChangeBetween(same, same, new TimeAxis(data))).toBeNull();
  });

  it('a_zoom_keeps_the_right_edge_and_is_not_a_move', () => {
    const data = bars(T0, HOUR, 500);
    const changed = change(data, view(120, 10), view(60, 10));
    expect(changed.moved).toBe(false);
    expect(changed.zoom).toEqual({ from: 120, to: 60 });
  });

  it('a_pan_is_a_move_without_a_zoom', () => {
    const data = bars(T0, HOUR, 500);
    const changed = change(data, view(120, 0), view(120, 3.5));
    expect(changed.moved).toBe(true);
    expect(changed.zoom).toBeNull();
    expect(changed.latest).toBe(false);
  });

  it('the_newest_bar_is_flagged', () => {
    const data = bars(T0, HOUR, 500);
    expect(change(data, view(120, 8), view(120, 0)).latest).toBe(true);
  });
});

describe('sync — position', () => {
  it('position_sync_puts_followers_at_the_same_time_and_keeps_their_zoom', () => {
    const leader = bars(T0, HOUR, 400);
    const other = bars(T0, 15 * MINUTE, 1600);
    const panned = change(leader, view(100, 0), view(100, 24));

    const followed = follower(POSITION, panned, other, view(300, 0));
    expect(followed.viewport.visible).toBe(300);
    expect(followed.reached).toBe(true);
    expect(rightTime(other, followed.viewport)).toBe(rightTime(leader, view(100, 24)));
    expect(Math.abs(followed.viewport.rightOffset - 96)).toBeLessThan(1e-9);
  });

  it('position_sync_works_in_both_directions', () => {
    const a = bars(T0, HOUR, 400);
    const b = bars(T0, 15 * MINUTE, 1600);
    const fromB = change(b, view(300, 0), view(300, 40));
    const onA = follower(POSITION, fromB, a, view(100, 0));
    expect(Math.abs(onA.viewport.rightOffset - 10)).toBeLessThan(1e-9);
  });

  it('dragging_right_pulls_followers_back_in_time_and_left_forward', () => {
    const data = bars(T0, HOUR, 400);
    const target = view(100, 20);
    const back = follower(POSITION, change(data, view(100, 0), view(100, 30)), data, target);
    const forward = follower(POSITION, change(data, view(100, 30), view(100, 10)), data, target);
    expect(back.viewport.rightOffset).toBeGreaterThan(target.rightOffset);
    expect(forward.viewport.rightOffset).toBeLessThan(target.rightOffset);
  });

  it('followers_keep_a_fraction_of_a_bar', () => {
    const leader = bars(T0, HOUR, 400);
    const other = bars(T0, 30 * MINUTE, 800);
    const panned = change(leader, view(100, 0), view(100, 3.3));
    const followed = follower(POSITION, panned, other, view(100, 0));
    expect(Math.abs(followed.viewport.rightOffset - 6.6)).toBeLessThan(1e-9);
  });

  it('a_smooth_pan_moves_every_follower_smoothly_even_across_a_weekend', () => {
    const leader = bars(T0, HOUR, 24 * 40);
    const other = weekdays(30);
    let last = Number.NEGATIVE_INFINITY;
    let previous = view(100, 0);
    for (let step = 1; step <= 600; step += 1) {
      const next = view(100, step * 0.25);
      const panned = change(leader, previous, next);
      const followed = follower(POSITION, panned, other, view(20, 0));
      expect(followed.viewport.rightOffset).toBeGreaterThanOrEqual(last);
      last = followed.viewport.rightOffset;
      previous = next;
    }
  });

  it('position_sync_off_leaves_followers_alone', () => {
    const data = bars(T0, HOUR, 400);
    const panned = change(data, view(100, 0), view(100, 24));
    const current = view(100, 3);
    for (const settings of [UNLINKED_TIME_SYNC, ZOOM]) {
      const followed = follower(settings, panned, data, current);
      expect(followed.viewport).toEqual(current);
    }
  });

  it('the_newest_bar_sends_followers_to_theirs', () => {
    const leader = bars(T0, HOUR, 400);
    // Ends earlier: its newest bar is not at the leader's time.
    const other = bars(T0, HOUR, 380);
    const home = change(leader, view(100, 30), view(100, 0));
    const followed = follower(POSITION, home, other, view(100, 25));
    expect(followed.viewport.rightOffset).toBe(0);
  });

  it('space_past_the_newest_bar_is_followed_in_time', () => {
    const leader = bars(T0, HOUR, 400);
    const other = bars(T0, 15 * MINUTE, 1600);
    const panned = change(leader, view(100, 0), view(100, -5));
    const followed = follower(POSITION, panned, other, view(100, 0));
    expect(Math.abs(followed.viewport.rightOffset + 20)).toBeLessThan(1e-9);
    expect(followed.reached).toBe(true);
  });

  it('a_chart_with_less_history_stops_at_its_oldest_bars_and_says_so', () => {
    const leader = bars(T0, HOUR, 1000);
    const short = bars(T0 + 900 * HOUR, HOUR, 100);
    const panned = change(leader, view(100, 0), view(100, 700));
    const followed = follower(POSITION, panned, short, view(60, 0));
    expect(followed.reached).toBe(false);
    expect(followed.viewport.rightOffset).toBe(100 - MIN_VISIBLE_BARS);
    expect(followed.viewport.visible).toBe(60);
  });

  it('a_chart_that_was_short_catches_up_once_older_bars_arrive', () => {
    const leader = bars(T0, HOUR, 1000);
    const short = bars(T0 + 900 * HOUR, HOUR, 100);
    const longer = bars(T0 + 200 * HOUR, HOUR, 800);
    const hub = new SyncHub();
    let other = view(60, 0);
    hub.publish('c1', change(leader, view(100, 0), view(100, 700)));
    const first = hub.deliver('c2', POSITION, new TimeAxis(short), other);
    expect(first.changed).toBe(true);
    other = first.viewport;
    // Nothing new to say, but the follower is still short of the leader's time.
    const second = hub.deliver('c2', POSITION, new TimeAxis(longer), other);
    expect(second.changed).toBe(true);
    other = second.viewport;
    expect(rightTime(longer, other)).toBe(rightTime(leader, view(100, 700)));
    // Now it has arrived: no more work.
    const third = hub.deliver('c2', POSITION, new TimeAxis(longer), other);
    expect(third.changed).toBe(false);
  });

  it('a_chart_of_points_that_ends_early_is_followed_at_its_own_spacing', () => {
    const leader = bars(T0, HOUR, 400);
    const market = points(T0, HOUR, 300);
    // The leader looks at hours 280..380; the market's data ends at 300.
    const zoomed = change(leader, view(60, 20), view(100, 20));
    const followed = follower(BOTH, zoomed, market, view(120, 0));
    expect(followed.viewport).toEqual(view(100, -80));
  });

  it('panning_past_the_newest_bar_is_followed_by_a_chart_of_points', () => {
    const leader = bars(T0, HOUR, 400);
    const market = points(T0, HOUR, 400);
    const panned = change(leader, view(100, 0), view(100, -10));
    const followed = follower(POSITION, panned, market, view(100, 0));
    expect(followed.viewport.rightOffset).toBe(-10);
    const back = change(market, view(100, 0), view(100, -10));
    const followedBack = follower(POSITION, back, leader, view(100, 0));
    expect(followedBack.viewport.rightOffset).toBe(-10);
  });

  it('sessions_follow_a_round_the_clock_chart_across_weekends_both_ways', () => {
    const crypto = bars(T0, DAY, 60);
    const stock = weekdays(40);
    // Four weeks of crypto, ending on a Thursday: twenty sessions.
    const fromCrypto = change(crypto, view(20, 8), view(28, 8));
    const onStock = follower(BOTH, fromCrypto, stock, view(100, 0));
    expect(onStock.viewport).toEqual(view(20, 2));
    // And the sessions' twenty are four calendar weeks.
    const fromStock = change(stock, view(30, 2), view(20, 2));
    const onCrypto = follower(BOTH, fromStock, crypto, view(100, 0));
    expect(onCrypto.viewport).toEqual(view(28, 8));
  });

  it('a_chart_with_no_bars_is_left_alone', () => {
    const data = bars(T0, HOUR, 400);
    const panned = change(data, view(100, 0), view(100, 24));
    const followed = follower(BOTH, panned, [], view(100, 0));
    expect(followed.viewport).toEqual(view(100, 0));
  });
});

describe('sync — zoom', () => {
  it('zoom_sync_scales_followers_by_the_same_factor_and_keeps_their_position', () => {
    const a = bars(T0, HOUR, 600);
    const b = bars(T0 + 100 * HOUR, 15 * MINUTE, 2000);
    const zoomed = change(a, view(100, 40), view(50, 40));
    const followed = follower(ZOOM, zoomed, b, view(300, 12.5));
    expect(followed.viewport.visible).toBe(150);
    expect(followed.viewport.rightOffset).toBe(12.5);
  });

  it('zoom_sync_off_leaves_followers_alone', () => {
    const data = bars(T0, HOUR, 600);
    const zoomed = change(data, view(100, 0), view(50, 0));
    const current = view(300, 12);
    for (const settings of [UNLINKED_TIME_SYNC, POSITION]) {
      expect(follower(settings, zoomed, data, current).viewport).toEqual(current);
    }
  });

  it('zooming_out_widens_followers', () => {
    const data = bars(T0, HOUR, 900);
    const zoomed = change(data, view(100, 0), view(200, 0));
    expect(follower(ZOOM, zoomed, data, view(80, 0)).viewport.visible).toBe(160);
  });

  it('zoom_stays_inside_what_a_follower_can_show', () => {
    const data = bars(T0, HOUR, 90);
    const zoomed = change(data, view(100, 0), view(20, 0));
    const followed = follower(ZOOM, zoomed, data, view(30, 0));
    expect(followed.viewport.visible).toBe(MIN_VISIBLE_BARS);
  });

  it('both_linked_followers_show_the_leaders_time_range', () => {
    const leader = bars(T0, HOUR, 600);
    const other = bars(T0, 15 * MINUTE, 2400);
    const zoomed = change(leader, view(100, 30), view(48, 30));
    const followed = follower(BOTH, zoomed, other, view(300, 500));
    const shown = new TimeAxis(other).rangeOf(followed.viewport);
    const wanted = new TimeAxis(leader).rangeOf(view(48, 30));
    expect(shown).not.toBeNull();
    expect(wanted).not.toBeNull();
    expect(shown?.right).toBe(wanted?.right);
    expect(shown?.left).toBe(wanted?.left);
    expect(followed.viewport.visible).toBe(192);
  });

  it('both_linked_the_range_matches_whatever_the_widths_since_it_is_in_time', () => {
    const leader = bars(T0, HOUR, 600);
    const zoomed = change(leader, view(100, 0), view(40, 0));
    const followed = follower(BOTH, zoomed, leader, view(100, 0));
    expect(followed.viewport).toEqual(view(40, 0));
  });

  it('both_linked_a_range_over_a_weekend_is_matched_in_time_not_in_bars', () => {
    const leader = bars(T0, DAY, 400);
    const sessions = weekdays(300);
    const zoomed = change(leader, view(70, 0), view(35, 0));
    const followed = follower(BOTH, zoomed, sessions, view(100, 0));
    // 35 calendar days hold 25 weekdays.
    expect(followed.viewport.visible).toBe(25);
  });

  it('both_linked_a_pan_moves_position_without_touching_zoom', () => {
    const data = bars(T0, HOUR, 600);
    const panned = change(data, view(100, 0), view(100, 10));
    const followed = follower(BOTH, panned, data, view(300, 0));
    expect(followed.viewport).toEqual(view(300, 10));
  });

  it('at_the_newest_bar_the_span_ends_where_the_follower_does', () => {
    const leader = bars(T0, HOUR, 400);
    // The follower's data ended two days ago: its newest bar is not at the leader's time.
    const stale = bars(T0, HOUR, 352);
    const zoomed = change(leader, view(60, 0), view(100, 0));
    expect(zoomed.latest).toBe(true);
    const followed = follower(BOTH, zoomed, stale, view(120, 5));
    expect(followed.viewport).toEqual(view(52, 0));
  });

  it('a_follower_that_cannot_show_the_whole_range_has_not_arrived', () => {
    const leader = bars(T0, HOUR, 1000);
    const short = bars(T0 + 920 * HOUR, HOUR, 80);
    const zoomed = change(leader, view(100, 0), view(300, 0));
    const followed = follower(BOTH, zoomed, short, view(100, 0));
    expect(followed.reached).toBe(false);
    expect(followed.viewport.visible).toBe(120);
  });

  it('a_follower_that_was_short_of_history_zooms_out_once_older_bars_arrive', () => {
    const leader = bars(T0, HOUR, 1000);
    const short = bars(T0 + 920 * HOUR, HOUR, 80);
    const longer = bars(T0 + 600 * HOUR, HOUR, 400);
    const hub = new SyncHub();
    let other = view(100, 0);
    hub.publish('c1', change(leader, view(100, 0), view(300, 0)));
    const first = hub.deliver('c2', BOTH, new TimeAxis(short), other);
    expect(first.changed).toBe(true);
    other = first.viewport;
    expect(other.visible).toBe(120);
    const second = hub.deliver('c2', BOTH, new TimeAxis(longer), other);
    expect(second.changed).toBe(true);
    other = second.viewport;
    expect(other).toEqual(view(300, 0));
    expect(hub.deliver('c2', BOTH, new TimeAxis(longer), other).changed).toBe(false);
  });

  it('a_reset_with_both_linked_returns_every_chart_to_the_newest_bars', () => {
    const data = bars(T0, HOUR, 600);
    const reset = change(data, view(30, 200), DEFAULT_HORIZONTAL);
    const followed = follower(BOTH, reset, data, view(300, 70));
    expect(followed.viewport.rightOffset).toBe(0);
    expect(followed.viewport.visible).toBe(120);
  });
});

describe('sync — hub', () => {
  it('the_leader_never_follows_itself', () => {
    const data = bars(T0, HOUR, 600);
    const hub = new SyncHub();
    hub.publish('c1', panBy(10));
    const leader = view(100, 10);
    const res = hub.deliver('c1', BOTH, new TimeAxis(data), leader);
    expect(res.changed).toBe(false);
    expect(res.viewport).toEqual(view(100, 10));
  });

  it('every_follower_applies_an_event_once', () => {
    const data = bars(T0, HOUR, 600);
    const hub = new SyncHub();
    hub.publish('c1', panBy(10));
    const firstB = hub.deliver('c2', POSITION, new TimeAxis(data), view(100, 0));
    expect(firstB.changed).toBe(true);
    // The user then drags the follower's chart by hand: the event is not replayed over it.
    const manualB = view(firstB.viewport.visible, 55);
    const secondB = hub.deliver('c2', POSITION, new TimeAxis(data), manualB);
    expect(secondB.changed).toBe(false);
    expect(secondB.viewport.rightOffset).toBe(55);
    const firstC = hub.deliver('c3', POSITION, new TimeAxis(data), view(100, 0));
    expect(firstC.changed).toBe(true);
    expect(secondB.viewport.visible).toBe(firstC.viewport.visible);
  });

  it('sequences_grow_and_the_newest_event_wins', () => {
    const hub = new SyncHub();
    hub.publish('c1', panBy(10));
    const first = hub.latestEvent();
    expect(first).not.toBeNull();
    hub.publish('c3', panBy(20));
    const second = hub.latestEvent();
    expect(second).not.toBeNull();
    expect((second as { sequence: number }).sequence).toBeGreaterThan(
      (first as { sequence: number }).sequence,
    );
    expect(second?.origin).toBe('c3');
    const data = bars(T0, HOUR, 600);
    const res = hub.deliver('c1', POSITION, new TimeAxis(data), view(100, 0));
    expect(res.changed).toBe(true);
    expect(res.viewport.rightOffset).toBe(20);
  });

  it('a_follower_that_moved_because_it_followed_publishes_nothing', () => {
    const data = bars(T0, HOUR, 600);
    const hub = new SyncHub();
    hub.publish('c1', panBy(10));
    const delivered = hub.deliver('c2', POSITION, new TimeAxis(data), view(100, 0));
    const atFrameStart = delivered.viewport;
    expect(
      horizontalChangeBetween(atFrameStart, delivered.viewport, new TimeAxis(data)),
    ).toBeNull();
    expect(hub.latestEvent()?.origin).toBe('c1');
  });

  it('a_chart_still_loading_hears_the_pan_made_meanwhile', () => {
    const data = bars(T0, HOUR, 600);
    const hub = new SyncHub();
    let loading = view(100, 0);
    hub.publish('c1', panBy(10));
    const whileEmpty = hub.deliver('c2', BOTH, new TimeAxis([]), loading);
    expect(whileEmpty.changed).toBe(false);
    loading = whileEmpty.viewport;
    expect(loading).toEqual(view(100, 0));
    const afterLoad = hub.deliver('c2', BOTH, new TimeAxis(data), loading);
    expect(afterLoad.changed).toBe(true);
    expect(afterLoad.viewport.rightOffset).toBe(10);
  });

  it('a_pan_missed_while_loading_is_superseded_by_a_newer_one', () => {
    const data = bars(T0, HOUR, 600);
    const hub = new SyncHub();
    let loading = view(100, 0);
    hub.publish('c1', panBy(10));
    loading = hub.deliver('c2', BOTH, new TimeAxis([]), loading).viewport;
    hub.publish('c3', panBy(30));
    loading = hub.deliver('c2', BOTH, new TimeAxis(data), loading).viewport;
    expect(loading.rightOffset).toBe(30);
  });

  it('unlinked_charts_do_not_follow', () => {
    const data = bars(T0, HOUR, 600);
    const hub = new SyncHub();
    hub.publish('c1', panBy(10));
    const res = hub.deliver('c2', UNLINKED_TIME_SYNC, new TimeAxis(data), view(100, 0));
    expect(res.changed).toBe(false);
    expect(res.viewport).toEqual(view(100, 0));
  });

  it('turning_a_setting_on_changes_nothing_until_the_next_navigation', () => {
    const data = bars(T0, HOUR, 600);
    const hub = new SyncHub();
    hub.publish('c1', panBy(10));
    hub.reset();
    const res = hub.deliver('c2', BOTH, new TimeAxis(data), view(100, 0));
    expect(res.changed).toBe(false);
    expect(res.viewport).toEqual(view(100, 0));
  });

  it('a_burst_of_zooming_does_not_accumulate_rounding', () => {
    const data = bars(T0, HOUR, 2000);
    const hub = new SyncHub();
    const axis = new TimeAxis(data);
    let followerView = view(333, 7);
    let leader = 120;
    // The leader zooms out a bar at a time over many frames.
    while (leader < 240) {
      const before = view(leader, 0);
      leader += 1;
      hub.publish('c1', change(data, before, view(leader, 0)));
      followerView = hub.deliver('c2', ZOOM, axis, followerView).viewport;
      hub.endFrame();
    }
    // Exactly what one big zoom of the same factor gives.
    expect(followerView.visible).toBe(roundHalfAway((333 * 240) / 120));
    expect(followerView.rightOffset).toBe(7);
  });

  it('a_zoom_burst_ends_with_the_first_frame_that_does_not_zoom', () => {
    const data = bars(T0, HOUR, 2000);
    const axis = new TimeAxis(data);
    const hub = new SyncHub();
    let b = view(200, 0);
    hub.publish('c1', change(data, view(100, 0), view(110, 0)));
    b = hub.deliver('c2', ZOOM, axis, b).viewport;
    hub.endFrame();
    hub.endFrame();
    // A new gesture starts from where the follower now is.
    hub.publish('c1', change(data, view(110, 0), view(55, 0)));
    b = hub.deliver('c2', ZOOM, axis, b).viewport;
    expect(b.visible).toBe(110);
  });

  it('a_chart_that_leaves_is_forgotten', () => {
    const data = bars(T0, HOUR, 600);
    const hub = new SyncHub();
    hub.publish('c1', panBy(10));
    hub.forget('c1');
    const res = hub.deliver('c2', POSITION, new TimeAxis(data), view(100, 0));
    expect(res.changed).toBe(false);
  });
});

describe('sync — settings', () => {
  it('settings_round_trip', () => {
    for (const settings of [UNLINKED_TIME_SYNC, POSITION, ZOOM, BOTH]) {
      const json = JSON.stringify(settings);
      expect(TimeSync.parse(JSON.parse(json))).toEqual(settings);
      expect(decodeTimeSync(JSON.parse(json))).toEqual(settings);
    }
  });

  it('charts_are_linked_both_ways_unless_the_user_says_otherwise', () => {
    expect(DEFAULT_TIME_SYNC).toEqual(BOTH);
    expect(decodeTimeSync(JSON.parse('{}'))).toEqual(BOTH);
    // A choice that was saved is kept, and what it did not mention is not guessed as off.
    const unlinked = JSON.stringify(UNLINKED_TIME_SYNC);
    expect(decodeTimeSync(JSON.parse(unlinked))).toEqual(UNLINKED_TIME_SYNC);
    expect(decodeTimeSync(JSON.parse('{"horizontal_position":false}'))).toEqual(ZOOM);
    expect(decodeTimeSync(JSON.parse('{"horizontalPosition":false}'))).toEqual(ZOOM);
    expect(isLinked(UNLINKED_TIME_SYNC)).toBe(false);
  });
});

describe('sync — properties', () => {
  it('TimeAxis timeAt and xAt round-trip and stay strictly increasing across arbitrary gaps', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1_000, max: 7 * DAY }), { minLength: 1, maxLength: 40 }),
        fc.boolean(),
        fc.double({ min: -50, max: 90, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.01, max: 10, noNaN: true, noDefaultInfinity: true }),
        (steps, pointBars, x, dx) => {
          const data: Candle[] = [];
          let t = T0;
          for (const step of steps) {
            data.push(
              pointBars
                ? { ...bar(t, step), closeTime: t }
                : bar(t, Math.max(1, Math.min(step, HOUR))),
            );
            t += step;
          }
          const axis = new TimeAxis(data);
          const t1 = axis.timeAt(x);
          const t2 = axis.timeAt(x + dx);
          if (t1 === null || t2 === null) {
            return false;
          }
          const back = axis.xAt(t1);
          if (back === null) {
            return false;
          }
          const minSpan = Math.min(axis.span(0), axis.span(axis.length - 1));
          const tol = Math.max(1e-7, (8 * Number.EPSILON * Math.max(Math.abs(t1), 1)) / minSpan);
          return t2 > t1 && Math.abs(back - x) < tol;
        },
      ),
      { numRuns: 200 },
    );
  });

  it('unlinked follow leaves any follower viewport unchanged', () => {
    const leaderData = bars(T0, HOUR, 400);
    const followerData = bars(T0, 15 * MINUTE, 1600);
    const followerAxis = new TimeAxis(followerData);

    fc.assert(
      fc.property(
        fc.integer({ min: MIN_VISIBLE_BARS, max: 200 }),
        fc.integer({ min: MIN_VISIBLE_BARS, max: 200 }),
        fc.double({ min: -10, max: 150, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -10, max: 150, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: MIN_VISIBLE_BARS, max: 400 }),
        fc.double({ min: -10, max: 500, noNaN: true, noDefaultInfinity: true }),
        (v1, v2, o1, o2, fv, fo) => {
          const before = view(v1, o1);
          const after = view(v2, o2);
          const delta = horizontalChangeBetween(before, after, new TimeAxis(leaderData));
          if (delta === null) {
            return true;
          }
          const current = clampHorizontal(view(fv, fo), followerAxis.length);
          const res = follow(UNLINKED_TIME_SYNC, delta, null, followerAxis, current);
          return (
            res.reached &&
            res.viewport.visible === current.visible &&
            res.viewport.rightOffset === current.rightOffset
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  it('both-linked zoom matches leader time range within half a follower bar', () => {
    const leaderData = bars(T0, HOUR, 600);
    const followerData = bars(T0, 15 * MINUTE, 2400);
    const leaderAxis = new TimeAxis(leaderData);
    const followerAxis = new TimeAxis(followerData);

    fc.assert(
      fc.property(
        fc.integer({ min: MIN_VISIBLE_BARS, max: 120 }),
        fc.integer({ min: MIN_VISIBLE_BARS, max: 120 }),
        fc.double({ min: 1, max: 200, noNaN: true, noDefaultInfinity: true }),
        (fromVisible, toVisible, rightOffset) => {
          fc.pre(fromVisible !== toVisible);
          const before = view(fromVisible, rightOffset);
          const after = view(toVisible, rightOffset);
          const delta = horizontalChangeBetween(before, after, leaderAxis);
          if (delta === null) {
            return false;
          }
          const followed = follow(BOTH, delta, null, followerAxis, view(100, 0));
          const shown = followerAxis.rangeOf(followed.viewport);
          if (shown === null) {
            return false;
          }
          const rightErr = Math.abs(shown.right - delta.range.right);
          const leftErr = Math.abs(shown.left - delta.range.left);
          return followed.reached && rightErr < 1e-6 && leftErr <= (15 * MINUTE) / 2 + 1e-6;
        },
      ),
      { numRuns: 200 },
    );
  });
});
