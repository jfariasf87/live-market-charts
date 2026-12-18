// Extracts transferable `ArrayBuffer`s from decoded Pine output deltas, clones decoded snapshots
// when needed for superseded waiters, and encodes decoded deltas back to protocol JSON `OutputDelta`
// so `PineEngine` callers get exact protocol shapes while worker transport stays zero-copy.
import type {
  ArrowOutput,
  CandleOutput,
  ColorOutput,
  DecodedSeriesTail,
  DecodedStrategyDelta,
  FillOutput,
  MarkerOutput,
  OutputDelta,
  PineOutputSnapshot,
  PlotOutput,
  SeriesTail,
  StrategyDelta,
  StrategyReport,
} from '@md/protocol/pine';
import type {
  DecodedArrowOutput,
  DecodedCandleOutput,
  DecodedColorOutput,
  DecodedFillOutput,
  DecodedMarkerOutput,
  DecodedOutputDelta,
  DecodedOutputSnapshot,
  DecodedPlotOutput,
  DecodedStrategyReport,
} from '../decode/index.ts';

function addBuffer(out: Set<ArrayBuffer>, view: Float64Array | Uint8Array): void {
  if (view.buffer instanceof ArrayBuffer) {
    out.add(view.buffer);
  }
}

function collectPlotBuffers(out: Set<ArrayBuffer>, plot: DecodedPlotOutput): void {
  addBuffer(out, plot.values);
  addBuffer(out, plot.colors);
}

function collectMarkerBuffers(out: Set<ArrayBuffer>, marker: DecodedMarkerOutput): void {
  addBuffer(out, marker.values);
  addBuffer(out, marker.prices);
  addBuffer(out, marker.colors);
  addBuffer(out, marker.textColors);
}

function collectArrowBuffers(out: Set<ArrayBuffer>, arrow: DecodedArrowOutput): void {
  addBuffer(out, arrow.values);
  addBuffer(out, arrow.upColors);
  addBuffer(out, arrow.downColors);
}

function collectColorBuffers(out: Set<ArrayBuffer>, color: DecodedColorOutput): void {
  addBuffer(out, color.colors);
}

function collectFillBuffers(out: Set<ArrayBuffer>, fill: DecodedFillOutput): void {
  addBuffer(out, fill.colors);
  addBuffer(out, fill.gradientTops);
  addBuffer(out, fill.gradientBottoms);
  addBuffer(out, fill.gradientTopColors);
  addBuffer(out, fill.gradientBottomColors);
}

function collectCandleBuffers(out: Set<ArrayBuffer>, candle: DecodedCandleOutput): void {
  addBuffer(out, candle.opens);
  addBuffer(out, candle.highs);
  addBuffer(out, candle.lows);
  addBuffer(out, candle.closes);
  addBuffer(out, candle.colors);
  addBuffer(out, candle.wickColors);
  addBuffer(out, candle.borderColors);
}

function collectSeriesTailBuffers(out: Set<ArrayBuffer>, tail: DecodedSeriesTail): void {
  switch (tail.kind) {
    case 'plot':
      collectPlotBuffers(out, tail);
      return;
    case 'marker':
      collectMarkerBuffers(out, tail);
      return;
    case 'arrow':
      collectArrowBuffers(out, tail);
      return;
    case 'background':
    case 'bar_color':
      collectColorBuffers(out, tail);
      return;
    case 'fill':
      collectFillBuffers(out, tail);
      return;
    case 'candle':
      collectCandleBuffers(out, tail);
      return;
  }
}

/** Collects every unique backing `ArrayBuffer` of every `Float64Array` and `Uint8Array` in `delta`. */
export function collectTransferables(delta: DecodedOutputDelta): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>();
  if (delta.base === null) {
    const { full } = delta;
    for (const plot of full.plots) collectPlotBuffers(buffers, plot);
    for (const marker of full.markers) collectMarkerBuffers(buffers, marker);
    for (const arrow of full.arrows) collectArrowBuffers(buffers, arrow);
    for (const bg of full.backgrounds) collectColorBuffers(buffers, bg);
    for (const bc of full.barColors) collectColorBuffers(buffers, bc);
    for (const fill of full.fills) collectFillBuffers(buffers, fill);
    for (const candle of full.candles) collectCandleBuffers(buffers, candle);
    if (full.strategy !== null) addBuffer(buffers, full.strategy.equity);
  } else {
    for (const tail of delta.series) collectSeriesTailBuffers(buffers, tail);
    if (delta.strategy !== null) addBuffer(buffers, delta.strategy.equity);
  }
  return [...buffers];
}

/** Deep-clones all typed arrays inside a `DecodedOutputSnapshot` so buffers are independent. */
export function cloneDecodedSnapshot(snapshot: DecodedOutputSnapshot): DecodedOutputSnapshot {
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

function encodeNumberChannel(values: Float64Array): (number | null)[] {
  const out = new Array<number | null>(values.length);
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    out[i] = value === undefined || Number.isNaN(value) ? null : value;
  }
  return out;
}

function encodeBoolChannel(values: Uint8Array): boolean[] {
  const out = new Array<boolean>(values.length);
  for (let i = 0; i < values.length; i += 1) {
    out[i] = (values[i] ?? 0) !== 0;
  }
  return out;
}

function encodePlot(plot: DecodedPlotOutput): PlotOutput {
  return {
    id: plot.id,
    title: plot.title,
    color: plot.color,
    lineWidth: plot.lineWidth,
    style: plot.style,
    display: plot.display,
    histBase: plot.histBase,
    forceOverlay: plot.forceOverlay,
    values: encodeNumberChannel(plot.values),
    colors: encodeNumberChannel(plot.colors),
  };
}

function encodeMarker(marker: DecodedMarkerOutput): MarkerOutput {
  return {
    id: marker.id,
    markerKind: marker.markerKind,
    title: marker.title,
    character: marker.character,
    color: marker.color,
    location: marker.location,
    style: marker.style,
    size: marker.size,
    display: marker.display,
    forceOverlay: marker.forceOverlay,
    values: encodeBoolChannel(marker.values),
    prices: encodeNumberChannel(marker.prices),
    colors: encodeNumberChannel(marker.colors),
    texts: [...marker.texts],
    textColors: encodeNumberChannel(marker.textColors),
  };
}

function encodeArrow(arrow: DecodedArrowOutput): ArrowOutput {
  return {
    id: arrow.id,
    title: arrow.title,
    minHeight: arrow.minHeight,
    maxHeight: arrow.maxHeight,
    display: arrow.display,
    forceOverlay: arrow.forceOverlay,
    values: encodeNumberChannel(arrow.values),
    upColors: encodeNumberChannel(arrow.upColors),
    downColors: encodeNumberChannel(arrow.downColors),
  };
}

function encodeColorSeries(series: DecodedColorOutput): ColorOutput {
  return {
    id: series.id,
    title: series.title,
    colors: encodeNumberChannel(series.colors),
  };
}

function encodeFill(fill: DecodedFillOutput): FillOutput {
  return {
    id: fill.id,
    plotA: fill.plotA,
    plotB: fill.plotB,
    title: fill.title,
    colors: encodeNumberChannel(fill.colors),
    gradientTops: encodeNumberChannel(fill.gradientTops),
    gradientBottoms: encodeNumberChannel(fill.gradientBottoms),
    gradientTopColors: encodeNumberChannel(fill.gradientTopColors),
    gradientBottomColors: encodeNumberChannel(fill.gradientBottomColors),
  };
}

function encodeCandle(candle: DecodedCandleOutput): CandleOutput {
  return {
    id: candle.id,
    title: candle.title,
    display: candle.display,
    barStyle: candle.barStyle,
    editable: candle.editable,
    forceOverlay: candle.forceOverlay,
    opens: encodeNumberChannel(candle.opens),
    highs: encodeNumberChannel(candle.highs),
    lows: encodeNumberChannel(candle.lows),
    closes: encodeNumberChannel(candle.closes),
    colors: encodeNumberChannel(candle.colors),
    wickColors: encodeNumberChannel(candle.wickColors),
    borderColors: encodeNumberChannel(candle.borderColors),
  };
}

function encodeStrategyReport(report: DecodedStrategyReport): StrategyReport {
  return {
    settings: report.settings,
    trades: [...report.trades],
    openTrades: [...report.openTrades],
    equity: encodeNumberChannel(report.equity),
    openProfit: report.openProfit,
    chart: report.chart,
  };
}

function encodeStrategyDelta(delta: DecodedStrategyDelta): StrategyDelta {
  return {
    tradesFrom: delta.tradesFrom,
    trades: [...delta.trades],
    openTrades: [...delta.openTrades],
    equityFrom: delta.equityFrom,
    equity: encodeNumberChannel(delta.equity),
    openProfit: delta.openProfit,
  };
}

function encodeSeriesTail(tail: DecodedSeriesTail): SeriesTail {
  switch (tail.kind) {
    case 'plot':
      return { kind: 'plot', from: tail.from, ...encodePlot(tail) };
    case 'marker':
      return { kind: 'marker', from: tail.from, ...encodeMarker(tail) };
    case 'arrow':
      return { kind: 'arrow', from: tail.from, ...encodeArrow(tail) };
    case 'background':
      return { kind: 'background', from: tail.from, ...encodeColorSeries(tail) };
    case 'bar_color':
      return { kind: 'bar_color', from: tail.from, ...encodeColorSeries(tail) };
    case 'fill':
      return { kind: 'fill', from: tail.from, ...encodeFill(tail) };
    case 'candle':
      return { kind: 'candle', from: tail.from, ...encodeCandle(tail) };
  }
}

/** Converts a `DecodedOutputSnapshot` back into its JSON-compatible `PineOutputSnapshot` form. */
export function encodeSnapshot(snapshot: DecodedOutputSnapshot): PineOutputSnapshot {
  return {
    overlay: snapshot.overlay,
    barCount: snapshot.barCount,
    behindChart: snapshot.behindChart,
    plots: snapshot.plots.map(encodePlot),
    hlines: [...snapshot.hlines],
    markers: snapshot.markers.map(encodeMarker),
    arrows: snapshot.arrows.map(encodeArrow),
    backgrounds: snapshot.backgrounds.map(encodeColorSeries),
    barColors: snapshot.barColors.map(encodeColorSeries),
    fills: snapshot.fills.map(encodeFill),
    candles: snapshot.candles.map(encodeCandle),
    lines: [...snapshot.lines],
    labels: [...snapshot.labels],
    boxes: [...snapshot.boxes],
    linefills: [...snapshot.linefills],
    polylines: [...snapshot.polylines],
    tables: [...snapshot.tables],
    strategy: snapshot.strategy === null ? null : encodeStrategyReport(snapshot.strategy),
  };
}

/** Converts a `DecodedOutputDelta` back into a protocol JSON `OutputDelta`. */
export function encodeDelta(delta: DecodedOutputDelta): OutputDelta {
  if (delta.base === null) {
    return {
      rev: delta.rev,
      base: null,
      full: encodeSnapshot(delta.full),
    };
  }
  return {
    rev: delta.rev,
    base: delta.base,
    barCount: delta.barCount,
    series: delta.series.map(encodeSeriesTail),
    drawings: [...delta.drawings],
    removed: [...delta.removed],
    strategy: delta.strategy === null ? null : encodeStrategyDelta(delta.strategy),
  };
}
