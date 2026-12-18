// Ported from DegenView src/model/chart/look.rs (GPL-3.0-only).
// What each bar of a chart type looks like, decided from the data and the style: hollow candles'
// four states, colouring by the previous close, Pine `barcolor()` recolours, and where a baseline
// polyline crosses its level.
import type { ResolvedBarSettings, ResolvedCandleSettings } from '@md/core/chart/kind';
import type { PackedColor } from '@md/protocol/base';
import type { CssColor } from '../api/index.ts';
import { packedCss } from '../theme/index.ts';

/** The chart's up and down colours, resolved to CSS strings. */
export interface SeriesPalette {
  readonly up: CssColor;
  readonly down: CssColor;
}

/** How a candle's body is painted (`Fill`). */
export type CandleFill =
  | { readonly kind: 'solid'; readonly color: CssColor }
  | { readonly kind: 'hollow' }
  | { readonly kind: 'none' };

/** The resolved visual attributes of one candle (`CandleLook`). */
export interface CandleLook {
  readonly body: CandleFill;
  readonly border: CssColor | null;
  readonly wick: CssColor | null;
}

/** A point of a polyline in plot coordinates (`Point`). */
export type Point = readonly [x: number, y: number];

/** A run of a polyline on one side of the baseline (`SideRun`). */
export interface SideRun {
  /** True when the run is above the baseline (smaller `y`: screen coordinates grow downward). */
  readonly above: boolean;
  readonly points: readonly Point[];
}

function optionalCss(color: PackedColor | null): CssColor | null {
  return color === null ? null : packedCss(color);
}

/**
 * Whether a bar counts as rising (`is_rising`): its close against the previous close when that is
 * the chosen reference and there is one, else against its own open.
 */
export function isRising(
  open: number,
  close: number,
  previousClose: number | null,
  byPreviousClose: boolean,
): boolean {
  return previousClose !== null && byPreviousClose ? close >= previousClose : close >= open;
}

/**
 * A candle of the plain, Heikin Ashi, Renko and Line Break types (`candle_look`).
 *
 * A script's `barcolor()` (`recolor`) recolours the body and the wick, whatever the user chose for
 * them. The border keeps the chart's own colour: TradingView draws a recoloured candle with its
 * usual outline so a dimmed body stays visible.
 */
export function candleLook(
  settings: ResolvedCandleSettings,
  palette: SeriesPalette,
  open: number,
  close: number,
  previousClose: number | null,
  recolor: CssColor | null = null,
): CandleLook {
  const up = isRising(open, close, previousClose, settings.colorByPreviousClose);
  const baseBody =
    optionalCss(up ? settings.upBody : settings.downBody) ?? (up ? palette.up : palette.down);
  const border = optionalCss(up ? settings.upBorder : settings.downBorder) ?? baseBody;
  const body = recolor ?? baseBody;
  const wick = recolor ?? optionalCss(up ? settings.upWick : settings.downWick) ?? body;
  return {
    body: settings.body ? { kind: 'solid', color: body } : { kind: 'none' },
    border: settings.border ? border : null,
    wick: settings.wick ? wick : null,
  };
}

/**
 * A hollow candle's four states (`hollow_look`). Colour follows the close against the previous
 * close (the open for the first bar); the body is hollow when the close is at or above the open
 * and filled when it is below. Equal counts as above, matching `Kline::is_up`.
 */
export function hollowLook(
  settings: ResolvedCandleSettings,
  palette: SeriesPalette,
  open: number,
  close: number,
  previousClose: number | null,
  recolor: CssColor | null = null,
): CandleLook {
  const green = isRising(open, close, previousClose, true);
  const hollow = close >= open;
  const base =
    optionalCss(green ? settings.upBody : settings.downBody) ?? (green ? palette.up : palette.down);
  const color = recolor ?? base;
  const border = recolor ?? optionalCss(green ? settings.upBorder : settings.downBorder) ?? color;
  const wick = recolor ?? optionalCss(green ? settings.upWick : settings.downWick) ?? color;
  return {
    body: !settings.body
      ? { kind: 'none' }
      : hollow
        ? { kind: 'hollow' }
        : { kind: 'solid', color },
    // The outline is what carries a hollow body, so it stays even when borders are switched off.
    border: settings.border || hollow ? border : null,
    wick: settings.wick ? wick : null,
  };
}

/** The colour of an OHLC bar (`bar_color`). */
export function barColor(
  settings: ResolvedBarSettings,
  palette: SeriesPalette,
  open: number,
  close: number,
  previousClose: number | null,
  recolor: CssColor | null = null,
): CssColor {
  const up = isRising(open, close, previousClose, settings.colorByPreviousClose);
  return (
    recolor ?? optionalCss(up ? settings.up : settings.down) ?? (up ? palette.up : palette.down)
  );
}

/**
 * Cuts `points` where they cross the horizontal line `levelY` (`split_at_level`), so each run lies
 * on one side and neighbouring runs meet at the crossing.
 */
export function splitAtLevel(points: readonly Point[], levelY: number): SideRun[] {
  const runs: { above: boolean; points: Point[] }[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    if (point === undefined) continue;
    const above = point[1] <= levelY;
    const previous = index > 0 ? points[index - 1] : undefined;
    if (previous !== undefined) {
      const wasAbove = previous[1] <= levelY;
      if (wasAbove !== above) {
        const t = (levelY - previous[1]) / (point[1] - previous[1]);
        const crossing: Point = [previous[0] + (point[0] - previous[0]) * t, levelY];
        const current = runs[runs.length - 1];
        if (current !== undefined) {
          current.points.push(crossing);
        }
        runs.push({ above, points: [crossing] });
      }
    }
    const current = runs[runs.length - 1];
    if (current !== undefined) {
      current.points.push(point);
    } else {
      runs.push({ above, points: [point] });
    }
  }
  return runs;
}
