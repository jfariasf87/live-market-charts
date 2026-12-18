// Holds one script instance's decoded Pine output and applies `OutputDelta`s in protocol order:
// removals, series tails, drawing upserts, then strategy. Checks `base` against the current
// revision and signals `needs_snapshot` when out of sync so the host can resync.
import type { DecodedSeriesTail, DrawingUpsert, OutputDelta, OutputRef } from '@md/protocol/pine';
import {
  type DecodedArrowOutput,
  type DecodedCandleOutput,
  type DecodedColorOutput,
  type DecodedFillOutput,
  type DecodedMarkerOutput,
  type DecodedOutputDelta,
  type DecodedOutputSnapshot,
  type DecodedPlotOutput,
  decodeDelta,
} from '../decode/index.ts';

/** Outcome of applying a delta to `PineOutputStore`. */
export type ApplyResult =
  | { readonly kind: 'applied'; readonly rev: number; readonly changed: boolean }
  | {
      readonly kind: 'needs_snapshot';
      readonly expectedBase: number | null;
      readonly receivedBase: number;
    };

/** A typed array's constructor, as the channel splice makes its views and buffers. */
interface ChannelType<C extends Float64Array | Uint8Array> {
  new (length: number): C;
  new (buffer: ArrayBuffer, byteOffset: number, length: number): C;
}

/**
 * `existing`, an array the store owns, with its bars from `from` on replaced by `tail`. The store
 * keeps each per-bar channel in a buffer with room to grow and shows a view of the bars it holds:
 * a tail is written in place when the room holds it, and a channel outgrowing its room moves to a
 * buffer twice as large, so a one-bar delta neither allocates nor copies the history (the chart
 * accuracy review's R7). A view of the new length is returned, `existing` itself when it stays.
 */
function spliceOwned<C extends Float64Array | Uint8Array>(
  type: ChannelType<C>,
  existing: C,
  from: number,
  tail: C,
): C {
  const length = from + tail.length;
  const buffer = existing.buffer;
  const room = buffer.byteLength / existing.BYTES_PER_ELEMENT;
  if (buffer instanceof ArrayBuffer && existing.byteOffset === 0 && length <= room) {
    const view = length === existing.length ? existing : new type(buffer, 0, length);
    view.set(tail, from);
    return view;
  }
  const grown = new type(Math.max(length, room * 2));
  grown.set(existing.subarray(0, from), 0);
  grown.set(tail, from);
  return length === grown.length ? grown : new type(grown.buffer as ArrayBuffer, 0, length);
}

function spliceFloat64(existing: Float64Array, from: number, tail: Float64Array): Float64Array {
  return spliceOwned(Float64Array, existing, from, tail);
}

function spliceUint8(existing: Uint8Array, from: number, tail: Uint8Array): Uint8Array {
  return spliceOwned(Uint8Array, existing, from, tail);
}

/** `existing`, a list the store owns, with its items from `from` on replaced by `tail`, in place. */
function spliceArray<T>(existing: readonly T[], from: number, tail: readonly T[]): T[] {
  const owned = existing as T[];
  owned.length = from;
  for (const item of tail) owned.push(item);
  return owned;
}

/** Inserts `item` into `list`, maintaining ascending `id` order. */
function insertSorted<T extends { readonly id: number }>(list: T[], item: T): void {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const entry = list[mid];
    if (entry !== undefined && entry.id < item.id) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  list.splice(lo, 0, item);
}

/** Replaces existing item with the same `id`, or inserts in sorted `id` order. */
function upsertSorted<T extends { readonly id: number }>(list: T[], item: T): void {
  const index = list.findIndex((entry) => entry.id === item.id);
  if (index >= 0) {
    list[index] = item;
  } else {
    insertSorted(list, item);
  }
}

/** Removes the item with `id` from `list`, if present. */
function removeById<T extends { readonly id: number }>(list: T[], id: number): void {
  const index = list.findIndex((entry) => entry.id === id);
  if (index >= 0) {
    list.splice(index, 1);
  }
}

function removeRef(output: DecodedOutputSnapshot, ref: OutputRef): void {
  switch (ref.kind) {
    case 'plot':
      removeById(output.plots, ref.id);
      return;
    case 'marker':
      removeById(output.markers, ref.id);
      return;
    case 'arrow':
      removeById(output.arrows, ref.id);
      return;
    case 'background':
      removeById(output.backgrounds, ref.id);
      return;
    case 'bar_color':
      removeById(output.barColors, ref.id);
      return;
    case 'fill':
      removeById(output.fills, ref.id);
      return;
    case 'candle':
      removeById(output.candles, ref.id);
      return;
    case 'hline':
      removeById(output.hlines, ref.id);
      return;
    case 'line':
      removeById(output.lines, ref.id);
      return;
    case 'label':
      removeById(output.labels, ref.id);
      return;
    case 'box':
      removeById(output.boxes, ref.id);
      return;
    case 'table':
      removeById(output.tables, ref.id);
      return;
    case 'linefill':
      removeById(output.linefills, ref.id);
      return;
    case 'polyline':
      removeById(output.polylines, ref.id);
      return;
  }
}

function seriesLength(output: DecodedOutputSnapshot, tail: DecodedSeriesTail): number | null {
  switch (tail.kind) {
    case 'plot':
      return output.plots.find((s) => s.id === tail.id)?.values.length ?? null;
    case 'marker':
      return output.markers.find((s) => s.id === tail.id)?.values.length ?? null;
    case 'arrow':
      return output.arrows.find((s) => s.id === tail.id)?.values.length ?? null;
    case 'background':
      return output.backgrounds.find((s) => s.id === tail.id)?.colors.length ?? null;
    case 'bar_color':
      return output.barColors.find((s) => s.id === tail.id)?.colors.length ?? null;
    case 'fill':
      return output.fills.find((s) => s.id === tail.id)?.colors.length ?? null;
    case 'candle':
      return output.candles.find((s) => s.id === tail.id)?.opens.length ?? null;
  }
}

function applySeriesTail(output: DecodedOutputSnapshot, tail: DecodedSeriesTail): void {
  switch (tail.kind) {
    case 'plot': {
      const existing = output.plots.find((s) => s.id === tail.id);
      const next: DecodedPlotOutput = {
        id: tail.id,
        title: tail.title,
        color: tail.color,
        lineWidth: tail.lineWidth,
        style: tail.style,
        display: tail.display,
        histBase: tail.histBase,
        forceOverlay: tail.forceOverlay,
        values:
          existing === undefined
            ? new Float64Array(tail.values)
            : spliceFloat64(existing.values, tail.from, tail.values),
        colors:
          existing === undefined
            ? new Float64Array(tail.colors)
            : spliceFloat64(existing.colors, tail.from, tail.colors),
      };
      upsertSorted(output.plots, next);
      return;
    }
    case 'marker': {
      const existing = output.markers.find((s) => s.id === tail.id);
      const next: DecodedMarkerOutput = {
        id: tail.id,
        markerKind: tail.markerKind,
        title: tail.title,
        character: tail.character,
        color: tail.color,
        location: tail.location,
        style: tail.style,
        size: tail.size,
        display: tail.display,
        forceOverlay: tail.forceOverlay,
        values:
          existing === undefined
            ? new Uint8Array(tail.values)
            : spliceUint8(existing.values, tail.from, tail.values),
        prices:
          existing === undefined
            ? new Float64Array(tail.prices)
            : spliceFloat64(existing.prices, tail.from, tail.prices),
        colors:
          existing === undefined
            ? new Float64Array(tail.colors)
            : spliceFloat64(existing.colors, tail.from, tail.colors),
        texts:
          existing === undefined
            ? [...tail.texts]
            : spliceArray(existing.texts, tail.from, tail.texts),
        textColors:
          existing === undefined
            ? new Float64Array(tail.textColors)
            : spliceFloat64(existing.textColors, tail.from, tail.textColors),
      };
      upsertSorted(output.markers, next);
      return;
    }
    case 'arrow': {
      const existing = output.arrows.find((s) => s.id === tail.id);
      const next: DecodedArrowOutput = {
        id: tail.id,
        title: tail.title,
        minHeight: tail.minHeight,
        maxHeight: tail.maxHeight,
        display: tail.display,
        forceOverlay: tail.forceOverlay,
        values:
          existing === undefined
            ? new Float64Array(tail.values)
            : spliceFloat64(existing.values, tail.from, tail.values),
        upColors:
          existing === undefined
            ? new Float64Array(tail.upColors)
            : spliceFloat64(existing.upColors, tail.from, tail.upColors),
        downColors:
          existing === undefined
            ? new Float64Array(tail.downColors)
            : spliceFloat64(existing.downColors, tail.from, tail.downColors),
      };
      upsertSorted(output.arrows, next);
      return;
    }
    case 'background': {
      const existing = output.backgrounds.find((s) => s.id === tail.id);
      const next: DecodedColorOutput = {
        id: tail.id,
        title: tail.title,
        colors:
          existing === undefined
            ? new Float64Array(tail.colors)
            : spliceFloat64(existing.colors, tail.from, tail.colors),
      };
      upsertSorted(output.backgrounds, next);
      return;
    }
    case 'bar_color': {
      const existing = output.barColors.find((s) => s.id === tail.id);
      const next: DecodedColorOutput = {
        id: tail.id,
        title: tail.title,
        colors:
          existing === undefined
            ? new Float64Array(tail.colors)
            : spliceFloat64(existing.colors, tail.from, tail.colors),
      };
      upsertSorted(output.barColors, next);
      return;
    }
    case 'fill': {
      const existing = output.fills.find((s) => s.id === tail.id);
      const next: DecodedFillOutput = {
        id: tail.id,
        plotA: tail.plotA,
        plotB: tail.plotB,
        title: tail.title,
        colors:
          existing === undefined
            ? new Float64Array(tail.colors)
            : spliceFloat64(existing.colors, tail.from, tail.colors),
        gradientTops:
          existing === undefined
            ? new Float64Array(tail.gradientTops)
            : spliceFloat64(existing.gradientTops, tail.from, tail.gradientTops),
        gradientBottoms:
          existing === undefined
            ? new Float64Array(tail.gradientBottoms)
            : spliceFloat64(existing.gradientBottoms, tail.from, tail.gradientBottoms),
        gradientTopColors:
          existing === undefined
            ? new Float64Array(tail.gradientTopColors)
            : spliceFloat64(existing.gradientTopColors, tail.from, tail.gradientTopColors),
        gradientBottomColors:
          existing === undefined
            ? new Float64Array(tail.gradientBottomColors)
            : spliceFloat64(existing.gradientBottomColors, tail.from, tail.gradientBottomColors),
      };
      upsertSorted(output.fills, next);
      return;
    }
    case 'candle': {
      const existing = output.candles.find((s) => s.id === tail.id);
      const next: DecodedCandleOutput = {
        id: tail.id,
        title: tail.title,
        display: tail.display,
        barStyle: tail.barStyle,
        editable: tail.editable,
        forceOverlay: tail.forceOverlay,
        opens:
          existing === undefined
            ? new Float64Array(tail.opens)
            : spliceFloat64(existing.opens, tail.from, tail.opens),
        highs:
          existing === undefined
            ? new Float64Array(tail.highs)
            : spliceFloat64(existing.highs, tail.from, tail.highs),
        lows:
          existing === undefined
            ? new Float64Array(tail.lows)
            : spliceFloat64(existing.lows, tail.from, tail.lows),
        closes:
          existing === undefined
            ? new Float64Array(tail.closes)
            : spliceFloat64(existing.closes, tail.from, tail.closes),
        colors:
          existing === undefined
            ? new Float64Array(tail.colors)
            : spliceFloat64(existing.colors, tail.from, tail.colors),
        wickColors:
          existing === undefined
            ? new Float64Array(tail.wickColors)
            : spliceFloat64(existing.wickColors, tail.from, tail.wickColors),
        borderColors:
          existing === undefined
            ? new Float64Array(tail.borderColors)
            : spliceFloat64(existing.borderColors, tail.from, tail.borderColors),
      };
      upsertSorted(output.candles, next);
      return;
    }
  }
}

function applyDrawingUpsert(output: DecodedOutputSnapshot, upsert: DrawingUpsert): void {
  switch (upsert.kind) {
    case 'hline': {
      const { kind: _kind, ...item } = upsert;
      upsertSorted(output.hlines, item);
      return;
    }
    case 'line': {
      const { kind: _kind, ...item } = upsert;
      upsertSorted(output.lines, item);
      return;
    }
    case 'label': {
      const { kind: _kind, ...item } = upsert;
      upsertSorted(output.labels, item);
      return;
    }
    case 'box': {
      const { kind: _kind, ...item } = upsert;
      upsertSorted(output.boxes, item);
      return;
    }
    case 'table': {
      const { kind: _kind, ...item } = upsert;
      upsertSorted(output.tables, item);
      return;
    }
    case 'linefill': {
      const { kind: _kind, ...item } = upsert;
      upsertSorted(output.linefills, item);
      return;
    }
    case 'polyline': {
      const { kind: _kind, ...item } = upsert;
      upsertSorted(output.polylines, item);
      return;
    }
  }
}

function cloneSnapshot(snapshot: DecodedOutputSnapshot): DecodedOutputSnapshot {
  return {
    overlay: snapshot.overlay,
    barCount: snapshot.barCount,
    behindChart: snapshot.behindChart,
    plots: snapshot.plots.map((p) => ({
      ...p,
      values: new Float64Array(p.values),
      colors: new Float64Array(p.colors),
    })),
    hlines: [...snapshot.hlines],
    markers: snapshot.markers.map((m) => ({
      ...m,
      values: new Uint8Array(m.values),
      prices: new Float64Array(m.prices),
      colors: new Float64Array(m.colors),
      texts: [...m.texts],
      textColors: new Float64Array(m.textColors),
    })),
    arrows: snapshot.arrows.map((a) => ({
      ...a,
      values: new Float64Array(a.values),
      upColors: new Float64Array(a.upColors),
      downColors: new Float64Array(a.downColors),
    })),
    backgrounds: snapshot.backgrounds.map((b) => ({
      ...b,
      colors: new Float64Array(b.colors),
    })),
    barColors: snapshot.barColors.map((b) => ({
      ...b,
      colors: new Float64Array(b.colors),
    })),
    fills: snapshot.fills.map((f) => ({
      ...f,
      colors: new Float64Array(f.colors),
      gradientTops: new Float64Array(f.gradientTops),
      gradientBottoms: new Float64Array(f.gradientBottoms),
      gradientTopColors: new Float64Array(f.gradientTopColors),
      gradientBottomColors: new Float64Array(f.gradientBottomColors),
    })),
    candles: snapshot.candles.map((c) => ({
      ...c,
      opens: new Float64Array(c.opens),
      highs: new Float64Array(c.highs),
      lows: new Float64Array(c.lows),
      closes: new Float64Array(c.closes),
      colors: new Float64Array(c.colors),
      wickColors: new Float64Array(c.wickColors),
      borderColors: new Float64Array(c.borderColors),
    })),
    lines: [...snapshot.lines],
    labels: [...snapshot.labels],
    boxes: [...snapshot.boxes],
    linefills: [...snapshot.linefills],
    polylines: [...snapshot.polylines],
    tables: [...snapshot.tables],
    strategy:
      snapshot.strategy === null
        ? null
        : {
            ...snapshot.strategy,
            trades: [...snapshot.strategy.trades],
            openTrades: [...snapshot.strategy.openTrades],
            equity: new Float64Array(snapshot.strategy.equity),
          },
  };
}

/**
 * Holds one instance's decoded Pine output and applies `OutputDelta` updates.
 * Returns `{ kind: 'needs_snapshot' }` when a change delta's `base` does not match `rev`.
 */
export class PineOutputStore {
  #rev: number | null = null;
  #output: DecodedOutputSnapshot | null = null;

  /** Current output revision, or `null` before the first snapshot. */
  get rev(): number | null {
    return this.#rev;
  }

  /** Current decoded output snapshot, or `null` before the first snapshot. */
  get output(): DecodedOutputSnapshot | null {
    return this.#output;
  }

  /** Clears the stored revision and output. */
  reset(): void {
    this.#rev = null;
    this.#output = null;
  }

  /** Decodes a wire JSON `OutputDelta` and applies it to the store. */
  apply(delta: OutputDelta): ApplyResult {
    return this.applyDecoded(decodeDelta(delta));
  }

  /** Applies an already-decoded delta (e.g. transferred from a Worker) to the store. */
  applyDecoded(delta: DecodedOutputDelta): ApplyResult {
    if (delta.base === null) {
      this.#output = cloneSnapshot(delta.full);
      this.#rev = delta.rev;
      return { kind: 'applied', rev: delta.rev, changed: true };
    }

    if (this.#output === null || this.#rev === null || delta.base !== this.#rev) {
      return {
        kind: 'needs_snapshot',
        expectedBase: this.#rev,
        receivedBase: delta.base,
      };
    }

    if (delta.rev === this.#rev) {
      return { kind: 'applied', rev: this.#rev, changed: false };
    }

    // Validate tail offsets and strategy preconditions before mutating so an out-of-sync delta
    // never leaves the store half-updated.
    const output = this.#output;
    for (const tail of delta.series) {
      const length = seriesLength(output, tail);
      if (length === null) {
        if (tail.from !== 0) {
          return { kind: 'needs_snapshot', expectedBase: this.#rev, receivedBase: delta.base };
        }
      } else if (tail.from > length) {
        return { kind: 'needs_snapshot', expectedBase: this.#rev, receivedBase: delta.base };
      }
    }
    if (delta.strategy !== null) {
      if (
        output.strategy === null ||
        delta.strategy.tradesFrom > output.strategy.trades.length ||
        delta.strategy.equityFrom > output.strategy.equity.length
      ) {
        return { kind: 'needs_snapshot', expectedBase: this.#rev, receivedBase: delta.base };
      }
    }

    // Apply in protocol order: removals, series tails, drawing upserts, strategy, barCount.
    for (const ref of delta.removed) {
      removeRef(output, ref);
    }
    for (const tail of delta.series) {
      applySeriesTail(output, tail);
    }
    for (const upsert of delta.drawings) {
      applyDrawingUpsert(output, upsert);
    }
    if (delta.strategy !== null && output.strategy !== null) {
      output.strategy = {
        ...output.strategy,
        trades: spliceArray(
          output.strategy.trades,
          delta.strategy.tradesFrom,
          delta.strategy.trades,
        ),
        openTrades: [...delta.strategy.openTrades],
        equity: spliceFloat64(
          output.strategy.equity,
          delta.strategy.equityFrom,
          delta.strategy.equity,
        ),
        openProfit: delta.strategy.openProfit,
      };
    }

    output.barCount = delta.barCount;
    this.#rev = delta.rev;
    return { kind: 'applied', rev: delta.rev, changed: true };
  }
}
