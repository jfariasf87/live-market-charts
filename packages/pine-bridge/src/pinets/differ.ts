// Ported from `delta.rs` of this repository's Rust engine crate (removed in F-01).
// Encodes the change between two protocol `PineOutputSnapshot` values as an `OutputDelta`: the
// incremental wire updates the Rust engine emitted, which the output store applies.
import type {
  ArrowOutput,
  ArrowTail,
  BackgroundTail,
  BarColorTail,
  BoxOutput,
  CandleOutput,
  CandleTail,
  ColorOutput,
  DrawingUpsert,
  FillOutput,
  FillTail,
  FullOutputDelta,
  HorizontalLine,
  LabelOutput,
  LinefillOutput,
  LineOutput,
  MarkerOutput,
  MarkerTail,
  OpenTrade,
  OutputDelta,
  OutputKind,
  OutputRef,
  PineOutputSnapshot,
  PlotOutput,
  PlotTail,
  PolylineOutput,
  PolylinePoint,
  SeriesTail,
  Size,
  StrategyDelta,
  StrategyReport,
  StrategySettings,
  TableCell,
  TableOutput,
  Trade,
} from '@md/protocol/pine';

// Values compare as JSON compares them: `===` treats `-0` as equal to `0` and `null` as equal to
// `null`. Protocol snapshots hold `null` for `na` (never NaN).
function samePrimitive<T extends number | string | boolean | null>(a: T, b: T): boolean {
  return a === b;
}

/**
 * The first index at which `nextList` differs from `oldList`, counting a change of length as a
 * difference where the shorter ends (`dto::outputs::first_change`).
 */
function firstChange<T>(
  oldList: readonly T[],
  nextList: readonly T[],
  same: (a: T, b: T) => boolean,
): number | null {
  const len = Math.min(oldList.length, nextList.length);
  for (let i = 0; i < len; i += 1) {
    const a = oldList[i];
    const b = nextList[i];
    if (a === undefined || b === undefined || !same(a, b)) {
      return i;
    }
  }
  return oldList.length === nextList.length ? null : len;
}

function sameList<T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean): boolean {
  return firstChange(a, b, same) === null;
}

function minChange(changes: readonly (number | null)[]): number | null {
  let min: number | null = null;
  for (const change of changes) {
    if (change !== null && (min === null || change < min)) {
      min = change;
    }
  }
  return min;
}

function sameSize(a: Size, b: Size): boolean {
  if (typeof a === 'string' || typeof b === 'string') {
    return a === b;
  }
  return a.points === b.points;
}

function cloneSize(size: Size): Size {
  return typeof size === 'string' ? size : { points: size.points };
}

// MARK: Series operations (Rust's `trait Series`)

interface SeriesOps<T extends { readonly id: number }, Tail extends SeriesTail> {
  readonly kind: Tail['kind'];
  bars(series: T): number;
  sameHeader(a: T, b: T): boolean;
  firstChange(oldSeries: T, nextSeries: T): number | null;
  toTail(series: T, from: number): Tail;
  clone(series: T): T;
}

const PLOT_OPS: SeriesOps<PlotOutput, PlotTail> = {
  kind: 'plot',
  bars: (s) => s.values.length,
  sameHeader: (a, b) =>
    a.id === b.id &&
    a.title === b.title &&
    a.color === b.color &&
    a.lineWidth === b.lineWidth &&
    a.style === b.style &&
    a.display === b.display &&
    a.histBase === b.histBase &&
    a.forceOverlay === b.forceOverlay,
  firstChange: (oldSeries, nextSeries) =>
    minChange([
      firstChange(oldSeries.values, nextSeries.values, samePrimitive),
      firstChange(oldSeries.colors, nextSeries.colors, samePrimitive),
    ]),
  toTail: (s, from) => ({
    kind: 'plot',
    from,
    id: s.id,
    title: s.title,
    color: s.color,
    lineWidth: s.lineWidth,
    style: s.style,
    display: s.display,
    histBase: s.histBase,
    forceOverlay: s.forceOverlay,
    values: s.values.slice(from),
    colors: s.colors.slice(from),
  }),
  clone: (s) => ({
    id: s.id,
    title: s.title,
    color: s.color,
    lineWidth: s.lineWidth,
    style: s.style,
    display: s.display,
    histBase: s.histBase,
    forceOverlay: s.forceOverlay,
    values: [...s.values],
    colors: [...s.colors],
  }),
};

const MARKER_OPS: SeriesOps<MarkerOutput, MarkerTail> = {
  kind: 'marker',
  bars: (s) => s.values.length,
  sameHeader: (a, b) =>
    a.id === b.id &&
    a.markerKind === b.markerKind &&
    a.title === b.title &&
    a.character === b.character &&
    a.color === b.color &&
    a.location === b.location &&
    a.style === b.style &&
    sameSize(a.size, b.size) &&
    a.display === b.display &&
    a.forceOverlay === b.forceOverlay,
  firstChange: (oldSeries, nextSeries) =>
    minChange([
      firstChange(oldSeries.values, nextSeries.values, samePrimitive),
      firstChange(oldSeries.prices, nextSeries.prices, samePrimitive),
      firstChange(oldSeries.colors, nextSeries.colors, samePrimitive),
      firstChange(oldSeries.texts, nextSeries.texts, samePrimitive),
      firstChange(oldSeries.textColors, nextSeries.textColors, samePrimitive),
    ]),
  toTail: (s, from) => ({
    kind: 'marker',
    from,
    id: s.id,
    markerKind: s.markerKind,
    title: s.title,
    character: s.character,
    color: s.color,
    location: s.location,
    style: s.style,
    size: cloneSize(s.size),
    display: s.display,
    forceOverlay: s.forceOverlay,
    values: s.values.slice(from),
    prices: s.prices.slice(from),
    colors: s.colors.slice(from),
    texts: s.texts.slice(from),
    textColors: s.textColors.slice(from),
  }),
  clone: (s) => ({
    id: s.id,
    markerKind: s.markerKind,
    title: s.title,
    character: s.character,
    color: s.color,
    location: s.location,
    style: s.style,
    size: cloneSize(s.size),
    display: s.display,
    forceOverlay: s.forceOverlay,
    values: [...s.values],
    prices: [...s.prices],
    colors: [...s.colors],
    texts: [...s.texts],
    textColors: [...s.textColors],
  }),
};

const ARROW_OPS: SeriesOps<ArrowOutput, ArrowTail> = {
  kind: 'arrow',
  bars: (s) => s.values.length,
  sameHeader: (a, b) =>
    a.id === b.id &&
    a.title === b.title &&
    a.minHeight === b.minHeight &&
    a.maxHeight === b.maxHeight &&
    a.display === b.display &&
    a.forceOverlay === b.forceOverlay,
  firstChange: (oldSeries, nextSeries) =>
    minChange([
      firstChange(oldSeries.values, nextSeries.values, samePrimitive),
      firstChange(oldSeries.upColors, nextSeries.upColors, samePrimitive),
      firstChange(oldSeries.downColors, nextSeries.downColors, samePrimitive),
    ]),
  toTail: (s, from) => ({
    kind: 'arrow',
    from,
    id: s.id,
    title: s.title,
    minHeight: s.minHeight,
    maxHeight: s.maxHeight,
    display: s.display,
    forceOverlay: s.forceOverlay,
    values: s.values.slice(from),
    upColors: s.upColors.slice(from),
    downColors: s.downColors.slice(from),
  }),
  clone: (s) => ({
    id: s.id,
    title: s.title,
    minHeight: s.minHeight,
    maxHeight: s.maxHeight,
    display: s.display,
    forceOverlay: s.forceOverlay,
    values: [...s.values],
    upColors: [...s.upColors],
    downColors: [...s.downColors],
  }),
};

function colorSeriesOps<K extends 'background' | 'bar_color'>(
  kind: K,
): SeriesOps<ColorOutput, K extends 'background' ? BackgroundTail : BarColorTail> {
  return {
    kind,
    bars: (s) => s.colors.length,
    sameHeader: (a, b) => a.id === b.id && a.title === b.title,
    firstChange: (oldSeries, nextSeries) =>
      firstChange(oldSeries.colors, nextSeries.colors, samePrimitive),
    toTail: (s, from) =>
      ({
        kind,
        from,
        id: s.id,
        title: s.title,
        colors: s.colors.slice(from),
      }) as K extends 'background' ? BackgroundTail : BarColorTail,
    clone: (s) => ({
      id: s.id,
      title: s.title,
      colors: [...s.colors],
    }),
  };
}

const BACKGROUND_OPS = colorSeriesOps('background');
const BAR_COLOR_OPS = colorSeriesOps('bar_color');

const FILL_OPS: SeriesOps<FillOutput, FillTail> = {
  kind: 'fill',
  bars: (s) => s.colors.length,
  sameHeader: (a, b) =>
    a.id === b.id && a.plotA === b.plotA && a.plotB === b.plotB && a.title === b.title,
  firstChange: (oldSeries, nextSeries) =>
    minChange([
      firstChange(oldSeries.colors, nextSeries.colors, samePrimitive),
      firstChange(oldSeries.gradientTops, nextSeries.gradientTops, samePrimitive),
      firstChange(oldSeries.gradientBottoms, nextSeries.gradientBottoms, samePrimitive),
      firstChange(oldSeries.gradientTopColors, nextSeries.gradientTopColors, samePrimitive),
      firstChange(oldSeries.gradientBottomColors, nextSeries.gradientBottomColors, samePrimitive),
    ]),
  toTail: (s, from) => ({
    kind: 'fill',
    from,
    id: s.id,
    plotA: s.plotA,
    plotB: s.plotB,
    title: s.title,
    colors: s.colors.slice(from),
    gradientTops: s.gradientTops.slice(from),
    gradientBottoms: s.gradientBottoms.slice(from),
    gradientTopColors: s.gradientTopColors.slice(from),
    gradientBottomColors: s.gradientBottomColors.slice(from),
  }),
  clone: (s) => ({
    id: s.id,
    plotA: s.plotA,
    plotB: s.plotB,
    title: s.title,
    colors: [...s.colors],
    gradientTops: [...s.gradientTops],
    gradientBottoms: [...s.gradientBottoms],
    gradientTopColors: [...s.gradientTopColors],
    gradientBottomColors: [...s.gradientBottomColors],
  }),
};

const CANDLE_OPS: SeriesOps<CandleOutput, CandleTail> = {
  kind: 'candle',
  bars: (s) => s.opens.length,
  sameHeader: (a, b) =>
    a.id === b.id &&
    a.title === b.title &&
    a.display === b.display &&
    a.barStyle === b.barStyle &&
    a.editable === b.editable &&
    a.forceOverlay === b.forceOverlay,
  firstChange: (oldSeries, nextSeries) =>
    minChange([
      firstChange(oldSeries.opens, nextSeries.opens, samePrimitive),
      firstChange(oldSeries.highs, nextSeries.highs, samePrimitive),
      firstChange(oldSeries.lows, nextSeries.lows, samePrimitive),
      firstChange(oldSeries.closes, nextSeries.closes, samePrimitive),
      firstChange(oldSeries.colors, nextSeries.colors, samePrimitive),
      firstChange(oldSeries.wickColors, nextSeries.wickColors, samePrimitive),
      firstChange(oldSeries.borderColors, nextSeries.borderColors, samePrimitive),
    ]),
  toTail: (s, from) => ({
    kind: 'candle',
    from,
    id: s.id,
    title: s.title,
    display: s.display,
    barStyle: s.barStyle,
    editable: s.editable,
    forceOverlay: s.forceOverlay,
    opens: s.opens.slice(from),
    highs: s.highs.slice(from),
    lows: s.lows.slice(from),
    closes: s.closes.slice(from),
    colors: s.colors.slice(from),
    wickColors: s.wickColors.slice(from),
    borderColors: s.borderColors.slice(from),
  }),
  clone: (s) => ({
    id: s.id,
    title: s.title,
    display: s.display,
    barStyle: s.barStyle,
    editable: s.editable,
    forceOverlay: s.forceOverlay,
    opens: [...s.opens],
    highs: [...s.highs],
    lows: [...s.lows],
    closes: [...s.closes],
    colors: [...s.colors],
    wickColors: [...s.wickColors],
    borderColors: [...s.borderColors],
  }),
};

function sameSeries<T extends { readonly id: number }, Tail extends SeriesTail>(
  ops: SeriesOps<T, Tail>,
  a: T,
  b: T,
): boolean {
  return ops.sameHeader(a, b) && ops.firstChange(a, b) === null;
}

// MARK: Drawing operations (Rust's `trait Drawing`)

interface DrawingOps<T extends { readonly id: number }, Upsert extends DrawingUpsert> {
  readonly kind: Upsert['kind'];
  same(a: T, b: T): boolean;
  clone(item: T): T;
  toUpsert(item: T): Upsert;
}

function sameTableCell(a: TableCell, b: TableCell): boolean {
  return (
    a.column === b.column &&
    a.row === b.row &&
    a.text === b.text &&
    a.textColor === b.textColor &&
    a.backgroundColor === b.backgroundColor &&
    sameSize(a.textSize, b.textSize) &&
    a.columnSpan === b.columnSpan &&
    a.rowSpan === b.rowSpan &&
    a.textHorizontalAlign === b.textHorizontalAlign &&
    a.textVerticalAlign === b.textVerticalAlign &&
    a.width === b.width &&
    a.height === b.height &&
    a.tooltip === b.tooltip
  );
}

function cloneTableCell(cell: TableCell): TableCell {
  return { ...cell, textSize: cloneSize(cell.textSize) };
}

function samePolylinePoint(a: PolylinePoint, b: PolylinePoint): boolean {
  return a.index === b.index && a.price === b.price;
}

function clonePolylinePoint(point: PolylinePoint): PolylinePoint {
  return { index: point.index, price: point.price };
}

const HLINE_OPS: DrawingOps<HorizontalLine, Extract<DrawingUpsert, { kind: 'hline' }>> = {
  kind: 'hline',
  same: (a, b) =>
    a.id === b.id &&
    a.value === b.value &&
    a.color === b.color &&
    a.title === b.title &&
    a.style === b.style,
  clone: (item) => ({ ...item }),
  toUpsert: (item) => ({ kind: 'hline', ...item }),
};

const LINE_OPS: DrawingOps<LineOutput, Extract<DrawingUpsert, { kind: 'line' }>> = {
  kind: 'line',
  same: (a, b) =>
    a.id === b.id &&
    a.x1 === b.x1 &&
    a.y1 === b.y1 &&
    a.x2 === b.x2 &&
    a.y2 === b.y2 &&
    a.color === b.color &&
    a.width === b.width &&
    a.style === b.style &&
    a.extend === b.extend &&
    a.timeAnchored === b.timeAnchored &&
    a.forceOverlay === b.forceOverlay,
  clone: (item) => ({ ...item }),
  toUpsert: (item) => ({ kind: 'line', ...item }),
};

const LABEL_OPS: DrawingOps<LabelOutput, Extract<DrawingUpsert, { kind: 'label' }>> = {
  kind: 'label',
  same: (a, b) =>
    a.id === b.id &&
    a.x === b.x &&
    a.y === b.y &&
    a.text === b.text &&
    a.color === b.color &&
    a.textColor === b.textColor &&
    a.style === b.style &&
    sameSize(a.size, b.size) &&
    a.tooltip === b.tooltip &&
    a.textAlign === b.textAlign &&
    a.yloc === b.yloc &&
    a.timeAnchored === b.timeAnchored &&
    a.forceOverlay === b.forceOverlay,
  clone: (item) => ({ ...item, size: cloneSize(item.size) }),
  toUpsert: (item) => ({ kind: 'label', ...item, size: cloneSize(item.size) }),
};

const BOX_OPS: DrawingOps<BoxOutput, Extract<DrawingUpsert, { kind: 'box' }>> = {
  kind: 'box',
  same: (a, b) =>
    a.id === b.id &&
    a.left === b.left &&
    a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom &&
    a.borderColor === b.borderColor &&
    a.borderWidth === b.borderWidth &&
    a.backgroundColor === b.backgroundColor &&
    a.borderStyle === b.borderStyle &&
    a.extend === b.extend &&
    a.text === b.text &&
    a.textColor === b.textColor &&
    sameSize(a.textSize, b.textSize) &&
    a.textHorizontalAlign === b.textHorizontalAlign &&
    a.textVerticalAlign === b.textVerticalAlign &&
    a.timeAnchored === b.timeAnchored &&
    a.forceOverlay === b.forceOverlay,
  clone: (item) => ({ ...item, textSize: cloneSize(item.textSize) }),
  toUpsert: (item) => ({ kind: 'box', ...item, textSize: cloneSize(item.textSize) }),
};

const TABLE_OPS: DrawingOps<TableOutput, Extract<DrawingUpsert, { kind: 'table' }>> = {
  kind: 'table',
  same: (a, b) =>
    a.id === b.id &&
    a.position === b.position &&
    a.columns === b.columns &&
    a.rows === b.rows &&
    a.backgroundColor === b.backgroundColor &&
    a.borderColor === b.borderColor &&
    a.borderWidth === b.borderWidth &&
    a.frameColor === b.frameColor &&
    a.frameWidth === b.frameWidth &&
    sameList(a.cells, b.cells, sameTableCell) &&
    a.forceOverlay === b.forceOverlay,
  clone: (item) => ({ ...item, cells: item.cells.map(cloneTableCell) }),
  toUpsert: (item) => ({ kind: 'table', ...item, cells: item.cells.map(cloneTableCell) }),
};

const LINEFILL_OPS: DrawingOps<LinefillOutput, Extract<DrawingUpsert, { kind: 'linefill' }>> = {
  kind: 'linefill',
  same: (a, b) =>
    a.id === b.id && a.line1 === b.line1 && a.line2 === b.line2 && a.color === b.color,
  clone: (item) => ({ ...item }),
  toUpsert: (item) => ({ kind: 'linefill', ...item }),
};

const POLYLINE_OPS: DrawingOps<PolylineOutput, Extract<DrawingUpsert, { kind: 'polyline' }>> = {
  kind: 'polyline',
  same: (a, b) =>
    a.id === b.id &&
    sameList(a.points, b.points, samePolylinePoint) &&
    a.closed === b.closed &&
    a.lineColor === b.lineColor &&
    a.fillColor === b.fillColor &&
    a.style === b.style &&
    a.width === b.width &&
    a.curved === b.curved &&
    a.forceOverlay === b.forceOverlay,
  clone: (item) => ({ ...item, points: item.points.map(clonePolylinePoint) }),
  toUpsert: (item) => ({ kind: 'polyline', ...item, points: item.points.map(clonePolylinePoint) }),
};

// MARK: Strategy operations

function sameStrategySettings(a: StrategySettings, b: StrategySettings): boolean {
  return (
    a.initialCapital === b.initialCapital &&
    a.quantityType === b.quantityType &&
    a.quantityValue === b.quantityValue &&
    a.commissionType === b.commissionType &&
    a.commissionValue === b.commissionValue &&
    a.slippage === b.slippage &&
    a.pyramiding === b.pyramiding &&
    a.currency === b.currency &&
    a.processOrdersOnClose === b.processOrdersOnClose &&
    a.calcOnEveryTick === b.calcOnEveryTick
  );
}

function sameOpenTrade(a: OpenTrade, b: OpenTrade): boolean {
  return (
    a.entryId === b.entryId &&
    a.entryComment === b.entryComment &&
    a.isLong === b.isLong &&
    a.quantity === b.quantity &&
    a.entryBar === b.entryBar &&
    a.entryTime === b.entryTime &&
    a.entryPrice === b.entryPrice &&
    a.entryCommission === b.entryCommission &&
    a.highestPrice === b.highestPrice &&
    a.lowestPrice === b.lowestPrice
  );
}

function sameTrade(a: Trade, b: Trade): boolean {
  return (
    a.id === b.id &&
    a.entryId === b.entryId &&
    a.entryComment === b.entryComment &&
    a.exitComment === b.exitComment &&
    a.exitId === b.exitId &&
    a.isLong === b.isLong &&
    a.quantity === b.quantity &&
    a.entryBar === b.entryBar &&
    a.entryTime === b.entryTime &&
    a.entryPrice === b.entryPrice &&
    a.exitBar === b.exitBar &&
    a.exitTime === b.exitTime &&
    a.exitPrice === b.exitPrice &&
    a.commission === b.commission &&
    a.profit === b.profit &&
    a.maxRunup === b.maxRunup &&
    a.maxDrawdown === b.maxDrawdown
  );
}

function sameStrategyReport(a: StrategyReport | null, b: StrategyReport | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return (
    a.chart === b.chart &&
    a.openProfit === b.openProfit &&
    sameStrategySettings(a.settings, b.settings) &&
    sameList(a.trades, b.trades, sameTrade) &&
    sameList(a.openTrades, b.openTrades, sameOpenTrade) &&
    sameList(a.equity, b.equity, samePrimitive)
  );
}

function cloneStrategyReport(report: StrategyReport): StrategyReport {
  return {
    settings: { ...report.settings },
    trades: report.trades.map((trade) => ({ ...trade })),
    openTrades: report.openTrades.map((trade) => ({ ...trade })),
    equity: [...report.equity],
    openProfit: report.openProfit,
    chart: report.chart,
  };
}

/**
 * The trades from the first that changed, the equity from the first bar that changed, and the
 * open trades and open profit whole; `null` when nothing changed.
 */
function strategyChanges(base: StrategyReport, next: StrategyReport): StrategyDelta | null {
  const trades = firstChange(base.trades, next.trades, sameTrade);
  const equity = firstChange(base.equity, next.equity, samePrimitive);
  if (
    trades === null &&
    equity === null &&
    sameList(base.openTrades, next.openTrades, sameOpenTrade) &&
    base.openProfit === next.openProfit
  ) {
    return null;
  }
  const tradesFrom = trades ?? next.trades.length;
  const equityFrom = equity ?? next.equity.length;
  return {
    tradesFrom,
    trades: next.trades.slice(tradesFrom).map((trade) => ({ ...trade })),
    openTrades: next.openTrades.map((trade) => ({ ...trade })),
    equityFrom,
    equity: next.equity.slice(equityFrom),
    openProfit: next.openProfit,
  };
}

// MARK: Snapshot comparison, cloning and change collection

function sameSnapshot(a: PineOutputSnapshot, b: PineOutputSnapshot): boolean {
  return (
    a.overlay === b.overlay &&
    a.barCount === b.barCount &&
    a.behindChart === b.behindChart &&
    sameList(a.plots, b.plots, (x, y) => sameSeries(PLOT_OPS, x, y)) &&
    sameList(a.hlines, b.hlines, HLINE_OPS.same) &&
    sameList(a.markers, b.markers, (x, y) => sameSeries(MARKER_OPS, x, y)) &&
    sameList(a.arrows, b.arrows, (x, y) => sameSeries(ARROW_OPS, x, y)) &&
    sameList(a.backgrounds, b.backgrounds, (x, y) => sameSeries(BACKGROUND_OPS, x, y)) &&
    sameList(a.barColors, b.barColors, (x, y) => sameSeries(BAR_COLOR_OPS, x, y)) &&
    sameList(a.fills, b.fills, (x, y) => sameSeries(FILL_OPS, x, y)) &&
    sameList(a.candles, b.candles, (x, y) => sameSeries(CANDLE_OPS, x, y)) &&
    sameList(a.lines, b.lines, LINE_OPS.same) &&
    sameList(a.labels, b.labels, LABEL_OPS.same) &&
    sameList(a.boxes, b.boxes, BOX_OPS.same) &&
    sameList(a.linefills, b.linefills, LINEFILL_OPS.same) &&
    sameList(a.polylines, b.polylines, POLYLINE_OPS.same) &&
    sameList(a.tables, b.tables, TABLE_OPS.same) &&
    sameStrategyReport(a.strategy, b.strategy)
  );
}

function cloneSnapshot(snapshot: PineOutputSnapshot): PineOutputSnapshot {
  return {
    overlay: snapshot.overlay,
    barCount: snapshot.barCount,
    behindChart: snapshot.behindChart,
    plots: snapshot.plots.map(PLOT_OPS.clone),
    hlines: snapshot.hlines.map(HLINE_OPS.clone),
    markers: snapshot.markers.map(MARKER_OPS.clone),
    arrows: snapshot.arrows.map(ARROW_OPS.clone),
    backgrounds: snapshot.backgrounds.map(BACKGROUND_OPS.clone),
    barColors: snapshot.barColors.map(BAR_COLOR_OPS.clone),
    fills: snapshot.fills.map(FILL_OPS.clone),
    candles: snapshot.candles.map(CANDLE_OPS.clone),
    lines: snapshot.lines.map(LINE_OPS.clone),
    labels: snapshot.labels.map(LABEL_OPS.clone),
    boxes: snapshot.boxes.map(BOX_OPS.clone),
    linefills: snapshot.linefills.map(LINEFILL_OPS.clone),
    polylines: snapshot.polylines.map(POLYLINE_OPS.clone),
    tables: snapshot.tables.map(TABLE_OPS.clone),
    strategy: snapshot.strategy === null ? null : cloneStrategyReport(snapshot.strategy),
  };
}

/**
 * Whether `next` can travel as changes against `base`: a change delta has no place for the
 * overlay flags, the strategy's settings and chart kind, or a strategy that appears or goes.
 */
function follows(base: PineOutputSnapshot, next: PineOutputSnapshot): boolean {
  if (base.overlay !== next.overlay || base.behindChart !== next.behindChart) {
    return false;
  }
  if (base.strategy === null && next.strategy === null) {
    return true;
  }
  if (base.strategy === null || next.strategy === null) {
    return false;
  }
  return (
    sameStrategySettings(base.strategy.settings, next.strategy.settings) &&
    base.strategy.chart === next.strategy.chart
  );
}

interface Changes {
  readonly series: SeriesTail[];
  readonly drawings: DrawingUpsert[];
  readonly removed: OutputRef[];
}

function collectRemoved(
  removed: OutputRef[],
  kind: OutputKind,
  base: readonly { readonly id: number }[],
  next: readonly { readonly id: number }[],
): void {
  const kept = new Set<number>();
  for (const item of next) {
    kept.add(item.id);
  }
  for (const item of base) {
    if (!kept.has(item.id)) {
      removed.push({ kind, id: item.id });
    }
  }
}

/**
 * A series new in `next` goes from bar 0; one in both from its first changed bar, or from its end
 * (with empty channels) when only its header changed.
 */
function diffSeries<T extends { readonly id: number }, Tail extends SeriesTail>(
  changes: Changes,
  base: readonly T[],
  next: readonly T[],
  ops: SeriesOps<T, Tail>,
): void {
  const oldById = new Map<number, T>();
  for (const item of base) {
    oldById.set(item.id, item);
  }
  for (const series of next) {
    const old = oldById.get(series.id);
    let from: number | null;
    if (old === undefined) {
      from = 0;
    } else {
      from = ops.firstChange(old, series);
      if (from === null && !ops.sameHeader(old, series)) {
        from = ops.bars(series);
      }
    }
    if (from !== null) {
      changes.series.push(ops.toTail(series, from));
    }
  }
  collectRemoved(changes.removed, ops.kind, base, next);
}

function diffDrawings<T extends { readonly id: number }, Upsert extends DrawingUpsert>(
  changes: Changes,
  base: readonly T[],
  next: readonly T[],
  ops: DrawingOps<T, Upsert>,
): void {
  const oldById = new Map<number, T>();
  for (const item of base) {
    oldById.set(item.id, item);
  }
  for (const drawing of next) {
    const old = oldById.get(drawing.id);
    if (old === undefined || !ops.same(old, drawing)) {
      changes.drawings.push(ops.toUpsert(drawing));
    }
  }
  collectRemoved(changes.removed, ops.kind, base, next);
}

/** The last output one instance emitted, and its revision (Rust's `DeltaState`). */
export class DeltaState {
  #rev = 0;
  #last: PineOutputSnapshot | null = null;

  /** The whole of `snapshot`; the revision moves on only when it differs from the last one. */
  full(snapshot: PineOutputSnapshot): FullOutputDelta {
    return this.#emitFull(snapshot);
  }

  /**
   * `snapshot` as changes against the last output emitted; the whole output instead when there
   * is none yet, when `rebuilt`, or when a change delta cannot carry what changed.
   */
  encode(snapshot: PineOutputSnapshot, rebuilt: boolean): OutputDelta {
    const base = this.#last;
    if (base === null || rebuilt || !follows(base, snapshot)) {
      return this.#emitFull(snapshot);
    }

    const changes: Changes = { series: [], drawings: [], removed: [] };
    diffSeries(changes, base.plots, snapshot.plots, PLOT_OPS);
    diffSeries(changes, base.markers, snapshot.markers, MARKER_OPS);
    diffSeries(changes, base.arrows, snapshot.arrows, ARROW_OPS);
    diffSeries(changes, base.backgrounds, snapshot.backgrounds, BACKGROUND_OPS);
    diffSeries(changes, base.barColors, snapshot.barColors, BAR_COLOR_OPS);
    diffSeries(changes, base.fills, snapshot.fills, FILL_OPS);
    diffSeries(changes, base.candles, snapshot.candles, CANDLE_OPS);
    diffDrawings(changes, base.hlines, snapshot.hlines, HLINE_OPS);
    diffDrawings(changes, base.lines, snapshot.lines, LINE_OPS);
    diffDrawings(changes, base.labels, snapshot.labels, LABEL_OPS);
    diffDrawings(changes, base.boxes, snapshot.boxes, BOX_OPS);
    diffDrawings(changes, base.tables, snapshot.tables, TABLE_OPS);
    diffDrawings(changes, base.linefills, snapshot.linefills, LINEFILL_OPS);
    diffDrawings(changes, base.polylines, snapshot.polylines, POLYLINE_OPS);

    const strategy =
      base.strategy !== null && snapshot.strategy !== null
        ? strategyChanges(base.strategy, snapshot.strategy)
        : null;

    const changed =
      base.barCount !== snapshot.barCount ||
      changes.series.length > 0 ||
      changes.drawings.length > 0 ||
      changes.removed.length > 0 ||
      strategy !== null;

    const baseRev = this.#rev;
    if (changed) {
      this.#rev += 1;
      this.#last = cloneSnapshot(snapshot);
    }

    return {
      rev: this.#rev,
      base: baseRev,
      barCount: snapshot.barCount,
      series: changes.series,
      drawings: changes.drawings,
      removed: changes.removed,
      strategy,
    };
  }

  #emitFull(next: PineOutputSnapshot): FullOutputDelta {
    if (this.#last === null || !sameSnapshot(this.#last, next)) {
      this.#rev += 1;
      this.#last = cloneSnapshot(next);
    }
    return {
      rev: this.#rev,
      base: null,
      full: cloneSnapshot(next),
    };
  }
}
