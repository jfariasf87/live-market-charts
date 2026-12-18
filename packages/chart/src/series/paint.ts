// Ported from DegenView src/ui/chart/series.rs and src/ui/chart/card/paint.rs (`draw_last_price`)
// (GPL-3.0-only).
// Paints the main price series in any of the 10 v1 chart types (falling back to Candles for any
// other type), clipped to the plot, and the last-price line and tag on the price axis.
import {
  baselineLevelFraction,
  colorsByPreviousClose,
  isSyntheticChartType,
  priceSourceValue,
  type ResolvedChartStyle,
  sanitizeChartStyle,
  upDownColors,
} from '@md/core/chart/kind';
import { BAR_STRIDE, type PackedColor, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import { type ChartType, type PriceSource, V1_CHART_TYPES } from '@md/protocol/layout';
import {
  BAR_OFFSET,
  barCount,
  type CssColor,
  type Ctx2D,
  type FrameState,
  LAYERS,
  type Layer,
} from '../api/index.ts';
import { MIN_PLOT_HEIGHT } from '../layout/index.ts';
import { frameBarColors } from '../pine/series/bar-colors.ts';
import { horizontalLines, useLine } from '../render/index.ts';
import { drawnExtremes } from '../scale/index.ts';
import { crisp, packedCss, tagInk, themeMetrics, withOpacity } from '../theme/index.ts';
import {
  brickHalfWidth,
  candleHalfWidth,
  foldColumns,
  sanePixelsPerPoint,
  snapCandle,
  snapRows,
  UNCONFIRMED_ALPHA,
  WICK_WIDTH,
  wickColumn,
  wickPixels,
} from './geometry.ts';
import {
  barColor,
  type CandleLook,
  candleLook,
  hollowLook,
  isRising,
  type Point,
  type SeriesPalette,
  splitAtLevel,
} from './look.ts';

type V1ChartType = (typeof V1_CHART_TYPES)[number];

const V1_TYPE_SET: ReadonlySet<ChartType> = new Set(V1_CHART_TYPES);

/** The chart type v1 paints: one of `V1_CHART_TYPES`, else Candles as DegenView falls back. */
function effectiveSeriesType(chartType: ChartType): V1ChartType {
  return V1_TYPE_SET.has(chartType) ? (chartType as V1ChartType) : 'candles';
}

const HEX_SURFACE = /^#([0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2})?$/i;
const RGB_SURFACE = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i;

/** Whether `surface` is light enough to pick the light-theme line default. */
function isLightSurface(surface: CssColor): boolean {
  const trimmed = surface.trim();
  const hex = HEX_SURFACE.exec(trimmed);
  if (hex !== null) {
    const digits = hex[1] ?? '';
    const full = digits.length === 3 ? [...digits].map((ch) => ch + ch).join('') : digits;
    const r = Number.parseInt(full.slice(0, 2), 16);
    const g = Number.parseInt(full.slice(2, 4), 16);
    const b = Number.parseInt(full.slice(4, 6), 16);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 128;
  }
  const rgb = RGB_SURFACE.exec(trimmed);
  if (rgb !== null) {
    const r = Number(rgb[1]);
    const g = Number(rgb[2]);
    const b = Number(rgb[3]);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 128;
  }
  return false;
}

/**
 * The line family's default colour on `surface` (`line_default`), lifted a little on dark
 * backgrounds: what a line or an area draws in until its colour is chosen.
 */
export function lineDefaultColor(surface: CssColor): PackedColor {
  return isLightSurface(surface) ? 0x2962ffff : 0x4c8dffff;
}

function lineDefault(surface: CssColor): CssColor {
  return packedCss(lineDefaultColor(surface));
}

function isUnconfirmed(bars: Float64Array, index: number): boolean {
  return (bars[index * BAR_STRIDE + BAR_OFFSET.closeTime] ?? 0) >= UNCONFIRMED_CLOSE_TIME;
}

function previousCloseOf(bars: Float64Array, index: number): number | null {
  return index > 0 ? (bars[(index - 1) * BAR_STRIDE + BAR_OFFSET.close] ?? Number.NaN) : null;
}

function fadeColor(unconfirmed: boolean, color: CssColor): CssColor {
  return unconfirmed ? withOpacity(color, UNCONFIRMED_ALPHA) : color;
}

function mainShown(frame: FrameState): boolean {
  return frame.scale !== null && frame.plot.height >= MIN_PLOT_HEIGHT;
}

/** One scratch candle reused while reading a `PriceSource` off a bar block: no per-bar allocation. */
const scratchBar = {
  openTime: 0,
  closeTime: 0,
  open: 0,
  high: 0,
  low: 0,
  close: 0,
  volume: 0,
};

function readSourceValue(bars: Float64Array, index: number, source: PriceSource): number {
  const at = index * BAR_STRIDE;
  switch (source) {
    case 'open':
      return bars[at + BAR_OFFSET.open] ?? Number.NaN;
    case 'high':
      return bars[at + BAR_OFFSET.high] ?? Number.NaN;
    case 'low':
      return bars[at + BAR_OFFSET.low] ?? Number.NaN;
    case 'close':
      return bars[at + BAR_OFFSET.close] ?? Number.NaN;
    default:
      scratchBar.open = bars[at + BAR_OFFSET.open] ?? Number.NaN;
      scratchBar.high = bars[at + BAR_OFFSET.high] ?? Number.NaN;
      scratchBar.low = bars[at + BAR_OFFSET.low] ?? Number.NaN;
      scratchBar.close = bars[at + BAR_OFFSET.close] ?? Number.NaN;
      return priceSourceValue(source, scratchBar);
  }
}

// MARK: Candles (Candles, Hollow Candles, Heikin Ashi, Renko, Line Break)

interface PendingCandle {
  column: number;
  index: number;
  x: number;
  open: number;
  high: number;
  low: number;
  close: number;
  unconfirmed: boolean;
}

function paintCandle(
  ctx: Ctx2D,
  frame: FrameState,
  x: number,
  halfWidth: number,
  open: number,
  high: number,
  low: number,
  close: number,
  unconfirmed: boolean,
  look: CandleLook,
  ppp: number,
): void {
  const openY = frame.projection.y(open);
  const closeY = frame.projection.y(close);
  const highY = frame.projection.y(high);
  const lowY = frame.projection.y(low);
  if (
    !Number.isFinite(openY) ||
    !Number.isFinite(closeY) ||
    !Number.isFinite(highY) ||
    !Number.isFinite(lowY)
  ) {
    return;
  }
  const rows = snapRows(openY, closeY, highY, lowY, ppp);
  const snapped = snapCandle(x, halfWidth, WICK_WIDTH, frame.window.slotWidth, ppp);
  if (look.wick !== null) {
    const tint = fadeColor(unconfirmed, look.wick);
    const [wickLeft, wickRight] = snapped.wick;
    const wickWidth = wickRight - wickLeft;
    if (rows.body[0] > rows.wick[0]) {
      ctx.fillStyle = tint;
      ctx.fillRect(wickLeft, rows.wick[0], wickWidth, rows.body[0] - rows.wick[0]);
    }
    if (rows.wick[1] > rows.body[1]) {
      ctx.fillStyle = tint;
      ctx.fillRect(wickLeft, rows.body[1], wickWidth, rows.wick[1] - rows.body[1]);
    }
  }
  const [bodyLeft, bodyRight] = snapped.body;
  const [bodyTop, bodyBottom] = rows.body;
  const bodyWidth = bodyRight - bodyLeft;
  const bodyHeight = bodyBottom - bodyTop;
  if (look.body.kind === 'solid') {
    ctx.fillStyle = fadeColor(unconfirmed, look.body.color);
    ctx.fillRect(bodyLeft, bodyTop, bodyWidth, bodyHeight);
  }
  if (look.border !== null) {
    ctx.strokeStyle = fadeColor(unconfirmed, look.border);
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    const insetX = Math.min(0.5, bodyWidth / 2);
    const insetY = Math.min(0.5, bodyHeight / 2);
    ctx.strokeRect(
      bodyLeft + insetX,
      bodyTop + insetY,
      Math.max(bodyWidth - 2 * insetX, 0),
      Math.max(bodyHeight - 2 * insetY, 0),
    );
  }
}

function candleSettingsOf(type: V1ChartType, style: ResolvedChartStyle) {
  switch (type) {
    case 'hollow_candles':
      return style.hollow;
    case 'heikin_ashi':
      return style.heikinAshi;
    case 'renko':
      return style.renko.candle;
    case 'line_break':
      return style.lineBreak.candle;
    default:
      return style.candles;
  }
}

/** A Pine `barcolor()` recolour of the bars in view, by bar index; `null` keeps the chart's own. */
type Recolor = ((barIndex: number) => CssColor | null) | null;

function paintCandles(
  ctx: Ctx2D,
  frame: FrameState,
  type: V1ChartType,
  style: ResolvedChartStyle,
  palette: SeriesPalette,
  start: number,
  end: number,
  recolor: Recolor,
): void {
  const { bars } = frame;
  const settings = candleSettingsOf(type, style);
  const brick = type === 'renko' || type === 'line_break';
  const half = brick
    ? brickHalfWidth(frame.window.slotWidth)
    : candleHalfWidth(frame.window.slotWidth);
  const ppp = sanePixelsPerPoint(frame.size.dpr);
  const wickPx = wickPixels(WICK_WIDTH, ppp);
  const hollow = type === 'hollow_candles';

  const flush = (pending: PendingCandle): void => {
    const previous = previousCloseOf(bars, pending.index);
    const tint = recolor?.(pending.index) ?? null;
    const look = hollow
      ? hollowLook(settings, palette, pending.open, pending.close, previous, tint)
      : candleLook(settings, palette, pending.open, pending.close, previous, tint);
    paintCandle(
      ctx,
      frame,
      pending.x,
      half,
      pending.open,
      pending.high,
      pending.low,
      pending.close,
      pending.unconfirmed,
      look,
      ppp,
    );
  };

  let open: PendingCandle | null = null;
  for (let index = start; index < end; index += 1) {
    const at = index * BAR_STRIDE;
    const barOpen = bars[at + BAR_OFFSET.open] ?? Number.NaN;
    const barHigh = bars[at + BAR_OFFSET.high] ?? Number.NaN;
    const barLow = bars[at + BAR_OFFSET.low] ?? Number.NaN;
    const barClose = bars[at + BAR_OFFSET.close] ?? Number.NaN;
    let high = barHigh;
    let low = barLow;
    if (!brick) {
      const extremes = drawnExtremes(barOpen, barHigh, barLow, barClose);
      high = extremes.high;
      low = extremes.low;
    }
    if (
      !Number.isFinite(barOpen) ||
      !Number.isFinite(barClose) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low)
    ) {
      continue;
    }
    const x = frame.projection.x(index);
    if (!Number.isFinite(x)) continue;
    const column = wickColumn(x, wickPx, ppp);
    const unconfirmed = isUnconfirmed(bars, index);
    if (open !== null && open.column === column) {
      // Bars sharing a pixel column fold into one: combined high/low, the later bar's body & look.
      if (high > open.high) open.high = high;
      if (low < open.low) open.low = low;
      open.index = index;
      open.x = x;
      open.open = barOpen;
      open.close = barClose;
      open.unconfirmed = unconfirmed;
    } else {
      if (open !== null) flush(open);
      open = { column, index, x, open: barOpen, high, low, close: barClose, unconfirmed };
    }
  }
  if (open !== null) flush(open);
}

// MARK: OHLC bars

interface PendingBar {
  column: number;
  index: number;
  x: number;
  open: number;
  high: number;
  low: number;
  close: number;
  unconfirmed: boolean;
}

function paintOhlcBars(
  ctx: Ctx2D,
  frame: FrameState,
  style: ResolvedChartStyle,
  palette: SeriesPalette,
  start: number,
  end: number,
  recolor: Recolor,
): void {
  const { bars } = frame;
  const settings = style.bars;
  const slot = frame.window.slotWidth;
  const tick = Math.min(Math.max(slot * 0.34, 1.5), 7);
  const width = settings.thin ? 1 : Math.min(Math.max(slot * 0.12, 1), 2.5);
  const ppp = sanePixelsPerPoint(frame.size.dpr);
  const strokePx = wickPixels(width, ppp);

  const flush = (pending: PendingBar): void => {
    const highY = frame.projection.y(pending.high);
    const lowY = frame.projection.y(pending.low);
    const openY = frame.projection.y(pending.open);
    const closeY = frame.projection.y(pending.close);
    if (!Number.isFinite(highY) || !Number.isFinite(lowY)) return;
    const tint = fadeColor(
      pending.unconfirmed,
      barColor(
        settings,
        palette,
        pending.open,
        pending.close,
        previousCloseOf(bars, pending.index),
        recolor?.(pending.index) ?? null,
      ),
    );
    ctx.strokeStyle = tint;
    ctx.lineWidth = width;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(pending.x, highY);
    ctx.lineTo(pending.x, lowY);
    if (settings.ticks && Number.isFinite(openY) && Number.isFinite(closeY)) {
      ctx.moveTo(pending.x - tick, openY);
      ctx.lineTo(pending.x, openY);
      ctx.moveTo(pending.x, closeY);
      ctx.lineTo(pending.x + tick, closeY);
    }
    ctx.stroke();
  };

  let open: PendingBar | null = null;
  for (let index = start; index < end; index += 1) {
    const at = index * BAR_STRIDE;
    const barOpen = bars[at + BAR_OFFSET.open] ?? Number.NaN;
    const barHigh = bars[at + BAR_OFFSET.high] ?? Number.NaN;
    const barLow = bars[at + BAR_OFFSET.low] ?? Number.NaN;
    const barClose = bars[at + BAR_OFFSET.close] ?? Number.NaN;
    const { high, low } = drawnExtremes(barOpen, barHigh, barLow, barClose);
    if (!Number.isFinite(high) || !Number.isFinite(low)) continue;
    const x = frame.projection.x(index);
    if (!Number.isFinite(x)) continue;
    const column = wickColumn(x, strokePx, ppp);
    const unconfirmed = isUnconfirmed(bars, index);
    if (open !== null && open.column === column) {
      if (high > open.high) open.high = high;
      if (low < open.low) open.low = low;
      open.index = index;
      open.x = x;
      open.open = barOpen;
      open.close = barClose;
      open.unconfirmed = unconfirmed;
    } else {
      if (open !== null) flush(open);
      open = { column, index, x, open: barOpen, high, low, close: barClose, unconfirmed };
    }
  }
  if (open !== null) flush(open);
}

// MARK: Lines, areas, baseline

/**
 * Contiguous runs of finite `(x, y)` points for `source`: gaps end a run and are never bridged.
 * Zoomed out past a pixel a bar, each run holds a pixel column's highest and lowest point only.
 */
function valueRuns(
  frame: FrameState,
  source: PriceSource,
  start: number,
  end: number,
): readonly (readonly Point[])[] {
  const runs: Point[][] = [];
  let current: Point[] | null = null;
  for (let index = start; index < end; index += 1) {
    const value = readSourceValue(frame.bars, index, source);
    if (!Number.isFinite(value)) {
      current = null;
      continue;
    }
    const x = frame.projection.x(index);
    const y = frame.projection.y(value);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      current = null;
      continue;
    }
    if (current === null) {
      current = [[x, y]];
      runs.push(current);
    } else {
      current.push([x, y]);
    }
  }
  const { slotWidth } = frame.window;
  return runs.map((run) =>
    foldColumns(
      run,
      (point) => point[0],
      (point) => point[1],
      slotWidth,
      frame.size.dpr,
    ),
  );
}

function strokePolyline(ctx: Ctx2D, points: readonly Point[]): void {
  if (points.length < 2) return;
  const first = points[0];
  if (first === undefined) return;
  ctx.beginPath();
  ctx.moveTo(first[0], first[1]);
  for (let index = 1; index < points.length; index += 1) {
    const point = points[index];
    if (point !== undefined) ctx.lineTo(point[0], point[1]);
  }
  ctx.stroke();
}

function paintLine(
  ctx: Ctx2D,
  frame: FrameState,
  style: ResolvedChartStyle,
  start: number,
  end: number,
): void {
  const settings = style.line;
  const tint =
    settings.color !== null ? packedCss(settings.color) : lineDefault(frame.theme.palette.surface);
  const look = { color: tint, width: settings.width, dash: settings.dash } as const;
  for (const run of valueRuns(frame, settings.source, start, end)) {
    if (run.length === 1) {
      const point = run[0];
      if (point !== undefined) {
        ctx.fillStyle = tint;
        ctx.beginPath();
        ctx.arc(point[0], point[1], settings.width, 0, Math.PI * 2);
        ctx.fill();
      }
      continue;
    }
    useLine(ctx, look);
    strokePolyline(ctx, run);
  }
}

function fillBand(
  ctx: Ctx2D,
  points: readonly Point[],
  baseY: number,
  fromY: number,
  fromColor: CssColor,
  toColor: CssColor,
): void {
  const first = points[0];
  const last = points[points.length - 1];
  if (points.length < 2 || first === undefined || last === undefined) return;
  if (Math.abs(baseY - fromY) < 1e-6) {
    ctx.fillStyle = fromColor;
  } else {
    const gradient = ctx.createLinearGradient(0, fromY, 0, baseY);
    gradient.addColorStop(0, fromColor);
    gradient.addColorStop(1, toColor);
    ctx.fillStyle = gradient;
  }
  ctx.beginPath();
  ctx.moveTo(first[0], first[1]);
  for (let index = 1; index < points.length; index += 1) {
    const point = points[index];
    if (point !== undefined) ctx.lineTo(point[0], point[1]);
  }
  ctx.lineTo(last[0], baseY);
  ctx.lineTo(first[0], baseY);
  ctx.closePath();
  ctx.fill();
}

function paintArea(
  ctx: Ctx2D,
  frame: FrameState,
  style: ResolvedChartStyle,
  start: number,
  end: number,
): void {
  const settings = style.area;
  const line =
    settings.line !== null ? packedCss(settings.line) : lineDefault(frame.theme.palette.surface);
  const top = settings.top !== null ? packedCss(settings.top) : withOpacity(line, 0.38);
  const bottom = settings.bottom !== null ? packedCss(settings.bottom) : withOpacity(line, 0);
  const foot = frame.plot.y + frame.plot.height;
  const runs = valueRuns(frame, settings.source, start, end);
  for (const run of runs) {
    if (run.length < 2) continue;
    let minY = foot;
    for (const point of run) {
      if (point[1] < minY) minY = point[1];
    }
    fillBand(ctx, run, foot, minY, top, bottom);
  }
  useLine(ctx, { color: line, width: settings.width, dash: 'solid' });
  for (const run of runs) {
    strokePolyline(ctx, run);
  }
}

function paintBaseline(
  ctx: Ctx2D,
  frame: FrameState,
  style: ResolvedChartStyle,
  palette: SeriesPalette,
  start: number,
  end: number,
): void {
  const settings = style.baseline;
  const { plot } = frame;
  const levelY = plot.y + plot.height - baselineLevelFraction(settings) * plot.height;
  const up = settings.topLine !== null ? packedCss(settings.topLine) : palette.up;
  const down = settings.bottomLine !== null ? packedCss(settings.bottomLine) : palette.down;
  const topFill = settings.topFill !== null ? packedCss(settings.topFill) : withOpacity(up, 0.3);
  const bottomFill =
    settings.bottomFill !== null ? packedCss(settings.bottomFill) : withOpacity(down, 0.3);
  const strokes: { readonly points: readonly Point[]; readonly color: CssColor }[] = [];

  for (const run of valueRuns(frame, settings.source, start, end)) {
    for (const side of splitAtLevel(run, levelY)) {
      if (side.points.length < 2) continue;
      const line = side.above ? up : down;
      const fill = side.above ? topFill : bottomFill;
      let extremeY = levelY;
      for (const point of side.points) {
        if (side.above ? point[1] < extremeY : point[1] > extremeY) {
          extremeY = point[1];
        }
      }
      fillBand(ctx, side.points, levelY, extremeY, fill, withOpacity(fill, 0.1));
      strokes.push({ points: side.points, color: line });
    }
  }

  // The baseline divider sits between the fills and the stroked curve.
  const lineY = crisp(levelY, 1, frame.size.dpr);
  ctx.strokeStyle = withOpacity(frame.theme.palette.textSecondary, 0.6);
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(plot.x, lineY);
  ctx.lineTo(plot.x + plot.width, lineY);
  ctx.stroke();

  for (const stroke of strokes) {
    useLine(ctx, { color: stroke.color, width: settings.width, dash: 'solid' });
    strokePolyline(ctx, stroke.points);
  }
}

// MARK: Columns

interface PendingColumn {
  column: number;
  x: number;
  top: number;
  tint: CssColor;
}

function paintColumns(
  ctx: Ctx2D,
  frame: FrameState,
  style: ResolvedChartStyle,
  palette: SeriesPalette,
  start: number,
  end: number,
): void {
  const { bars } = frame;
  const settings = style.columns;
  const up = settings.up !== null ? packedCss(settings.up) : palette.up;
  const down = settings.down !== null ? packedCss(settings.down) : palette.down;
  const half = Math.min(Math.max(frame.window.slotWidth * 0.4, 0.75), 20);
  const foot = frame.plot.y + frame.plot.height;
  const ppp = sanePixelsPerPoint(frame.size.dpr);
  const colPx = wickPixels(1, ppp);

  const flush = (pending: PendingColumn): void => {
    ctx.fillStyle = pending.tint;
    ctx.fillRect(pending.x - half, pending.top, half * 2, foot - pending.top);
  };

  let open: PendingColumn | null = null;
  for (let index = start; index < end; index += 1) {
    const value = readSourceValue(bars, index, settings.source);
    if (!Number.isFinite(value)) continue;
    const y = frame.projection.y(value);
    const x = frame.projection.x(index);
    if (!Number.isFinite(y) || !Number.isFinite(x)) continue;
    const previous = index > 0 ? readSourceValue(bars, index - 1, settings.source) : null;
    const at = index * BAR_STRIDE;
    const barOpen = bars[at + BAR_OFFSET.open] ?? Number.NaN;
    const barClose = bars[at + BAR_OFFSET.close] ?? Number.NaN;
    const rising = settings.colorByPreviousClose
      ? previous === null || value >= previous
      : barClose >= barOpen;
    const tint = fadeColor(isUnconfirmed(bars, index), rising ? up : down);
    const top = Math.min(y, foot - 1);
    const column = wickColumn(x, colPx, ppp);
    if (open !== null && open.column === column) {
      if (top < open.top) open.top = top;
      open.x = x;
      open.tint = tint;
    } else {
      if (open !== null) flush(open);
      open = { column, x, top, tint };
    }
  }
  if (open !== null) flush(open);
}

// MARK: Series layer

/**
 * The main price series layer (`LAYERS.series`). A script's `barcolor()` recolours the candles,
 * hollow candles and bars (`paint_frame`'s `recolour`); the line family keeps its own colours.
 */
export const seriesLayer: Layer = {
  id: 'series',
  canvas: LAYERS.series.canvas,
  order: LAYERS.series.order,
  reads: ['layout', 'theme', 'look', 'bars', 'view', 'pine'],
  paint(ctx, frame) {
    if (!mainShown(frame)) return;
    const total = barCount(frame.bars);
    const start = Math.max(0, frame.window.start);
    const end = Math.min(total, frame.window.end);
    if (end <= start) return;

    const type = effectiveSeriesType(frame.chartType);
    const style = sanitizeChartStyle(frame.style);
    const palette: SeriesPalette = { up: frame.theme.up, down: frame.theme.down };
    const { plot } = frame;

    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.width, plot.height);
    ctx.clip();

    switch (type) {
      case 'candles':
      case 'hollow_candles':
      case 'heikin_ashi':
      case 'renko':
      case 'line_break':
        paintCandles(ctx, frame, type, style, palette, start, end, frameBarColors(frame));
        break;
      case 'bars':
        paintOhlcBars(ctx, frame, style, palette, start, end, frameBarColors(frame));
        break;
      case 'line':
        paintLine(ctx, frame, style, start, end);
        break;
      case 'area':
        paintArea(ctx, frame, style, start, end);
        break;
      case 'baseline':
        paintBaseline(ctx, frame, style, palette, start, end);
        break;
      case 'columns':
        paintColumns(ctx, frame, style, palette, start, end);
        break;
    }

    ctx.restore();
  },
};

// MARK: Last-price layer

/**
 * The last-price line across the plot and its tag on the price axis (`LAYERS.lastPrice`,
 * `draw_last_price`). On a price-based chart, the constructed series' own last close gets a dashed
 * line and an outlined tag while the market's real last close keeps the solid coloured tag.
 */
export const lastPriceLayer: Layer = {
  id: 'last-price',
  canvas: LAYERS.lastPrice.canvas,
  order: LAYERS.lastPrice.order,
  reads: ['layout', 'theme', 'look', 'bars', 'view'],
  paint(ctx, frame) {
    if (!mainShown(frame)) return;
    const { plot, priceAxis, theme } = frame;
    const plotTop = plot.y;
    const plotBottom = plot.y + plot.height;
    const plotRight = plot.x + plot.width;
    const { tagHalfHeight: half } = themeMetrics(theme);
    const tagX = priceAxis.x + 3;
    const tagWidth = Math.max(priceAxis.width - 6, 0);
    const tagCenterX = tagX + tagWidth / 2;
    const type = effectiveSeriesType(frame.chartType);

    ctx.save();

    if (isSyntheticChartType(type)) {
      const builtCount = barCount(frame.bars);
      if (builtCount > 0) {
        const close = frame.bars[(builtCount - 1) * BAR_STRIDE + BAR_OFFSET.close] ?? Number.NaN;
        const y = frame.projection.y(close);
        if (Number.isFinite(close) && Number.isFinite(y) && y >= plotTop && y <= plotBottom) {
          const tint = theme.palette.textSecondary;
          const lineY = crisp(y, 1, frame.size.dpr);
          ctx.strokeStyle = withOpacity(tint, 0.7);
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(plot.x, lineY);
          ctx.lineTo(plotRight, lineY);
          ctx.stroke();

          ctx.strokeStyle = tint;
          ctx.lineWidth = 1;
          ctx.setLineDash([]);
          ctx.strokeRect(
            tagX + 0.5,
            y - half + 0.5,
            Math.max(tagWidth - 1, 0),
            Math.max(half * 2 - 1, 0),
          );

          ctx.font = theme.priceFont;
          ctx.fillStyle = tint;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(frame.format.tag(close), tagCenterX, y);
        }
      }
    }

    const candleCount = barCount(frame.candles);
    if (candleCount > 0) {
      const lastAt = (candleCount - 1) * BAR_STRIDE;
      const lastOpen = frame.candles[lastAt + BAR_OFFSET.open] ?? Number.NaN;
      const lastClose = frame.candles[lastAt + BAR_OFFSET.close] ?? Number.NaN;
      const y = frame.projection.y(lastClose);
      if (Number.isFinite(lastClose) && Number.isFinite(y) && y >= plotTop && y <= plotBottom) {
        const previousClose =
          candleCount >= 2
            ? (frame.candles[(candleCount - 2) * BAR_STRIDE + BAR_OFFSET.close] ?? Number.NaN)
            : null;
        const [upPacked, downPacked] = upDownColors(type, frame.style);
        const byPreviousClose = colorsByPreviousClose(type, frame.style);
        const rising = isRising(lastOpen, lastClose, previousClose, byPreviousClose);
        const color = packedCss(rising ? upPacked : downPacked);

        horizontalLines(
          ctx,
          plot.x,
          plotRight,
          [y],
          { color: withOpacity(color, 0.65), width: 1, dash: 'dotted' },
          frame.size.dpr,
        );

        ctx.fillStyle = color;
        ctx.fillRect(tagX, y - half, tagWidth, half * 2);

        ctx.font = theme.priceFont;
        ctx.fillStyle = tagInk(theme.palette, color);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(frame.format.tag(lastClose), tagCenterX, y);
      }
    }

    ctx.restore();
  },
};
