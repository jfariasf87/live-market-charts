// Ported from DegenView src/pine/outputs/{mod.rs,visuals.rs,drawings/*} and
// src/pine/compiler/program.rs (`VisualOutput`) (GPL-3.0-only).
// What one script run draws: per-bar series (plots, markers, arrows, colours, fills, candles) and
// drawing objects (levels, lines, labels, boxes, tables, line fills, polylines), as the engine
// hands them over. The engine applies `offset` and `show_last` before handing an output over
// (`Session::output` calls `PlotOutput::shifted` and the `finished` methods), so neither travels.
import { z } from 'zod';
import { PackedColor } from '../base/index.ts';
import { StrategyReport } from './strategy.ts';

// MARK: Shared values

/** A call-site key (series, levels) or a reference handle (drawings): ids unique within a kind. */
export const OutputId = z.int().min(0);

/** An f64 a script set; `null` stands for NaN (`na`), which JSON cannot carry. */
export const PineNumber = z.number().nullable();

/** A drawing's bar index (`i64`); `null` where the engine stores `MISSING_INDEX` (an `na` x). */
export const BarCoordinate = z.int().nullable();

/** An `Option<u32>` colour: `null` for "none" or the default look. */
export const OptionalColor = PackedColor.nullable();

/**
 * `display.*` as a bit mask (`DISPLAY_PANE` … `DISPLAY_ALL`): where a plot, marker, arrow or
 * candle is shown. A user's "hide" clears the pane bit and keeps the output, so a `fill()` can
 * still find a hidden plot.
 */
export const DISPLAY = { pane: 1, dataWindow: 2, priceScale: 4, statusLine: 8, all: 15 } as const;
export const DisplayMask = z.int().min(0).max(0xffff_ffff);

/** `PlotStyle`. `stepline_diamond` is a step line with a diamond wherever the value changes. */
export const PLOT_STYLES = [
  'line',
  'stepline',
  'histogram',
  'columns',
  'area',
  'circles',
  'cross',
  'stepline_diamond',
] as const;
export const PlotStyle = z.enum(PLOT_STYLES);
export type PlotStyle = z.infer<typeof PlotStyle>;

/** The named `Size` variants (`size.*`). */
export const NAMED_SIZES = ['auto', 'tiny', 'small', 'normal', 'large', 'huge'] as const;

/**
 * `Size`: a `size.*` constant, or `Size::Points(u16)`, a text size given as a number in
 * TradingView's points (where `size.normal` is 14), as `{points}`.
 */
export const Size = z.union([
  z.enum(NAMED_SIZES),
  z.object({
    /** `Size::Points`: the point size, 1 to 65535. */
    points: z.int().min(1).max(0xffff),
  }),
]);
export type Size = z.infer<typeof Size>;

/** `TextAlign` (`text.align_*`): how a label's lines or a box's or cell's text are placed. */
export const TEXT_ALIGNS = ['left', 'center', 'right', 'top', 'bottom'] as const;
export const TextAlign = z.enum(TEXT_ALIGNS);
export type TextAlign = z.infer<typeof TextAlign>;

/** `YLocation` (`yloc.*`): `price` is the label's own `y`; above or below the bar ignores it. */
export const Y_LOCATIONS = ['price', 'above_bar', 'below_bar'] as const;
export const YLocation = z.enum(Y_LOCATIONS);
export type YLocation = z.infer<typeof YLocation>;

/** `LineExtend` (`extend.*`): how far a line or box runs on. */
export const LINE_EXTENDS = ['none', 'left', 'right', 'both'] as const;
export const LineExtend = z.enum(LINE_EXTENDS);
export type LineExtend = z.infer<typeof LineExtend>;

/** `LineStyle` (`line.style_*`); a level (`hline`) uses only solid, dotted and dashed. */
export const LINE_STYLES = [
  'solid',
  'dotted',
  'dashed',
  'arrow_left',
  'arrow_right',
  'arrow_both',
] as const;
export const LineStyle = z.enum(LINE_STYLES);
export type LineStyle = z.infer<typeof LineStyle>;

/** `MarkerKind`: `plotshape()` draws a shape, `plotchar()` a character. */
export const MARKER_KINDS = ['shape', 'character'] as const;
export const MarkerKind = z.enum(MARKER_KINDS);
export type MarkerKind = z.infer<typeof MarkerKind>;

/** `MarkerShape` (`shape.*`). */
export const MARKER_SHAPES = [
  'xcross',
  'cross',
  'circle',
  'triangle_up',
  'triangle_down',
  'flag',
  'arrow_up',
  'arrow_down',
  'label_up',
  'label_down',
  'square',
  'diamond',
] as const;
export const MarkerShape = z.enum(MARKER_SHAPES);
export type MarkerShape = z.infer<typeof MarkerShape>;

/** `MarkerLocation` (`location.*`): where a marker sits against its bar. */
export const MARKER_LOCATIONS = ['above_bar', 'below_bar', 'top', 'bottom', 'absolute'] as const;
export const MarkerLocation = z.enum(MARKER_LOCATIONS);
export type MarkerLocation = z.infer<typeof MarkerLocation>;

/** `LabelStyle` (`label.style_*`). */
export const LABEL_STYLES = [
  'none',
  'label_down',
  'label_up',
  'label_left',
  'label_right',
  'label_center',
  'label_lower_left',
  'label_lower_right',
  'label_upper_left',
  'label_upper_right',
  'circle',
  'square',
  'diamond',
  'cross',
  'xcross',
  'flag',
  'triangle_up',
  'triangle_down',
  'arrow_up',
  'arrow_down',
  'text_outline',
] as const;
export const LabelStyle = z.enum(LABEL_STYLES);
export type LabelStyle = z.infer<typeof LabelStyle>;

/** `TablePosition` (`position.*`): where a table sits on the plot. */
export const TABLE_POSITIONS = [
  'top_left',
  'top_center',
  'top_right',
  'middle_left',
  'middle_center',
  'middle_right',
  'bottom_left',
  'bottom_center',
  'bottom_right',
] as const;
export const TablePosition = z.enum(TABLE_POSITIONS);
export type TablePosition = z.infer<typeof TablePosition>;

// MARK: Per-bar series

/**
 * The per-bar series kinds, each named after its `VisualOutput` field: `plots`, `markers`,
 * `arrows`, `backgrounds`, `bar_colors`, `fills`, `candles`.
 */
export const SERIES_KINDS = [
  'plot',
  'marker',
  'arrow',
  'background',
  'bar_color',
  'fill',
  'candle',
] as const;
export const SeriesKind = z.enum(SERIES_KINDS);
export type SeriesKind = z.infer<typeof SeriesKind>;

/**
 * How a per-bar channel travels and decodes: `number` is `(number | null)[]` in JSON and a
 * `Float64Array` with NaN for `null` once decoded (colours fit a double exactly); `bool` is
 * `boolean[]`, decoded to a `Uint8Array` of 0 and 1; `text` is `(string | null)[]` both ways.
 */
export const CHANNEL_TYPES = ['number', 'bool', 'text'] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

/**
 * The per-bar channels of each series kind: one value per bar, all of one series the same
 * length. A tail replaces every channel of its series from `from` on.
 */
export const SERIES_CHANNELS = {
  plot: { values: 'number', colors: 'number' },
  marker: {
    values: 'bool',
    prices: 'number',
    colors: 'number',
    texts: 'text',
    textColors: 'number',
  },
  arrow: { values: 'number', upColors: 'number', downColors: 'number' },
  background: { colors: 'number' },
  bar_color: { colors: 'number' },
  fill: {
    colors: 'number',
    gradientTops: 'number',
    gradientBottoms: 'number',
    gradientTopColors: 'number',
    gradientBottomColors: 'number',
  },
  candle: {
    opens: 'number',
    highs: 'number',
    lows: 'number',
    closes: 'number',
    colors: 'number',
    wickColors: 'number',
    borderColors: 'number',
  },
} as const satisfies Readonly<Record<SeriesKind, Readonly<Record<string, ChannelType>>>>;

/** Every channel of `kind` has as many values as the first one. */
function channelsAlign(kind: SeriesKind) {
  const names = Object.keys(SERIES_CHANNELS[kind]);
  return (series: object, ctx: z.RefinementCtx<object>): void => {
    const channels = series as Readonly<Record<string, readonly unknown[] | undefined>>;
    const [first, ...rest] = names;
    if (first === undefined) return;
    const length = channels[first]?.length;
    for (const name of rest) {
      if (channels[name]?.length !== length) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: `${name} must have one value per bar, as many as ${first}`,
        });
      }
    }
  };
}

const NumberChannel = z.array(z.number().nullable());
const ColorChannel = z.array(OptionalColor);

/** What a series tail adds to its series: the kind, and the bar its channels start at. */
function tailOf<K extends SeriesKind>(kind: K) {
  return {
    /** Ours: which series kind this tail belongs to. */
    kind: z.literal(kind),
    /** Ours: the first bar index that changed; every channel is replaced from here on. */
    from: z.int().min(0),
  };
}

const PlotFields = z.object({
  /** `PlotOutput::id`: the call-site key. */
  id: OutputId,
  /** `PlotOutput::title`. */
  title: z.string().nullable(),
  /** `PlotOutput::color`: the first call's colour; `colors` holds each bar's. */
  color: PackedColor,
  /** `PlotOutput::line_width`. */
  lineWidth: z.int().min(0),
  /** `PlotOutput::style`. */
  style: PlotStyle,
  /** `PlotOutput::display`. */
  display: DisplayMask,
  /** `PlotOutput::hist_base`: where histograms and columns start. */
  histBase: PineNumber,
  /** `PlotOutput::force_overlay`: drawn on the main chart though the script has its own pane. */
  forceOverlay: z.boolean(),
  /** `PlotOutput::values`, `offset` applied; `null` is `na` (a line breaks there). */
  values: NumberChannel,
  /** `PlotOutput::colors`, per bar; `null` draws nothing there. */
  colors: ColorChannel,
});

/** `plot()` (`PlotOutput`). */
export const PlotOutput = PlotFields.superRefine(channelsAlign('plot'));
export type PlotOutput = z.infer<typeof PlotOutput>;
/** A `plot()` from bar `from` on. */
export const PlotTail = PlotFields.extend(tailOf('plot')).superRefine(channelsAlign('plot'));
export type PlotTail = z.infer<typeof PlotTail>;

const MarkerFields = z.object({
  /** `MarkerOutput::id`: the call-site key. */
  id: OutputId,
  /**
   * `MarkerOutput::kind`, renamed: `kind` names the series kind in a tail, so the marker's own
   * kind is `markerKind` in both forms.
   */
  markerKind: MarkerKind,
  /** `MarkerOutput::title`. */
  title: z.string().nullable(),
  /** `MarkerOutput::character`: `plotchar()`'s character; `null` for a shape. */
  character: z.string().nullable(),
  /** `MarkerOutput::color`: the first call's colour. */
  color: PackedColor,
  /** `MarkerOutput::location`. */
  location: MarkerLocation,
  /** `MarkerOutput::style`: the shape (`plotshape()`'s `style`). */
  style: MarkerShape,
  /** `MarkerOutput::size`. */
  size: Size,
  /** `MarkerOutput::display`. */
  display: DisplayMask,
  /** `MarkerOutput::force_overlay`. */
  forceOverlay: z.boolean(),
  /** `MarkerOutput::values`: whether the bar has a marker. */
  values: z.array(z.boolean()),
  /** `MarkerOutput::prices`: the series value, where `location.absolute` puts the marker. */
  prices: NumberChannel,
  /** `MarkerOutput::colors`. */
  colors: ColorChannel,
  /** `MarkerOutput::texts`: what is written beside each marker; `null` writes nothing. */
  texts: z.array(z.string().nullable()),
  /** `MarkerOutput::text_colors`. */
  textColors: ColorChannel,
});

/** `plotshape()` and `plotchar()` (`MarkerOutput`). */
export const MarkerOutput = MarkerFields.superRefine(channelsAlign('marker'));
export type MarkerOutput = z.infer<typeof MarkerOutput>;
/** A marker series from bar `from` on. */
export const MarkerTail = MarkerFields.extend(tailOf('marker')).superRefine(
  channelsAlign('marker'),
);
export type MarkerTail = z.infer<typeof MarkerTail>;

const ArrowFields = z.object({
  /** `ArrowOutput::id`: the call-site key. */
  id: OutputId,
  /** `ArrowOutput::title`. */
  title: z.string().nullable(),
  /** `ArrowOutput::min_height`: the shortest arrow, in pixels. */
  minHeight: z.number().min(0),
  /** `ArrowOutput::max_height`: the longest arrow (at the largest absolute value), in pixels. */
  maxHeight: z.number().min(0),
  /** `ArrowOutput::display`. */
  display: DisplayMask,
  /** `ArrowOutput::force_overlay`. */
  forceOverlay: z.boolean(),
  /** `ArrowOutput::values`: positive is an up arrow under the bar, negative a down one over it. */
  values: NumberChannel,
  /** `ArrowOutput::up_colors`. */
  upColors: ColorChannel,
  /** `ArrowOutput::down_colors`. */
  downColors: ColorChannel,
});

/** `plotarrow()` (`ArrowOutput`). */
export const ArrowOutput = ArrowFields.superRefine(channelsAlign('arrow'));
export type ArrowOutput = z.infer<typeof ArrowOutput>;
/** A `plotarrow()` from bar `from` on. */
export const ArrowTail = ArrowFields.extend(tailOf('arrow')).superRefine(channelsAlign('arrow'));
export type ArrowTail = z.infer<typeof ArrowTail>;

const ColorFields = z.object({
  /** `ColorOutput::id`: the call-site key. */
  id: OutputId,
  /** `ColorOutput::title`. */
  title: z.string().nullable(),
  /** `ColorOutput::colors`: `null` leaves the bar's default look. */
  colors: ColorChannel,
});

/** `bgcolor()` or `barcolor()` (`ColorOutput`). */
export const ColorOutput = ColorFields.superRefine(channelsAlign('background'));
export type ColorOutput = z.infer<typeof ColorOutput>;
/** A `bgcolor()` from bar `from` on. */
export const BackgroundTail = ColorFields.extend(tailOf('background')).superRefine(
  channelsAlign('background'),
);
export type BackgroundTail = z.infer<typeof BackgroundTail>;
/** A `barcolor()` from bar `from` on. */
export const BarColorTail = ColorFields.extend(tailOf('bar_color')).superRefine(
  channelsAlign('bar_color'),
);
export type BarColorTail = z.infer<typeof BarColorTail>;

const FillFields = z.object({
  /** `FillOutput::id`: the call-site key. */
  id: OutputId,
  /** `FillOutput::plot_a`: the id of one bounding `plot()`. */
  plotA: OutputId,
  /** `FillOutput::plot_b`: the id of the other. */
  plotB: OutputId,
  /** `FillOutput::title`. */
  title: z.string().nullable(),
  /** `FillOutput::colors`: a flat fill's colour; `null` on a gradient bar or where `na`. */
  colors: ColorChannel,
  /**
   * `FillOutput::gradients[i].top`. `gradients` is split into four columns, one value per bar
   * (DegenView keeps it empty for a flat fill: here every value is then `null`).
   */
  gradientTops: NumberChannel,
  /** `FillOutput::gradients[i].bottom`. */
  gradientBottoms: NumberChannel,
  /** `FillOutput::gradients[i].top_color`; `null` where the bar has no gradient. */
  gradientTopColors: ColorChannel,
  /** `FillOutput::gradients[i].bottom_color`; `null` exactly where `gradientTopColors` is. */
  gradientBottomColors: ColorChannel,
});

function gradientColorsPair(
  fill: { gradientTopColors: (number | null)[]; gradientBottomColors: (number | null)[] },
  ctx: z.RefinementCtx<object>,
): void {
  const at = fill.gradientTopColors.findIndex(
    (top, index) => (top === null) !== (fill.gradientBottomColors[index] === null),
  );
  if (at >= 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['gradientBottomColors', at],
      message: 'a gradient bar has both colours, a flat one neither',
    });
  }
}

/** `fill()` between two plots, flat or gradient (`FillOutput`). */
export const FillOutput = FillFields.superRefine(channelsAlign('fill')).superRefine(
  gradientColorsPair,
);
export type FillOutput = z.infer<typeof FillOutput>;
/** A `fill()` from bar `from` on. */
export const FillTail = FillFields.extend(tailOf('fill'))
  .superRefine(channelsAlign('fill'))
  .superRefine(gradientColorsPair);
export type FillTail = z.infer<typeof FillTail>;

const CandleFields = z.object({
  /** `CandleOutput::id`: the call-site key. */
  id: OutputId,
  /** `CandleOutput::title`. */
  title: z.string().nullable(),
  /** `CandleOutput::display`. */
  display: DisplayMask,
  /** `CandleOutput::bar_style`: `plotbar()`'s OHLC bars rather than `plotcandle()`'s candles. */
  barStyle: z.boolean(),
  /** `CandleOutput::editable`: `false` keeps the output out of the style rows. */
  editable: z.boolean(),
  /** `CandleOutput::force_overlay`. */
  forceOverlay: z.boolean(),
  /**
   * `CandleOutput::bars[i].open`. `bars` is split into seven columns, one value per bar; a bar
   * the script left out (`None`: one of its four values `na`) is `null` in all seven, and a bar
   * with any of the four `null` draws nothing.
   */
  opens: NumberChannel,
  /** `CandleOutput::bars[i].high`, as the script wrote it (not normalised against the low). */
  highs: NumberChannel,
  /** `CandleOutput::bars[i].low`. */
  lows: NumberChannel,
  /** `CandleOutput::bars[i].close`. */
  closes: NumberChannel,
  /** `CandleOutput::bars[i].color`: the body. */
  colors: ColorChannel,
  /** `CandleOutput::bars[i].wick_color`; a `plotbar()` bar's equals its colour. */
  wickColors: ColorChannel,
  /** `CandleOutput::bars[i].border_color`; a `plotbar()` bar's equals its colour. */
  borderColors: ColorChannel,
});

/** `plotcandle()` and `plotbar()` (`CandleOutput`). */
export const CandleOutput = CandleFields.superRefine(channelsAlign('candle'));
export type CandleOutput = z.infer<typeof CandleOutput>;
/** A candle series from bar `from` on. */
export const CandleTail = CandleFields.extend(tailOf('candle')).superRefine(
  channelsAlign('candle'),
);
export type CandleTail = z.infer<typeof CandleTail>;

/** Any series from bar `from` on, by `kind`. */
export const SeriesTail = z.discriminatedUnion('kind', [
  PlotTail,
  MarkerTail,
  ArrowTail,
  BackgroundTail,
  BarColorTail,
  FillTail,
  CandleTail,
]);
export type SeriesTail = z.infer<typeof SeriesTail>;

// MARK: Drawing objects

/**
 * The kinds of object that are not per-bar series: `hline()` levels and the drawing objects,
 * each named after its `VisualOutput` field.
 */
export const DRAWING_KINDS = [
  'hline',
  'line',
  'label',
  'box',
  'table',
  'linefill',
  'polyline',
] as const;
export const DrawingKind = z.enum(DRAWING_KINDS);
export type DrawingKind = z.infer<typeof DrawingKind>;

const HorizontalLineFields = z.object({
  /** `HorizontalLine::id`: the call-site key. */
  id: OutputId,
  /** `HorizontalLine::value`: the level's price. */
  value: PineNumber,
  /** `HorizontalLine::color`. */
  color: PackedColor,
  /** `HorizontalLine::title`. */
  title: z.string().nullable(),
  /** `HorizontalLine::style`: solid, dotted, or dashed (the default). */
  style: LineStyle,
});
/** `hline()` (`HorizontalLine`). */
export const HorizontalLine = HorizontalLineFields;
export type HorizontalLine = z.infer<typeof HorizontalLine>;

const LineFields = z.object({
  /** `LineOutput::id`: the reference handle. */
  id: OutputId,
  /** `LineOutput::x1`: a bar index, also for a time-anchored line (converted when set). */
  x1: BarCoordinate,
  /** `LineOutput::y1`. */
  y1: PineNumber,
  /** `LineOutput::x2`. */
  x2: BarCoordinate,
  /** `LineOutput::y2`. */
  y2: PineNumber,
  /** `LineOutput::color`. */
  color: PackedColor,
  /** `LineOutput::width`. */
  width: z.int().min(0),
  /** `LineOutput::style`. */
  style: LineStyle,
  /** `LineOutput::extend`. */
  extend: LineExtend,
  /** `LineOutput::time_anchored`: made with `xloc.bar_time`. */
  timeAnchored: z.boolean(),
  /** `LineOutput::force_overlay`. */
  forceOverlay: z.boolean(),
});
/** `line.new()` (`LineOutput`). Drawn only when both points are known (`is_complete`). */
export const LineOutput = LineFields;
export type LineOutput = z.infer<typeof LineOutput>;

const LabelFields = z.object({
  /** `LabelOutput::id`: the reference handle. */
  id: OutputId,
  /** `LabelOutput::x`: a bar index. */
  x: BarCoordinate,
  /** `LabelOutput::y`: ignored, and may be `null`, when `yloc` is above or below the bar. */
  y: PineNumber,
  /** `LabelOutput::text`. */
  text: z.string(),
  /** `LabelOutput::color`: the bubble; `null` for none. */
  color: OptionalColor,
  /** `LabelOutput::text_color`. */
  textColor: PackedColor,
  /** `LabelOutput::style`. */
  style: LabelStyle,
  /** `LabelOutput::size`. */
  size: Size,
  /** `LabelOutput::tooltip`: shown while the pointer rests on the label. */
  tooltip: z.string().nullable(),
  /** `LabelOutput::text_align`. */
  textAlign: TextAlign,
  /** `LabelOutput::yloc`. */
  yloc: YLocation,
  /** `LabelOutput::time_anchored`. */
  timeAnchored: z.boolean(),
  /** `LabelOutput::force_overlay`. */
  forceOverlay: z.boolean(),
});
/** `label.new()` (`LabelOutput`). */
export const LabelOutput = LabelFields;
export type LabelOutput = z.infer<typeof LabelOutput>;

const BoxFields = z.object({
  /** `BoxOutput::id`: the reference handle. */
  id: OutputId,
  /** `BoxOutput::left`: a bar index. */
  left: BarCoordinate,
  /** `BoxOutput::top`. */
  top: PineNumber,
  /** `BoxOutput::right`. */
  right: BarCoordinate,
  /** `BoxOutput::bottom`. */
  bottom: PineNumber,
  /** `BoxOutput::border_color`; `null` for none. */
  borderColor: OptionalColor,
  /** `BoxOutput::border_width`. */
  borderWidth: z.int().min(0),
  /** `BoxOutput::background_color`; `null` for none. */
  backgroundColor: OptionalColor,
  /** `BoxOutput::border_style`. */
  borderStyle: LineStyle,
  /** `BoxOutput::extend`. */
  extend: LineExtend,
  /** `BoxOutput::text`. */
  text: z.string(),
  /** `BoxOutput::text_color`. */
  textColor: PackedColor,
  /** `BoxOutput::text_size`. */
  textSize: Size,
  /** `BoxOutput::text_horizontal_align`. */
  textHorizontalAlign: TextAlign,
  /** `BoxOutput::text_vertical_align`. */
  textVerticalAlign: TextAlign,
  /** `BoxOutput::time_anchored`. */
  timeAnchored: z.boolean(),
  /** `BoxOutput::force_overlay`. */
  forceOverlay: z.boolean(),
});
/** `box.new()` (`BoxOutput`). */
export const BoxOutput = BoxFields;
export type BoxOutput = z.infer<typeof BoxOutput>;

/** One cell of a table (`TableCell`). */
export const TableCell = z.object({
  /** `TableCell::column`, from 0. */
  column: z.int().min(0),
  /** `TableCell::row`, from 0. */
  row: z.int().min(0),
  /** `TableCell::text`. */
  text: z.string(),
  /** `TableCell::text_color`. */
  textColor: PackedColor,
  /** `TableCell::background_color`; `null` shows the table's. */
  backgroundColor: OptionalColor,
  /** `TableCell::text_size`. */
  textSize: Size,
  /** `TableCell::column_span`: more than 1 on the anchor of `table.merge_cells`. */
  columnSpan: z.int().min(1),
  /** `TableCell::row_span`. */
  rowSpan: z.int().min(1),
  /** `TableCell::text_horizontal_align`. */
  textHorizontalAlign: TextAlign,
  /** `TableCell::text_vertical_align`. */
  textVerticalAlign: TextAlign,
  /** `TableCell::width`: percent of the chart's width; 0 fits the text. */
  width: PineNumber,
  /** `TableCell::height`: percent of the chart's height; 0 fits the text. */
  height: PineNumber,
  /** `TableCell::tooltip`; `null` for an empty or `na` string. */
  tooltip: z.string().nullable(),
});
export type TableCell = z.infer<typeof TableCell>;

const TableFields = z.object({
  /** `TableOutput::id`: the reference handle. */
  id: OutputId,
  /** `TableOutput::position`. */
  position: TablePosition,
  /** `TableOutput::columns`. */
  columns: z.int().min(0),
  /** `TableOutput::rows`. */
  rows: z.int().min(0),
  /** `TableOutput::background_color`. */
  backgroundColor: OptionalColor,
  /** `TableOutput::border_color`: the lines between cells. */
  borderColor: OptionalColor,
  /** `TableOutput::border_width`. */
  borderWidth: z.int().min(0),
  /** `TableOutput::frame_color`: the line around the table. */
  frameColor: OptionalColor,
  /** `TableOutput::frame_width`. */
  frameWidth: z.int().min(0),
  /** `TableOutput::cells`: only the cells the script set. */
  cells: z.array(TableCell),
  /** `TableOutput::force_overlay`. */
  forceOverlay: z.boolean(),
});
/** `table.new()` and its cells (`TableOutput`). */
export const TableOutput = TableFields;
export type TableOutput = z.infer<typeof TableOutput>;

const LinefillFields = z.object({
  /** `LinefillOutput::id`: the reference handle. */
  id: OutputId,
  /** `LinefillOutput::line1`: the id of a `line` drawing. */
  line1: OutputId,
  /** `LinefillOutput::line2`. */
  line2: OutputId,
  /** `LinefillOutput::color`. */
  color: PackedColor,
});
/** `linefill.new()` between two lines (`LinefillOutput`). */
export const LinefillOutput = LinefillFields;
export type LinefillOutput = z.infer<typeof LinefillOutput>;

/** A polyline vertex (`PolylinePoint`); the engine keeps only points with both values known. */
export const PolylinePoint = z.object({
  /** `PolylinePoint::index`: a bar index. */
  index: z.int(),
  /** `PolylinePoint::price`. */
  price: z.number(),
});
export type PolylinePoint = z.infer<typeof PolylinePoint>;

const PolylineFields = z.object({
  /** `PolylineOutput::id`: the reference handle. */
  id: OutputId,
  /** `PolylineOutput::points`. */
  points: z.array(PolylinePoint),
  /** `PolylineOutput::closed`: the last point joins the first. */
  closed: z.boolean(),
  /** `PolylineOutput::line_color`; `null` for none. */
  lineColor: OptionalColor,
  /** `PolylineOutput::fill_color`; `null` for none. */
  fillColor: OptionalColor,
  /** `PolylineOutput::style`. */
  style: LineStyle,
  /** `PolylineOutput::width`. */
  width: z.int().min(0),
  /** `PolylineOutput::curved`. */
  curved: z.boolean(),
  /** `PolylineOutput::force_overlay`. */
  forceOverlay: z.boolean(),
});
/** `polyline.new()` (`PolylineOutput`). */
export const PolylineOutput = PolylineFields;
export type PolylineOutput = z.infer<typeof PolylineOutput>;

function drawingOf<K extends DrawingKind>(kind: K) {
  return {
    /** Ours: which kind of object this is. */
    kind: z.literal(kind),
  };
}

/** A level or drawing object as a whole, by `kind`: what a delta adds or replaces. */
export const DrawingUpsert = z.discriminatedUnion('kind', [
  HorizontalLineFields.extend(drawingOf('hline')),
  LineFields.extend(drawingOf('line')),
  LabelFields.extend(drawingOf('label')),
  BoxFields.extend(drawingOf('box')),
  TableFields.extend(drawingOf('table')),
  LinefillFields.extend(drawingOf('linefill')),
  PolylineFields.extend(drawingOf('polyline')),
]);
export type DrawingUpsert = z.infer<typeof DrawingUpsert>;

// MARK: The snapshot

/** The ids of `items` that appear more than once. */
function repeatedIds(items: readonly { id: number }[]): number[] {
  const seen = new Set<number>();
  const repeated: number[] = [];
  for (const { id } of items) {
    if (seen.has(id)) repeated.push(id);
    seen.add(id);
  }
  return repeated;
}

/**
 * Everything one run draws (`VisualOutput`), each list sorted by id as `Session::output` sorts it,
 * with the instance's style choices applied (`StyleOverrides::apply`: hidden levels, fills and
 * colours are left out, hidden plots, markers and candles lose their pane bit). The run's fired
 * alerts travel with the run result, not here: `VisualOutput::alerts`, the last 200 the state
 * keeps, is not sent.
 */
export const PineOutputSnapshot = z
  .object({
    /** `VisualOutput::overlay`: drawn on the main chart rather than in a pane of its own. */
    overlay: z.boolean(),
    /** `VisualOutput::bar_count`: bars the script ran over (halted: those before the failure). */
    barCount: z.int().min(0),
    /** `VisualOutput::behind_chart`: an overlay that declared it sits behind the candles. */
    behindChart: z.boolean(),
    /** `VisualOutput::plots`, by id. A hidden plot is kept with its pane bit cleared. */
    plots: z.array(PlotOutput),
    /** `VisualOutput::hlines`. */
    hlines: z.array(HorizontalLine),
    /** `VisualOutput::markers`. */
    markers: z.array(MarkerOutput),
    /** `VisualOutput::arrows`. */
    arrows: z.array(ArrowOutput),
    /** `VisualOutput::backgrounds` (`bgcolor()`). */
    backgrounds: z.array(ColorOutput),
    /** `VisualOutput::bar_colors` (`barcolor()`). */
    barColors: z.array(ColorOutput),
    /** `VisualOutput::fills`. */
    fills: z.array(FillOutput),
    /** `VisualOutput::candles`. */
    candles: z.array(CandleOutput),
    /** `VisualOutput::lines`. */
    lines: z.array(LineOutput),
    /** `VisualOutput::labels`. */
    labels: z.array(LabelOutput),
    /** `VisualOutput::boxes`. */
    boxes: z.array(BoxOutput),
    /** `VisualOutput::linefills`: only those whose two lines still exist. */
    linefills: z.array(LinefillOutput),
    /** `VisualOutput::polylines`. */
    polylines: z.array(PolylineOutput),
    /** `VisualOutput::tables`. */
    tables: z.array(TableOutput),
    /** `VisualOutput::strategy`: present exactly for a `strategy()` script. */
    strategy: StrategyReport.nullable(),
  })
  .superRefine((output, ctx) => {
    const lists = [
      'plots',
      'hlines',
      'markers',
      'arrows',
      'backgrounds',
      'barColors',
      'fills',
      'candles',
      'lines',
      'labels',
      'boxes',
      'linefills',
      'polylines',
      'tables',
    ] as const;
    for (const list of lists) {
      for (const id of repeatedIds(output[list])) {
        ctx.addIssue({ code: 'custom', path: [list], message: `id ${id} appears twice` });
      }
    }
    const plots = new Set(output.plots.map((plot) => plot.id));
    for (const [index, fill] of output.fills.entries()) {
      if (!plots.has(fill.plotA) || !plots.has(fill.plotB)) {
        ctx.addIssue({
          code: 'custom',
          path: ['fills', index],
          message: 'a fill must be between two plots of the output',
        });
      }
    }
    const lines = new Set(output.lines.map((line) => line.id));
    for (const [index, fill] of output.linefills.entries()) {
      if (!lines.has(fill.line1) || !lines.has(fill.line2)) {
        ctx.addIssue({
          code: 'custom',
          path: ['linefills', index],
          message: 'a linefill must be between two lines of the output',
        });
      }
    }
  });
export type PineOutputSnapshot = z.infer<typeof PineOutputSnapshot>;
