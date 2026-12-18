// Decodes JSON Pine output snapshots and deltas into `Decoded` typed-array representations:
// `(number | null)[]` becomes `Float64Array` with `NaN` for `null`, and `boolean[]` becomes
// `Uint8Array` of 0 and 1. Text channels and non-channel fields remain unchanged.
import type {
  ArrowOutput,
  BoxOutput,
  CandleOutput,
  ColorOutput,
  Decoded,
  DecodedSeriesTail,
  DecodedStrategyDelta,
  DrawingUpsert,
  FillOutput,
  HorizontalLine,
  LabelOutput,
  LinefillOutput,
  LineOutput,
  MarkerOutput,
  OutputDelta,
  OutputRef,
  PineOutputSnapshot,
  PlotOutput,
  PolylineOutput,
  SeriesTail,
  StrategyDelta,
  StrategyReport,
  TableOutput,
} from '@md/protocol/pine';

export type DecodedPlotOutput = Decoded<PlotOutput>;
export type DecodedMarkerOutput = Decoded<MarkerOutput>;
export type DecodedArrowOutput = Decoded<ArrowOutput>;
export type DecodedColorOutput = Decoded<ColorOutput>;
export type DecodedFillOutput = Decoded<FillOutput>;
export type DecodedCandleOutput = Decoded<CandleOutput>;
export type DecodedStrategyReport = Decoded<StrategyReport>;

/** A full Pine output snapshot with all numeric and boolean per-bar channels as typed arrays. */
export interface DecodedOutputSnapshot {
  overlay: boolean;
  barCount: number;
  behindChart: boolean;
  plots: DecodedPlotOutput[];
  hlines: HorizontalLine[];
  markers: DecodedMarkerOutput[];
  arrows: DecodedArrowOutput[];
  backgrounds: DecodedColorOutput[];
  barColors: DecodedColorOutput[];
  fills: DecodedFillOutput[];
  candles: DecodedCandleOutput[];
  lines: LineOutput[];
  labels: LabelOutput[];
  boxes: BoxOutput[];
  linefills: LinefillOutput[];
  polylines: PolylineOutput[];
  tables: TableOutput[];
  strategy: DecodedStrategyReport | null;
}

/** A decoded full snapshot delta (`base: null`). */
export interface DecodedFullOutputDelta {
  readonly rev: number;
  readonly base: null;
  readonly full: DecodedOutputSnapshot;
}

/** A decoded incremental change delta (`base: number`). */
export interface DecodedChangeOutputDelta {
  readonly rev: number;
  readonly base: number;
  readonly barCount: number;
  readonly series: DecodedSeriesTail[];
  readonly drawings: DrawingUpsert[];
  readonly removed: OutputRef[];
  readonly strategy: DecodedStrategyDelta | null;
}

/** Either a decoded full snapshot or a decoded incremental change delta. */
export type DecodedOutputDelta = DecodedFullOutputDelta | DecodedChangeOutputDelta;

/** Decodes a JSON number/color channel (`(number | null)[]`) to `Float64Array`, `null` -> `NaN`. */
export function decodeNumberChannel(values: readonly (number | null)[]): Float64Array {
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    out[i] = value === null || value === undefined ? Number.NaN : value;
  }
  return out;
}

/** Decodes a JSON boolean channel (`boolean[]`) to `Uint8Array` (`true` -> 1, `false` -> 0). */
export function decodeBoolChannel(values: readonly boolean[]): Uint8Array {
  const out = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i += 1) {
    out[i] = values[i] ? 1 : 0;
  }
  return out;
}

function decodePlot(plot: PlotOutput): DecodedPlotOutput {
  return {
    id: plot.id,
    title: plot.title,
    color: plot.color,
    lineWidth: plot.lineWidth,
    style: plot.style,
    display: plot.display,
    histBase: plot.histBase,
    forceOverlay: plot.forceOverlay,
    values: decodeNumberChannel(plot.values),
    colors: decodeNumberChannel(plot.colors),
  };
}

function decodeMarker(marker: MarkerOutput): DecodedMarkerOutput {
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
    values: decodeBoolChannel(marker.values),
    prices: decodeNumberChannel(marker.prices),
    colors: decodeNumberChannel(marker.colors),
    texts: [...marker.texts],
    textColors: decodeNumberChannel(marker.textColors),
  };
}

function decodeArrow(arrow: ArrowOutput): DecodedArrowOutput {
  return {
    id: arrow.id,
    title: arrow.title,
    minHeight: arrow.minHeight,
    maxHeight: arrow.maxHeight,
    display: arrow.display,
    forceOverlay: arrow.forceOverlay,
    values: decodeNumberChannel(arrow.values),
    upColors: decodeNumberChannel(arrow.upColors),
    downColors: decodeNumberChannel(arrow.downColors),
  };
}

function decodeColorSeries(series: ColorOutput): DecodedColorOutput {
  return {
    id: series.id,
    title: series.title,
    colors: decodeNumberChannel(series.colors),
  };
}

function decodeFill(fill: FillOutput): DecodedFillOutput {
  return {
    id: fill.id,
    plotA: fill.plotA,
    plotB: fill.plotB,
    title: fill.title,
    colors: decodeNumberChannel(fill.colors),
    gradientTops: decodeNumberChannel(fill.gradientTops),
    gradientBottoms: decodeNumberChannel(fill.gradientBottoms),
    gradientTopColors: decodeNumberChannel(fill.gradientTopColors),
    gradientBottomColors: decodeNumberChannel(fill.gradientBottomColors),
  };
}

function decodeCandle(candle: CandleOutput): DecodedCandleOutput {
  return {
    id: candle.id,
    title: candle.title,
    display: candle.display,
    barStyle: candle.barStyle,
    editable: candle.editable,
    forceOverlay: candle.forceOverlay,
    opens: decodeNumberChannel(candle.opens),
    highs: decodeNumberChannel(candle.highs),
    lows: decodeNumberChannel(candle.lows),
    closes: decodeNumberChannel(candle.closes),
    colors: decodeNumberChannel(candle.colors),
    wickColors: decodeNumberChannel(candle.wickColors),
    borderColors: decodeNumberChannel(candle.borderColors),
  };
}

/** Decodes a strategy report's equity channel to `Float64Array`. */
export function decodeStrategyReport(report: StrategyReport): DecodedStrategyReport {
  return {
    settings: report.settings,
    trades: [...report.trades],
    openTrades: [...report.openTrades],
    equity: decodeNumberChannel(report.equity),
    openProfit: report.openProfit,
    chart: report.chart,
  };
}

/** Decodes a strategy delta's equity channel to `Float64Array`. */
export function decodeStrategyDelta(delta: StrategyDelta): DecodedStrategyDelta {
  return {
    tradesFrom: delta.tradesFrom,
    trades: [...delta.trades],
    openTrades: [...delta.openTrades],
    equityFrom: delta.equityFrom,
    equity: decodeNumberChannel(delta.equity),
    openProfit: delta.openProfit,
  };
}

/** Decodes a series tail's per-bar channels into typed arrays. */
export function decodeSeriesTail(tail: SeriesTail): DecodedSeriesTail {
  switch (tail.kind) {
    case 'plot':
      return { kind: 'plot', from: tail.from, ...decodePlot(tail) };
    case 'marker':
      return { kind: 'marker', from: tail.from, ...decodeMarker(tail) };
    case 'arrow':
      return { kind: 'arrow', from: tail.from, ...decodeArrow(tail) };
    case 'background':
      return { kind: 'background', from: tail.from, ...decodeColorSeries(tail) };
    case 'bar_color':
      return { kind: 'bar_color', from: tail.from, ...decodeColorSeries(tail) };
    case 'fill':
      return { kind: 'fill', from: tail.from, ...decodeFill(tail) };
    case 'candle':
      return { kind: 'candle', from: tail.from, ...decodeCandle(tail) };
  }
}

/** Decodes a full JSON `PineOutputSnapshot` into typed-array channels. */
export function decodeSnapshot(snapshot: PineOutputSnapshot): DecodedOutputSnapshot {
  return {
    overlay: snapshot.overlay,
    barCount: snapshot.barCount,
    behindChart: snapshot.behindChart,
    plots: snapshot.plots.map(decodePlot),
    hlines: [...snapshot.hlines],
    markers: snapshot.markers.map(decodeMarker),
    arrows: snapshot.arrows.map(decodeArrow),
    backgrounds: snapshot.backgrounds.map(decodeColorSeries),
    barColors: snapshot.barColors.map(decodeColorSeries),
    fills: snapshot.fills.map(decodeFill),
    candles: snapshot.candles.map(decodeCandle),
    lines: [...snapshot.lines],
    labels: [...snapshot.labels],
    boxes: [...snapshot.boxes],
    linefills: [...snapshot.linefills],
    polylines: [...snapshot.polylines],
    tables: [...snapshot.tables],
    strategy: snapshot.strategy === null ? null : decodeStrategyReport(snapshot.strategy),
  };
}

/** Decodes an `OutputDelta` (either full or incremental) into typed-array form. */
export function decodeDelta(delta: OutputDelta): DecodedOutputDelta {
  if (delta.base === null) {
    return {
      rev: delta.rev,
      base: null,
      full: decodeSnapshot(delta.full),
    };
  }
  return {
    rev: delta.rev,
    base: delta.base,
    barCount: delta.barCount,
    series: delta.series.map(decodeSeriesTail),
    drawings: [...delta.drawings],
    removed: [...delta.removed],
    strategy: delta.strategy === null ? null : decodeStrategyDelta(delta.strategy),
  };
}
