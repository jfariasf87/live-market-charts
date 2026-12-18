// Ported from DegenView src/ui/chart/series.rs (`candle_half_width`, `WICK_WIDTH`, `snap_candle`,
// `snap_rows`, `brick_half_width`, `UNCONFIRMED_ALPHA`) (GPL-3.0-only).
// Pixel-grid snapping and width rules for candle-shaped bars, shared by the main series, Pine's
// `plotcandle()` and drawing ghosts so every candle aligns on whole physical pixels.

/** How far a bar that can still change (a forming constructed bar) is faded. */
export const UNCONFIRMED_ALPHA = 0.55;

/** How wide a candle's wick is, in CSS pixels. */
export const WICK_WIDTH = 1;

/** Half the width of a plain candle's body for a slot (`candle_half_width`). */
export function candleHalfWidth(slotWidth: number): number {
  return Math.min(Math.max(slotWidth * 0.34, 1), 8);
}

/** Bricks and lines fill more of their slot than a candle does (`brick_half_width`). */
export function brickHalfWidth(slotWidth: number): number {
  return Math.min(Math.max(slotWidth * 0.46, 1), 24);
}

/** Guards against non-positive or non-finite pixel ratios (`sane_pixels_per_point`). */
export function sanePixelsPerPoint(dpr: number): number {
  return Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
}

/** A candle's body and wick edges (CSS pixels, left and right), laid on the physical pixel grid. */
export interface SnappedCandle {
  readonly body: readonly [left: number, right: number];
  readonly wick: readonly [left: number, right: number];
}

/** A candle's body and wick extents (CSS pixels, top and bottom), laid on the physical pixel grid. */
export interface SnappedRows {
  readonly body: readonly [top: number, bottom: number];
  readonly wick: readonly [top: number, bottom: number];
}

/** How many physical pixels wide a wick of `wickWidth` CSS pixels is (`wick_pixels`). */
export function wickPixels(wickWidth: number, dpr: number): number {
  return Math.max(Math.round(wickWidth * dpr), 1);
}

/** The physical pixel column a wick of `wickPx` pixels centred on `x` starts in (`wick_column`). */
export function wickColumn(x: number, wickPx: number, dpr: number): number {
  return Math.round(x * dpr - wickPx / 2);
}

/** Whether bars `slotWidth` CSS pixels apart share physical pixel columns at `dpr`. */
export function sharesColumns(slotWidth: number, dpr: number): boolean {
  return slotWidth * sanePixelsPerPoint(dpr) < 1;
}

/**
 * `points` (by ascending x) folded where their slots are narrower than a physical pixel: the
 * points that fall in one pixel column become that column's highest and its lowest, in the order
 * they came, which draws the pixels every point did (the second charts review's R11, as
 * `wickColumn` folds candles). A line or a fill then costs the plot's width, not its bars. With
 * slots a pixel wide or more, `points` itself.
 */
export function foldColumns<P>(
  points: readonly P[],
  xOf: (point: P) => number,
  yOf: (point: P) => number,
  slotWidth: number,
  dpr: number,
): readonly P[] {
  if (!sharesColumns(slotWidth, dpr) || points.length < 3) return points;
  const fold = new ColumnFold<P>(dpr);
  const out: P[] = [];
  for (const point of points) fold.add(point, xOf(point), yOf(point), out);
  fold.end(out);
  return out;
}

/**
 * `foldColumns` a point at a time, for a painter that makes its points as it goes: each one goes
 * to `out` once its pixel column is behind it, the last column with `end`.
 */
export class ColumnFold<P> {
  readonly #ppp: number;
  #column = Number.NaN;
  #top: P | undefined;
  #topY = 0;
  #bottom: P | undefined;
  #bottomY = 0;
  /** Which of the two came first. */
  #topFirst = true;

  constructor(dpr: number) {
    this.#ppp = sanePixelsPerPoint(dpr);
  }

  /** The next point, at `x` and `y`, at or right of the one before. */
  add(point: P, x: number, y: number, out: P[]): void {
    const at = Math.floor(x * this.#ppp);
    if (this.#top === undefined || at !== this.#column) {
      this.end(out);
      this.#column = at;
      this.#top = point;
      this.#bottom = point;
      this.#topY = y;
      this.#bottomY = y;
      this.#topFirst = true;
      return;
    }
    if (y < this.#topY) {
      this.#top = point;
      this.#topY = y;
      this.#topFirst = false;
    } else if (y > this.#bottomY) {
      this.#bottom = point;
      this.#bottomY = y;
      this.#topFirst = true;
    }
  }

  /** The column held goes to `out`: its highest and lowest point, in the order they came. */
  end(out: P[]): void {
    const top = this.#top;
    const bottom = this.#bottom;
    if (top === undefined || bottom === undefined) return;
    if (top === bottom) out.push(top);
    else if (this.#topFirst) out.push(top, bottom);
    else out.push(bottom, top);
    this.#top = undefined;
    this.#bottom = undefined;
  }
}

/**
 * Lays a candle centred on `x` on whole physical pixels (`snap_candle`), so every body of one
 * width paints the same number of pixels and the wick sits in the middle of it.
 *
 * The body gets the width nearest to `2 * halfWidth` that has the wick's parity (an odd body for a
 * one-pixel wick), which keeps the wick centred. It is never wider than the slot less one pixel so
 * neighbours keep a gap even though each centre snaps on its own; in a slot too narrow for that
 * the body is the wick.
 */
export function snapCandle(
  x: number,
  halfWidth: number,
  wickWidth: number,
  slotWidth: number,
  dpr: number,
): SnappedCandle {
  const ppp = sanePixelsPerPoint(dpr);
  const wickPx = wickPixels(wickWidth, ppp);
  const ideal = 2 * halfWidth * ppp;
  let bodyPx = Math.max(Math.round(ideal), wickPx);
  if ((bodyPx - wickPx) % 2 !== 0) {
    const down = bodyPx - 1;
    const up = bodyPx + 1;
    bodyPx = down >= wickPx && Math.abs(ideal - down) < Math.abs(up - ideal) ? down : up;
  }
  const room = Math.floor(slotWidth * ppp) - 1;
  if (bodyPx > room) {
    bodyPx = Math.max(room, wickPx);
    if ((bodyPx - wickPx) % 2 !== 0) {
      bodyPx -= 1;
    }
  }
  const wickLeft = wickColumn(x, wickPx, ppp);
  const bodyLeft = wickLeft - (bodyPx - wickPx) / 2;
  return {
    body: [bodyLeft / ppp, (bodyLeft + bodyPx) / ppp],
    wick: [wickLeft / ppp, (wickLeft + wickPx) / ppp],
  };
}

/**
 * Lays a candle's rows on whole physical pixels from the screen `y` of its open, close, high and
 * low (in any order) (`snap_rows`).
 *
 * The wick ends on the body's own rows so no seam shows where they meet, and a body (a doji's) is
 * at least one physical pixel tall so it never vanishes.
 */
export function snapRows(
  openY: number,
  closeY: number,
  highY: number,
  lowY: number,
  dpr: number,
): SnappedRows {
  const ppp = sanePixelsPerPoint(dpr);
  const row = (y: number): number => Math.round(y * ppp);
  const bodyTop = row(Math.min(openY, closeY));
  const bodyBottom = Math.max(row(Math.max(openY, closeY)), bodyTop + 1);
  const wickTop = Math.min(row(Math.min(highY, lowY)), bodyTop);
  const wickBottom = Math.max(row(Math.max(highY, lowY)), bodyBottom);
  return {
    body: [bodyTop / ppp, bodyBottom / ppp],
    wick: [wickTop / ppp, wickBottom / ppp],
  };
}
