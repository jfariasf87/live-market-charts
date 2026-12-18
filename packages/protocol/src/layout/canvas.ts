// Ported from DegenView src/model/chart/canvas/mod.rs (GPL-3.0-only).
// The chart canvas: everything about how a chart looks that is not its data or its bars. It is
// presentation only: a change never touches candles, constructed bars, indicators or Pine.
import { z } from 'zod';
import { PackedColor } from '../base/index.ts';
import { LineDash } from './chart-type.ts';
import type { Known } from './known.ts';

/** Whether the chart's background is one colour or a vertical gradient (`BackgroundMode`). */
export const BACKGROUND_MODES = ['solid', 'gradient'] as const;
export const BackgroundMode = z.enum(BACKGROUND_MODES);
export type BackgroundMode = z.infer<typeof BackgroundMode>;

/**
 * The colours behind the whole chart: plot, scales and panes share one background
 * (`BackgroundAppearance`). Each colour is kept while the other mode is chosen. An absent colour
 * follows the app theme.
 */
export const CanvasBackground = z.looseObject({
  /** Default `solid`. */
  mode: BackgroundMode.optional(),
  /** The solid colour; absent is the theme's chart surface. */
  solid: PackedColor.optional(),
  /** The gradient's top; absent is the theme's chart surface. */
  top: PackedColor.optional(),
  /** The gradient's bottom; absent is the chart surface leaning towards the accent colour. */
  bottom: PackedColor.optional(),
});
export type CanvasBackground = Known<z.infer<typeof CanvasBackground>>;

/** One kind of line on the canvas: a grid, the pane separators, the crosshair (`LineAppearance`). */
export const CanvasLine = z.looseObject({
  /** Default `true`. */
  visible: z.boolean().optional(),
  /** Absent follows the theme. The alpha byte is the opacity. */
  color: PackedColor.optional(),
  /** Default `solid`; the crosshair's default is `dashed`. */
  dash: LineDash.optional(),
  /** In points, 1 to 4. Default `1`. */
  width: z.number().int().min(1).max(4).optional(),
});
export type CanvasLine = Known<z.infer<typeof CanvasLine>>;

/** What the watermark says (`WatermarkMode`). `replay` shows it only while a replay runs. */
export const WATERMARK_MODES = ['hidden', 'symbol', 'replay'] as const;
export const WatermarkMode = z.enum(WATERMARK_MODES);
export type WatermarkMode = z.infer<typeof WatermarkMode>;

/** The market and timeframe drawn faintly behind the bars (`WatermarkAppearance`). */
export const CanvasWatermark = z.looseObject({
  /** Default `hidden`. */
  mode: WatermarkMode.optional(),
  /** Absent is the theme's ink at a faint opacity. */
  color: PackedColor.optional(),
});
export type CanvasWatermark = Known<z.infer<typeof CanvasWatermark>>;

/** The text sizes the scales offer, in points (`ScaleTextSize`, stored as `pt10` … in DegenView). */
export const SCALE_TEXT_SIZES = [10, 11, 12, 13, 14, 16, 18] as const;
export const ScaleTextSize = z.literal(SCALE_TEXT_SIZES);
export type ScaleTextSize = z.infer<typeof ScaleTextSize>;

/** The price and time axes (`ScaleAppearance`). The time axis reads one point smaller. */
export const CanvasScales = z.looseObject({
  /** Absent is the theme's secondary text. */
  textColor: PackedColor.optional(),
  /** Default `10`. */
  textSize: ScaleTextSize.optional(),
  /** The lines that bound the scales; absent is the theme's border. */
  lineColor: PackedColor.optional(),
});
export type CanvasScales = Known<z.infer<typeof CanvasScales>>;

/**
 * When an on-chart button group is drawn (`ButtonVisibility`). Hiding one hides only the buttons:
 * gestures and keys keep working.
 */
export const BUTTON_VISIBILITIES = ['always', 'on_hover', 'never'] as const;
export const ButtonVisibility = z.enum(BUTTON_VISIBILITIES);
export type ButtonVisibility = z.infer<typeof ButtonVisibility>;

/** The on-chart button groups (`ChartButtons`). */
export const CanvasButtons = z.looseObject({
  /** Zoom, scroll and reset, at the foot of the plot. Default `on_hover`. */
  navigation: ButtonVisibility.optional(),
  /** Move, collapse, maximize and remove, on each script pane. Default `on_hover`. */
  pane: ButtonVisibility.optional(),
});
export type CanvasButtons = Known<z.infer<typeof CanvasButtons>>;

/** A vertical margin is at most this share of the plot's height, in percent… */
export const MAX_VERTICAL_MARGIN = 45;
/** …and both together leave at least a fifth of it for the price. */
export const MAX_COMBINED_MARGIN = 80;
/** The right margin is at most this many bars. */
export const MAX_RIGHT_MARGIN = 200;

/**
 * The room around the price range (`ChartMargins`): top and bottom in percent of the plot's
 * height, right in bars. Margins move where the data sits, never the prices.
 */
export const CanvasMargins = z
  .looseObject({
    /** Default `10`. */
    top: z.number().int().min(0).max(MAX_VERTICAL_MARGIN).optional(),
    /** Default `8`. */
    bottom: z.number().int().min(0).max(MAX_VERTICAL_MARGIN).optional(),
    /** Default `10`. */
    right: z.number().int().min(0).max(MAX_RIGHT_MARGIN).optional(),
  })
  .refine((margins) => (margins.top ?? 10) + (margins.bottom ?? 8) <= MAX_COMBINED_MARGIN, {
    message: `The top and bottom margins together are at most ${MAX_COMBINED_MARGIN} %.`,
    path: ['bottom'],
  });
export type CanvasMargins = Known<z.infer<typeof CanvasMargins>>;

/**
 * Every canvas setting of one chart (`ChartCanvas`). Every field is optional: an absent one takes
 * its value in `CANVAS_DEFAULTS`, and an absent colour follows the app theme, so a chart never
 * customised changes with the theme. Writers leave out what is at its default.
 */
export const CanvasSettings = z.looseObject({
  background: CanvasBackground.optional(),
  verticalGrid: CanvasLine.optional(),
  horizontalGrid: CanvasLine.optional(),
  /** The line above each script pane, shown only while the chart has one. */
  paneSeparator: CanvasLine.optional(),
  /** Drawn above the series, the scripts and the drawings. */
  crosshair: CanvasLine.optional(),
  watermark: CanvasWatermark.optional(),
  scales: CanvasScales.optional(),
  buttons: CanvasButtons.optional(),
  margins: CanvasMargins.optional(),
  /** The box of values under the crosshair (open, high, low, close, volume…). Default `true`. */
  ohlcReadout: z.boolean().optional(),
});
export type CanvasSettings = Known<z.infer<typeof CanvasSettings>>;

const GRID_LINE_DEFAULTS = { visible: true, dash: 'solid', width: 1 } satisfies CanvasLine;

/** The value an absent `CanvasSettings` field takes (`ChartCanvas::default`), colours aside. */
export const CANVAS_DEFAULTS = {
  background: { mode: 'solid' },
  verticalGrid: GRID_LINE_DEFAULTS,
  horizontalGrid: GRID_LINE_DEFAULTS,
  paneSeparator: GRID_LINE_DEFAULTS,
  // TradingView draws its crosshair dashed.
  crosshair: { visible: true, dash: 'dashed', width: 1 },
  watermark: { mode: 'hidden' },
  scales: { textSize: 10 },
  buttons: { navigation: 'on_hover', pane: 'on_hover' },
  margins: { top: 10, bottom: 8, right: 10 },
  ohlcReadout: true,
} satisfies CanvasSettings;
