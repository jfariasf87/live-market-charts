// Ported from DegenView src/model/market/line/mod.rs (GPL-3.0-only).
// How a prediction market's line is drawn at a timeframe. A line has no candles to fold: each
// point is a price, so the timeframe sets how far back the line reaches and how far apart its
// points are, for any source that draws one.
import type { Timeframe } from '@md/protocol/base';
import { nominalMs } from '../timeframe/index.ts';

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** The line spans this many candles of the timeframe, clamped to `[MIN_SPAN_MS, MAX_SPAN_MS]`. */
const BARS = 60;
const MIN_SPAN_MS = 30 * DAY_MS;
const MAX_SPAN_MS = 364 * DAY_MS;
/** A point is never further apart than a week, so a year of line stays a line. */
const MAX_STEP_MS = WEEK_MS;
/** The most points one line holds: a one-minute line reaches back hours, not a month. */
export const MAX_LINE_POINTS = 1_000;

/** Where a line starts and how often it has a point (`line::LineWindow`). */
export interface LineWindow {
  /** How far back the line reaches, in milliseconds. */
  readonly spanMs: number;
  /** The spacing of its points, at the finest the timeframe asks, in milliseconds. */
  readonly stepMs: number;
}

/** The spacing in whole minutes, at least one (`LineWindow::step_minutes`). */
export function lineStepMinutes(window: LineWindow): number {
  return Math.max(1, Math.trunc(window.stepMs / 60_000));
}

/**
 * The window of a line at `timeframe` (`line::window`): a point per candle length (at most a week
 * apart) over sixty candles, between a month and a year, and not more than a thousand points.
 */
export function lineWindow(timeframe: Timeframe): LineWindow {
  const length = nominalMs(timeframe);
  const stepMs = Math.min(length, MAX_STEP_MS);
  const clamped = Math.min(Math.max(length * BARS, MIN_SPAN_MS), MAX_SPAN_MS);
  const spanMs = Math.min(clamped, stepMs * MAX_LINE_POINTS);
  return { spanMs, stepMs };
}

/** A line is asked for again no more often than a minute (the second charts review's R9). */
export const LINE_REFRESH_FLOOR_MS = 60_000;

/**
 * How long a line at `timeframe` holds before it is asked for again: its point spacing, at least
 * `LINE_REFRESH_FLOOR_MS`. A source of lines has no request for its newest points alone, so each
 * ask downloads the whole line; between them the newest point follows the market's quotes.
 */
export function lineRefreshMs(timeframe: Timeframe): number {
  return Math.max(lineWindow(timeframe).stepMs, LINE_REFRESH_FLOOR_MS);
}
