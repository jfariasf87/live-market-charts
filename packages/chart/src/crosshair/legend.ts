// The chart's legend, in the plot's top-left corner: what the chart shows (the market, its
// exchange, its timeframe) and a bar's values (open, high, low, close, volume and what a
// constructed bar is, as the crosshair's readout names them) with its change from the bar before.
// It is always there: the bar under the crosshair while there is one, the newest otherwise (and
// under a cursor that names no bar, the eraser). It is first in the corner, over the app's header
// (the scripts' strip), in a place as many rows high as the newest bar takes (`keptLegend`), and it
// says where that place ends (the `legendChanged` event) so the header goes under it. Nothing
// moves as the crosshair comes, goes or changes bar (a strip that moved down
// under the legend while it showed slid out from under the pointer reaching a chip). The app's
// charts show it in place of the crosshair's boxed readout (`createChart`); a chart made without
// it keeps DegenView's box, under the header.
//
// It is text on the chart, not a box: the interface's face, each row on a faint wash of the
// chart's background so the candles behind do not cut through the letters, wrapping to a second row
// on a narrow plot. Up and down colour the values, in a shade that reads on the chart's
// background (`readableOn`): the candles' own green is 2:1 on Light's white.
import { fixed } from '@md/core/format';
import { displaySymbol } from '@md/core/market/instrument';
import { timeframeLabel } from '@md/core/market/timeframe';
import { type Candle, SOURCE_DISPLAY_NAMES } from '@md/protocol/base';
import {
  barAt,
  barCount,
  CHART_TEXT_EN,
  type CssColor,
  type Ctx2D,
  type FrameState,
  type Rect,
} from '../api/index.ts';
import { tabularRun } from '../render/countdown.ts';
import { readableOn, withOpacity } from '../theme/index.ts';
import {
  barColorFor,
  previousCloseAt,
  readoutRows,
  type SyntheticCache,
  textLineHeight,
} from './readout.ts';

/** The legend's distance from the plot's left and top edges. */
const LEGEND_MARGIN = { x: 8, y: 6 } as const;
/** The wash behind a row reaches this far past its text. */
const LEGEND_PAD = { x: 4, y: 2 } as const;
const LEGEND_GAP = 10;
const LEGEND_ROW_GAP = 1;
const LEGEND_SIZE = 11;
/** How much of the chart's background the wash behind a row is. */
export const LEGEND_WASH_OPACITY = 0.72;
/** Between the market, its exchange and its timeframe. */
const SEPARATOR = ' · ';

/** How a part of the legend is printed. */
export type LegendTone = 'title' | 'bar' | 'up' | 'down';

/** One part of the legend: a name in quiet ink and a value in its tone's, either may be empty. */
export interface LegendItem {
  readonly label: string;
  readonly value: string;
  readonly tone: LegendTone;
}

/** The legend's CSS font, in the chart's face: the title's is a weight heavier. */
export function legendFont(frame: FrameState, tone: LegendTone): string {
  const weight = tone === 'title' ? '600 ' : '';
  return `${weight}${LEGEND_SIZE}px ${frame.theme.palette.fontFamily}`;
}

/** What the chart shows: `BTCUSDT · Binance · 1h`; `null` before the app names a market. */
export function legendTitle(frame: FrameState): string | null {
  if (frame.market === null) return null;
  const { market, timeframe, title } = frame.market;
  return [
    title ?? displaySymbol(market.source, market.symbol),
    SOURCE_DISPLAY_NAMES[market.source],
    timeframeLabel(timeframe),
  ].join(SEPARATOR);
}

/**
 * How far `candle` closed from the bar before it (from its own open, on the first bar), in per
 * cent with its sign: `+0.37%`, `−1.20%`; `null` where there is nothing to measure from.
 */
export function legendChange(
  candle: Candle,
  previousClose: number | null,
): { readonly text: string; readonly rising: boolean } | null {
  const from = previousClose ?? candle.open;
  if (!Number.isFinite(from) || from === 0 || !Number.isFinite(candle.close)) return null;
  const change = ((candle.close - from) / Math.abs(from)) * 100;
  const shown = fixed(Math.abs(change), 2);
  // A change that rounds to nothing has no direction to print.
  const sign = Number(shown) === 0 ? '' : change < 0 ? '−' : '+';
  return { text: `${sign}${shown}%`, rising: change >= 0 };
}

/**
 * The bar the legend names: the one under the crosshair's column at `hovered`, or, with none
 * (`null`, or a column past the bars), the newest; `null` while the chart has no bar.
 */
export function legendBar(
  frame: FrameState,
  hovered: number | null,
): { readonly index: number; readonly candle: Candle } | null {
  const index = hovered ?? barCount(frame.bars) - 1;
  const candle = barAt(frame.bars, index);
  if (candle !== null) return { index, candle };
  const newest = barCount(frame.bars) - 1;
  const last = barAt(frame.bars, newest);
  return last === null ? null : { index: newest, candle: last };
}

/**
 * The legend's parts for the bar at `hovered` (or the newest): the title, the bar's values as the
 * readout names them, and its change.
 */
export function legendItems(
  frame: FrameState,
  hovered: number | null,
  cache: SyntheticCache = {},
): LegendItem[] {
  const text = frame.text ?? CHART_TEXT_EN;
  const items: LegendItem[] = [];
  const title = legendTitle(frame);
  if (title !== null) items.push({ label: '', value: title, tone: 'title' });
  const bar = legendBar(frame, hovered);
  if (bar === null) return items;
  for (const [label, value] of readoutRows(frame, bar.index, bar.candle, cache)) {
    items.push({ label, value, tone: 'bar' });
  }
  const change = legendChange(bar.candle, previousCloseAt(frame, bar.index));
  if (change !== null) {
    items.push({ label: text.change, value: change.text, tone: change.rising ? 'up' : 'down' });
  }
  return items;
}

/** The ink of each tone on the chart's background: the bar's colour and up and down, readable. */
export function legendInks(
  frame: FrameState,
  bar: { readonly index: number; readonly candle: Candle } | null,
): Readonly<Record<LegendTone, CssColor>> & { readonly label: CssColor } {
  const { theme } = frame;
  const { top, bottom } = theme.background;
  const readable = (color: CssColor): CssColor => readableOn(color, top, bottom);
  return {
    // The axes' ink, which a chart with a background of its own sets to read on it.
    label: theme.scaleText,
    title: theme.palette.text,
    bar:
      bar === null
        ? theme.palette.text
        : readable(barColorFor(frame, bar.candle, previousCloseAt(frame, bar.index))),
    up: readable(theme.up),
    down: readable(theme.down),
  };
}

/** The legend's parts measured and broken into rows, as it paints them. */
interface LegendLayout {
  readonly measured: readonly MeasuredPart[];
  readonly rows: readonly LegendRow[];
  readonly rowHeight: number;
  readonly maxWidth: number;
  /** Its bottom `y`: the last row's wash; `plot.y` with nothing to say. */
  readonly bottom: number;
}

interface MeasuredPart {
  readonly item: LegendItem;
  readonly labelText: string;
  readonly labelWidth: number;
  readonly run: ReturnType<typeof tabularRun>;
  readonly width: number;
}

interface LegendRow {
  readonly parts: { readonly at: number; readonly x: number }[];
  width: number;
}

/**
 * Lays `items` out at the top-left of `plot`, left to right, a new row when the next part would
 * pass the plot's edge; past `maxRows` rows the rest stay on the last, cut at the plot's edge.
 */
function layOut(
  ctx: Ctx2D,
  plot: Rect,
  frame: FrameState,
  items: readonly LegendItem[],
  maxRows: number,
): LegendLayout {
  ctx.save();
  ctx.font = legendFont(frame, 'bar');
  const rowHeight = textLineHeight(ctx);
  const measured = items.map((item): MeasuredPart => {
    ctx.font = legendFont(frame, 'bar');
    const labelText = item.label === '' || item.value === '' ? item.label : `${item.label} `;
    const labelWidth = ctx.measureText(labelText).width;
    ctx.font = legendFont(frame, item.tone);
    // Digits keep one width, so a value changing under the crosshair moves nothing beside it.
    const run = tabularRun(item.value, (each) => ctx.measureText(each).width);
    return { item, labelText, labelWidth, run, width: labelWidth + run.width };
  });
  ctx.restore();

  const maxWidth = Math.max(plot.width - 2 * LEGEND_MARGIN.x, 0);
  const rows: LegendRow[] = [];
  measured.forEach((part, at) => {
    let row = rows.at(-1);
    const full = row !== undefined && row.width + LEGEND_GAP + part.width > maxWidth;
    if (row === undefined || (row.parts.length > 0 && full && rows.length < maxRows)) {
      row = { parts: [], width: 0 };
      rows.push(row);
    }
    const x = row.parts.length === 0 ? 0 : row.width + LEGEND_GAP;
    row.parts.push({ at, x });
    row.width = x + part.width;
  });
  const bottom =
    rows.length === 0
      ? plot.y
      : plot.y +
        LEGEND_MARGIN.y +
        rows.length * (rowHeight + LEGEND_ROW_GAP) -
        LEGEND_ROW_GAP +
        LEGEND_PAD.y;
  return { measured, rows, rowHeight, maxWidth, bottom };
}

/**
 * The legend's place at the top of `plot`: the newest bar's rows, and their bottom `y`. Under the
 * crosshair it takes no more, so the app's header under it never moves.
 */
export function keptLegend(
  ctx: Ctx2D,
  plot: Rect,
  frame: FrameState,
  cache: SyntheticCache = {},
): { readonly rows: number; readonly bottom: number } {
  const layout = layOut(ctx, plot, frame, legendItems(frame, null, cache), Infinity);
  return { rows: layout.rows.length, bottom: layout.bottom };
}

/**
 * Paints the legend at the top-left of `plot`, in at most `maxRows` rows (its place's), and
 * returns its bottom `y`, or `plot.y` when it has nothing to say.
 */
export function paintLegend(
  ctx: Ctx2D,
  plot: Rect,
  frame: FrameState,
  hovered: number | null,
  cache: SyntheticCache = {},
  maxRows = Infinity,
): number {
  const layout = layOut(ctx, plot, frame, legendItems(frame, hovered, cache), Math.max(maxRows, 1));
  const { measured, rows, rowHeight, maxWidth } = layout;
  if (rows.length === 0) return layout.bottom;
  const originX = plot.x + LEGEND_MARGIN.x;
  const originY = plot.y + LEGEND_MARGIN.y;
  const inks = legendInks(frame, legendBar(frame, hovered));
  ctx.save();
  // A title too long for the plot is cut at its edge, not written over the price axis.
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();
  // The background's own colour where the legend sits: the inks above are chosen to read on it.
  const wash = withOpacity(frame.theme.background.top, LEGEND_WASH_OPACITY);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  rows.forEach((row, index) => {
    const top = originY + index * (rowHeight + LEGEND_ROW_GAP);
    ctx.fillStyle = wash;
    ctx.fillRect(
      originX - LEGEND_PAD.x,
      top - LEGEND_PAD.y,
      Math.min(row.width, maxWidth) + 2 * LEGEND_PAD.x,
      rowHeight + 2 * LEGEND_PAD.y,
    );
    for (const { at, x } of row.parts) {
      const part = measured[at];
      if (part === undefined) continue;
      const left = originX + x;
      if (part.labelText !== '') {
        ctx.font = legendFont(frame, 'bar');
        ctx.fillStyle = inks.label;
        ctx.fillText(part.labelText, left, top);
      }
      ctx.font = legendFont(frame, part.item.tone);
      ctx.fillStyle = inks[part.item.tone];
      for (const glyph of part.run.glyphs) {
        ctx.fillText(glyph.text, left + part.labelWidth + glyph.x, top);
      }
    }
  });
  ctx.restore();
  return layout.bottom;
}
