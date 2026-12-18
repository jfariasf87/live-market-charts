// Composes every chart of the active layout into one crisp canvas: each chart at its place in the
// grid with its header above it (market, source, timeframe, chart type, indicators, compared
// markets), hairline grid separators on the theme's background, and a footer with the capture time
// in the user's time zone and the app's name.
import type { Ctx2D, Rect } from '@md/chart/api';
import type { ChartEngine } from '@md/chart/engine';
import { packedCss } from '@md/chart/theme';
import { isLineChartSource } from '@md/core/chart/kind';
import { overlayName } from '@md/core/chart/overlay';
import { displaySymbol, marketKey } from '@md/core/market/instrument';
import { timeframeLabel } from '@md/core/market/timeframe';
import { SOURCE_DISPLAY_NAMES } from '@md/protocol/base';
import type { ChartConfig, ChartId, Layout } from '@md/protocol/layout';
import type { ResolvedTheme } from '../../app/theme.ts';
import { en, type Messages } from '../../i18n/index.ts';
import { APP_NAME, footerTimestamp } from './filename.ts';
import { sharePalette } from './palette.ts';

/** Minimum pixel ratio used for exported images so text and lines stay sharp when shared. */
export const MIN_EXPORT_PIXEL_RATIO = 2;
/** Height of the header bar above each chart cell, in CSS pixels. */
export const HEADER_HEIGHT = 28;
/** Height of the footer bar beneath the grid, in CSS pixels. */
export const FOOTER_HEIGHT = 28;
/** Width/height of hairline separators between grid cells, headers and footer, in CSS pixels. */
export const SEPARATOR_WIDTH = 1;

const HEADER_PADDING_X = 10;
const FOOTER_PADDING_X = 12;
const HEADER_GAP = 8;
const OVERLAY_DOT_RADIUS = 3;
const OVERLAY_DOT_GAP = 5;
const OVERLAY_ITEM_GAP = 10;

/** The 2D canvas subset needed to compose the layout image (`CanvasRenderingContext2D` satisfies it). */
export interface ShareCanvas2D extends Ctx2D {
  drawImage(image: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): void;
}

/** A visible compared market shown as a compact colour key on the right of a chart's header. */
export interface HeaderOverlay {
  readonly name: string;
  readonly color: string;
}

/** The text shown in the header strip above one chart cell. */
export interface ChartHeaderInfo {
  readonly symbol: string;
  readonly source: string;
  readonly timeframe: string;
  readonly chartType: string;
  readonly indicators: readonly string[];
  readonly overlays: readonly HeaderOverlay[];
}

/** One chart cell's config and screen CSS dimensions, before placing it in the layout image. */
export interface ShareCellInput {
  readonly config: ChartConfig;
  readonly width: number;
  readonly height: number;
}

/** Exact placement of one chart cell (its header and its chart image) in CSS pixels. */
export interface PlannedCell {
  readonly config: ChartConfig;
  readonly column: number;
  readonly row: number;
  readonly headerRect: Rect;
  readonly chartRect: Rect;
  readonly header: ChartHeaderInfo;
}

/** Geometry of the full composed layout image in CSS pixels. */
export interface LayoutImagePlan {
  readonly width: number;
  readonly height: number;
  readonly gridHeight: number;
  readonly cells: readonly PlannedCell[];
  readonly separators: readonly Rect[];
  readonly footerRect: Rect;
}

/** Pixel ratio to render the exported image at: the device's ratio, at least 2. */
export function exportPixelRatio(devicePixelRatio: number): number {
  const ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.max(ratio, MIN_EXPORT_PIXEL_RATIO);
}

/** Formats a chart's header metadata the way the app displays it. */
export function chartHeaderInfo(config: ChartConfig, messages: Messages = en): ChartHeaderInfo {
  const { market } = config;
  const drawnType = isLineChartSource(market.source) ? 'line' : config.chartType;
  const ownKey = marketKey(market);
  const indicators = config.pineInstances
    .filter((instance) => instance.visible)
    .map((instance) => instance.name);
  const overlays: HeaderOverlay[] = config.overlays
    .filter((overlay) => overlay.visible && marketKey(overlay.market) !== ownKey)
    .map((overlay) => ({
      name: overlayName(overlay),
      color: packedCss(overlay.color),
    }));

  return {
    symbol: config.title ?? displaySymbol(market.source, market.symbol),
    source: SOURCE_DISPLAY_NAMES[market.source],
    timeframe: timeframeLabel(config.timeframe),
    chartType: messages.chartTypes[drawnType],
    indicators,
    overlays,
  };
}

/**
 * Computes exact CSS-pixel rectangles for every chart cell, its header, the hairline grid
 * separators, and the footer beneath the grid.
 */
export function planLayoutImage(
  columns: readonly (readonly ShareCellInput[])[],
  messages: Messages = en,
): LayoutImagePlan {
  const nonEmpty = columns.filter((column) => column.length > 0);
  if (nonEmpty.length === 0) {
    throw new Error('Cannot compose a layout image with no charts.');
  }

  const columnWidths = nonEmpty.map((column) =>
    Math.max(...column.map((cell) => Math.max(Math.round(cell.width), 1))),
  );
  const columnHeights = nonEmpty.map((column) => {
    const cellsHeight = column.reduce(
      (sum, cell) => sum + HEADER_HEIGHT + Math.max(Math.round(cell.height), 1),
      0,
    );
    return cellsHeight + SEPARATOR_WIDTH * (column.length - 1);
  });

  const width =
    columnWidths.reduce((sum, colWidth) => sum + colWidth, 0) +
    SEPARATOR_WIDTH * (nonEmpty.length - 1);
  const gridHeight = Math.max(...columnHeights);
  const height = gridHeight + SEPARATOR_WIDTH + FOOTER_HEIGHT;

  const cells: PlannedCell[] = [];
  const separators: Rect[] = [];

  let colX = 0;
  for (let colIndex = 0; colIndex < nonEmpty.length; colIndex += 1) {
    const column = nonEmpty[colIndex] as readonly ShareCellInput[];
    const colWidth = columnWidths[colIndex] as number;

    if (colIndex > 0) {
      separators.push({
        x: colX - SEPARATOR_WIDTH,
        y: 0,
        width: SEPARATOR_WIDTH,
        height: gridHeight,
      });
    }

    let cellY = 0;
    for (let rowIndex = 0; rowIndex < column.length; rowIndex += 1) {
      const cell = column[rowIndex] as ShareCellInput;
      const chartHeight = Math.max(Math.round(cell.height), 1);

      if (rowIndex > 0) {
        separators.push({
          x: colX,
          y: cellY - SEPARATOR_WIDTH,
          width: colWidth,
          height: SEPARATOR_WIDTH,
        });
      }

      cells.push({
        config: cell.config,
        column: colIndex,
        row: rowIndex,
        headerRect: { x: colX, y: cellY, width: colWidth, height: HEADER_HEIGHT },
        chartRect: {
          x: colX,
          y: cellY + HEADER_HEIGHT,
          width: colWidth,
          height: chartHeight,
        },
        header: chartHeaderInfo(cell.config, messages),
      });

      cellY += HEADER_HEIGHT + chartHeight + SEPARATOR_WIDTH;
    }

    colX += colWidth + SEPARATOR_WIDTH;
  }

  separators.push({
    x: 0,
    y: gridHeight,
    width,
    height: SEPARATOR_WIDTH,
  });

  return {
    width,
    height,
    gridHeight,
    cells,
    separators,
    footerRect: {
      x: 0,
      y: gridHeight + SEPARATOR_WIDTH,
      width,
      height: FOOTER_HEIGHT,
    },
  };
}

/** Cuts `text` with a trailing ellipsis so its measured width does not exceed `maxWidth`. */
export function truncateText(ctx: Ctx2D, text: string, maxWidth: number): string {
  if (maxWidth <= 0 || text.length === 0) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  if (ctx.measureText(ellipsis).width > maxWidth) return '';
  const chars = [...text];
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    const candidate = `${chars.slice(0, mid).join('')}${ellipsis}`;
    if (ctx.measureText(candidate).width <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return low === 0 ? ellipsis : `${chars.slice(0, low).join('')}${ellipsis}`;
}

function paintCellHeader(ctx: ShareCanvas2D, cell: PlannedCell, theme: ResolvedTheme): void {
  const palette = sharePalette(theme);
  const { headerRect, header } = cell;
  const centerY = headerRect.y + (headerRect.height - SEPARATOR_WIDTH) / 2;
  const symbolFont = `600 12px ${palette.fontFamily}`;
  const metaFont = `400 11px ${palette.fontFamily}`;

  ctx.save();
  ctx.fillStyle = palette.chrome;
  ctx.fillRect(headerRect.x, headerRect.y, headerRect.width, headerRect.height);

  // Hairline between the header strip and the chart below it.
  ctx.fillStyle = palette.separator;
  ctx.fillRect(
    headerRect.x,
    headerRect.y + headerRect.height - SEPARATOR_WIDTH,
    headerRect.width,
    SEPARATOR_WIDTH,
  );

  // Clip text strictly inside the header's padded bounds.
  const innerLeft = headerRect.x + HEADER_PADDING_X;
  const innerRight = headerRect.x + headerRect.width - HEADER_PADDING_X;
  const innerWidth = Math.max(innerRight - innerLeft, 0);
  ctx.beginPath();
  ctx.rect(innerLeft, headerRect.y, innerWidth, headerRect.height - SEPARATOR_WIDTH);
  ctx.clip();

  // Optional right-aligned compared markets key (coloured dot + symbol), keeping room for the title.
  let leftBudgetRight = innerRight;
  if (header.overlays.length > 0 && innerWidth > 200) {
    ctx.font = metaFont;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const maxOverlayStrip = Math.floor(innerWidth * 0.35);
    const items: { readonly name: string; readonly color: string; readonly width: number }[] = [];
    let used = 0;
    for (const overlay of header.overlays) {
      const itemWidth =
        OVERLAY_DOT_RADIUS * 2 + OVERLAY_DOT_GAP + ctx.measureText(overlay.name).width;
      const needed = used === 0 ? itemWidth : used + OVERLAY_ITEM_GAP + itemWidth;
      if (needed > maxOverlayStrip) break;
      items.push({ ...overlay, width: itemWidth });
      used = needed;
    }
    if (items.length > 0) {
      let cursor = innerRight - used;
      leftBudgetRight = cursor - HEADER_GAP;
      for (const item of items) {
        ctx.beginPath();
        ctx.arc(cursor + OVERLAY_DOT_RADIUS, centerY, OVERLAY_DOT_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = item.color;
        ctx.fill();
        ctx.fillStyle = palette.textSecondary;
        ctx.fillText(item.name, cursor + OVERLAY_DOT_RADIUS * 2 + OVERLAY_DOT_GAP, centerY);
        cursor += item.width + OVERLAY_ITEM_GAP;
      }
    }
  }

  // Left side: market symbol, then source · timeframe · chart type, then visible indicator names.
  let cursorX = innerLeft;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  ctx.font = symbolFont;
  ctx.fillStyle = palette.text;
  const symbolText = truncateText(ctx, header.symbol, leftBudgetRight - cursorX);
  if (symbolText.length > 0) {
    ctx.fillText(symbolText, cursorX, centerY);
    cursorX += ctx.measureText(symbolText).width + HEADER_GAP;
  }

  const metaParts = `${header.source} · ${header.timeframe} · ${header.chartType}`;
  if (cursorX < leftBudgetRight) {
    ctx.font = metaFont;
    ctx.fillStyle = palette.textSecondary;
    const metaText = truncateText(ctx, metaParts, leftBudgetRight - cursorX);
    if (metaText.length > 0) {
      ctx.fillText(metaText, cursorX, centerY);
      cursorX += ctx.measureText(metaText).width + HEADER_GAP;
    }
  }

  if (header.indicators.length > 0 && cursorX < leftBudgetRight) {
    ctx.font = metaFont;
    ctx.fillStyle = palette.textSecondary;
    const indicatorText = truncateText(
      ctx,
      `· ${header.indicators.join(', ')}`,
      leftBudgetRight - cursorX,
    );
    if (indicatorText.length > 0) {
      ctx.fillText(indicatorText, cursorX, centerY);
    }
  }

  ctx.restore();
}

function paintFooter(
  ctx: ShareCanvas2D,
  plan: LayoutImagePlan,
  theme: ResolvedTheme,
  nowMs: number,
  timeZone: string,
): void {
  const palette = sharePalette(theme);
  const { footerRect } = plan;
  const centerY = footerRect.y + footerRect.height / 2;
  const timestamp = footerTimestamp(nowMs, timeZone);

  ctx.save();
  ctx.fillStyle = palette.chrome;
  ctx.fillRect(footerRect.x, footerRect.y, footerRect.width, footerRect.height);

  ctx.font = `500 11px ${palette.fontFamily}`;
  ctx.fillStyle = palette.textSecondary;
  ctx.textBaseline = 'middle';

  const innerWidth = Math.max(footerRect.width - FOOTER_PADDING_X * 2, 0);
  const timeWidth = ctx.measureText(timestamp).width;

  ctx.textAlign = 'right';
  const drawnTime = truncateText(ctx, timestamp, innerWidth);
  if (drawnTime.length > 0) {
    ctx.fillText(drawnTime, footerRect.x + footerRect.width - FOOTER_PADDING_X, centerY);
  }

  const nameBudget = innerWidth - Math.min(timeWidth, innerWidth) - HEADER_GAP;
  if (nameBudget > 0) {
    ctx.textAlign = 'left';
    const drawnApp = truncateText(ctx, APP_NAME, nameBudget);
    if (drawnApp.length > 0) {
      ctx.fillText(drawnApp, footerRect.x + FOOTER_PADDING_X, centerY);
    }
  }

  ctx.restore();
}

export interface PaintLayoutImageOptions {
  readonly plan: LayoutImagePlan;
  readonly images: ReadonlyMap<ChartId, CanvasImageSource>;
  readonly theme: ResolvedTheme;
  readonly nowMs: number;
  readonly timeZone: string;
}

/**
 * Paints the planned layout onto `ctx` (already scaled by the export pixel ratio): theme
 * background, each chart's header and snapshot at its grid cell, hairline separators, and footer.
 */
export function paintLayoutImage(
  ctx: ShareCanvas2D,
  { plan, images, theme, nowMs, timeZone }: PaintLayoutImageOptions,
): void {
  const palette = sharePalette(theme);

  ctx.save();
  ctx.fillStyle = palette.background;
  ctx.fillRect(0, 0, plan.width, plan.height);

  for (const cell of plan.cells) {
    paintCellHeader(ctx, cell, theme);
    const image = images.get(cell.config.id);
    if (image !== undefined) {
      ctx.drawImage(
        image,
        cell.chartRect.x,
        cell.chartRect.y,
        cell.chartRect.width,
        cell.chartRect.height,
      );
    } else {
      ctx.fillStyle = palette.surface;
      ctx.fillRect(cell.chartRect.x, cell.chartRect.y, cell.chartRect.width, cell.chartRect.height);
    }
  }

  ctx.fillStyle = palette.separator;
  for (const sep of plan.separators) {
    ctx.fillRect(sep.x, sep.y, sep.width, sep.height);
  }

  paintFooter(ctx, plan, theme, nowMs, timeZone);
  ctx.restore();
}

export interface ComposeLayoutOptions {
  readonly layout: Layout;
  readonly charts: ReadonlyMap<ChartId, ChartEngine>;
  readonly theme: ResolvedTheme;
  readonly nowMs: number;
  readonly timeZone: string;
  readonly devicePixelRatio: number;
  readonly createCanvas?: (width: number, height: number) => HTMLCanvasElement;
  readonly messages?: Messages | undefined;
}

export interface ComposedLayoutCanvas {
  readonly canvas: HTMLCanvasElement;
  readonly plan: LayoutImagePlan;
  readonly pixelRatio: number;
}

function defaultOutputCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/**
 * Collects every mounted chart of `layout` in grid order, paints each cleanly at the export pixel
 * ratio (at least 2), and composes the complete layout image onto a new `HTMLCanvasElement`.
 * Returns `null` when no chart in the layout is mounted yet.
 */
export function composeLayoutCanvas(options: ComposeLayoutOptions): ComposedLayoutCanvas | null {
  const { layout, charts, theme, nowMs, timeZone, devicePixelRatio } = options;
  const pixelRatio = exportPixelRatio(devicePixelRatio);
  const byId = new Map(layout.charts.map((chart) => [chart.id, chart]));

  const columns: ShareCellInput[][] = [];
  const mounted = new Map<ChartId, ChartEngine>();

  for (const columnIds of layout.grid.columns) {
    const columnCells: ShareCellInput[] = [];
    for (const id of columnIds) {
      const config = byId.get(id);
      const engine = charts.get(id);
      if (config === undefined || engine === undefined) continue;
      const { cssWidth, cssHeight } = engine.frame().size;
      if (!(cssWidth > 0 && cssHeight > 0)) continue;
      columnCells.push({ config, width: cssWidth, height: cssHeight });
      mounted.set(id, engine);
    }
    if (columnCells.length > 0) columns.push(columnCells);
  }

  if (columns.length === 0) return null;

  const plan = planLayoutImage(columns, options.messages ?? en);
  const images = new Map<ChartId, CanvasImageSource>();
  for (const [id, engine] of mounted) {
    images.set(id, engine.paintImage(pixelRatio));
  }

  const make = options.createCanvas ?? defaultOutputCanvas;
  const canvas = make(
    Math.max(Math.round(plan.width * pixelRatio), 1),
    Math.max(Math.round(plan.height * pixelRatio), 1),
  );
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('This browser gives no 2D canvas for image export.');
  }
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  paintLayoutImage(ctx satisfies ShareCanvas2D, { plan, images, theme, nowMs, timeZone });
  return { canvas, plan, pixelRatio };
}
