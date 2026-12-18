// Ported from DegenView src/model/market/line/tests.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import { PRESET_TIMEFRAMES, parseTimeframe } from '../timeframe/index.ts';
import {
  type LineWindow,
  lineRefreshMs,
  lineStepMinutes,
  lineWindow,
  MAX_LINE_POINTS,
} from './index.ts';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

function windowOf(timeframe: string): LineWindow {
  const parsed = parseTimeframe(timeframe);
  if (!parsed.ok) throw new Error(`${timeframe} is not a timeframe`);
  return lineWindow(parsed.value);
}

describe('line', () => {
  it('an_hourly_line_reaches_back_a_month_a_point_an_hour', () => {
    expect(windowOf('1h')).toEqual({
      spanMs: 30 * DAY_MS,
      stepMs: HOUR_MS,
    });
  });

  it('a_daily_line_has_sixty_points', () => {
    expect(windowOf('1D')).toEqual({
      spanMs: 60 * DAY_MS,
      stepMs: DAY_MS,
    });
  });

  it('a_point_is_never_a_week_and_more_apart_and_the_line_stays_within_a_year', () => {
    for (const timeframe of ['1W', '1M', '3M', '1Y']) {
      const line = windowOf(timeframe);
      expect(line.stepMs, timeframe).toBe(7 * DAY_MS);
      expect(line.spanMs, timeframe).toBe(364 * DAY_MS);
    }
  });

  it('a_short_line_reaches_back_hours_not_a_month', () => {
    const line = windowOf('1m');
    expect(line.stepMs).toBe(60_000);
    expect(line.spanMs).toBe(1_000 * 60_000);
    expect(lineStepMinutes(line)).toBe(1);
    expect(windowOf('15m').spanMs).toBe(1_000 * 15 * 60_000);
  });

  it('no_line_has_more_than_a_thousand_points_or_fewer_than_two', () => {
    for (const timeframe of PRESET_TIMEFRAMES) {
      const line = lineWindow(timeframe);
      const points = line.spanMs / line.stepMs;
      expect(points, timeframe).toBeGreaterThanOrEqual(2);
      expect(points, timeframe).toBeLessThanOrEqual(MAX_LINE_POINTS);
    }
  });
});

describe('the second charts review', () => {
  it('R9: a line is asked for again a point apart, never more often than a minute', () => {
    const refresh = (timeframe: string) => {
      const parsed = parseTimeframe(timeframe);
      if (!parsed.ok) throw new Error(timeframe);
      return lineRefreshMs(parsed.value);
    };
    expect(refresh('1m')).toBe(60_000);
    expect(refresh('15m')).toBe(15 * 60_000);
    expect(refresh('1h')).toBe(3_600_000);
    expect(refresh('1D')).toBe(86_400_000);
    // A point is never more than a week apart, and neither are the asks.
    expect(refresh('1M')).toBe(7 * 86_400_000);
  });
});
