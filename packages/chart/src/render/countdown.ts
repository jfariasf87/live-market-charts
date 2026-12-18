// The countdown to the forming candle's close, a quiet tag under the last-price tag on the price
// axis: how long the candle of the chart's timeframe has left, on the chart's injected wall clock
// (`59`, `4:59`, `20h 51m`, `3d 04h`). It hides on a price-based chart type (Renko, Line Break,
// Kagi, Point & Figure, range), whose bars no clock closes, on a market drawn as a line (a
// prediction market, a day's rate), whose points no clock closes either, with no forming candle,
// and when the app turns it off (the setting, or live data that stopped). Heikin Ashi keeps a bar
// a candle, so it counts down. The wall clock it reads is the server's, as the app hands it over
// (the second charts review's R13).
//
// It reads apart from the price tag above it: a gap between them, an outline in the tag's colour
// on the axis' own background instead of a fill, its text in that colour, smaller, with tabular
// digits, and only as wide as its text. An axis label it would touch gives way to it (the grid
// leaves it out, `countdownPlace`). A compared market's tag on the axis where it would go sends it
// above the price tag, or, with no room there either, away.
import { colorsByPreviousClose, isLineChartSource, upDownColors } from '@md/core/chart/kind';
import { nextBucketStartMs } from '@md/core/market/bucket';
import { BAR_STRIDE } from '@md/protocol/base';
import type { ChartType } from '@md/protocol/layout';
import {
  BAR_OFFSET,
  barCount,
  type ChartMarket,
  type Ctx2D,
  type FrameState,
  LAYERS,
  type Layer,
} from '../api/index.ts';
import { MIN_PLOT_HEIGHT } from '../layout/index.ts';
import { compareTags } from '../overlay/tags.ts';
import { isRising } from '../series/look.ts';
import { crisp, fontPixels, packedCss, readableOn, themeMetrics } from '../theme/index.ts';

/** The chart types whose bars are built from price moves: no clock closes one. */
const PRICE_BUILT: ReadonlySet<ChartType> = new Set([
  'renko',
  'line_break',
  'kagi',
  'point_and_figure',
  'range',
]);

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function two(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * The time `ms` left, as the countdown writes it: seconds under a minute (`59`), minutes and
 * seconds under an hour (`4:59`), hours and minutes from an hour (`20h 51m`), and days and hours
 * from a day (`3d 04h`), so a long wait never reads as a time of day. The parts are whole: a
 * second is written until it has passed.
 */
export function countdownText(ms: number): string {
  const left = Math.max(0, ms);
  if (left >= DAY_MS) {
    const days = Math.floor(left / DAY_MS);
    return `${days}d ${two(Math.floor((left % DAY_MS) / HOUR_MS))}h`;
  }
  if (left >= HOUR_MS) {
    const hours = Math.floor(left / HOUR_MS);
    return `${hours}h ${two(Math.floor((left % HOUR_MS) / MINUTE_MS))}m`;
  }
  const seconds = Math.floor(left / SECOND_MS);
  if (seconds < 60) return String(seconds);
  return `${Math.floor(seconds / 60)}:${two(seconds % 60)}`;
}

/** What the countdown is read from: the chart as the app set it, at a moment. */
export interface CountdownInput {
  /** Whether the app shows it: the setting is on and the market's live data flows. */
  readonly shown: boolean;
  readonly chartType: ChartType;
  readonly market: ChartMarket | null;
  /** The market's own candles. */
  readonly candles: Float64Array;
  /** The wall clock, in epoch milliseconds. */
  readonly nowMs: number;
}

/** The countdown now: its text, and in how many milliseconds the chart looks at it again. */
export interface Countdown {
  readonly text: string;
  readonly changesIn: number;
}

/** The countdown of the newest candle, or `null` when none shows. */
export function barCountdown(input: CountdownInput): Countdown | null {
  const { market, candles, nowMs } = input;
  if (!input.shown || market === null || PRICE_BUILT.has(input.chartType)) return null;
  if (isLineChartSource(market.market.source)) return null;
  const count = barCount(candles);
  if (count === 0) return null;
  const open = candles[(count - 1) * BAR_STRIDE + BAR_OFFSET.openTime] ?? Number.NaN;
  if (!Number.isFinite(open)) return null;
  const left = nextBucketStartMs(market.timeframe, open) - nowMs;
  if (!(left > 0)) return null;
  // From an hour on, the text moves by the minute at most: it is looked at once a minute.
  const unit = left >= HOUR_MS ? MINUTE_MS : SECOND_MS;
  return { text: countdownText(left), changesIn: (left % unit) + 1 };
}

// MARK: The tag

/** The countdown's text, as a share of the price tag's. */
const TEXT_SHARE = 0.85;
/** Between the price tag and the countdown. */
const GAP = 2;
/** Around the countdown's text, across and down. */
const PADDING_X = 4;
const PADDING_Y = 3;
/** The price tag's inset from the axis' edges, which the countdown's left edge keeps. */
const TAG_INSET = 3;
const DIGITS = '0123456789';

/** The countdown's font: the price tag's, at 85 % of its size in whole pixels. */
export function countdownFont(priceFont: string): string {
  const size = fontPixels(priceFont);
  if (!Number.isFinite(size)) return priceFont;
  return priceFont.replace(/\d+(?:\.\d+)?px/, `${Math.round(size * TEXT_SHARE)}px`);
}

/** One run of a countdown's text, and where it starts from the text's left edge. */
export interface Glyph {
  readonly text: string;
  readonly x: number;
}

/**
 * `text` set with tabular digits, measured by `measure`: each digit centred in a cell as wide as
 * the widest, so `4:59` and `4:58` take the same room and no glyph moves as one changes. A font
 * whose digits already share one width is set as it is, in one run.
 */
export function tabularRun(
  text: string,
  measure: (text: string) => number,
): { readonly glyphs: readonly Glyph[]; readonly width: number } {
  const widths = [...DIGITS].map(measure);
  const cell = Math.max(...widths);
  if (widths.every((width) => width === cell)) {
    return { glyphs: [{ text, x: 0 }], width: measure(text) };
  }
  const glyphs: Glyph[] = [];
  let x = 0;
  for (const char of text) {
    if (DIGITS.includes(char)) {
      glyphs.push({ text: char, x: x + (cell - measure(char)) / 2 });
      x += cell;
    } else {
      glyphs.push({ text: char, x });
      x += measure(char);
    }
  }
  return { glyphs, width: x };
}

/** The axis' own background, as the backdrop paints it under the countdown. */
function axisBackground(ctx: Ctx2D, frame: FrameState): string | CanvasGradient {
  const { top, bottom } = frame.theme.background;
  if (top === bottom) return top;
  const gradient = ctx.createLinearGradient(0, 0, 0, frame.size.cssHeight);
  gradient.addColorStop(0, top);
  gradient.addColorStop(1, bottom);
  return gradient;
}

/**
 * Where the top of the countdown's box `height` tall goes for a price tag centred on `y`: under
 * it, else over it, inside the plot and clear of every compared market's tag on the axis; `null`
 * when neither place is.
 */
function countdownTop(frame: FrameState, y: number, half: number, height: number): number | null {
  const { plot } = frame;
  const taken = compareTags(frame).axis;
  const fits = (top: number): boolean =>
    top >= plot.y &&
    top + height <= plot.y + plot.height &&
    taken.every((tag) => top + height <= tag.y - half || top >= tag.y + half);
  const below = Math.round(y + half + GAP);
  if (fits(below)) return below;
  const above = Math.round(y - half - GAP - height);
  return fits(above) ? above : null;
}

/** Where the countdown shows on a frame, and what it says. */
export interface CountdownPlace {
  readonly text: string;
  /** The top of its box and its height, in CSS pixels. */
  readonly top: number;
  readonly height: number;
  readonly font: string;
  /** The last-price tag's colour, which its outline and its text take. */
  readonly tint: string;
}

/**
 * The countdown of `frame` and where it goes (`countdownTop`), while the last price is in view;
 * `null` when none shows. The grid reads it to leave out a label the countdown would touch.
 */
export function countdownPlace(frame: FrameState): CountdownPlace | null {
  if (frame.scale === null) return null;
  const countdown = barCountdown({
    shown: frame.countdown,
    chartType: frame.chartType,
    market: frame.market,
    candles: frame.candles,
    nowMs: frame.wallNow,
  });
  if (countdown === null) return null;
  const { candles, plot, theme } = frame;
  const count = barCount(candles);
  const at = (count - 1) * BAR_STRIDE;
  const close = candles[at + BAR_OFFSET.close] ?? Number.NaN;
  const y = frame.projection.y(close);
  if (!Number.isFinite(y) || y < plot.y || y > plot.y + plot.height) return null;
  const previous = count >= 2 ? (candles[at - BAR_STRIDE + BAR_OFFSET.close] ?? null) : null;
  const [up, down] = upDownColors(frame.chartType, frame.style);
  const rising = isRising(
    candles[at + BAR_OFFSET.open] ?? Number.NaN,
    close,
    previous,
    colorsByPreviousClose(frame.chartType, frame.style),
  );
  const font = countdownFont(theme.priceFont);
  const size = fontPixels(font);
  const height = (Number.isFinite(size) ? size : 0) + 2 * PADDING_Y;
  const { tagHalfHeight: half } = themeMetrics(theme);
  const top = countdownTop(frame, y, half, height);
  if (top === null) return null;
  // The tag's colour, in a shade that reads as text on the axis: Light's white takes a darker one.
  const { background } = theme;
  const tint = readableOn(packedCss(rising ? up : down), background.top, background.bottom);
  return { text: countdown.text, top, height, font, tint };
}

/** The part of the price axis the last-price tag and the countdown under it take, top to bottom. */
export interface LastPriceBand {
  /** The last price's height, where its tag is centred. */
  readonly y: number;
  readonly top: number;
  readonly bottom: number;
}

/**
 * Where the chart's own last-price tag and its countdown sit on the price axis, while the last
 * price is in view; `null` when they do not show. A drawing's price tag steps off this band
 * (`@md/drawings`), so the line's price, the last price and the time left all stay readable (the
 * user, 2026-11-28).
 */
export function lastPriceBand(frame: FrameState): LastPriceBand | null {
  if (frame.scale === null || frame.plot.height < MIN_PLOT_HEIGHT) return null;
  const count = barCount(frame.candles);
  if (count === 0) return null;
  const close = frame.candles[(count - 1) * BAR_STRIDE + BAR_OFFSET.close] ?? Number.NaN;
  const y = frame.projection.y(close);
  const { plot } = frame;
  if (!Number.isFinite(close) || !Number.isFinite(y) || y < plot.y || y > plot.y + plot.height) {
    return null;
  }
  const { tagHalfHeight: half } = themeMetrics(frame.theme);
  const countdown = countdownPlace(frame);
  return countdown === null
    ? { y, top: y - half, bottom: y + half }
    : {
        y,
        top: Math.min(y - half, countdown.top),
        bottom: Math.max(y + half, countdown.top + countdown.height),
      };
}

/**
 * `LAYERS.lastPrice`, after the tag and the compared markets' tags: the countdown, where
 * `countdownPlace` puts it.
 */
export const countdownLayer: Layer = {
  id: 'countdown',
  canvas: LAYERS.lastPrice.canvas,
  order: LAYERS.lastPrice.order + 50,
  reads: ['layout', 'theme', 'look', 'bars', 'view', 'clock', 'overlays'],
  paint(ctx, frame) {
    const place = countdownPlace(frame);
    if (place === null) return;
    const { text, top, height, font, tint } = place;
    const { priceAxis } = frame;
    ctx.save();
    ctx.font = font;
    const run = tabularRun(text, (each) => ctx.measureText(each).width);
    const x = priceAxis.x + TAG_INSET;
    const width = Math.min(run.width + 2 * PADDING_X, Math.max(priceAxis.width - 2 * TAG_INSET, 0));
    const { dpr } = frame.size;
    const left = crisp(x, 1, dpr);
    const right = crisp(x + width, 1, dpr);
    const upper = crisp(top, 1, dpr);
    const lower = crisp(top + height, 1, dpr);
    ctx.fillStyle = axisBackground(ctx, frame);
    ctx.fillRect(left, upper, right - left, lower - upper);
    ctx.strokeStyle = tint;
    ctx.lineWidth = 1;
    ctx.strokeRect(left, upper, right - left, lower - upper);
    ctx.fillStyle = tint;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const start = x + (width - run.width) / 2;
    const middle = (upper + lower) / 2;
    for (const glyph of run.glyphs) ctx.fillText(glyph.text, start + glyph.x, middle);
    ctx.restore();
  },
};
