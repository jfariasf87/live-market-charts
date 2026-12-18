// Ported from DegenView src/ui/chart/card/crosshair.rs (`readout_rows`, `readout_items`,
// `flow_readout`, `paint_ohlc_readout`), src/ui/chart/card/overlays.rs (`paint_overlay_rings`)
// and src/ui/chart/card/overlay_card.rs (`overlay_card`) (GPL-3.0-only).
// The crosshair's readout in the plot's top-left corner (under the header inset): the box naming
// the hovered bar's values (OHLC or constructed bar shape, volume, market price on a constructed
// chart, and scripts' `plotcandle`/`plotbar`), plus the compared markets' rings on the hovered bar
// and their readout box below the OHLC box. The compared markets are the view's one resolution
// (`@md/chart/overlay`), the one their lines and tags are drawn from.
import {
  colorsByPreviousClose,
  isSyntheticChartType,
  sourceProvidesVolume,
  upDownColors,
} from '@md/core/chart/kind';
import { overlayName } from '@md/core/chart/overlay';
import {
  buildChartSeries,
  type SyntheticBar,
  type SyntheticSeries,
  UNCONFIRMED_CLOSE_TIME,
} from '@md/core/chart/synthetic';
import { volumeText } from '@md/core/watchlist';
import type { Candle } from '@md/protocol/base';
import type { ChartStyle, ChartType } from '@md/protocol/layout';
import { DISPLAY } from '@md/protocol/pine';
import {
  barAt,
  barCount,
  CHART_TEXT_EN,
  type ChartText,
  type CssColor,
  type Ctx2D,
  type FrameState,
  type PriceScaleFrame,
  type Rect,
} from '../api/index.ts';
import { contains } from '../hit/index.ts';
import { truncated } from '../layout/index.ts';
import { isListed, type OverlayLine, overlayLineText, overlayLineY } from '../overlay/resolve.ts';
import { outputStart } from '../pine/series/geometry.ts';
import { packedCss, withOpacity } from '../theme/index.ts';

const READOUT_MARGIN = 8;
export const READOUT_PAD = { x: 8, y: 5 } as const;
const READOUT_GAP = 12;
const READOUT_ROW_GAP = 2;
export const READOUT_BOX_OPACITY = 0.94;
const READOUT_FONT = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const NAME_CHARS = 18;

export type ReadoutRow = readonly [label: string, value: string];

/** `plot` less the part the header covers (`ChartCard::below_header`). */
export function belowHeader(frame: FrameState): Rect {
  const top = Math.min(frame.plot.y + frame.topInset, frame.plot.y + frame.plot.height);
  return {
    x: frame.plot.x,
    y: top,
    width: frame.plot.width,
    height: Math.max(frame.plot.y + frame.plot.height - top, 0),
  };
}

/** How tall a line of text set in `ctx`'s current font is. */
export function textLineHeight(ctx: Ctx2D, sample = '0'): number {
  const metrics = ctx.measureText(sample);
  return metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent;
}

/**
 * Per-bar series are right-aligned with the bars: the last value belongs to the last bar
 * (`ui::pine::geometry::series_index`). For a script's output, `totalBars` is the chart bar one past
 * its last (`outputStart` plus its bar count), so it is read where it ran.
 */
export function seriesIndex(seriesLen: number, totalBars: number, barIndex: number): number | null {
  const index = seriesLen - totalBars + barIndex;
  return index >= 0 && index < seriesLen ? index : null;
}

/** Whether the chart's data source reports volume (`sourceProvidesVolume`). */
function chartShowsVolume(frame: FrameState): boolean {
  return frame.market === null ? true : sourceProvidesVolume(frame.market.market.source);
}

/** The close of the bar before `barIndex` in `frame.bars`, or `null` at the first bar. */
export function previousCloseAt(frame: FrameState, barIndex: number): number | null {
  if (barIndex <= 0) return null;
  const previous = barAt(frame.bars, barIndex - 1);
  return previous !== null && Number.isFinite(previous.close) ? previous.close : null;
}

/**
 * The colour the drawn chart type gives `bar`: up or down by the reference it colours from
 * (`ChartCard::bar_color`, `look::is_rising`).
 */
export function barColorFor(
  frame: FrameState,
  bar: Candle,
  previousClose: number | null,
): CssColor {
  const [up, down] = upDownColors(frame.chartType, frame.style);
  const byPrevious = colorsByPreviousClose(frame.chartType, frame.style);
  const rising =
    byPrevious && previousClose !== null ? bar.close >= previousClose : bar.close >= bar.open;
  return packedCss(rising ? up : down);
}

// MARK: Synthetic bar cache

export interface SyntheticCache {
  candles?: Float64Array;
  bars?: Float64Array;
  chartType?: ChartType;
  style?: ChartStyle;
  series?: SyntheticSeries | null;
}

function syntheticBarAt(
  frame: FrameState,
  barIndex: number,
  cache: SyntheticCache,
): SyntheticBar | null {
  if (!isSyntheticChartType(frame.chartType)) return null;
  if (
    cache.candles !== frame.candles ||
    cache.bars !== frame.bars ||
    cache.chartType !== frame.chartType ||
    cache.style !== frame.style
  ) {
    const source: Candle[] = [];
    const total = barCount(frame.candles);
    for (let index = 0; index < total; index += 1) {
      const candle = barAt(frame.candles, index);
      if (candle !== null) source.push(candle);
    }
    cache.candles = frame.candles;
    cache.bars = frame.bars;
    cache.chartType = frame.chartType;
    cache.style = frame.style;
    cache.series = buildChartSeries(frame.chartType, source, frame.style);
  }
  return cache.series?.bars[barIndex] ?? null;
}

function syntheticTypeLabel(chartType: ChartType, text: ChartText): string {
  switch (chartType) {
    case 'heikin_ashi':
      return text.syntheticType.heikinAshi;
    case 'renko':
      return text.syntheticType.brick;
    case 'line_break':
      return text.syntheticType.line;
    case 'range':
      return text.syntheticType.rangeBar;
    case 'kagi':
      return text.syntheticType.kagi;
    default:
      return text.syntheticType.pointAndFigure;
  }
}

/**
 * The crosshair's values for one bar (`readout_items`): open, high, low and close on a candle
 * chart, or what a constructed bar is and which source candles made it.
 */
function readoutItems(
  frame: FrameState,
  constructed: SyntheticBar | null,
  bar: Candle,
  text: ChartText,
): ReadoutRow[] {
  const { price } = frame.format;
  const ohlc = (): ReadoutRow[] => [
    [text.open, price(bar.open)],
    [text.high, price(bar.high)],
    [text.low, price(bar.low)],
    [text.close, price(bar.close)],
  ];
  if (constructed === null) return ohlc();
  const items: ReadoutRow[] = [[syntheticTypeLabel(frame.chartType, text), '']];
  switch (constructed.shape.kind) {
    case 'ohlc':
      items.push(...ohlc());
      break;
    case 'kagi':
      items.push(
        [text.from, price(constructed.open)],
        [text.to, price(constructed.close)],
        [text.line, constructed.shape.thick ? text.thick : text.thin],
      );
      break;
    case 'column':
      items.push(
        [text.from, price(constructed.open)],
        [text.to, price(constructed.close)],
        [constructed.shape.rising ? 'X' : 'O', String(constructed.shape.boxes)],
      );
      break;
  }
  const first = barAt(frame.candles, constructed.firstSource);
  const last = barAt(frame.candles, constructed.lastSource);
  if (first !== null && last !== null) {
    items.push([text.fromCandle, frame.format.time(first.openTime)]);
    if (constructed.lastSource !== constructed.firstSource) {
      items.push([text.toCandle, frame.format.time(last.openTime)]);
    }
  }
  const confirmed = bar.closeTime < UNCONFIRMED_CLOSE_TIME && constructed.confirmed;
  if (!confirmed) {
    items.push([text.live, '']);
  }
  return items;
}

/**
 * The `(label, value)` pairs naming the bar at `barIndex`: what the box in the corner shows, and
 * the first rows of the values tooltip (`ChartCard::readout_rows`).
 */
export function readoutRows(
  frame: FrameState,
  barIndex: number,
  candle: Candle,
  cache: SyntheticCache = {},
): ReadoutRow[] {
  const text = frame.text ?? CHART_TEXT_EN;
  const constructed = syntheticBarAt(frame, barIndex, cache);
  const items = readoutItems(frame, constructed, candle, text);
  if (chartShowsVolume(frame)) {
    items.push([text.volume, volumeText({ volume24h: candle.volume })]);
  }
  if (constructed !== null) {
    const sourceCount = barCount(frame.candles);
    const last = sourceCount > 0 ? barAt(frame.candles, sourceCount - 1) : null;
    if (last !== null) {
      items.push([text.market, frame.format.price(last.close)]);
    }
  }
  const { price } = frame.format;
  for (const instance of frame.pine) {
    if (!instance.placement.visible) continue;
    const isOverlay = instance.output.overlay;
    const ranTo = outputStart(instance.output, frame.bars) + instance.output.barCount;
    for (const output of instance.output.candles) {
      if (!isOverlay && !output.forceOverlay) continue;
      if ((output.display & DISPLAY.pane) === 0) continue;
      const slot = seriesIndex(output.opens.length, ranTo, barIndex);
      if (slot === null) continue;
      const open = output.opens[slot];
      const high = output.highs[slot];
      const low = output.lows[slot];
      const close = output.closes[slot];
      if (
        open === undefined ||
        open === null ||
        high === undefined ||
        high === null ||
        low === undefined ||
        low === null ||
        close === undefined ||
        close === null ||
        !(
          Number.isFinite(open) &&
          Number.isFinite(high) &&
          Number.isFinite(low) &&
          Number.isFinite(close)
        )
      ) {
        continue;
      }
      const name =
        output.title !== null && output.title !== ''
          ? output.title
          : output.barStyle
            ? text.bars
            : text.candles;
      items.push([name, `${price(open)} ${price(high)} ${price(low)} ${price(close)}`]);
    }
  }
  return items;
}

/**
 * Flows items of the given widths left to right, starting a new row whenever the next one would
 * pass `maxWidth` (`flow_readout`). Returns each item's `{ row, x }` within its row.
 */
function flowReadout(
  widths: readonly number[],
  gap: number,
  maxWidth: number,
): { readonly row: number; readonly x: number }[] {
  const placed: { readonly row: number; readonly x: number }[] = [];
  let row = 0;
  let x = 0;
  for (const width of widths) {
    if (x > 0 && x + width > maxWidth) {
      row += 1;
      x = 0;
    }
    placed.push({ row, x });
    x += width + gap;
  }
  return placed;
}

/**
 * Paints the crosshair's O/H/L/C(/Vol) box in the plot's top-left corner (`paint_ohlc_readout`),
 * returning the box's bottom `y`.
 */
export function paintOhlcReadout(
  ctx: Ctx2D,
  plot: Rect,
  items: readonly ReadoutRow[],
  color: CssColor,
  frame: FrameState,
): number {
  ctx.save();
  ctx.font = READOUT_FONT;
  const rowHeight = textLineHeight(ctx);
  const measured = items.map(([label, value]) => {
    const labelText = `${label} `;
    const labelWidth = ctx.measureText(labelText).width;
    const valueWidth = ctx.measureText(value).width;
    return { labelText, value, labelWidth, width: labelWidth + valueWidth };
  });
  const widths = measured.map((item) => item.width);
  const maxWidth = Math.max(plot.width - 2 * (READOUT_MARGIN + READOUT_PAD.x), 0);
  const placed = flowReadout(widths, READOUT_GAP, maxWidth);

  const lastPlaced = placed.at(-1);
  const rows = lastPlaced === undefined ? 0 : lastPlaced.row + 1;
  let contentWidth = 0;
  placed.forEach((pos, index) => {
    contentWidth = Math.max(contentWidth, pos.x + (widths[index] ?? 0));
  });
  const contentHeight = rows * rowHeight + Math.max(rows - 1, 0) * READOUT_ROW_GAP;

  const originX = plot.x + READOUT_MARGIN;
  const originY = plot.y + READOUT_MARGIN - 1;
  const boxWidth = contentWidth + READOUT_PAD.x * 2;
  const boxHeight = contentHeight + READOUT_PAD.y * 2;

  ctx.fillStyle = withOpacity(frame.theme.palette.surface, READOUT_BOX_OPACITY);
  ctx.fillRect(originX, originY, boxWidth, boxHeight);
  ctx.strokeStyle = frame.theme.palette.border;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.strokeRect(
    originX + 0.5,
    originY + 0.5,
    Math.max(boxWidth - 1, 0),
    Math.max(boxHeight - 1, 0),
  );

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const labelColor = frame.theme.palette.text;
  measured.forEach((item, index) => {
    const pos = placed[index];
    if (pos === undefined) return;
    const atX = originX + READOUT_PAD.x + pos.x;
    const atY = originY + READOUT_PAD.y + pos.row * (rowHeight + READOUT_ROW_GAP);
    ctx.fillStyle = labelColor;
    ctx.fillText(item.labelText, atX, atY);
    if (item.value !== '') {
      ctx.fillStyle = color;
      ctx.fillText(item.value, atX + item.labelWidth, atY);
    }
  });
  ctx.restore();
  return originY + boxHeight;
}

// MARK: Compared markets in the crosshair

/** A ring on each listed overlay line at the bar under the crosshair (`paint_overlay_rings`). */
export function paintOverlayRings(
  ctx: Ctx2D,
  plot: Rect,
  lines: readonly OverlayLine[],
  scale: PriceScaleFrame,
  viewIndex: number,
  x: number,
  frame: FrameState,
): void {
  for (const line of lines) {
    if (!isListed(line)) continue;
    const value = line.values[viewIndex] ?? null;
    if (value === null) continue;
    const y = overlayLineY(line, value, scale);
    if (y === null || !contains(plot, x, y)) continue;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = frame.theme.palette.surface;
    ctx.fill();
    ctx.strokeStyle = packedCss(line.overlay.color);
    ctx.lineWidth = 2;
    ctx.setLineDash([]);
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * The card of compared markets under the OHLC readout box (`ChartCard::overlay_card`): one row per
 * market with its dot, name and value at the hovered bar (`—` where it has no candle, `hidden`
 * when hidden), and `+N more` when the plot cannot fit them all.
 */
export function paintOverlayReadout(
  ctx: Ctx2D,
  plot: Rect,
  lines: readonly OverlayLine[],
  scale: PriceScaleFrame,
  viewIndex: number,
  top: number,
  frame: FrameState,
): void {
  if (lines.length === 0) return;
  const text = frame.text ?? CHART_TEXT_EN;
  const rows = lines.map((line) => {
    const dim = !isListed(line);
    let value: string;
    if (line.state === 'hidden') {
      value = text.hidden;
    } else {
      const atBar = line.values[viewIndex] ?? null;
      value = atBar === null ? '—' : overlayLineText(line, atBar, scale.mode, frame.format.price);
    }
    return {
      line,
      name: truncated(overlayName(line.overlay), NAME_CHARS),
      value,
      dim,
    };
  });

  ctx.save();
  ctx.font = READOUT_FONT;
  const rowH = textLineHeight(ctx);
  const pad = READOUT_PAD;
  const stride = rowH + READOUT_ROW_GAP;
  const room = (plot.y + plot.height - top - 8 - 2 * pad.y + READOUT_ROW_GAP) / stride;
  const fit = Math.max(Math.floor(room), 1);
  const excess = Math.max(rows.length - fit, 0);
  const shownRows = excess > 0 ? Math.max(fit - 1, 1) : rows.length;
  const more = rows.length - shownRows;

  let nameWidth = 0;
  let valueWidth = 0;
  for (let index = 0; index < shownRows; index += 1) {
    const row = rows[index];
    if (row === undefined) continue;
    nameWidth = Math.max(nameWidth, ctx.measureText(row.name).width);
    valueWidth = Math.max(valueWidth, ctx.measureText(row.value).width);
  }
  const lineCount = shownRows + (more > 0 ? 1 : 0);
  const innerWidth = 12 + nameWidth + 8 + valueWidth;
  const innerHeight = lineCount * rowH + Math.max(lineCount - 1, 0) * READOUT_ROW_GAP;
  const originX = plot.x + READOUT_MARGIN;
  const originY = top + 4;
  const cardWidth = innerWidth + pad.x * 2;
  const cardHeight = innerHeight + pad.y * 2;

  ctx.fillStyle = withOpacity(frame.theme.palette.surface, READOUT_BOX_OPACITY);
  ctx.fillRect(originX, originY, cardWidth, cardHeight);
  ctx.strokeStyle = frame.theme.palette.border;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.strokeRect(
    originX + 0.5,
    originY + 0.5,
    Math.max(cardWidth - 1, 0),
    Math.max(cardHeight - 1, 0),
  );

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (let index = 0; index < shownRows; index += 1) {
    const row = rows[index];
    if (row === undefined) continue;
    const rowTop = originY + pad.y + index * stride;
    const mid = rowTop + rowH / 2;
    const left = originX + pad.x;
    const color = row.dim ? frame.theme.palette.textSecondary : packedCss(row.line.overlay.color);
    ctx.beginPath();
    ctx.arc(left + 3, mid, 3, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.fillStyle = row.dim ? frame.theme.palette.textSecondary : frame.theme.palette.text;
    ctx.fillText(row.name, left + 12, mid);
    ctx.fillStyle = color;
    ctx.fillText(row.value, left + 12 + nameWidth + 8, mid);
  }
  if (more > 0) {
    const y = originY + pad.y + shownRows * stride + rowH / 2;
    ctx.fillStyle = frame.theme.palette.textSecondary;
    ctx.fillText(text.more(more), originX + pad.x, y);
  }
  ctx.restore();
}
