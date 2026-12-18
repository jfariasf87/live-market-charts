// The bars a chart's scripts run over. `ChartBarsTap` stands between the chart's data feed and the
// chart: it hands every change on to the chart and keeps the market's candles, saying from which
// bar they changed. `PineBars` turns those candles into what the engine's feed must hold (the
// candles themselves, the bars a price-based chart type builds from them, the newest few on a
// phone) and into the operation that brings the feed there: nothing, a splice of its tail, older
// bars in front, or a new feed. A price-based type's bars are built as the chart builds its own,
// by `@md/core/chart/synthetic`'s `ConstructedBars`: a tick rebuilds and sends the tail alone.
import type { ChartHandle } from '@md/chart/api';
import { ConstructedBars } from '@md/core/chart/synthetic';
import { BAR_STRIDE, type MarketRef } from '@md/protocol/base';
import type { ChartStyle, ChartType } from '@md/protocol/layout';
import { sameBars } from './rules.ts';

/** A price-based chart type's bars built once (the chart's own rule), as the strategy runner uses. */
export { constructedBars } from '@md/core/chart/synthetic';

/** What of the chart the data feed drives (`SeriesFeed`'s `FeedChart`). */
export type TappedChart = Pick<
  ChartHandle,
  'setMarket' | 'setBars' | 'spliceBars' | 'prependBars' | 'on'
>;

/**
 * How the candles changed: the market went (no candles until the next ones), the candles changed
 * from bar `from` on (0 is all of them), or `count` older ones came in front.
 */
export type BarsChange =
  | { readonly kind: 'market' }
  | { readonly kind: 'bars'; readonly from: number }
  | { readonly kind: 'prepend'; readonly count: number };

function barsIn(block: Float64Array): number {
  return Math.floor(block.length / BAR_STRIDE);
}

/** The first bar from which `a` and `b` differ, bit for bit, within the shorter of the two. */
function firstDifference(a: Float64Array, b: Float64Array): number {
  const shorter = Math.min(barsIn(a), barsIn(b));
  for (let bar = 0; bar < shorter; bar += 1) {
    const at = bar * BAR_STRIDE;
    if (!sameBars(a.subarray(at, at + BAR_STRIDE), b.subarray(at, at + BAR_STRIDE))) return bar;
  }
  return shorter;
}

/** Hands the data feed's bars to the chart, and keeps and announces them for the chart's scripts. */
export class ChartBarsTap implements TappedChart {
  readonly #chart: TappedChart;
  #buffer = new Float64Array(0);
  #count = 0;
  #market: MarketRef | null = null;
  readonly #listeners = new Set<(change: BarsChange) => void>();

  constructor(chart: TappedChart) {
    this.#chart = chart;
  }

  /** The market's candles as a bar block, oldest first; valid until the next change. */
  get candles(): Float64Array {
    return this.#buffer.subarray(0, this.#count * BAR_STRIDE);
  }

  /** The market the candles are of; `null` before the chart has one. */
  get market(): MarketRef | null {
    return this.#market;
  }

  /** Hears every change of the candles; the function returned stops it. */
  listen(listener: (change: BarsChange) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  setMarket(market: Parameters<ChartHandle['setMarket']>[0]): void {
    this.#chart.setMarket(market);
    this.#market = market === null ? null : market.market;
    this.#count = 0;
    this.#announce({ kind: 'market' });
  }

  setBars(block: Float64Array): void {
    this.#chart.setBars(block);
    this.#replaceFrom(0, block);
  }

  spliceBars(from: number, block: Float64Array): void {
    this.#chart.spliceBars(from, block);
    this.#replaceFrom(Math.min(from, this.#count), block);
  }

  prependBars(block: Float64Array): void {
    this.#chart.prependBars(block);
    const count = barsIn(block);
    if (count === 0) return;
    const grown = new Float64Array((count + this.#count) * BAR_STRIDE);
    grown.set(block.subarray(0, count * BAR_STRIDE));
    grown.set(this.candles, count * BAR_STRIDE);
    this.#buffer = grown;
    this.#count += count;
    this.#announce({ kind: 'prepend', count });
  }

  on: ChartHandle['on'] = (name, listener) => this.#chart.on(name, listener);

  /** Puts `block` in place of the bars from `from` on, and says from where they really changed. */
  #replaceFrom(from: number, block: Float64Array): void {
    const added = barsIn(block);
    const held = this.#count;
    const changedAt = from + firstDifference(this.candles.subarray(from * BAR_STRIDE), block);
    const count = from + added;
    if (count === held && changedAt === count) return;
    if (count * BAR_STRIDE > this.#buffer.length) {
      const grown = new Float64Array(Math.max(count * BAR_STRIDE, this.#buffer.length * 2));
      grown.set(this.#buffer.subarray(0, from * BAR_STRIDE));
      this.#buffer = grown;
    }
    this.#buffer.set(block.subarray(0, added * BAR_STRIDE), from * BAR_STRIDE);
    this.#count = count;
    this.#announce({ kind: 'bars', from: Math.min(changedAt, count, held) });
  }

  #announce(change: BarsChange): void {
    for (const listener of this.#listeners) listener(change);
  }
}

/** What the engine's feed must do to hold the bars the scripts run over. */
export type FeedOp =
  | { readonly kind: 'none' }
  | { readonly kind: 'create'; readonly bars: Float64Array }
  | { readonly kind: 'splice'; readonly from: number; readonly bars: Float64Array }
  | { readonly kind: 'prepend'; readonly bars: Float64Array }
  | { readonly kind: 'drop' };

const NONE: FeedOp = { kind: 'none' };

/** How a new set of bars meets the ones a feed holds. */
export function feedOpBetween(held: Float64Array | null, next: Float64Array): FeedOp {
  if (next.length === 0) return held === null ? NONE : { kind: 'drop' };
  if (held === null || held.length === 0) return { kind: 'create', bars: next };
  if (next.length > held.length) {
    const older = next.length - held.length;
    if (sameBars(next.subarray(older), held)) {
      return { kind: 'prepend', bars: next.slice(0, older) };
    }
  }
  const from = firstDifference(held, next);
  if (from === barsIn(held) && held.length === next.length) return NONE;
  if (from === 0) return { kind: 'create', bars: next };
  return { kind: 'splice', from, bars: next.slice(from * BAR_STRIDE) };
}

/** How the scripts' bars are made from the candles. */
export interface BarsShape {
  /** A price-based type builds its own bars; `null` runs over the candles. */
  readonly constructed: ChartType | null;
  /** The chart's style, which a price-based type builds its bars by. */
  readonly style?: ChartStyle;
  /** The newest bars kept (a phone's cap); `null` keeps them all. */
  readonly cap: number | null;
}

/**
 * The bars the engine's feed holds, and how each change of the candles reaches it. A feed of
 * candles is a window of them and keeps no copy; a feed of constructed bars keeps the bars it was
 * last handed, to find where the next ones differ. Bars an operation carries are copies.
 */
export class PineBars {
  #shape: BarsShape = { constructed: null, cap: null };
  /** The candles as last handed over (a view, valid until they change again). */
  #candles: Float64Array = new Float64Array(0);
  /** Whether the feed exists. */
  #exists = false;
  /** A feed of constructed bars: what it holds. */
  #built: Float64Array | null = null;
  /** The constructed bars, kept between ticks. */
  readonly #constructedBars = new ConstructedBars();
  /** Where in the candles a feed of candles starts. */
  #offset = 0;
  #version = 0;

  /**
   * Counts every change of the feed's bars, and moves for nothing else: what a run's revision
   * knows the bars by (`runRevision`). The same bars handed again leave it where it is, so they
   * run nothing again.
   */
  get version(): number {
    return this.#version;
  }

  /** The feed's bars (a view); empty while there is no feed. */
  get feed(): Float64Array {
    if (!this.#exists) return new Float64Array(0);
    return this.#built ?? this.#candles.subarray(this.#offset * BAR_STRIDE);
  }

  /** Forgets the feed: the next bars make a new one. */
  reset(): void {
    this.#exists = false;
    this.#built = null;
    this.#constructedBars.reset();
    this.#offset = 0;
    this.#version += 1;
  }

  /** A new way of making the bars from `candles`: the feed starts over. */
  reshape(shape: BarsShape, candles: Float64Array, nowMs: number): FeedOp {
    this.#shape = shape;
    this.reset();
    this.#candles = candles;
    return this.#rebuild(nowMs);
  }

  /** The candles changed as `change` says; `candles` is all of them now. */
  update(change: BarsChange, candles: Float64Array, nowMs: number): FeedOp {
    const before = barsIn(this.#candles);
    this.#candles = candles;
    if (change.kind === 'market') {
      const dropped = this.#exists;
      this.reset();
      return dropped ? { kind: 'drop' } : NONE;
    }
    const { constructed, cap } = this.#shape;
    if (constructed !== null || !this.#exists) {
      return this.#rebuild(nowMs, change.kind === 'bars' ? change.from : 0);
    }
    const count = barsIn(candles);
    if (change.kind === 'prepend') {
      if (cap === null) {
        return this.#changed({
          kind: 'prepend',
          bars: candles.slice(0, change.count * BAR_STRIDE),
        });
      }
      this.#offset += change.count;
      // A history shorter than the cap takes the older bars in too.
      return count - this.#offset < cap ? this.#window() : NONE;
    }
    // No bar from there on, and as many as there were: the same bars, which change nothing.
    if (change.from >= count && count === before) return NONE;
    if (change.from <= this.#offset) return this.#window();
    if (cap !== null && count - this.#offset > cap + cap / 2) return this.#window();
    return this.#changed({
      kind: 'splice',
      from: change.from - this.#offset,
      bars: candles.slice(change.from * BAR_STRIDE),
    });
  }

  /**
   * The bars a fresh feed takes now, or how the constructed ones changed: the candles changed from
   * candle `from` on (0 when any may have).
   */
  #rebuild(nowMs: number, from = 0): FeedOp {
    const { constructed, style, cap } = this.#shape;
    if (constructed === null) return this.#window();
    const update = this.#constructedBars.update(this.#candles, from, constructed, style, nowMs);
    const built = this.#limit(update?.bars ?? this.#candles);
    const held = this.#built;
    // The bars before the first that changed are the feed's already: the tail alone goes.
    if (cap === null && this.#exists && held !== null && update !== null && update.from > 0) {
      this.#built = built;
      if (update.from >= barsIn(built) && barsIn(built) === barsIn(held)) return NONE;
      return this.#changed({
        kind: 'splice',
        from: update.from,
        bars: built.slice(update.from * BAR_STRIDE),
      });
    }
    const op = feedOpBetween(this.#exists ? held : null, built);
    if (op.kind === 'none') return op;
    this.#built = op.kind === 'drop' ? null : built.slice();
    this.#exists = op.kind !== 'drop';
    return this.#changed(op);
  }

  /** A new feed of the newest candles the cap keeps. */
  #window(): FeedOp {
    const { cap } = this.#shape;
    const count = barsIn(this.#candles);
    this.#offset = cap === null ? 0 : Math.max(0, count - cap);
    const bars = this.#candles.slice(this.#offset * BAR_STRIDE);
    if (bars.length === 0) {
      const dropped = this.#exists;
      this.#exists = false;
      this.#version += 1;
      return dropped ? { kind: 'drop' } : NONE;
    }
    this.#exists = true;
    return this.#changed({ kind: 'create', bars });
  }

  /** The newest `cap` bars of `bars`. */
  #limit(bars: Float64Array): Float64Array {
    const { cap } = this.#shape;
    if (cap === null || barsIn(bars) <= cap) return bars;
    return bars.subarray((barsIn(bars) - cap) * BAR_STRIDE);
  }

  #changed(op: FeedOp): FeedOp {
    this.#version += 1;
    return op;
  }
}
