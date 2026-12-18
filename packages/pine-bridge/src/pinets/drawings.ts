// Maps PineTS drawing objects (`__labels__`, `__lines__`, `__boxes__`, `__linefills__`,
// `__polylines__`, `__tables__` and their `*_overlay__` counterparts) into `@md/protocol/pine`
// outputs (`docs/pine-ts.md` §4.e "Drawings").
import type {
  BoxOutput,
  LabelOutput,
  LinefillOutput,
  LineOutput,
  PolylineOutput,
  PolylinePoint,
  TableCell,
  TableOutput,
} from '@md/protocol/pine';
import type { Context } from 'pinets';
import {
  barIndex,
  DEFAULT_COLOR,
  finiteOrNull,
  flooredInt,
  labelStyle,
  lineExtend,
  lineStyle,
  OPAQUE_BLACK,
  packColor,
  size,
  tablePosition,
  textAlign,
  timeAnchored,
  yLocation,
} from './convert.ts';
import { type DrawingIdState, drawingId } from './ids.ts';

/** Inputs for `mapDrawings`. */
export interface MapDrawingsInput {
  readonly ctx: Context;
  readonly ids: DrawingIdState;
  readonly barOpenTimes: readonly number[];
  readonly barMs: number;
}

/** The six drawing lists of `PineOutputSnapshot`, each sorted by `id`. */
export interface MappedDrawings {
  readonly lines: LineOutput[];
  readonly labels: LabelOutput[];
  readonly boxes: BoxOutput[];
  readonly linefills: LinefillOutput[];
  readonly polylines: PolylineOutput[];
  readonly tables: TableOutput[];
}

// MARK: Private PineTS plot reads (kept in one place per file)

interface RawPlotBucket {
  readonly data?: readonly { readonly value?: unknown }[];
}

interface RawDrawingBase {
  readonly id?: unknown;
  readonly _deleted?: unknown;
  readonly force_overlay?: unknown;
}

interface RawLabel extends RawDrawingBase {
  readonly x?: unknown;
  readonly y?: unknown;
  readonly text?: unknown;
  readonly xloc?: unknown;
  readonly yloc?: unknown;
  readonly color?: unknown;
  readonly textcolor?: unknown;
  readonly style?: unknown;
  readonly size?: unknown;
  readonly tooltip?: unknown;
  readonly textalign?: unknown;
}

interface RawLine extends RawDrawingBase {
  readonly x1?: unknown;
  readonly y1?: unknown;
  readonly x2?: unknown;
  readonly y2?: unknown;
  readonly xloc?: unknown;
  readonly color?: unknown;
  readonly width?: unknown;
  readonly style?: unknown;
  readonly extend?: unknown;
}

interface RawBox extends RawDrawingBase {
  readonly left?: unknown;
  readonly top?: unknown;
  readonly right?: unknown;
  readonly bottom?: unknown;
  readonly xloc?: unknown;
  readonly border_color?: unknown;
  readonly border_width?: unknown;
  readonly bgcolor?: unknown;
  readonly border_style?: unknown;
  readonly extend?: unknown;
  readonly text?: unknown;
  readonly text_color?: unknown;
  readonly text_size?: unknown;
  readonly text_halign?: unknown;
  readonly text_valign?: unknown;
}

interface RawTableMerge {
  readonly startCol?: unknown;
  readonly startRow?: unknown;
  readonly endCol?: unknown;
  readonly endRow?: unknown;
}

interface RawTableCell {
  readonly text?: unknown;
  readonly text_color?: unknown;
  readonly bgcolor?: unknown;
  readonly text_size?: unknown;
  readonly text_halign?: unknown;
  readonly text_valign?: unknown;
  readonly width?: unknown;
  readonly height?: unknown;
  readonly tooltip?: unknown;
  readonly _merged?: unknown;
}

interface RawTable extends RawDrawingBase {
  readonly position?: unknown;
  readonly columns?: unknown;
  readonly rows?: unknown;
  readonly bgcolor?: unknown;
  readonly border_color?: unknown;
  readonly border_width?: unknown;
  readonly frame_color?: unknown;
  readonly frame_width?: unknown;
  readonly cells?: unknown;
  readonly merges?: unknown;
}

interface RawLinefill extends RawDrawingBase {
  readonly line1?: { readonly id?: unknown } | null;
  readonly line2?: { readonly id?: unknown } | null;
  readonly color?: unknown;
}

interface RawPolylinePoint {
  readonly index?: unknown;
  readonly time?: unknown;
  readonly price?: unknown;
}

interface RawPolyline extends RawDrawingBase {
  readonly points?: unknown;
  readonly closed?: unknown;
  readonly curved?: unknown;
  readonly xloc?: unknown;
  readonly line_color?: unknown;
  readonly fill_color?: unknown;
  readonly line_style?: unknown;
  readonly line_width?: unknown;
}

/** Reads every non-deleted object from `ctx.plots['__<plural>__']` and `['__<plural>_overlay__']`. */
function readDrawingBucket<T extends RawDrawingBase>(ctx: Context, plural: string): T[] {
  const plots = (ctx as unknown as { readonly plots?: Record<string, RawPlotBucket | undefined> })
    .plots;
  if (plots === undefined || plots === null) return [];

  const items: T[] = [];
  for (const key of [`__${plural}__`, `__${plural}_overlay__`]) {
    const bucket = plots[key];
    const value = bucket?.data?.[0]?.value;
    if (!Array.isArray(value)) continue;
    for (const raw of value) {
      if (raw === null || typeof raw !== 'object') continue;
      if ((raw as RawDrawingBase)._deleted === true) continue;
      items.push(raw as T);
    }
  }
  return items;
}

// MARK: Helpers

function byId(a: { readonly id: number }, b: { readonly id: number }): number {
  return a.id - b.id;
}

function nonEmptyStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function stringOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function resolveId(
  ids: DrawingIdState,
  kind: 'label' | 'line' | 'box' | 'linefill' | 'polyline' | 'table',
  rawId: unknown,
): number | null {
  if (typeof rawId !== 'number' || !Number.isFinite(rawId)) return null;
  return drawingId(ids, kind, rawId);
}

/**
 * Converts a timestamp in epoch milliseconds to a bar index over `barOpenTimes` using the last
 * bar's length `barMs` (DegenView's `bar_index_for_time`, `docs/pine-ts.md` §4.e).
 */
export function indexOf(
  timeMs: unknown,
  barOpenTimes: readonly number[],
  barMs: number,
): number | null {
  if (typeof timeMs !== 'number' || !Number.isFinite(timeMs)) return null;
  const count = barOpenTimes.length;
  if (count === 0) return null;

  const first = barOpenTimes[0];
  const last = barOpenTimes[count - 1];
  if (first === undefined || last === undefined) return null;

  if (timeMs >= last) {
    if (timeMs === last) return count - 1;
    if (!Number.isFinite(barMs) || barMs <= 0) return null;
    return barIndex(count - 1 + Math.round((timeMs - last) / barMs));
  }

  if (timeMs < first) {
    if (!Number.isFinite(barMs) || barMs <= 0) return null;
    return barIndex(-Math.ceil((first - timeMs) / barMs));
  }

  // Largest index `i` with `barOpenTimes[i] <= timeMs`.
  let lo = 0;
  let hi = count - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    const midTime = barOpenTimes[mid];
    if (midTime !== undefined && midTime <= timeMs) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function xCoord(
  value: unknown,
  isTime: boolean,
  barOpenTimes: readonly number[],
  barMs: number,
): number | null {
  return isTime ? indexOf(value, barOpenTimes, barMs) : barIndex(value);
}

// MARK: Per-kind mapping

function mapLabels(input: MapDrawingsInput): LabelOutput[] {
  const out: LabelOutput[] = [];
  const seen = new Set<number>();
  for (const raw of readDrawingBucket<RawLabel>(input.ctx, 'labels')) {
    const id = resolveId(input.ids, 'label', raw.id);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    const isTime = timeAnchored(raw.xloc);
    out.push({
      id,
      x: xCoord(raw.x, isTime, input.barOpenTimes, input.barMs),
      y: finiteOrNull(raw.y),
      text: stringOrEmpty(raw.text),
      color: packColor(raw.color, DEFAULT_COLOR),
      textColor: packColor(raw.textcolor, OPAQUE_BLACK) ?? 0,
      style: labelStyle(raw.style),
      size: size(raw.size, 'normal'),
      tooltip: nonEmptyStringOrNull(raw.tooltip),
      textAlign: textAlign(raw.textalign, 'center'),
      yloc: yLocation(raw.yloc),
      timeAnchored: isTime,
      forceOverlay: raw.force_overlay === true,
    });
  }
  out.sort(byId);
  return out;
}

function mapLines(input: MapDrawingsInput): LineOutput[] {
  const out: LineOutput[] = [];
  const seen = new Set<number>();
  for (const raw of readDrawingBucket<RawLine>(input.ctx, 'lines')) {
    const id = resolveId(input.ids, 'line', raw.id);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    const isTime = timeAnchored(raw.xloc);
    out.push({
      id,
      x1: xCoord(raw.x1, isTime, input.barOpenTimes, input.barMs),
      y1: finiteOrNull(raw.y1),
      x2: xCoord(raw.x2, isTime, input.barOpenTimes, input.barMs),
      y2: finiteOrNull(raw.y2),
      color: packColor(raw.color, DEFAULT_COLOR) ?? 0,
      width: flooredInt(raw.width, 1),
      style: lineStyle(raw.style),
      extend: lineExtend(raw.extend),
      timeAnchored: isTime,
      forceOverlay: raw.force_overlay === true,
    });
  }
  out.sort(byId);
  return out;
}

function mapBoxes(input: MapDrawingsInput): BoxOutput[] {
  const out: BoxOutput[] = [];
  const seen = new Set<number>();
  for (const raw of readDrawingBucket<RawBox>(input.ctx, 'boxes')) {
    const id = resolveId(input.ids, 'box', raw.id);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    const isTime = timeAnchored(raw.xloc);
    out.push({
      id,
      left: xCoord(raw.left, isTime, input.barOpenTimes, input.barMs),
      top: finiteOrNull(raw.top),
      right: xCoord(raw.right, isTime, input.barOpenTimes, input.barMs),
      bottom: finiteOrNull(raw.bottom),
      borderColor: packColor(raw.border_color, DEFAULT_COLOR),
      borderWidth: flooredInt(raw.border_width, 1),
      backgroundColor: packColor(raw.bgcolor, DEFAULT_COLOR),
      borderStyle: lineStyle(raw.border_style),
      extend: lineExtend(raw.extend),
      text: stringOrEmpty(raw.text),
      textColor: packColor(raw.text_color, OPAQUE_BLACK) ?? 0,
      textSize: size(raw.text_size, 'auto'),
      textHorizontalAlign: textAlign(raw.text_halign, 'center'),
      textVerticalAlign: textAlign(raw.text_valign, 'center'),
      timeAnchored: isTime,
      forceOverlay: raw.force_overlay === true,
    });
  }
  out.sort(byId);
  return out;
}

function mapTableCells(rawCells: unknown, rawMerges: unknown): TableCell[] {
  if (!Array.isArray(rawCells)) return [];

  const merges = new Map<string, { readonly colSpan: number; readonly rowSpan: number }>();
  if (Array.isArray(rawMerges)) {
    for (const entry of rawMerges) {
      if (entry === null || typeof entry !== 'object') continue;
      const m = entry as RawTableMerge;
      if (
        typeof m.startCol !== 'number' ||
        typeof m.startRow !== 'number' ||
        typeof m.endCol !== 'number' ||
        typeof m.endRow !== 'number' ||
        !Number.isFinite(m.startCol) ||
        !Number.isFinite(m.startRow) ||
        !Number.isFinite(m.endCol) ||
        !Number.isFinite(m.endRow)
      ) {
        continue;
      }
      const colSpan = Math.max(1, Math.trunc(m.endCol - m.startCol + 1));
      const rowSpan = Math.max(1, Math.trunc(m.endRow - m.startRow + 1));
      merges.set(`${Math.trunc(m.startRow)}:${Math.trunc(m.startCol)}`, { colSpan, rowSpan });
    }
  }

  const cells: TableCell[] = [];
  for (let r = 0; r < rawCells.length; r += 1) {
    const row = rawCells[r];
    if (!Array.isArray(row)) continue;
    for (let c = 0; c < row.length; c += 1) {
      const entry = row[c];
      if (entry === null || typeof entry !== 'object') continue;
      const cell = entry as RawTableCell;
      if (cell._merged === true) continue;
      const span = merges.get(`${r}:${c}`);
      cells.push({
        column: c,
        row: r,
        text: stringOrEmpty(cell.text),
        textColor: packColor(cell.text_color, OPAQUE_BLACK) ?? 0,
        backgroundColor: packColor(cell.bgcolor, null),
        textSize: size(cell.text_size, 'normal'),
        columnSpan: span?.colSpan ?? 1,
        rowSpan: span?.rowSpan ?? 1,
        textHorizontalAlign: textAlign(cell.text_halign, 'center'),
        textVerticalAlign: textAlign(cell.text_valign, 'center'),
        width: finiteOrNull(cell.width) ?? 0,
        height: finiteOrNull(cell.height) ?? 0,
        tooltip: nonEmptyStringOrNull(cell.tooltip),
      });
    }
  }
  return cells;
}

function mapTables(input: MapDrawingsInput): TableOutput[] {
  const out: TableOutput[] = [];
  const seen = new Set<number>();
  for (const raw of readDrawingBucket<RawTable>(input.ctx, 'tables')) {
    const id = resolveId(input.ids, 'table', raw.id);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      position: tablePosition(raw.position),
      columns: flooredInt(raw.columns, 0),
      rows: flooredInt(raw.rows, 0),
      backgroundColor: packColor(raw.bgcolor, null),
      borderColor: packColor(raw.border_color, null),
      borderWidth: flooredInt(raw.border_width, 0),
      frameColor: packColor(raw.frame_color, null),
      frameWidth: flooredInt(raw.frame_width, 0),
      cells: mapTableCells(raw.cells, raw.merges),
      forceOverlay: raw.force_overlay === true,
    });
  }
  out.sort(byId);
  return out;
}

function mapLinefills(
  input: MapDrawingsInput,
  outputLineIds: ReadonlySet<number>,
): LinefillOutput[] {
  const out: LinefillOutput[] = [];
  const seen = new Set<number>();
  for (const raw of readDrawingBucket<RawLinefill>(input.ctx, 'linefills')) {
    const id = resolveId(input.ids, 'linefill', raw.id);
    if (id === null || seen.has(id)) continue;
    const line1 = resolveId(input.ids, 'line', raw.line1?.id);
    const line2 = resolveId(input.ids, 'line', raw.line2?.id);
    if (line1 === null || line2 === null) continue;
    if (!outputLineIds.has(line1) || !outputLineIds.has(line2)) continue;
    seen.add(id);
    out.push({
      id,
      line1,
      line2,
      color: packColor(raw.color, DEFAULT_COLOR) ?? 0,
    });
  }
  out.sort(byId);
  return out;
}

function mapPolylines(input: MapDrawingsInput): PolylineOutput[] {
  const out: PolylineOutput[] = [];
  const seen = new Set<number>();
  for (const raw of readDrawingBucket<RawPolyline>(input.ctx, 'polylines')) {
    const id = resolveId(input.ids, 'polyline', raw.id);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    const isTime = timeAnchored(raw.xloc);
    const points: PolylinePoint[] = [];
    if (Array.isArray(raw.points)) {
      for (const entry of raw.points) {
        if (entry === null || typeof entry !== 'object') continue;
        const pt = entry as RawPolylinePoint;
        const idx = isTime
          ? indexOf(pt.time, input.barOpenTimes, input.barMs)
          : (barIndex(pt.index) ?? indexOf(pt.time, input.barOpenTimes, input.barMs));
        const price = finiteOrNull(pt.price);
        if (idx !== null && price !== null) {
          points.push({ index: idx, price });
        }
      }
    }
    out.push({
      id,
      points,
      closed: raw.closed === true,
      lineColor: packColor(raw.line_color, DEFAULT_COLOR),
      fillColor: packColor(raw.fill_color, null),
      style: lineStyle(raw.line_style),
      width: flooredInt(raw.line_width, 1),
      curved: raw.curved === true,
      forceOverlay: raw.force_overlay === true,
    });
  }
  out.sort(byId);
  return out;
}

/** Maps every live drawing object in `input.ctx` into sorted protocol lists. */
export function mapDrawings(input: MapDrawingsInput): MappedDrawings {
  const lines = mapLines(input);
  const outputLineIds = new Set(lines.map((line) => line.id));
  return {
    lines,
    labels: mapLabels(input),
    boxes: mapBoxes(input),
    linefills: mapLinefills(input, outputLineIds),
    polylines: mapPolylines(input),
    tables: mapTables(input),
  };
}
