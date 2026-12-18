// A price-based chart type's bars kept between changes of the candles they are built from, packed
// as a bar block (`BAR_STRIDE` doubles a bar, as the chart and the Pine engine's feed hold bars).
// A live tick changes the forming candle only: Heikin Ashi, Renko and Line Break go on from the
// last bar the candles before it made, so a tick rebuilds the tail, not the series, and the block
// is written in place (the second charts review's R14). A change of what the bars are built by
// (the type, a setting, a Renko brick size that an ATR or a percentage moved with the tick), and
// the other types, build the series again. The chart and the scripts on it build with this one
// rule, so they stand on the same bars.
import { BAR_STRIDE, type Candle } from '@md/protocol/base';
import type { ChartStyle, ChartType } from '@md/protocol/layout';
import { DEFAULT_RANGE_SIZE_RULE, DEFAULT_SIZE_RULE, resolveSize } from '../kind/index.ts';
import { buildWith, type Construction, constructionOf } from './build.ts';
import { buildHeikinAshiBars } from './heikin-ashi.ts';
import { buildLineBreakBars } from './line-break.ts';
import { buildRenkoBars } from './renko.ts';
import { formingIndex, type SyntheticBar, UNCONFIRMED_CLOSE_TIME } from './shared.ts';

/** The order of a bar's doubles in a bar block (`@md/protocol/base`'s `BAR_STRIDE`). */
const OPEN_TIME = 0;
const CLOSE_TIME = 1;
const OPEN = 2;
const HIGH = 3;
const LOW = 4;
const CLOSE = 5;
const VOLUME = 6;

/** What an update made: the bars, and the first of them that is not as it was. */
export interface ConstructedUpdate {
  /** The constructed bars, oldest first: a view of the kept block, valid until the next update. */
  readonly bars: Float64Array;
  /** The first bar that changed; the bars' count when none did. */
  readonly from: number;
}

/** The size a construction resolves over `source`, for the ones that have one. */
function sizeOf(construction: Construction, source: readonly Candle[]): number | null {
  switch (construction.kind) {
    case 'heikin_ashi':
    case 'line_break':
      return null;
    case 'range':
      return resolveSize(construction.size, source, DEFAULT_RANGE_SIZE_RULE);
    default:
      return resolveSize(construction.size, source, DEFAULT_SIZE_RULE);
  }
}

/** How many of `bars` (by ascending `lastSource`) were made of candles before `candle` alone. */
function barsBefore(bars: readonly SyntheticBar[], candle: number): number {
  let low = 0;
  let high = bars.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((bars[middle]?.lastSource ?? candle) < candle) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The candle of `block` at `index`. */
function candleAt(block: Float64Array, index: number): Candle {
  const at = index * BAR_STRIDE;
  return {
    openTime: block[at + OPEN_TIME] ?? 0,
    closeTime: block[at + CLOSE_TIME] ?? 0,
    open: block[at + OPEN] ?? 0,
    high: block[at + HIGH] ?? 0,
    low: block[at + LOW] ?? 0,
    close: block[at + CLOSE] ?? 0,
    volume: block[at + VOLUME] ?? 0,
  };
}

/** One series of a chart's constructed bars, rebuilt by what changed (`update`). */
export class ConstructedBars {
  /** The candles as built from, kept: only the changed ones are read again. */
  readonly #candles: Candle[] = [];
  #bars: SyntheticBar[] = [];
  /** How many bars the last build kept as they were: packed already. */
  #kept = 0;
  /** What the bars were built by, its size included; `null` before a build. */
  #key: string | null = null;
  #forming: number | null = null;
  #buffer = new Float64Array(0);
  #count = 0;
  #view = new Float64Array(0);

  /** Forgets the series: the next update builds it whole. */
  reset(): void {
    this.#candles.length = 0;
    this.#bars = [];
    this.#kept = 0;
    this.#key = null;
    this.#forming = null;
    this.#count = 0;
    this.#view = new Float64Array(0);
  }

  /**
   * The bars `chartType` and `style` build from `candles` (a bar block, oldest first), whose
   * candles from `from` on are the ones that may have changed since the last update (0 when any
   * may have). `null` for a type that draws the candles as they are.
   */
  update(
    candles: Float64Array,
    from: number,
    chartType: ChartType,
    style: ChartStyle | undefined,
    nowMs: number,
  ): ConstructedUpdate | null {
    const construction = constructionOf(chartType, style);
    if (construction === null) {
      this.reset();
      return null;
    }
    const count = Math.floor(candles.length / BAR_STRIDE);
    const changed = Math.min(Math.max(Math.floor(from), 0), this.#candles.length, count);
    this.#candles.length = changed;
    for (let index = changed; index < count; index += 1)
      this.#candles.push(candleAt(candles, index));

    const forming = formingIndex(this.#candles, nowMs);
    const size = sizeOf(construction, this.#candles);
    const key = `${JSON.stringify(construction)} ${size}`;
    // The candles that stand: before the first that changed and before the forming one, then or
    // now, whose bar turns from forming to confirmed as it closes.
    const stands =
      key === this.#key ? Math.min(changed, this.#forming ?? count, forming ?? count) : 0;
    this.#bars = this.#build(construction, size, forming, stands, nowMs);
    this.#key = key;
    this.#forming = forming;
    return this.#pack();
  }

  #build(
    construction: Construction,
    size: number | null,
    forming: number | null,
    stands: number,
    nowMs: number,
  ): SyntheticBar[] {
    const source = this.#candles;
    switch (construction.kind) {
      case 'heikin_ashi': {
        const bars = this.#bars;
        bars.length = Math.min(stands, bars.length);
        this.#kept = bars.length;
        return buildHeikinAshiBars(source, forming, { bars, from: bars.length });
      }
      case 'renko': {
        if (size === null) {
          this.#kept = 0;
          return [];
        }
        const resume = this.#resume(stands);
        return buildRenkoBars(
          source,
          size,
          construction.source,
          construction.wicks,
          forming,
          resume,
        );
      }
      case 'line_break':
        return buildLineBreakBars(source, construction.lines, forming, this.#resume(stands));
      default:
        this.#kept = 0;
        return [...buildWith(construction, source, nowMs).bars];
    }
  }

  /** The bars of the candles before `stands` kept, and the candle the build goes on from. */
  #resume(stands: number): { readonly bars: SyntheticBar[]; readonly from: number } {
    const bars = this.#bars;
    bars.length = barsBefore(bars, stands);
    this.#kept = bars.length;
    const last = bars.at(-1);
    return { bars, from: last === undefined ? 0 : last.lastSource + 1 };
  }

  /**
   * Packs the bars over the block from the first the build made again, as `syntheticCandles`
   * does (strictly rising open times, `UNCONFIRMED_CLOSE_TIME` on a forming bar), and finds the
   * first that changed. The block is the same while nothing did.
   */
  #pack(): ConstructedUpdate {
    const bars = this.#bars;
    const held = this.#count;
    const kept = Math.min(this.#kept, held);
    const length = bars.length * BAR_STRIDE;
    if (length > this.#buffer.length) {
      const grown = new Float64Array(Math.max(length, this.#buffer.length * 2, 64 * BAR_STRIDE));
      grown.set(this.#buffer.subarray(0, held * BAR_STRIDE));
      this.#buffer = grown;
    }
    const buffer = this.#buffer;
    let first = -1;
    let previous: number | null =
      kept > 0 ? (buffer[(kept - 1) * BAR_STRIDE + OPEN_TIME] ?? null) : null;
    for (let index = kept; index < bars.length; index += 1) {
      const bar = bars[index];
      if (bar === undefined) continue;
      const openTime: number =
        previous !== null && bar.openTime <= previous ? previous + 1 : bar.openTime;
      previous = openTime;
      const at = index * BAR_STRIDE;
      const closeTime = bar.confirmed ? Math.max(bar.closeTime, openTime) : UNCONFIRMED_CLOSE_TIME;
      if (
        first < 0 &&
        (index >= held ||
          !Object.is(buffer[at + OPEN_TIME], openTime) ||
          !Object.is(buffer[at + CLOSE_TIME], closeTime) ||
          !Object.is(buffer[at + OPEN], bar.open) ||
          !Object.is(buffer[at + HIGH], bar.high) ||
          !Object.is(buffer[at + LOW], bar.low) ||
          !Object.is(buffer[at + CLOSE], bar.close) ||
          !Object.is(buffer[at + VOLUME], bar.volume))
      ) {
        first = index;
      }
      if (first >= 0) {
        buffer[at + OPEN_TIME] = openTime;
        buffer[at + CLOSE_TIME] = closeTime;
        buffer[at + OPEN] = bar.open;
        buffer[at + HIGH] = bar.high;
        buffer[at + LOW] = bar.low;
        buffer[at + CLOSE] = bar.close;
        buffer[at + VOLUME] = bar.volume;
      }
    }
    const from = first < 0 ? Math.min(bars.length, held) : first;
    this.#count = bars.length;
    if (from < bars.length || bars.length !== held || this.#view.length !== length) {
      this.#view = buffer.subarray(0, length);
    }
    return { bars: this.#view, from };
  }
}

/**
 * The bars a price-based `chartType` builds from `candles` (a bar block) by `style`, as a bar
 * block; `null` for a type that draws the candles as they are. A series built once: what a
 * chart keeps between ticks is a `ConstructedBars`.
 */
export function constructedBars(
  candles: Float64Array,
  chartType: ChartType,
  nowMs: number,
  style?: ChartStyle,
): Float64Array | null {
  return new ConstructedBars().update(candles, 0, chartType, style, nowMs)?.bars ?? null;
}
