// Ported from DegenView src/ui/chart/card/values_tooltip.rs (GPL-3.0-only).
// The values tooltip on long press: hold the button still on the plot and a floating box under the
// pointer names the bar there (time, open, high, low, close, volume, change) and the scripts'
// plots on the chart and in their panes. It follows the pointer until the button is let go, and
// stays inside the plot under the header.
import { fixed } from '@md/core/format';
import type { Candle } from '@md/protocol/base';
import { DISPLAY } from '@md/protocol/pine';
import {
  CHART_TEXT_EN,
  type CssColor,
  type Ctx2D,
  type FrameState,
  type Point,
  type Rect,
} from '../api/index.ts';
import { outputStart } from '../pine/series/geometry.ts';
import { withOpacity } from '../theme/index.ts';
import {
  barColorFor,
  belowHeader,
  type ReadoutRow,
  readoutRows,
  type SyntheticCache,
  seriesIndex,
  textLineHeight,
} from './readout.ts';

/** Most rows built for one tooltip, however many a script plots (`MAX_ROWS`). */
const MAX_TOOLTIP_ROWS = 256;
/** The narrowest a row's name is cut to, in a plot too narrow for more (`MIN_LABEL`). */
const MIN_LABEL = 40;
/** The share of the width a row's value may take before it wraps (`VALUE_SHARE`). */
const VALUE_SHARE = 0.6;
/** How far the box sits from the pointer (`OFFSET`). */
const OFFSET = 16;
const PAD = { x: 10, y: 8 } as const;
const ROW_GAP = 2;
const COLUMN_GAP = 14;
export const TOOLTIP_BOX_OPACITY = 0.97;
const TOOLTIP_FONT = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

/**
 * The tooltip's `(label, value)` rows for the bar at `barIndex`, and how many of the first ones
 * name the bar itself and take its colour (`ChartCard::values_rows`).
 */
export function valuesRows(
  frame: FrameState,
  barIndex: number,
  candle: Candle,
  previousClose: number | null,
  cache: SyntheticCache = {},
): { readonly rows: ReadoutRow[]; readonly barRows: number } {
  const chartText = frame.text ?? CHART_TEXT_EN;
  const rows: ReadoutRow[] = [...readoutRows(frame, barIndex, candle, cache)];
  if (previousClose !== null && Number.isFinite(previousClose) && previousClose !== 0) {
    const change = candle.close - previousClose;
    const sign = change < 0 ? '−' : '+';
    rows.push([
      chartText.change,
      `${sign}${frame.format.price(Math.abs(change))} (${sign}${fixed(Math.abs(change / previousClose) * 100, 2)}%)`,
    ]);
  }
  const barRows = rows.length;
  const { price } = frame.format;

  /** Adds a plot's value at the bar, read where its script ran (`ranTo`: one past its last bar). */
  const appendPlot = (
    title: string | null,
    display: number,
    values: ArrayLike<number | null>,
    ranTo: number,
  ): void => {
    if ((display & DISPLAY.dataWindow) === 0) return;
    const slot = seriesIndex(values.length, ranTo, barIndex);
    if (slot === null) return;
    const value = values[slot];
    if (value === undefined || value === null || !Number.isFinite(value)) return;
    const name = title !== null && title !== '' ? title : chartText.plot;
    const text = price(value);
    if (!rows.some(([heldName, heldText]) => heldName === name && heldText === text)) {
      rows.push([name, text]);
    }
  };

  // First the plots drawn on the price chart (overlay scripts and forced overlays), then the
  // plots of scripts in their own panes (`info.pine.iter().chain(&info.pane_pine)`).
  const ranTo = (output: FrameState['pine'][number]['output']): number =>
    outputStart(output, frame.bars) + output.barCount;
  for (const instance of frame.pine) {
    if (!instance.placement.visible) continue;
    for (const plot of instance.output.plots) {
      if (instance.output.overlay || plot.forceOverlay) {
        appendPlot(plot.title, plot.display, plot.values, ranTo(instance.output));
      }
    }
  }
  for (const instance of frame.pine) {
    if (!instance.placement.visible || instance.output.overlay) continue;
    for (const plot of instance.output.plots) {
      if (!plot.forceOverlay) {
        appendPlot(plot.title, plot.display, plot.values, ranTo(instance.output));
      }
    }
  }

  if (rows.length > MAX_TOOLTIP_ROWS) rows.length = MAX_TOOLTIP_ROWS;
  return { rows, barRows: Math.min(barRows, MAX_TOOLTIP_ROWS) };
}

interface WrappedText {
  readonly lines: readonly string[];
  readonly width: number;
  readonly height: number;
}

/**
 * Wraps `text` anywhere so no line is wider than `maxWidth` (`job.wrap.break_anywhere = true`).
 */
function wrapTextAnywhere(
  ctx: Ctx2D,
  text: string,
  maxWidth: number,
  rowHeight: number,
): WrappedText {
  const fullWidth = ctx.measureText(text).width;
  if (text === '' || fullWidth <= maxWidth) {
    return { lines: [text], width: fullWidth, height: rowHeight };
  }
  const lines: string[] = [];
  let current = '';
  let maxLine = 0;
  for (const char of text) {
    const candidate = current + char;
    const width = ctx.measureText(candidate).width;
    if (current !== '' && width > maxWidth) {
      lines.push(current);
      maxLine = Math.max(maxLine, ctx.measureText(current).width);
      current = char;
    } else {
      current = candidate;
    }
  }
  if (current !== '') {
    lines.push(current);
    maxLine = Math.max(maxLine, ctx.measureText(current).width);
  }
  return {
    lines,
    width: maxLine,
    height: Math.max(lines.length * rowHeight, rowHeight),
  };
}

/**
 * Cuts a single-line `text` with an ellipsis so it fits in `maxWidth`
 * (`TextWrapping::truncate_at_width`).
 */
function truncateToWidth(ctx: Ctx2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const chars = [...text];
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    const candidate = `${chars.slice(0, mid).join('')}…`;
    if (ctx.measureText(candidate).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${chars.slice(0, lo).join('')}…`;
}

function shrinkRect(rect: Rect, by: number): Rect {
  return {
    x: rect.x + by,
    y: rect.y + by,
    width: Math.max(rect.width - 2 * by, 0),
    height: Math.max(rect.height - 2 * by, 0),
  };
}

interface ShownRow {
  readonly label: string;
  readonly wrapped: WrappedText;
  readonly height: number;
  readonly ink: CssColor;
}

/**
 * Paints the values tooltip beside `pointer`, kept inside the plot below the header
 * (`ChartCard::draw_values_tooltip`).
 */
export function paintValuesTooltip(
  ctx: Ctx2D,
  frame: FrameState,
  pointer: Point,
  barIndex: number,
  candle: Candle,
  previousClose: number | null,
  cache: SyntheticCache = {},
): void {
  const { rows, barRows } = valuesRows(frame, barIndex, candle, previousClose, cache);
  ctx.save();
  ctx.font = TOOLTIP_FONT;
  const headerText = frame.timeZone.timestamp(candle.openTime);
  const headerWidth = ctx.measureText(headerText).width;
  const rowHeight = textLineHeight(ctx, headerText);
  const room = shrinkRect(belowHeader(frame), 4);
  const inner = room.width - 2 * PAD.x - COLUMN_GAP;
  const spare = room.height - 2 * PAD.y - rowHeight;
  if (spare < 0) {
    ctx.restore();
    return;
  }

  const valueCap = Math.max(inner * VALUE_SHARE, MIN_LABEL);
  const barColor = barColorFor(frame, candle, previousClose);
  const shown: ShownRow[] = [];
  let used = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (row === undefined) continue;
    const [label, value] = row;
    const ink = index < barRows ? barColor : frame.theme.palette.text;
    const wrapped = wrapTextAnywhere(ctx, value, valueCap, rowHeight);
    const height = Math.max(wrapped.height, rowHeight);
    const counter = index + 1 < rows.length ? ROW_GAP + rowHeight : 0;
    if (used + ROW_GAP + height + counter > spare) {
      break;
    }
    used += ROW_GAP + height;
    shown.push({ label, wrapped, height, ink });
  }
  let hidden = rows.length - shown.length;
  while (hidden > 0 && used + ROW_GAP + rowHeight > spare) {
    const popped = shown.pop();
    if (popped === undefined) break;
    used -= ROW_GAP + popped.height;
    hidden += 1;
  }

  const valueWidth = shown.reduce((max, item) => Math.max(max, item.wrapped.width), 0);
  const labelRoom = Math.max(inner - valueWidth, MIN_LABEL);
  const cells = shown.map((item) => {
    const label = truncateToWidth(ctx, item.label, labelRoom);
    return {
      label,
      labelWidth: ctx.measureText(label).width,
      wrapped: item.wrapped,
      height: item.height,
      ink: item.ink,
    };
  });
  if (hidden > 0 && used + ROW_GAP + rowHeight <= spare) {
    used += ROW_GAP + rowHeight;
    const moreText = truncateToWidth(ctx, (frame.text ?? CHART_TEXT_EN).more(hidden), labelRoom);
    cells.push({
      label: moreText,
      labelWidth: ctx.measureText(moreText).width,
      wrapped: { lines: [], width: 0, height: rowHeight },
      height: rowHeight,
      ink: frame.theme.palette.text,
    });
  }

  const labelWidth = cells.reduce((max, cell) => Math.max(max, cell.labelWidth), 0);
  const width = Math.min(
    Math.max(headerWidth, labelWidth + COLUMN_GAP + valueWidth) + 2 * PAD.x,
    room.width,
  );
  const height = 2 * PAD.y + rowHeight + used;

  const roomRight = room.x + room.width;
  const roomBottom = room.y + room.height;
  let minX = pointer.x + OFFSET;
  let minY = pointer.y + OFFSET;
  if (minX + width > roomRight) {
    minX = pointer.x - OFFSET - width;
  }
  if (minY + height > roomBottom) {
    minY = pointer.y - OFFSET - height;
  }
  minX = Math.min(Math.max(minX, room.x), Math.max(roomRight - width, room.x));
  minY = Math.min(Math.max(minY, room.y), Math.max(roomBottom - height, room.y));

  ctx.fillStyle = withOpacity(frame.theme.palette.surface, TOOLTIP_BOX_OPACITY);
  ctx.fillRect(minX, minY, width, height);
  ctx.strokeStyle = frame.theme.palette.border;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.strokeRect(minX + 0.5, minY + 0.5, Math.max(width - 1, 0), Math.max(height - 1, 0));

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const left = minX + PAD.x;
  let y = minY + PAD.y;
  ctx.fillStyle = frame.theme.palette.textSecondary;
  ctx.fillText(headerText, left, y);
  y += rowHeight + ROW_GAP;
  for (const cell of cells) {
    ctx.fillStyle = frame.theme.palette.textSecondary;
    ctx.fillText(cell.label, left, y);
    if (cell.wrapped.lines.length > 0 && cell.wrapped.width > 0) {
      ctx.fillStyle = cell.ink;
      const valueX = minX + width - PAD.x - cell.wrapped.width;
      cell.wrapped.lines.forEach((line, lineIndex) => {
        if (line !== '') ctx.fillText(line, valueX, y + lineIndex * rowHeight);
      });
    }
    y += cell.height + ROW_GAP;
  }
  ctx.restore();
}
