// Ported from DegenView src/model/drawings/style.rs, src/model/fib/style.rs and
// src/model/forecast/style.rs (GPL-3.0-only).
// How a drawing looks: stroke, fill, text, line ends, extension, levels and each tool family's
// options. Kept apart from the anchors, so a style can be copied, saved as a tool's default or
// applied to another drawing without carrying coordinates.
import { z } from 'zod';
import { PackedColor } from '../base/index.ts';
import { LineDash } from '../layout/index.ts';
import type { Known } from '../layout/known.ts';

/** The thinnest and thickest stroke a drawing carries, in logical pixels (`MAX_STROKE_WIDTH`). */
export const STROKE_WIDTH_LIMITS = { min: 0.5, max: 60 } as const;
/** The smallest and largest text, in points (`TEXT_SIZE_RANGE`). */
export const TEXT_SIZE_LIMITS = { min: 8, max: 72 } as const;
/** The widest a text box may be told to wrap at, in logical pixels (`MAX_BOX_WIDTH`). */
export const MAX_BOX_WIDTH = 2_000;
/** The furthest a level may sit from a channel's base or a pitchfork's median (`MAX_LEVEL_RATIO`). */
export const MAX_LEVEL_RATIO = 100;
/** How many extra lines a pitchfork carries besides its median (`PITCHFORK_LEVELS`). */
export const PITCHFORK_LEVEL_COUNT = 9;
/** How many extra lines a parallel channel carries besides its edges (`CHANNEL_LEVELS`). */
export const CHANNEL_LEVEL_COUNT = 4;
/** The most levels a Fibonacci drawing lists (`MAX_LEVELS`, TradingView's 24 slots). */
export const MAX_FIB_LEVELS = 24;
/** The largest account or risk amount a position takes (`MAX_ACCOUNT`). */
export const MAX_ACCOUNT = 1e12;

const StrokeWidth = z.number().min(STROKE_WIDTH_LIMITS.min).max(STROKE_WIDTH_LIMITS.max);
const LevelRatio = z.number().min(-MAX_LEVEL_RATIO).max(MAX_LEVEL_RATIO);

/** Horizontal placement of text (`HorizontalAlign`). */
export const HORIZONTAL_ALIGNS = ['left', 'center', 'right'] as const;
export const HorizontalAlign = z.enum(HORIZONTAL_ALIGNS);
export type HorizontalAlign = z.infer<typeof HorizontalAlign>;

/** Vertical placement of text: above, on or below a line (`VerticalAlign`). */
export const VERTICAL_ALIGNS = ['top', 'middle', 'bottom'] as const;
export const VerticalAlign = z.enum(VERTICAL_ALIGNS);
export type VerticalAlign = z.infer<typeof VerticalAlign>;

/** How text on a line is turned (`TextOrientation`): along it, level, or reading upwards. */
export const TEXT_ORIENTATIONS = ['along', 'horizontal', 'vertical'] as const;
export const TextOrientation = z.enum(TEXT_ORIENTATIONS);
export type TextOrientation = z.infer<typeof TextOrientation>;

/** What one end of a line looks like (`LineEnd`). */
export const LINE_ENDS = ['plain', 'arrow'] as const;
export const LineEnd = z.enum(LINE_ENDS);
export type LineEnd = z.infer<typeof LineEnd>;

/** Where a line's statistics are printed along it (`StatsPosition`). */
export const STATS_POSITIONS = ['left', 'center', 'right'] as const;
export const StatsPosition = z.enum(STATS_POSITIONS);
export type StatsPosition = z.infer<typeof StatsPosition>;

/** The outline of a drawing (`StrokeStyle`). */
export const StrokeStyle = z.looseObject({
  /** Default `0x2962FFFF`. */
  color: PackedColor.optional(),
  /** 0.5 to 60. Default `2`. A brush's thickness is this width. */
  width: StrokeWidth.optional(),
  /** Default `solid`. */
  dash: LineDash.optional(),
});
export type StrokeStyle = Known<z.infer<typeof StrokeStyle>>;

/** The background of a shape, a channel, a fork or a text box (`FillStyle`). */
export const FillStyle = z.looseObject({
  /** Default `false`. */
  enabled: z.boolean().optional(),
  /** The alpha byte is the opacity. Default `0x2962FF33` (20 %). */
  color: PackedColor.optional(),
});
export type FillStyle = Known<z.infer<typeof FillStyle>>;

/** The font of a drawing's text (`TextStyle`). */
export const TextStyle = z.looseObject({
  /** Default `0x2962FFFF`. */
  color: PackedColor.optional(),
  /** In points, 8 to 72. Default `14`. */
  size: z.number().min(TEXT_SIZE_LIMITS.min).max(TEXT_SIZE_LIMITS.max).optional(),
  /** Default `false`. */
  bold: z.boolean().optional(),
  /** Default `false`. */
  italic: z.boolean().optional(),
  /** Default `center`. */
  align: HorizontalAlign.optional(),
  /** Default `middle`. */
  valign: VerticalAlign.optional(),
  /** Read by lines only. Default `along`. */
  orientation: TextOrientation.optional(),
});
export type TextStyle = Known<z.infer<typeof TextStyle>>;

/** A second line through the middle of a rectangle or a channel (`MiddleLine`). */
export const MiddleLineStyle = z.looseObject({
  /** Default `false`. */
  enabled: z.boolean().optional(),
  /** Default `0x2962FFFF`. */
  color: PackedColor.optional(),
  /** Default `1`. */
  width: StrokeWidth.optional(),
  /** Default `dashed`. */
  dash: LineDash.optional(),
});
export type MiddleLineStyle = Known<z.infer<typeof MiddleLineStyle>>;

/** Which measurements a line or an arrow prints beside itself (`ArrowStats`). */
export const LineStats = z.looseObject({
  /** Default `false`, as every measurement. */
  priceRange: z.boolean().optional(),
  percent: z.boolean().optional(),
  bars: z.boolean().optional(),
  time: z.boolean().optional(),
  /** The signed number of bars from start to end. */
  distance: z.boolean().optional(),
  /** The direction as drawn on screen. */
  angle: z.boolean().optional(),
  /** Default `center`. */
  position: StatsPosition.optional(),
  /** Print them on an unselected drawing too. Default `false`: only while it is selected. */
  alwaysShow: z.boolean().optional(),
});
export type LineStats = Known<z.infer<typeof LineStats>>;

/** The border of a text box, coloured apart from the stroke (`BorderStyle`). */
export const BorderStyle = z.looseObject({
  /** Default `false`. */
  enabled: z.boolean().optional(),
  /** Default `0x2962FFFF`. */
  color: PackedColor.optional(),
  /** Default `1`. */
  width: StrokeWidth.optional(),
  /** Default `solid`. */
  dash: LineDash.optional(),
});
export type BorderStyle = Known<z.infer<typeof BorderStyle>>;

/** How one extra line of a channel or a pitchfork is drawn; every field is stored. */
export const LevelLine = z.looseObject({
  enabled: z.boolean(),
  color: PackedColor,
  width: StrokeWidth,
  dash: LineDash,
});
export type LevelLine = Known<z.infer<typeof LevelLine>>;

/**
 * One extra line of a channel or a pitchfork (`Level`): where it sits as a ratio of the
 * construction's width, and how it is drawn. A pitchfork draws it on both sides of its median.
 */
export const ChannelLevel = z.looseObject({
  ratio: LevelRatio,
  line: LevelLine,
});
export type ChannelLevel = Known<z.infer<typeof ChannelLevel>>;

/** One line of a Fibonacci drawing's level list (`FibLevel`); every field is stored. */
export const FibLevel = z.looseObject({
  ratio: LevelRatio,
  enabled: z.boolean(),
  color: PackedColor,
  width: StrokeWidth,
  dash: LineDash,
});
export type FibLevel = Known<z.infer<typeof FibLevel>>;

/**
 * The levels and switches of a Fibonacci drawing (`FibStyle`), as the retracement and the
 * trend-based extension read them. The other Fibonacci and Gann tools' switches ride along as
 * unknown fields until those tools ship.
 */
export const FibStyle = z.looseObject({
  /** The level list in the user's order, replaced whole. Default `FIB_RETRACEMENT_LEVELS`. */
  levels: z.array(FibLevel).max(MAX_FIB_LEVELS).optional(),
  /** Flip the construction's two ends. Default `false`. */
  reverse: z.boolean().optional(),
  /** On a logarithmic chart, place the levels by the ratio of the prices. Default `false`. */
  logLevels: z.boolean().optional(),
  /** Print each level's ratio. Default `true`. */
  showLabels: z.boolean().optional(),
  /** Print each level's price beside its ratio. Default `true`. */
  showPrices: z.boolean().optional(),
  /** Print ratios as percentages (`61.8%`). Default `false`. */
  asPercent: z.boolean().optional(),
  /** Default `left`. */
  labelH: HorizontalAlign.optional(),
  /** Default `bottom`. */
  labelV: VerticalAlign.optional(),
  /** The line joining the anchors. Default `true`. */
  trendLine: z.boolean().optional(),
});
export type FibStyle = Known<z.infer<typeof FibStyle>>;

/**
 * A long or short position's account, risk and colours (`PositionOptions`), sized as TradingView
 * does. The defaults are the Charting Library's: an account of 1,000 risking 25 %, a lot of one.
 */
export const PositionOptions = z.looseObject({
  /** 0 to 1e12. Default `1000`. */
  account: z.number().min(0).max(MAX_ACCOUNT).optional(),
  /** 1e-9 to 1e9. Default `1`. */
  lot: z.number().min(1e-9).max(1e9).optional(),
  /** A percentage of the account (at most 100) or an amount of it. Default `25`. */
  risk: z.number().min(0).max(MAX_ACCOUNT).optional(),
  /** `risk` is a percentage of the account, not an amount. Default `true`. */
  riskPercent: z.boolean().optional(),
  /** 0.01 to 1000. Default `1`. */
  leverage: z.number().min(0.01).max(1_000).optional(),
  /** Decimal places of the quantity, 0 to 8. Default `2`. */
  qtyPrecision: z.number().int().min(0).max(8).optional(),
  /** Shorter stats tags. Default `false`. */
  compact: z.boolean().optional(),
  /** Show the stats on an unselected position too. Default `false`. */
  alwaysStats: z.boolean().optional(),
  /** The profit zone. Default `0x08998133`. */
  profit: PackedColor.optional(),
  /** The loss zone. Default `0xF2364533`. */
  stop: PackedColor.optional(),
  /** A position forecast's success box. Default `0x4CAF50FF`. */
  success: PackedColor.optional(),
  /** A position forecast's failure box. Default `0xF23645FF`. */
  failure: PackedColor.optional(),
  /** The plate behind a stats tag. Default `0x585858FF`. */
  label: PackedColor.optional(),
});
export type PositionOptions = Known<z.infer<typeof PositionOptions>>;

/** What a measurer prints (`MeasureOptions`); every measurement is on by default. */
export const MeasureOptions = z.looseObject({
  /** The price difference. Default `true`, as every measurement. */
  price: z.boolean().optional(),
  percent: z.boolean().optional(),
  /** The difference in ticks (TradingView's pips). */
  ticks: z.boolean().optional(),
  bars: z.boolean().optional(),
  /** The time between the anchors. */
  time: z.boolean().optional(),
  volume: z.boolean().optional(),
  /** The plate behind the label. Default `0x585858FF`. */
  label: PackedColor.optional(),
});
export type MeasureOptions = Known<z.infer<typeof MeasureOptions>>;

/**
 * How a drawing looks (`DrawingStyle`). Every field is optional: an absent one takes its value in
 * `DRAWING_STYLE_DEFAULTS`, objects merge field by field, and lists are replaced whole. A new
 * drawing starts from its tool's own look (DegenView's `Tool::default_style`, which
 * `@md/core/drawing` ports) and stores only the fields where that look differs from these
 * defaults, so a rectangle never carries a pitchfork's nine levels. Fields of the reserved tools
 * (a regression's bands, a pattern's labels, a VWAP's bands, a profile's rows, a signpost's
 * emoji…) are not modelled yet and ride along as unknown fields.
 */
export const DrawingStyle = z
  .looseObject({
    stroke: StrokeStyle.optional(),
    fill: FillStyle.optional(),
    text: TextStyle.optional(),
    /** Continue past the first anchor to the plot's edge. Default `false`. */
    extendLeft: z.boolean().optional(),
    /** Continue past the last anchor to the plot's edge. Default `false`. */
    extendRight: z.boolean().optional(),
    middleLine: MiddleLineStyle.optional(),
    /** Default `plain`. */
    headStart: LineEnd.optional(),
    /** Default `plain`. */
    headEnd: LineEnd.optional(),
    /** A dot at the middle of a line. Default `false`. */
    middlePoint: z.boolean().optional(),
    /** An arrow's two end prices; a level line's or a position's price tag on the axis. Default `false`. */
    priceLabels: z.boolean().optional(),
    stats: LineStats.optional(),
    /** A pitchfork's nine extra lines. Default `PITCHFORK_DEFAULT_LEVELS`. */
    pitchforkLevels: z.array(ChannelLevel).length(PITCHFORK_LEVEL_COUNT).optional(),
    /** A parallel channel's four extra lines. Default `CHANNEL_DEFAULT_LEVELS`. */
    channelLevels: z.array(ChannelLevel).length(CHANNEL_LEVEL_COUNT).optional(),
    /** Draw every line of a pitchfork in the median's colour. Default `false`. */
    useOneColor: z.boolean().optional(),
    /** The time tag a vertical line or a crossline puts on the time axis. Default `false`. */
    timeLabel: z.boolean().optional(),
    /** Keep the text but do not draw it. Default `false`. */
    hideText: z.boolean().optional(),
    /** The border of a text box. */
    border: BorderStyle.optional(),
    /** Wrap a text box's text at `boxWidth`. Default `false`. */
    wrap: z.boolean().optional(),
    /** The width a wrapping text box is laid out at, 0 to 2000; `0` is the tool's own. Default `0`. */
    boxWidth: z.number().min(0).max(MAX_BOX_WIDTH).optional(),
    /** A Fibonacci drawing's levels and switches. */
    fib: FibStyle.optional(),
    /** A position's account, risk and zone colours. */
    position: PositionOptions.optional(),
    /** What the date and price range prints. */
    measure: MeasureOptions.optional(),
  })
  .superRefine((style, ctx) => {
    const position = style.position;
    if (position?.risk !== undefined && (position.riskPercent ?? true) && position.risk > 100) {
      ctx.addIssue({
        code: 'custom',
        path: ['position', 'risk'],
        message: 'A risk in percent of the account is at most 100.',
      });
    }
  });
export type DrawingStyle = Known<z.infer<typeof DrawingStyle>>;

function forkLevel(ratio: number, color: number, enabled: boolean): ChannelLevel {
  return { ratio, line: { enabled, color, width: 2, dash: 'solid' } };
}

function fibLevel(ratio: number, color: number, enabled: boolean): FibLevel {
  return { ratio, enabled, color, width: 2, dash: 'solid' };
}

/** The Charting Library's pitchfork levels (`default_pitchfork_levels`): 0.5 and 1 on. */
export const PITCHFORK_DEFAULT_LEVELS: ChannelLevel[] = [
  forkLevel(0.25, 0xffb74dff, false),
  forkLevel(0.382, 0x81c784ff, false),
  forkLevel(0.5, 0x089981ff, true),
  forkLevel(0.618, 0x089981ff, false),
  forkLevel(0.75, 0x00bcd4ff, false),
  forkLevel(1, 0x2962ffff, true),
  forkLevel(1.5, 0x9c27b0ff, false),
  forkLevel(1.75, 0xe91e63ff, false),
  forkLevel(2, 0xf77c80ff, false),
];

/** The parallel channel's extra lines, all off (`default_channel_levels`). */
export const CHANNEL_DEFAULT_LEVELS: ChannelLevel[] = [0.25, 0.75, -0.25, 1.25].map((ratio) => ({
  ratio,
  line: { enabled: false, color: 0x2962ffff, width: 1, dash: 'dashed' },
}));

/**
 * The retracement's and the extension's 24 slots, the first eleven on (`retracement_levels`): the
 * Charting Library's levels and colours.
 */
export const FIB_RETRACEMENT_LEVELS: FibLevel[] = [
  fibLevel(0, 0x787b86ff, true),
  fibLevel(0.236, 0xf23645ff, true),
  fibLevel(0.382, 0xff9800ff, true),
  fibLevel(0.5, 0x4caf50ff, true),
  fibLevel(0.618, 0x089981ff, true),
  fibLevel(0.786, 0x00bcd4ff, true),
  fibLevel(1, 0x787b86ff, true),
  fibLevel(1.618, 0x2962ffff, true),
  fibLevel(2.618, 0xf23645ff, true),
  fibLevel(3.618, 0x9c27b0ff, true),
  fibLevel(4.236, 0xe91e63ff, true),
  fibLevel(1.272, 0xff9800ff, false),
  // biome-ignore lint/suspicious/noApproximativeNumericConstant: the level is 1.414 exactly, not √2.
  fibLevel(1.414, 0xf23645ff, false),
  fibLevel(2.272, 0xff9800ff, false),
  fibLevel(2.414, 0x4caf50ff, false),
  fibLevel(2, 0x089981ff, false),
  fibLevel(3, 0x00bcd4ff, false),
  fibLevel(3.272, 0x787b86ff, false),
  fibLevel(3.414, 0x2962ffff, false),
  fibLevel(4, 0xf23645ff, false),
  fibLevel(4.272, 0x9c27b0ff, false),
  fibLevel(4.414, 0xe91e63ff, false),
  fibLevel(4.618, 0xff9800ff, false),
  fibLevel(4.764, 0x089981ff, false),
];

/**
 * The value an absent `DrawingStyle` field takes (`DrawingStyle::default`; for `fib`, the
 * retracement's and extension's `FibStyle::for_tool`; for `position` and `measure`, their
 * `Default`).
 */
export const DRAWING_STYLE_DEFAULTS = {
  stroke: { color: 0x2962ffff, width: 2, dash: 'solid' },
  fill: { enabled: false, color: 0x2962ff33 },
  text: {
    color: 0x2962ffff,
    size: 14,
    bold: false,
    italic: false,
    align: 'center',
    valign: 'middle',
    orientation: 'along',
  },
  extendLeft: false,
  extendRight: false,
  middleLine: { enabled: false, color: 0x2962ffff, width: 1, dash: 'dashed' },
  headStart: 'plain',
  headEnd: 'plain',
  middlePoint: false,
  priceLabels: false,
  stats: {
    priceRange: false,
    percent: false,
    bars: false,
    time: false,
    distance: false,
    angle: false,
    position: 'center',
    alwaysShow: false,
  },
  pitchforkLevels: PITCHFORK_DEFAULT_LEVELS,
  channelLevels: CHANNEL_DEFAULT_LEVELS,
  useOneColor: false,
  timeLabel: false,
  hideText: false,
  border: { enabled: false, color: 0x2962ffff, width: 1, dash: 'solid' },
  wrap: false,
  boxWidth: 0,
  fib: {
    levels: FIB_RETRACEMENT_LEVELS,
    reverse: false,
    logLevels: false,
    showLabels: true,
    showPrices: true,
    asPercent: false,
    labelH: 'left',
    labelV: 'bottom',
    trendLine: true,
  },
  position: {
    account: 1_000,
    lot: 1,
    risk: 25,
    riskPercent: true,
    leverage: 1,
    qtyPrecision: 2,
    compact: false,
    alwaysStats: false,
    profit: 0x08998133,
    stop: 0xf2364533,
    success: 0x4caf50ff,
    failure: 0xf23645ff,
    label: 0x585858ff,
  },
  measure: {
    price: true,
    percent: true,
    ticks: true,
    bars: true,
    time: true,
    volume: true,
    label: 0x585858ff,
  },
} satisfies DrawingStyle;
