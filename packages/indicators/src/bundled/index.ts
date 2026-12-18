// Ported from DegenView src/model/pine/bundled/mod.rs and src/model/indicators/catalog.rs
// (GPL-3.0-only).
// Built-in indicators shipped as Pine scripts, every script this project's own (docs/indicators.md
// says who wrote each and from what): the 20 that replaced DegenView's bundled scripts under the
// same ids, interfaces, names and aliases, 4 with DegenView's defaults whose catalog text is
// DegenView's (EMA, Bollinger Bands, Supertrend, RSI), 2 estimating order flow from candles (Big
// Trades, Liquidity Heatmap), and those IN-1 added from IR-1's shortlist.
import type { BundledIndicatorId } from '@md/protocol/layout';
import {
  BOLLINGER_MULTIPLIER,
  BOLLINGER_PERIOD,
  EMA_DEFAULT_PERIOD,
  EMA_PERIODS,
  RSI_OVERBOUGHT,
  RSI_OVERSOLD,
  RSI_PERIOD,
  SUPERTREND_MULTIPLIER,
  SUPERTREND_PERIOD,
} from './defaults.ts';
import { FAMILIES, FAMILY_TITLES, type Family, familyTitle } from './family.ts';
import { BUNDLED_SOURCES, type BundledSourceId } from './sources/index.ts';

export {
  BOLLINGER_MULTIPLIER,
  BOLLINGER_PERIOD,
  BUNDLED_SOURCES,
  type BundledSourceId,
  EMA_DEFAULT_PERIOD,
  EMA_PERIODS,
  FAMILIES,
  FAMILY_TITLES,
  type Family,
  familyTitle,
  RSI_OVERBOUGHT,
  RSI_OVERSOLD,
  RSI_PERIOD,
  SUPERTREND_MULTIPLIER,
  SUPERTREND_PERIOD,
};

/** One bundled Pine indicator: its catalog metadata and its Pine source. */
export interface BundledIndicator {
  /** Stable kebab-case id used for favorites and chart script references. Never reuse or rename. */
  readonly id: BundledIndicatorId & BundledSourceId;
  readonly name: string;
  readonly family: Family;
  readonly summary: string;
  readonly description: string;
  /** Other names a search matches. */
  readonly aliases: readonly string[];
  /** On the price pane (`true`) or in a pane of its own (`false`). */
  readonly overlay: boolean;
  readonly author: string;
  readonly license: string;
  readonly source: string;
}

/** The prefix of a bundled indicator's script id on a chart (`builtin:<id>`). */
export const SCRIPT_ID_PREFIX = 'builtin:' as const;

/** The script id a chart instance of `indicator` carries. */
export function scriptId(indicator: Pick<BundledIndicator, 'id'>): string {
  return `${SCRIPT_ID_PREFIX}${indicator.id}`;
}

interface IndicatorSpec {
  readonly id: BundledSourceId;
  readonly name: string;
  readonly family: Family;
  readonly overlay: boolean;
  readonly summary: string;
  readonly description: string;
  readonly aliases: readonly string[];
  readonly author: string;
}

function makeIndicator(spec: IndicatorSpec): BundledIndicator {
  return {
    id: spec.id,
    name: spec.name,
    family: spec.family,
    summary: spec.summary,
    description: spec.description,
    aliases: spec.aliases,
    overlay: spec.overlay,
    author: spec.author,
    license: 'GPL-3.0-only',
    source: BUNDLED_SOURCES[spec.id],
  };
}

/**
 * Every bundled Pine indicator: overlays first, then the ones with a pane of their own.
 * The 20 originals that keep DegenView's ids and interfaces, the 4 with DegenView's defaults (EMA,
 * Bollinger Bands, Supertrend, RSI) and the 2 order-flow estimates (Big Trades, Liquidity Heatmap).
 */
export const BUNDLED_INDICATORS: readonly BundledIndicator[] = [
  makeIndicator({
    id: 'ema',
    name: 'EMA',
    family: 'trend',
    overlay: true,
    summary: 'Exponential moving average of the close.',
    description:
      'A moving average that weights recent closes more. Defaults to 20 periods; any length from 1.',
    aliases: ['exponential moving average', 'moving average', 'ma'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'bollinger',
    name: 'Bollinger Bands',
    family: 'volatility',
    overlay: true,
    summary: 'Bollinger Bands, 20 periods and 2 deviations.',
    description:
      'A 20-period average with bands two standard deviations above and below. The bands widen when price is volatile and narrow when it is quiet. Bollinger Bands® is a registered trademark of John Bollinger.',
    aliases: ['bbands', 'bb', 'bollinger bands'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'supertrend',
    name: 'Supertrend',
    family: 'trend',
    overlay: true,
    summary: 'Trailing ATR trend band (10, 3) that flips side on reversals.',
    description:
      'Computes a Supertrend with an ATR length of 10 and a multiplier of 3, trailing below price in an uptrend and above price in a downtrend with markers where its direction flips.',
    aliases: ['trend flips', 'trend flip', 'reversal'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'ichimoku-cloud',
    name: 'Ichimoku Cloud',
    family: 'trend',
    overlay: true,
    summary: 'Conversion and base midpoints with a forward-shifted cloud.',
    description:
      'Computes Hosoda’s conversion and base lines from high-low midpoints and projects leading spans A and B forward by displacement minus one bars, filling the cloud between them by direction.',
    aliases: ['ichimoku kinko hyo', 'kumo', 'tenkan', 'kijun'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'parabolic-sar',
    name: 'Parabolic SAR',
    family: 'trend',
    overlay: true,
    summary: 'Wilder’s accelerating stop-and-reverse dots.',
    description:
      'Plots a trailing stop as dots below an uptrend and above a downtrend, stepping faster with each new extreme up to the maximum acceleration factor and flipping sides when price crosses it.',
    aliases: ['psar', 'stop and reverse', 'sar'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'donchian-channels',
    name: 'Donchian Channels',
    family: 'volatility',
    overlay: true,
    summary: 'Rolling highest high, lowest low and their midpoint.',
    description:
      'Tracks the highest high and lowest low across the lookback window with a shaded channel between them and a central midpoint line to highlight range bounds and breakouts.',
    aliases: ['donchian', 'turtle', 'price channel'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'keltner-channels',
    name: 'Keltner Channels',
    family: 'volatility',
    overlay: true,
    summary: 'EMA centreline with ATR-spaced upper and lower bands.',
    description:
      'Draws an exponential moving average of the chosen source flanked by upper and lower bands at a multiple of Wilder’s Average True Range, with the channel filled between the bands.',
    aliases: ['keltner', 'kc', 'atr bands'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'vwap',
    name: 'VWAP',
    family: 'volume_flow',
    overlay: true,
    summary:
      'Volume-weighted average price from each session, week, month, quarter or year, or from a date.',
    description:
      'Accumulates the volume-weighted average price from its anchor, with upper and lower bands a multiple of the volume-weighted standard deviation away. The anchor restarts it each session (the UTC day), week, month, quarter or year, or starts it once at a date you pick on the chart (an anchored VWAP). Bars with zero volume leave the running totals unchanged.',
    aliases: ['volume weighted average price', 'anchored vwap', 'avwap'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'moving-average',
    name: 'Moving Average',
    family: 'trend',
    overlay: true,
    summary: 'One moving average of any common kind, and a second for its crosses.',
    description:
      'Draws a moving average of the chosen kind and length: SMA, EMA, WMA, Wilder’s RMA, Hull’s HMA, volume-weighted VWMA, Mulloy’s DEMA and TEMA, the Arnaud Legoux ALMA, Kaufman’s adaptive KAMA or the least-squares LSMA. A second average can be shown with markers and alerts where the first crosses above or below it.',
    aliases: [
      'ma',
      'sma',
      'simple moving average',
      'wma',
      'rma',
      'smma',
      'hma',
      'hull',
      'vwma',
      'dema',
      'tema',
      'alma',
      'kama',
      'lsma',
      'golden cross',
      'ma cross',
    ],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'pivot-points',
    name: 'Pivot Points',
    family: 'structure',
    overlay: true,
    summary: 'Support and resistance levels from the previous day, week, month, quarter or year.',
    description:
      'Works out the floor traders’ levels from the previous period’s high, low and close and draws them across the period: Traditional, Classic, Fibonacci, Woodie or Camarilla, for each day, week, month, quarter or year (UTC), chosen by the chart’s timeframe on Auto. Resistance is red, support green, the pivot yellow.',
    aliases: [
      'pivots',
      'floor pivots',
      'camarilla',
      'woodie',
      'fibonacci pivots',
      'support resistance',
    ],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'moving-average-ribbon',
    name: 'Moving Average Ribbon',
    family: 'trend',
    overlay: true,
    summary: 'Six stepped moving averages (SMA, EMA, WMA or HMA).',
    description:
      'Plots six moving averages of the selected type starting at the first length and increasing by equal steps, making trend expansion, alignment and compression easy to read.',
    aliases: ['ma ribbon', 'ema ribbon', 'guppy'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'williams-fractals',
    name: 'Williams Fractals',
    family: 'structure',
    overlay: true,
    summary: 'Swing-high and swing-low markers confirmed by surrounding bars.',
    description:
      'Marks an up fractal above a bar whose high is strictly above the chosen number of highs on both sides, and a down fractal below a bar whose low is strictly below the surrounding lows, placed back on the fractal bar once confirmed.',
    aliases: ['fractal', 'swing high', 'swing low', 'pivot'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'linear-regression-bands',
    name: 'Linear Regression Bands',
    family: 'trend',
    overlay: true,
    summary: 'Least-squares trend line with root-mean-square residual bands.',
    description:
      'Fits a least-squares line across the last N source values and places upper and lower bands a multiple of the residual standard deviation from it, shaded between the bands.',
    aliases: ['linreg', 'regression channel', 'least squares'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'big-trades',
    name: 'Big Trades',
    family: 'volume_flow',
    overlay: true,
    summary: 'Discs where the candles inside each bar traded far more value than usual.',
    description:
      "Reads the shorter candles inside each bar (one-minute ones on a 5-minute chart, four-hour ones on a daily chart) and marks those that traded the most value, in about 5 bars in 100 by default: gray for buying, brown for selling, the area growing with the value, the largest with it written beside them. Up to 5 inner candles a bar, each is a disc of its own; longer bars add theirs up into one buying and one selling disc. What counts as big is judged on each chart's own timeframe. It is estimated from candles, not the exchange's single trades, and needs volume.",
    aliases: ['whale', 'large trades', 'volume spikes', 'bubbles'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'liquidity-heatmap',
    name: 'Liquidity Heatmap',
    family: 'volume_flow',
    overlay: true,
    summary: 'Where resting orders likely wait, as rows of dots behind the candles.',
    description:
      'Estimates the order book from the candles: orders left beyond each bar and, more, beyond each swing, fading with time and taken when price trades through them. Rows run from dark red for a little to white for the largest walls. It is a model, not the exchange’s book. It needs volume.',
    aliases: ['order book', 'heatmap', 'liquidity', 'walls', 'depth'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'volume-profile',
    name: 'Volume Profile',
    family: 'volume_flow',
    overlay: true,
    summary: 'Volume traded at each price over the bars in view, a picked range, or each period.',
    description:
      'Rows beside the candles show how much volume traded at each price, buying and selling apart, with the point of control (the busiest row) and the value area holding 70 % of the volume, drawn stronger. The range is the bars in view, a fixed range whose start and end you pick on the chart, or each of the latest days, weeks or months (UTC). It is estimated from candles: each candle’s volume is spread evenly from its low to its high, and counts as buying when it closes at or above its open. It needs volume.',
    aliases: [
      'vpvr',
      'visible range volume profile',
      'fixed range volume profile',
      'session volume profile',
      'volume by price',
      'point of control',
      'poc',
      'value area',
    ],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'chandelier-exit',
    name: 'Chandelier Exit',
    family: 'trend',
    overlay: true,
    summary: 'A trailing stop three ATRs from the 22-bar extreme that flips with the trend.',
    description:
      'Chuck LeBeau’s exit: while long, a stop a multiple of the Average True Range below the highest high of the window; while short, above the lowest low. A close beyond the stop turns it to the other side, with a marker and an alert.',
    aliases: ['chandelier', 'atr trailing stop', 'trailing stop', 'lebeau'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'williams-alligator',
    name: 'Williams Alligator',
    family: 'trend',
    overlay: true,
    summary: 'Three smoothed averages of the median price shifted ahead: jaw, teeth and lips.',
    description:
      'Bill Williams’ Alligator: the 13, 8 and 5-bar smoothed averages of (high + low) / 2, shifted 8, 5 and 3 bars into the future. Tangled lines are a sleeping market; lines fanned out in order are a trend.',
    aliases: ['alligator', 'bill williams', 'jaw', 'teeth', 'lips', 'smma'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'market-structure',
    name: 'Market Structure',
    family: 'structure',
    overlay: true,
    summary: 'Swing highs and lows labelled HH, LH, HL, LL, with breaks of structure.',
    description:
      'Dow Theory’s trend on the chart: each swing high and low labelled against the one before, a dashed line where a close breaks the last swing (BOS while the trend goes on, CHoCH when it turns), and, if asked, the zig zag joining the swings. A swing is known some bars after it; the zig zag’s last leg is dashed while it is still forming.',
    aliases: [
      'bos',
      'choch',
      'break of structure',
      'change of character',
      'swing',
      'zig zag',
      'zigzag',
      'higher high',
      'dow theory',
    ],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'rsi',
    name: 'RSI',
    family: 'momentum',
    overlay: false,
    summary: 'Relative Strength Index, 14 periods.',
    description:
      "Wilder's momentum oscillator, from 0 to 100, with the 70 and 30 levels drawn. Above 70 is conventionally overbought and below 30 oversold.",
    aliases: ['relative strength index', 'rsi 14'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'macd',
    name: 'MACD',
    family: 'momentum',
    overlay: false,
    summary: 'Fast minus slow EMA with a signal EMA and column histogram.',
    description:
      "Appel's Moving Average Convergence Divergence: plots the spread between fast and slow EMAs, an EMA signal line over that spread, and a shaded histogram of their difference around zero.",
    aliases: ['moving average convergence divergence'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'stochastic',
    name: 'Stochastic',
    family: 'momentum',
    overlay: false,
    summary: 'Close relative to the trailing high-low range, smoothed into %K and %D.',
    description:
      "Lane's Stochastic Oscillator scales where the close sits inside the recent high-low range from 0 to 100, smooths it into %K and %D, and shades the band between overbought and oversold levels.",
    aliases: ['stoch', 'stochastic oscillator', '%k', '%d'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'stochastic-rsi',
    name: 'Stochastic RSI',
    family: 'momentum',
    overlay: false,
    summary: "Stochastic scaling of Wilder's RSI from 0 to 100.",
    description:
      "Chande and Kroll's StochRSI measures where Wilder's RSI sits within its own trailing high-low range, smoothed into %K and %D with 80, 50 and 20 reference levels.",
    aliases: ['stoch rsi', 'stochrsi'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'cci',
    name: 'CCI',
    family: 'momentum',
    overlay: false,
    summary: 'Deviation from the moving average in mean-deviation units.',
    description:
      "Lambert's Commodity Channel Index compares the source to its simple moving average scaled by 0.015 times the mean absolute deviation, with shaded reference levels at +100, 0 and -100.",
    aliases: ['commodity channel index'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'williams-r',
    name: 'Williams %R',
    family: 'momentum',
    overlay: false,
    summary: 'Close below the trailing highest high, scaled from 0 to -100.',
    description:
      "Larry Williams' %R oscillator expresses how far the close sits beneath the period's highest high as a percentage of the high-low range, with reference levels at -20, -50 and -80.",
    aliases: ['williams percent r', 'wpr', '%r'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'adx-dmi',
    name: 'ADX / DMI',
    family: 'trend',
    overlay: false,
    summary: "Wilder's Average Directional Index with +DI and -DI lines.",
    description:
      'Computes Wilder-smoothed +DI and -DI directional lines and the smoothed ADX trend-strength line alongside a configurable trend threshold.',
    aliases: ['adx', 'dmi', 'directional movement index', 'average directional index'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'aroon',
    name: 'Aroon',
    family: 'trend',
    overlay: false,
    summary: "Chande's Aroon Up and Aroon Down oscillator from 0 to 100.",
    description:
      'Tracks how many bars have passed since the highest high and lowest low within the lookback window, scaled from 0 to 100 with reference lines at 70 and 30.',
    aliases: ['aroon up', 'aroon down', 'aroon oscillator'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'atr',
    name: 'ATR',
    family: 'volatility',
    overlay: false,
    summary: "Wilder's Average True Range, in price units or percent of close.",
    description:
      'Smooths each bar’s true range with Wilder’s moving average to measure volatility, with a toggle to normalize the reading as a percentage of the closing price.',
    aliases: ['average true range', 'true range'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'obv',
    name: 'OBV',
    family: 'volume_flow',
    overlay: false,
    summary: "Granville's On-Balance Volume with an EMA signal line.",
    description:
      'Maintains a cumulative volume total that adds volume on higher closes, subtracts it on lower closes, and plots an exponential moving average as a signal line.',
    aliases: ['on balance volume'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'money-flow-index',
    name: 'Money Flow Index',
    family: 'volume_flow',
    overlay: false,
    summary: 'Volume-weighted typical-price momentum oscillator from 0 to 100.',
    description:
      'Sums positive and negative typical-price money flow over the lookback period to produce a 0 to 100 oscillator with overbought, midline and oversold levels.',
    aliases: ['mfi', 'volume rsi'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'chaikin-money-flow',
    name: 'Chaikin Money Flow',
    family: 'volume_flow',
    overlay: false,
    summary: 'Accumulation and distribution pressure over a rolling window, -1 to +1.',
    description:
      'Sums close-location-weighted volume and divides by total volume over the chosen length, fluctuating around a zero line to show net buying or selling pressure.',
    aliases: ['cmf', 'chaikin'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'awesome-oscillator',
    name: 'Awesome Oscillator',
    family: 'momentum',
    overlay: false,
    summary: 'Spread between fast and slow moving averages of the bar midpoint.',
    description:
      "Bill Williams' Awesome Oscillator subtracts a slow SMA of hl2 from a fast SMA of hl2 and draws columns around zero coloured by whether each bar sits above the previous bar.",
    aliases: ['ao', 'bill williams'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'volatility-squeeze',
    name: 'Volatility Squeeze',
    family: 'volatility',
    overlay: false,
    summary: 'When volatility coils: dots on the zero line over a momentum histogram.',
    description:
      'Orange dots mark a squeeze, Bollinger Bands inside Keltner Channels (20 bars, 2 deviations, 1.5 ATRs), or BandWidth at its six-month low; grey ones mark it released. The histogram is the close’s distance from the 20-bar average, brighter while it grows, to show which way the move goes. Bollinger Bands® is a registered trademark of John Bollinger.',
    aliases: ['squeeze', 'keltner squeeze', 'volatility contraction', 'coil'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'accumulation-distribution',
    name: 'Accumulation/Distribution',
    family: 'volume_flow',
    overlay: false,
    summary: 'Running volume weighted by where each bar closed in its range.',
    description:
      'Marc Chaikin’s Accumulation/Distribution Line adds each bar’s volume times its money flow multiplier, from +1 for a close at the high to -1 for a close at the low. A rising line while price stalls hints at accumulation. It needs volume.',
    aliases: ['a/d', 'ad line', 'accumulation distribution line', 'adl', 'money flow', 'chaikin'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'chaikin-oscillator',
    name: 'Chaikin Oscillator',
    family: 'volume_flow',
    overlay: false,
    summary: 'The 3/10 EMA difference of the Accumulation/Distribution Line.',
    description:
      'Marc Chaikin’s oscillator measures the momentum of the Accumulation/Distribution Line: its fast 3-bar EMA less its slow 10-bar EMA, around zero. It needs volume.',
    aliases: ['chaikin', 'chaikin a/d oscillator', 'cho'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'rate-of-change',
    name: 'Rate of Change',
    family: 'momentum',
    overlay: false,
    summary: 'How far price moved over N bars, in percent or in price (Momentum).',
    description:
      'The percentage change of the source over the last 10 bars, around zero; or, as Momentum, the same change in price.',
    aliases: ['roc', 'momentum', 'mom', 'price change'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'true-strength-index',
    name: 'True Strength Index',
    family: 'momentum',
    overlay: false,
    summary: 'Double-smoothed momentum from -100 to +100 with a signal line.',
    description:
      'William Blau’s TSI: the price change smoothed by a 25-bar and then a 13-bar EMA, over the absolute change smoothed the same way, times 100, with a 13-bar EMA as its signal. Crosses of the signal and of zero are its usual readings.',
    aliases: ['tsi', 'blau'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'relative-volume',
    name: 'Relative Volume',
    family: 'volume_flow',
    overlay: false,
    summary: 'Volume as a multiple of the usual, against the average or at the time of day.',
    description:
      'Columns of each bar’s volume over the average of the 20 bars before it, or, at the time of day, today’s volume so far over the average traded by the same time on the days before (UTC). Bars from 2 times the usual are coloured by their direction. It needs volume.',
    aliases: ['rvol', 'relative volume at time', 'volume ratio', 'unusual volume'],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'divergence',
    name: 'Divergence',
    family: 'momentum',
    overlay: false,
    summary: 'Regular and hidden divergences between price swings and an oscillator.',
    description:
      'Finds where price and an oscillator (RSI, MACD, OBV, Stochastic, CCI or MFI) disagree between two swings: a lower low against a higher low is a bullish divergence, a higher high against a lower high a bearish one, and the hidden kinds the other way round. Each is drawn on the oscillator and on the price chart once the second swing is confirmed, a few bars after it, with an alert.',
    aliases: [
      'divergences',
      'rsi divergence',
      'hidden divergence',
      'bullish divergence',
      'bearish divergence',
    ],
    author: 'Live Market Charts',
  }),
  makeIndicator({
    id: 'relative-strength',
    name: 'Relative Strength',
    family: 'momentum',
    overlay: false,
    summary: 'This market against a benchmark: the ratio of their closes, from 100.',
    description:
      'Divides the close by the benchmark’s close on the same bar (BTCUSDT unless another is chosen) and sets the ratio to 100 at the first bar both have, with a 50-bar average. Rising, this market does better than the benchmark; falling, worse.',
    aliases: ['comparative relative strength', 'price relative', 'ratio', 'rs line', 'versus'],
    author: 'Live Market Charts',
  }),
];

const BY_ID: ReadonlyMap<string, BundledIndicator> = new Map(
  BUNDLED_INDICATORS.map((indicator) => [indicator.id, indicator]),
);

/** Looks up a bundled Pine indicator by its stable kebab-case id. */
export function findBundled(id: string): BundledIndicator | undefined {
  return BY_ID.get(id);
}
