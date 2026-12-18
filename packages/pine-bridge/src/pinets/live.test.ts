import { describe, expect, it } from 'vitest';
import { decide, INITIAL_LIVE_STATE, isClosed, type LiveBar, type LiveState } from './live.ts';

const HOUR = 3_600_000;

/** Bar `i` of an hourly series, closed at its last millisecond. */
function bar(i: number, close = 100 + i): LiveBar {
  const openTime = i * HOUR;
  return {
    openTime,
    closeTime: openTime + HOUR - 1,
    open: 100,
    high: 110,
    low: 90,
    close,
    volume: 5,
  };
}

function series(count: number): LiveBar[] {
  return Array.from({ length: count }, (_, i) => bar(i));
}

/** A clock inside bar `i`, so it is still forming. */
function inside(i: number): number {
  return i * HOUR + 60_000;
}

/** The state after a first run over `bars` at `nowMs`. */
function ranOn(bars: readonly LiveBar[], nowMs: number): LiveState {
  return decide(INITIAL_LIVE_STATE, bars, null, nowMs).next;
}

describe('isClosed', () => {
  it('is closed from its close time on, not a millisecond before', () => {
    expect(isClosed(bar(0), HOUR - 1)).toBe(true);
    expect(isClosed(bar(0), HOUR - 2)).toBe(false);
  });
});

describe('decide (§4.h.1)', () => {
  it('rebuilds on the first run, with the forming bar live, realtime and emitted', () => {
    const bars = series(5);
    const { decision, next } = decide(INITIAL_LIVE_STATE, bars, null, inside(4));
    expect(decision).toEqual({ kind: 'rebuild', emit: new Set([4]) });
    expect(next.live).toBe(bar(4).openTime);
    expect(next.realtime).toEqual(new Set([bar(4).openTime]));
    expect(next.bars).toEqual(bars);
  });

  it('rebuilds a closed history with nothing live or emitted', () => {
    const { decision, next } = decide(INITIAL_LIVE_STATE, series(5), null, 5 * HOUR);
    expect(decision).toEqual({ kind: 'rebuild', emit: new Set() });
    expect(next.live).toBeNull();
    expect(next.realtime).toEqual(new Set());
  });

  it('answers none for the same bars and range while the live bar has not closed', () => {
    const bars = series(5);
    const state = ranOn(bars, inside(4));
    const { decision, next } = decide(state, [...bars], null, inside(4) + 1_000);
    expect(decision).toEqual({ kind: 'none' });
    expect(next).toBe(state);
  });

  it('runs again when the live bar closes on the clock alone', () => {
    const bars = series(5);
    const state = ranOn(bars, inside(4));
    const { decision, next } = decide(state, bars, null, 5 * HOUR);
    expect(decision).toEqual({
      kind: 'incremental',
      tick: false,
      onlyTicks: false,
      emit: new Set([4]),
      seen: new Set([bar(4).openTime]),
    });
    expect(next.live).toBeNull();
  });

  it('answers empty with no bars, forgetting what it held', () => {
    const state = ranOn(series(3), inside(2));
    const { decision, next } = decide(state, [], null, inside(2));
    expect(decision).toEqual({ kind: 'empty' });
    expect(next.bars).toEqual([]);
    expect(next.live).toBeNull();
    expect(next.realtime).toEqual(new Set());
  });

  it('brings a tick of the live bar in as an incremental tick', () => {
    const bars = series(5);
    const state = ranOn(bars, inside(4));
    const ticked = [...bars.slice(0, 4), bar(4, 107)];
    const { decision, next } = decide(state, ticked, null, inside(4) + 60_000);
    expect(decision).toEqual({
      kind: 'incremental',
      tick: true,
      onlyTicks: true,
      emit: new Set([4]),
      seen: new Set([bar(4).openTime]),
    });
    expect(next.live).toBe(bar(4).openTime);
    expect(next.bars).toEqual(ticked);
  });

  it('closes the live bar and makes the next one live when one bar is appended', () => {
    const bars = series(5);
    const state = ranOn(bars, inside(4));
    const appended = [...bars, bar(5)];
    const { decision, next } = decide(state, appended, null, inside(5));
    expect(decision).toEqual({
      kind: 'incremental',
      tick: false,
      onlyTicks: false,
      emit: new Set([4, 5]),
      seen: new Set([bar(4).openTime]),
    });
    expect(next.live).toBe(bar(5).openTime);
    expect(next.realtime).toEqual(new Set([bar(4).openTime, bar(5).openTime]));
  });

  it('runs a bar that arrives closed as history: not emitted, not realtime', () => {
    const bars = series(5);
    const state = ranOn(bars, 5 * HOUR);
    const { decision, next } = decide(state, [...bars, bar(5)], null, 6 * HOUR);
    expect(decision).toEqual({
      kind: 'incremental',
      tick: false,
      onlyTicks: false,
      emit: new Set(),
      seen: new Set(),
    });
    expect(next.live).toBeNull();
    expect(next.realtime).toEqual(new Set());
  });

  it('counts a new forming bar after a closed history as a tick only', () => {
    const bars = series(5);
    const state = ranOn(bars, 5 * HOUR);
    const { decision } = decide(state, [...bars, bar(5)], null, inside(5));
    expect(decision).toEqual({
      kind: 'incremental',
      tick: false,
      onlyTicks: true,
      emit: new Set([5]),
      seen: new Set(),
    });
  });

  it('rebuilds a change before the last bar, a prepend, two new bars and a changed range', () => {
    const bars = series(6);
    const state = ranOn(bars, inside(5));
    const edited = [...bars];
    edited[2] = bar(2, 1);
    const cases: [string, LiveBar[], [number, number] | null][] = [
      ['a change before the last bar', edited, null],
      ['a prepend', [bar(-1), ...bars], null],
      ['two new bars', [...bars, bar(6), bar(7)], null],
      ['a new visible range', bars.map((b) => ({ ...b })), [0, HOUR]],
      ['a bar dropped', bars.slice(0, 5), null],
    ];
    for (const [what, next, range] of cases) {
      expect(decide(state, next, range, inside(7)).decision.kind, what).toBe('rebuild');
    }
  });

  it('rebuilds a replaced last bar that was not live', () => {
    const bars = series(5);
    const state = ranOn(bars, 5 * HOUR);
    const replaced = [...bars.slice(0, 4), bar(4, 1)];
    expect(decide(state, replaced, null, 5 * HOUR).decision.kind).toBe('rebuild');
  });

  it('appends after a last bar that was not live only when that bar is unchanged', () => {
    const bars = series(5);
    const state = ranOn(bars, 5 * HOUR);
    const changed = [...bars.slice(0, 4), bar(4, 1), bar(5)];
    expect(decide(state, changed, null, 6 * HOUR).decision.kind).toBe('rebuild');
    expect(decide(state, [...bars, bar(5)], null, 6 * HOUR).decision.kind).toBe('incremental');
  });

  it('appends after a live last bar that changed as it closed', () => {
    const bars = series(5);
    const state = ranOn(bars, inside(4));
    const closedDifferently = [...bars.slice(0, 4), bar(4, 1), bar(5)];
    expect(decide(state, closedDifferently, null, inside(5)).decision.kind).toBe('incremental');
  });

  it('compares every field of a bar', () => {
    const bars = series(3);
    const state = ranOn(bars, 3 * HOUR);
    for (const field of ['closeTime', 'open', 'high', 'low', 'close', 'volume'] as const) {
      const changed = [...bars];
      changed[1] = { ...bar(1), [field]: bar(1)[field] + 1 };
      expect(decide(state, changed, null, 3 * HOUR).decision.kind, field).toBe('rebuild');
    }
  });

  it('keeps R across incremental updates and resets it on a rebuild', () => {
    const bars = series(5);
    let state = ranOn(bars, inside(4));
    state = decide(state, [...bars, bar(5)], null, inside(5)).next;
    expect(state.realtime.size).toBe(2);
    const rebuilt = decide(state, [bar(-1), ...bars, bar(5)], null, inside(5)).next;
    expect(rebuilt.realtime).toEqual(new Set([bar(5).openTime]));
  });

  it('treats an equal visible range given anew as unchanged', () => {
    const bars = series(3);
    const state = decide(INITIAL_LIVE_STATE, bars, [0, HOUR], 3 * HOUR).next;
    expect(decide(state, bars, [0, HOUR], 3 * HOUR).decision.kind).toBe('none');
    expect(decide(state, bars, [0, HOUR + 1], 3 * HOUR).decision.kind).toBe('rebuild');
    expect(decide(state, bars, null, 3 * HOUR).decision.kind).toBe('rebuild');
  });
});
