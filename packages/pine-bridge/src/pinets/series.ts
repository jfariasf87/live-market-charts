// Maps a PineTS run context (`ctx.plots`), scanner outputs and stable drawing ids into an unstyled
// protocol `PineOutputSnapshot` (`docs/pine-ts.md` §4.e).
import type { OutputSite, ScanResult } from '@md/pine-lang/scan';
import type {
  ArrowOutput,
  CandleOutput,
  ColorOutput,
  FillOutput,
  HorizontalLine,
  MarkerOutput,
  PineOutputSnapshot,
  PlotOutput,
  StrategyReport,
} from '@md/protocol/pine';
import type { Context } from 'pinets';
import {
  barIndex,
  CANDLE_DOWN,
  CANDLE_UP,
  DEFAULT_COLOR,
  DEFAULT_RED,
  displayMask,
  finiteOrNull,
  flooredInt,
  hlineStyle,
  markerLocation,
  markerShape,
  packColor,
  plotStyle,
  size,
} from './convert.ts';
import { mapDrawings } from './drawings.ts';
import type { DrawingIdState } from './ids.ts';

/** Default flat fill colour when the script omits `color`: `DEFAULT_COLOR` at 90 % transparency. */
const DEFAULT_FILL_COLOR = 0x2196_f31a;

/** Inputs for `buildSnapshot`. */
export interface BuildSnapshotInput {
  readonly ctx: Context;
  readonly scan: ScanResult;
  readonly ids: DrawingIdState;
  readonly barCount: number;
  readonly barOpenTimes: readonly number[];
  readonly barMs: number;
  readonly strategy: StrategyReport | null;
}

// MARK: Private PineTS plot reads (kept in one place per file)

type RawOptions = Readonly<Record<string, unknown>>;

interface RawBarPoint {
  readonly value?: unknown;
  readonly options?: RawOptions;
}

interface RawPlotEntry {
  readonly title?: unknown;
  readonly options?: RawOptions;
  readonly data?: readonly (RawBarPoint | undefined)[];
  readonly plot1?: unknown;
  readonly plot2?: unknown;
  readonly _plotKey?: unknown;
  readonly _callsiteId?: unknown;
}

interface JoinedEntry {
  readonly key: string;
  readonly entry: RawPlotEntry;
  readonly site: OutputSite;
}

function readPlotEntries(
  ctx: Context,
  siteByPinetsId: ReadonlyMap<string, OutputSite>,
): JoinedEntry[] {
  const plots = (ctx as unknown as { readonly plots?: Record<string, unknown> }).plots;
  if (plots === undefined || plots === null) return [];

  const joined: JoinedEntry[] = [];
  for (const [key, value] of Object.entries(plots)) {
    if (key.startsWith('__')) continue;
    if (value === null || typeof value !== 'object') continue;
    const entry = value as RawPlotEntry;
    if (typeof entry._callsiteId !== 'string') continue;
    const site = siteByPinetsId.get(entry._callsiteId);
    if (site === undefined) continue;
    joined.push({ key, entry, site });
  }
  return joined;
}

// MARK: Channel helpers

function byId(a: { readonly id: number }, b: { readonly id: number }): number {
  return a.id - b.id;
}

function titleOf(entry: RawPlotEntry): string | null {
  return typeof entry.title === 'string' ? entry.title : null;
}

function optionsOf(entry: RawPlotEntry): RawOptions {
  return entry.options !== undefined && entry.options !== null && typeof entry.options === 'object'
    ? entry.options
    : {};
}

function barOptionsOf(bar: RawBarPoint | undefined): RawOptions {
  const bo = bar?.options;
  return bo !== undefined && bo !== null && typeof bo === 'object' ? bo : {};
}

function pickOption(bo: RawOptions, opt: RawOptions, key: string): unknown {
  return key in bo ? bo[key] : opt[key];
}

/** A colour no painter shows: what a bar the script coloured `na` is given. */
const INVISIBLE = 0x0000_0000;

/**
 * A per-bar colour override. The painters give a bar with no override (`null`) its output's
 * colour, so a bar the script coloured `na` gets a colour no painter shows instead: PineTS writes
 * `undefined` for a plot's `na` colour (`#2962ff` when the script gave none) and `NaN` for a
 * marker's (the chart accuracy review's R3).
 */
function barColor(value: unknown, explicit: boolean, fallback: number | null): number | null {
  const na = value === null || Number.isNaN(value) || (explicit && value === undefined);
  return na ? INVISIBLE : packColor(value, fallback);
}

/** Shifts `channel` by `offset` (`i -> i + offset`), dropping out-of-range bars and filling gaps. */
function shiftChannel<T>(channel: readonly T[], offset: number, blank: T): T[] {
  const n = channel.length;
  const shifted = new Array<T>(n).fill(blank);
  for (let i = 0; i < n; i += 1) {
    const target = i + offset;
    if (target >= 0 && target < n) {
      const value = channel[i];
      if (value !== undefined) shifted[target] = value;
    }
  }
  return shifted;
}

/** Clears every bar before `n - showLast` when `showLast > 0`. */
function applyShowLast<T>(channel: T[], showLast: number, blank: T): void {
  if (showLast <= 0) return;
  const cutoff = Math.min(channel.length, Math.max(0, channel.length - showLast));
  for (let i = 0; i < cutoff; i += 1) {
    channel[i] = blank;
  }
}

function readOffset(opt: RawOptions): number {
  return barIndex(opt.offset) ?? 0;
}

function readShowLast(opt: RawOptions): number {
  return barIndex(opt.show_last) ?? 0;
}

// MARK: Per-kind mapping

function mapPlot(entry: RawPlotEntry, site: OutputSite, n: number): PlotOutput {
  const opt = optionsOf(entry);
  const data = Array.isArray(entry.data) ? entry.data : [];
  const limit = Math.min(data.length, n);

  let values: (number | null)[] = new Array<number | null>(n).fill(null);
  let colors: (number | null)[] = new Array<number | null>(n).fill(null);
  for (let i = 0; i < limit; i += 1) {
    const bar = data[i];
    values[i] = finiteOrNull(bar?.value);
    const bo = barOptionsOf(bar);
    colors[i] = barColor(bo.color, 'color' in bo, null);
  }

  // `color` is the first call's colour before `offset` shifts bar 0 away.
  const color = colors[0] ?? 0;

  const offset = readOffset(opt);
  if (offset !== 0) {
    values = shiftChannel(values, offset, null);
    colors = shiftChannel(colors, offset, null);
  }
  applyShowLast(values, readShowLast(opt), null);

  return {
    id: site.id,
    title: titleOf(entry),
    color,
    lineWidth: flooredInt(opt.linewidth, 1),
    style: plotStyle(opt.style),
    display: displayMask(opt.display),
    histBase: finiteOrNull(opt.histbase) ?? 0,
    forceOverlay: opt.force_overlay === true,
    values,
    colors,
  };
}

function mapMarker(entry: RawPlotEntry, site: OutputSite, n: number): MarkerOutput {
  const opt = optionsOf(entry);
  const data = Array.isArray(entry.data) ? entry.data : [];
  const limit = Math.min(data.length, n);
  const isChar = site.callee === 'plotchar';

  let values: boolean[] = new Array<boolean>(n).fill(false);
  let prices: (number | null)[] = new Array<number | null>(n).fill(null);
  let colors: (number | null)[] = new Array<number | null>(n).fill(null);
  let texts: (string | null)[] = new Array<string | null>(n).fill(null);
  let textColors: (number | null)[] = new Array<number | null>(n).fill(null);

  for (let i = 0; i < limit; i += 1) {
    const bar = data[i];
    const v = bar?.value;
    const bo = barOptionsOf(bar);
    if (typeof v === 'boolean') {
      values[i] = v;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      values[i] = true;
      prices[i] = v;
    }
    colors[i] = barColor(pickOption(bo, opt, 'color'), false, DEFAULT_COLOR);
    const text = pickOption(bo, opt, 'text');
    texts[i] = typeof text === 'string' && text.length > 0 ? text : null;
    textColors[i] = barColor(pickOption(bo, opt, 'textcolor'), false, DEFAULT_COLOR);
  }

  const offset = readOffset(opt);
  if (offset !== 0) {
    values = shiftChannel(values, offset, false);
    prices = shiftChannel(prices, offset, null);
    colors = shiftChannel(colors, offset, null);
    texts = shiftChannel(texts, offset, null);
    textColors = shiftChannel(textColors, offset, null);
  }
  applyShowLast(values, readShowLast(opt), false);

  return {
    id: site.id,
    markerKind: isChar ? 'character' : 'shape',
    title: titleOf(entry),
    character: isChar && typeof opt.char === 'string' ? opt.char : null,
    color: packColor(opt.color, DEFAULT_COLOR) ?? 0,
    location: markerLocation(opt.location),
    style: isChar ? 'triangle_up' : markerShape(opt.shape),
    size: size(opt.size, 'auto'),
    display: displayMask(opt.display),
    forceOverlay: opt.force_overlay === true,
    values,
    prices,
    colors,
    texts,
    textColors,
  };
}

function mapArrow(entry: RawPlotEntry, site: OutputSite, n: number): ArrowOutput {
  const opt = optionsOf(entry);
  const data = Array.isArray(entry.data) ? entry.data : [];
  const limit = Math.min(data.length, n);

  const upColor = packColor(opt.colorup, DEFAULT_COLOR);
  const downColor = packColor(opt.colordown, DEFAULT_RED);
  const minHeight = Math.max(0, finiteOrNull(opt.minheight) ?? 5);
  const maxHeight = Math.max(finiteOrNull(opt.maxheight) ?? 100, minHeight);

  let values: (number | null)[] = new Array<number | null>(n).fill(null);
  let upColors: (number | null)[] = new Array<number | null>(n).fill(null);
  let downColors: (number | null)[] = new Array<number | null>(n).fill(null);

  for (let i = 0; i < limit; i += 1) {
    values[i] = finiteOrNull(data[i]?.value);
    upColors[i] = upColor;
    downColors[i] = downColor;
  }

  const offset = readOffset(opt);
  if (offset !== 0) {
    values = shiftChannel(values, offset, null);
    upColors = shiftChannel(upColors, offset, null);
    downColors = shiftChannel(downColors, offset, null);
  }
  applyShowLast(values, readShowLast(opt), null);

  return {
    id: site.id,
    title: titleOf(entry),
    minHeight,
    maxHeight,
    display: displayMask(opt.display),
    forceOverlay: opt.force_overlay === true,
    values,
    upColors,
    downColors,
  };
}

function mapColorOutput(entry: RawPlotEntry, site: OutputSite, n: number): ColorOutput {
  const opt = optionsOf(entry);
  const data = Array.isArray(entry.data) ? entry.data : [];
  const limit = Math.min(data.length, n);

  let colors: (number | null)[] = new Array<number | null>(n).fill(null);
  for (let i = 0; i < limit; i += 1) {
    colors[i] = packColor(barOptionsOf(data[i]).color, null);
  }

  const offset = readOffset(opt);
  if (offset !== 0) {
    colors = shiftChannel(colors, offset, null);
  }
  applyShowLast(colors, readShowLast(opt), null);

  return {
    id: site.id,
    title: titleOf(entry),
    colors,
  };
}

function mapFill(
  entry: RawPlotEntry,
  site: OutputSite,
  n: number,
  plotIdByKey: ReadonlyMap<string, number>,
): FillOutput | null {
  const opt = optionsOf(entry);
  const key1 =
    typeof opt.plot1 === 'string'
      ? opt.plot1
      : typeof entry.plot1 === 'string'
        ? entry.plot1
        : null;
  const key2 =
    typeof opt.plot2 === 'string'
      ? opt.plot2
      : typeof entry.plot2 === 'string'
        ? entry.plot2
        : null;
  const plotA = key1 !== null ? plotIdByKey.get(key1) : undefined;
  const plotB = key2 !== null ? plotIdByKey.get(key2) : undefined;
  // A fill between two hlines (or referencing a non-plot) is dropped, as DegenView drops it.
  if (plotA === undefined || plotB === undefined) return null;

  const data = Array.isArray(entry.data) ? entry.data : [];
  const limit = Math.min(data.length, n);
  const isGradient = opt.gradient === true;

  const colors = new Array<number | null>(n).fill(null);
  const gradientTops = new Array<number | null>(n).fill(null);
  const gradientBottoms = new Array<number | null>(n).fill(null);
  const gradientTopColors = new Array<number | null>(n).fill(null);
  const gradientBottomColors = new Array<number | null>(n).fill(null);

  if (!isGradient) {
    for (let i = 0; i < limit; i += 1) {
      colors[i] = packColor(barOptionsOf(data[i]).color, DEFAULT_FILL_COLOR);
    }
  } else {
    for (let i = 0; i < limit; i += 1) {
      const bo = barOptionsOf(data[i]);
      const top = finiteOrNull(bo.top_value);
      const bottom = finiteOrNull(bo.bottom_value);
      const topColor = packColor(bo.top_color, null);
      const bottomColor = packColor(bo.bottom_color, null);
      if (top !== null && bottom !== null && topColor !== null && bottomColor !== null) {
        gradientTops[i] = top;
        gradientBottoms[i] = bottom;
        gradientTopColors[i] = topColor;
        gradientBottomColors[i] = bottomColor;
      }
    }
  }

  return {
    id: site.id,
    plotA,
    plotB,
    title: titleOf(entry),
    colors,
    gradientTops,
    gradientBottoms,
    gradientTopColors,
    gradientBottomColors,
  };
}

function mapCandle(entry: RawPlotEntry, site: OutputSite, n: number): CandleOutput {
  const opt = optionsOf(entry);
  const data = Array.isArray(entry.data) ? entry.data : [];
  const limit = Math.min(data.length, n);
  const barStyle = site.callee === 'plotbar';

  const opens = new Array<number | null>(n).fill(null);
  const highs = new Array<number | null>(n).fill(null);
  const lows = new Array<number | null>(n).fill(null);
  const closes = new Array<number | null>(n).fill(null);
  const colors = new Array<number | null>(n).fill(null);
  const wickColors = new Array<number | null>(n).fill(null);
  const borderColors = new Array<number | null>(n).fill(null);

  for (let i = 0; i < limit; i += 1) {
    const bar = data[i];
    const v = bar?.value;
    if (!Array.isArray(v) || v.length < 4) continue;
    const o = finiteOrNull(v[0]);
    const h = finiteOrNull(v[1]);
    const l = finiteOrNull(v[2]);
    const c = finiteOrNull(v[3]);
    if (o === null || h === null || l === null || c === null) continue;

    const bo = barOptionsOf(bar);
    const fallbackBody = c >= o ? CANDLE_UP : CANDLE_DOWN;
    const bodyColor = packColor(bo.color, fallbackBody);

    opens[i] = o;
    highs[i] = h;
    lows[i] = l;
    closes[i] = c;
    colors[i] = bodyColor;
    wickColors[i] = barStyle ? bodyColor : packColor(bo.wickcolor, bodyColor);
    borderColors[i] = barStyle ? bodyColor : packColor(bo.bordercolor, bodyColor);
  }

  // Candles are never offset (DegenView does not shift them), only masked by `show_last`.
  const showLast = readShowLast(opt);
  if (showLast > 0) {
    applyShowLast(opens, showLast, null);
    applyShowLast(highs, showLast, null);
    applyShowLast(lows, showLast, null);
    applyShowLast(closes, showLast, null);
    applyShowLast(colors, showLast, null);
    applyShowLast(wickColors, showLast, null);
    applyShowLast(borderColors, showLast, null);
  }

  return {
    id: site.id,
    title: titleOf(entry),
    display: displayMask(opt.display),
    barStyle,
    editable: opt.editable !== false,
    forceOverlay: opt.force_overlay === true,
    opens,
    highs,
    lows,
    closes,
    colors,
    wickColors,
    borderColors,
  };
}

function mapHline(entry: RawPlotEntry, site: OutputSite, n: number): HorizontalLine | null {
  const opt = optionsOf(entry);
  const data = Array.isArray(entry.data) ? entry.data : [];
  const limit = Math.min(data.length, n);

  for (let i = limit - 1; i >= 0; i -= 1) {
    const bar = data[i];
    const value = finiteOrNull(bar?.value);
    if (value !== null) {
      return {
        id: site.id,
        value,
        color: packColor(barOptionsOf(bar).color, DEFAULT_COLOR) ?? 0,
        title: titleOf(entry),
        style: hlineStyle(opt.linestyle),
      };
    }
  }
  return null;
}

// MARK: Entry point

/** Builds an unstyled protocol `PineOutputSnapshot` from a PineTS run context and scanner output. */
export function buildSnapshot(input: BuildSnapshotInput): PineOutputSnapshot {
  const n = Math.max(0, Math.trunc(input.barCount));
  const siteByPinetsId = new Map<string, OutputSite>();
  for (const output of input.scan.outputs) {
    siteByPinetsId.set(output.pinetsId, output);
  }

  const joined = readPlotEntries(input.ctx, siteByPinetsId);
  const plotIdByKey = new Map<string, number>();
  for (const { key, entry, site } of joined) {
    if (site.kind !== 'plot') continue;
    plotIdByKey.set(key, site.id);
    if (typeof entry._plotKey === 'string') {
      plotIdByKey.set(entry._plotKey, site.id);
    }
  }

  const plots: PlotOutput[] = [];
  const hlines: HorizontalLine[] = [];
  const markers: MarkerOutput[] = [];
  const arrows: ArrowOutput[] = [];
  const backgrounds: ColorOutput[] = [];
  const barColors: ColorOutput[] = [];
  const fills: FillOutput[] = [];
  const candles: CandleOutput[] = [];

  for (const { entry, site } of joined) {
    switch (site.kind) {
      case 'plot':
        plots.push(mapPlot(entry, site, n));
        break;
      case 'hline': {
        const mapped = mapHline(entry, site, n);
        if (mapped !== null) hlines.push(mapped);
        break;
      }
      case 'marker':
        markers.push(mapMarker(entry, site, n));
        break;
      case 'arrow':
        arrows.push(mapArrow(entry, site, n));
        break;
      case 'background':
        backgrounds.push(mapColorOutput(entry, site, n));
        break;
      case 'bar_color':
        barColors.push(mapColorOutput(entry, site, n));
        break;
      case 'fill': {
        const mapped = mapFill(entry, site, n, plotIdByKey);
        if (mapped !== null) fills.push(mapped);
        break;
      }
      case 'candle':
        candles.push(mapCandle(entry, site, n));
        break;
    }
  }

  plots.sort(byId);
  hlines.sort(byId);
  markers.sort(byId);
  arrows.sort(byId);
  backgrounds.sort(byId);
  barColors.sort(byId);
  fills.sort(byId);
  candles.sort(byId);

  const drawings = mapDrawings({
    ctx: input.ctx,
    ids: input.ids,
    barOpenTimes: input.barOpenTimes,
    barMs: input.barMs,
  });

  const overlay = input.scan.declaration.overlay;
  return {
    overlay,
    barCount: n,
    behindChart: overlay && input.scan.declaration.behindChart === true,
    plots,
    hlines,
    markers,
    arrows,
    backgrounds,
    barColors,
    fills,
    candles,
    lines: drawings.lines,
    labels: drawings.labels,
    boxes: drawings.boxes,
    linefills: drawings.linefills,
    polylines: drawings.polylines,
    tables: drawings.tables,
    strategy: input.strategy,
  };
}
