// The colours a chart paints with: the app theme it is given, and that theme resolved against the
// chart's own canvas settings once per frame (DegenView's `ThemeColors` and `CanvasStyle`,
// src/ui/chart/canvas.rs). Painters read the resolved `FrameTheme`, never the app theme or the raw
// `CanvasSettings` (agent-guides/charts.md, Types, canvas, and templates).
import type { ButtonVisibility, LineDash, WatermarkMode } from '@md/protocol/layout';

/** A CSS colour, as a painter assigns it to `fillStyle` or `strokeStyle`. */
export type CssColor = string;

/**
 * The app theme's colours a chart falls back to where its canvas leaves a colour unset
 * (`ThemeColors`). The app hands a new palette over on every light/dark switch.
 */
export interface ChartPalette {
  /** The chart surface: the background a canvas without its own colour has. */
  readonly surface: CssColor;
  /** Horizontal grid lines and pane separators; the vertical grid takes it at 65 %. */
  readonly grid: CssColor;
  /** Primary ink: readout values and anything that must read first. */
  readonly text: CssColor;
  /** Secondary ink: axis labels. */
  readonly textSecondary: CssColor;
  /** The lines that bound the scales. */
  readonly border: CssColor;
  /** The watermark's faint ink. */
  readonly watermark: CssColor;
  /** The crosshair (DegenView: grey 135 at 60 %). */
  readonly crosshair: CssColor;
  /** The default gradient's bottom: the surface leaning a little towards the accent. */
  readonly gradientBottom: CssColor;
  /** The UI font family every axis label and tag is set in. */
  readonly fontFamily: string;
  /**
   * The print of the last price's tag, which is filled with the up or down colour: absent, white
   * on every fill (DegenView's); set, whichever of it and white reads better on the fill, so a
   * theme with a light up colour keeps its tag legible.
   */
  readonly tagInk?: CssColor;
  /** The fill of the crosshair's price and time tags; absent, DegenView's grey (`TAG_FILL`). */
  readonly crosshairTag?: CssColor;
}

/** A line as it is drawn: colour (opacity in its alpha), width in CSS pixels, pattern. */
export interface LineLook {
  readonly color: CssColor;
  readonly width: number;
  readonly dash: LineDash;
}

/**
 * The palette, the chart's `CanvasSettings` and its up and down colours, resolved for one frame
 * (`CanvasStyle::resolve`). A colour the canvas sets wins over the palette's.
 */
export interface FrameTheme {
  readonly palette: ChartPalette;
  /**
   * Behind the plot, the scales and every pane, in one rectangle so there is no seam: a vertical
   * gradient from `top` to `bottom`, the same colour twice for a solid background.
   */
  readonly background: { readonly top: CssColor; readonly bottom: CssColor };
  /** `null` while switched off. */
  readonly verticalGrid: LineLook | null;
  readonly horizontalGrid: LineLook | null;
  /** The line above each script pane; `null` while switched off. */
  readonly paneSeparator: LineLook | null;
  /** Always drawn while the cursor shows lines. */
  readonly crosshair: LineLook;
  readonly watermark: { readonly mode: WatermarkMode; readonly color: CssColor };
  /** Axis text and the lines bounding the scales. */
  readonly scaleText: CssColor;
  readonly scaleLine: CssColor;
  /** The price axis' CSS font (`'11px Inter'`); the time axis reads one pixel smaller. */
  readonly priceFont: string;
  readonly timeFont: string;
  /** The chart's up and down colours (`ChartStyle.bullish` and `bearish`). */
  readonly up: CssColor;
  readonly down: CssColor;
  /** When the on-chart button groups show. Hidden buttons leave every gesture working. */
  readonly buttons: { readonly navigation: ButtonVisibility; readonly pane: ButtonVisibility };
  /** The box of values under the crosshair. */
  readonly ohlcReadout: boolean;
}
