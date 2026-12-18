// Ported from DegenView src/model/drawings/style.rs (`VisibilityRow`, `Visibility`, GPL-3.0-only).
// Per-timeframe visibility for drawings, mapped onto `@md/protocol/drawing`'s sparse seven-row
// `DrawingVisibility` object. Legacy DegenView `u8` bitmasks are converted at the edge via
// `visibilityFromMask` / `visibilityToMask`.
import type { Timeframe } from '@md/protocol/base';
import {
  type DrawingVisibility,
  isReadableDrawing,
  type StoredDrawing,
  VISIBILITY_ROWS,
  type VisibilityRow,
} from '@md/protocol/drawing';

/** Human-readable label for each visibility row, in Visibility page order. */
export const VISIBILITY_ROW_LABELS: Readonly<Record<VisibilityRow, string>> = {
  minutes: 'Minute candles',
  hours: 'Hourly candles',
  days: 'Daily candles',
  weeks: 'Weekly candles',
  months: 'Monthly candles',
  quarters: 'Quarterly candles',
  years: 'Yearly candles',
};

/** Fixed bit assignment from DegenView's `VisibilityRow::bit`, kept for legacy mask conversion. */
export const VISIBILITY_ROW_BITS: Readonly<Record<VisibilityRow, number>> = {
  hours: 1 << 0,
  days: 1 << 1,
  weeks: 1 << 2,
  months: 1 << 3,
  quarters: 1 << 4,
  years: 1 << 5,
  minutes: 1 << 6,
};

/** Marker bit set on DegenView masks written after minute visibility existed. */
export const VISIBILITY_HAS_MINUTES_BIT = 1 << 7;
/** Mask covering all seven visibility rows (bits 0..6). */
export const VISIBILITY_ALL_ROWS_MASK = 0b0111_1111;

/** Canonical sparse `DrawingVisibility` meaning every timeframe is shown. */
export const ALL_VISIBLE: Readonly<DrawingVisibility> = {};

const KNOWN_VISIBILITY_KEYS: ReadonlySet<string> = new Set(VISIBILITY_ROWS);
const TIMEFRAME_PARTS = /^(\d+)([mhDWMY])$/;

/** The label shown for `row` on the Visibility page (`VisibilityRow::label`). */
export function visibilityRowLabel(row: VisibilityRow): string {
  return VISIBILITY_ROW_LABELS[row];
}

/**
 * The visibility row a timeframe is shown under (`VisibilityRow::of`):
 * `m` -> minutes, `h` -> hours, `D` -> days, `W` -> weeks,
 * 1–2 `M` -> months, 3–6 `M` -> quarters, 7+ `M` or `Y` -> years.
 */
export function visibilityRowOf(timeframe: Timeframe | string): VisibilityRow {
  const match = TIMEFRAME_PARTS.exec(timeframe);
  if (!match) {
    throw new RangeError(`Not a valid timeframe: ${timeframe}`);
  }
  const count = Number(match[1]);
  const unit = match[2];
  switch (unit) {
    case 'm':
      return 'minutes';
    case 'h':
      return 'hours';
    case 'D':
      return 'days';
    case 'W':
      return 'weeks';
    case 'M':
      if (count >= 1 && count <= 2) return 'months';
      if (count >= 3 && count <= 6) return 'quarters';
      return 'years';
    case 'Y':
      return 'years';
    default:
      throw new RangeError(`Not a valid timeframe unit: ${timeframe}`);
  }
}

/** Extra unknown fields preserved on a `DrawingVisibility` written by a newer version. */
function unknownFields(visibility: DrawingVisibility | undefined): Record<string, unknown> {
  if (!visibility) return {};
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(visibility)) {
    if (!KNOWN_VISIBILITY_KEYS.has(key)) {
      extra[key] = value;
    }
  }
  return extra;
}

/** Whether every known row in `visibility` is explicitly `false` (damaged/unusable). */
function isAllFalse(visibility: DrawingVisibility | undefined): boolean {
  if (!visibility) return false;
  return VISIBILITY_ROWS.every((row) => visibility[row] === false);
}

/**
 * Normalizes a `DrawingVisibility` to its canonical sparse form: only `false` rows are written,
 * any unknown fields pass through, and a damaged all-false object falls back to every row visible
 * (matching DegenView's `Visibility::effective` fallback so a drawing can never be lost everywhere).
 */
export function normalizeVisibility(visibility?: DrawingVisibility): DrawingVisibility {
  const extra = unknownFields(visibility);
  if (!visibility || isAllFalse(visibility)) {
    return extra as DrawingVisibility;
  }
  const out: Record<string, unknown> = { ...extra };
  for (const row of VISIBILITY_ROWS) {
    if (visibility[row] === false) {
      out[row] = false;
    }
  }
  return out as DrawingVisibility;
}

/** Whether `visibility` shows drawings on `row` (`Visibility::shows_row`). */
export function showsRow(visibility: DrawingVisibility | undefined, row: VisibilityRow): boolean {
  if (!visibility || isAllFalse(visibility)) return true;
  return visibility[row] !== false;
}

/** Whether `visibility` shows drawings on `timeframe` (`Visibility::shows`). */
export function showsOnTimeframe(
  visibility: DrawingVisibility | undefined,
  timeframe: Timeframe | string,
): boolean {
  return showsRow(visibility, visibilityRowOf(timeframe));
}

/** Whether `visibility` shows drawings on every timeframe row (`Visibility::is_all`). */
export function isAllVisible(visibility: DrawingVisibility | undefined): boolean {
  if (!visibility || isAllFalse(visibility)) return true;
  return VISIBILITY_ROWS.every((row) => visibility[row] !== false);
}

/**
 * Returns `visibility` with `row` shown or hidden (`Visibility::with_row`).
 * Refuses to hide the last visible row so a drawing can always be found again.
 */
export function withVisibilityRow(
  visibility: DrawingVisibility | undefined,
  row: VisibilityRow,
  shown: boolean,
): DrawingVisibility {
  const effective: Record<VisibilityRow, boolean> = {
    minutes: showsRow(visibility, 'minutes'),
    hours: showsRow(visibility, 'hours'),
    days: showsRow(visibility, 'days'),
    weeks: showsRow(visibility, 'weeks'),
    months: showsRow(visibility, 'months'),
    quarters: showsRow(visibility, 'quarters'),
    years: showsRow(visibility, 'years'),
  };
  effective[row] = shown;
  const anyVisible = VISIBILITY_ROWS.some((r) => effective[r]);
  if (!anyVisible) {
    return normalizeVisibility(visibility);
  }
  const out: Record<string, unknown> = unknownFields(visibility);
  for (const r of VISIBILITY_ROWS) {
    if (!effective[r]) {
      out[r] = false;
    }
  }
  return out as DrawingVisibility;
}

/**
 * Whether `drawing` is drawn and can be picked on `timeframe` (`Drawing::is_visible`):
 * readable, not hidden, and shown on `timeframe`'s row. Never mutates the drawing.
 */
export function isDrawingVisible(drawing: StoredDrawing, timeframe: Timeframe | string): boolean {
  if (!isReadableDrawing(drawing)) return false;
  if (drawing.hidden) return false;
  return showsOnTimeframe(drawing.visibility, timeframe);
}

/**
 * Edge conversion from DegenView's legacy `u8` visibility bitmask to protocol `DrawingVisibility`.
 * A mask without `VISIBILITY_HAS_MINUTES_BIT` was saved before minute visibility existed: its
 * minutes follow its hours bit, and a mask with zero active rows falls back to all visible.
 */
export function visibilityFromMask(mask: number): DrawingVisibility {
  const u8 = mask & 0xff;
  let rows = u8 & VISIBILITY_ALL_ROWS_MASK;
  if ((u8 & VISIBILITY_HAS_MINUTES_BIT) === 0 && (rows & VISIBILITY_ROW_BITS.hours) !== 0) {
    rows |= VISIBILITY_ROW_BITS.minutes;
  }
  if (rows === 0) {
    return {};
  }
  const out: DrawingVisibility = {};
  for (const row of VISIBILITY_ROWS) {
    if ((rows & VISIBILITY_ROW_BITS[row]) === 0) {
      out[row] = false;
    }
  }
  return out;
}

/**
 * Edge conversion from protocol `DrawingVisibility` to DegenView's `u8` visibility bitmask
 * (always with `VISIBILITY_HAS_MINUTES_BIT` set).
 */
export function visibilityToMask(visibility?: DrawingVisibility): number {
  let rows = 0;
  for (const row of VISIBILITY_ROWS) {
    if (showsRow(visibility, row)) {
      rows |= VISIBILITY_ROW_BITS[row];
    }
  }
  return rows | VISIBILITY_HAS_MINUTES_BIT;
}
