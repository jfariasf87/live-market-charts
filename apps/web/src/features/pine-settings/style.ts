// Ported from DegenView src/pine/outputs/style_overrides.rs (`StyleOverrides::{key, is_hidden,
// color, width, setting, has_changes, cleared, hex, pruned}`, `StyleRow::id`) and
// src/ui/pine/style_view.rs (`has_per_bar_rows`, `WIDTHS`) (GPL-3.0-only).
// A typed view over an instance's style choices: `<kind>.<outputId>.<attribute>` to a value, where
// `visible` is stored only as `false`, `color` as eight hex digits `RRGGBBAA` and `width` as an
// integer. A missing key leaves the output as the script has it; the engine applies them.
import type { StyleAttribute, StyleKind, StyleOverrides, StyleRow } from '@md/protocol/pine';

/** The widest line a row offers. */
export const WIDTHS = { min: 1, max: 10 } as const;

/** One override's key. */
export function styleKey(kind: StyleKind, id: number, attribute: StyleAttribute): string {
  return `${kind}.${id}.${attribute}`;
}

/** The key prefix shared by a row's overrides (`StyleRow::id`). */
export function rowId(row: Pick<StyleRow, 'kind' | 'outputId'>): string {
  return `${row.kind}.${row.outputId}`;
}

export function isHidden(style: StyleOverrides, kind: StyleKind, id: number): boolean {
  return style[styleKey(kind, id, 'visible')] === 'false';
}

/** The colour chosen for an output, `RRGGBBAA`; `null` when none (or one that does not read). */
export function colorOf(style: StyleOverrides, kind: StyleKind, id: number): number | null {
  const text = style[styleKey(kind, id, 'color')];
  if (text === undefined || !/^[0-9a-fA-F]{1,8}$/.test(text)) return null;
  return Number.parseInt(text, 16) >>> 0;
}

/** The width chosen for an output, clamped to 1–20; `null` when none. */
export function widthOf(style: StyleOverrides, kind: StyleKind, id: number): number | null {
  const text = style[styleKey(kind, id, 'width')];
  if (text === undefined || !/^\d+$/.test(text)) return null;
  return Math.min(Math.max(Number(text), 1), 20);
}

/** `style` with one attribute set, or removed when `value` is `null`. */
export function setting(
  style: StyleOverrides,
  kind: StyleKind,
  id: number,
  attribute: StyleAttribute,
  value: string | null,
): StyleOverrides {
  const key = styleKey(kind, id, attribute);
  const { [key]: _dropped, ...rest } = style;
  return value === null ? rest : { ...rest, [key]: value };
}

/** Whether the user changed anything about `row`. */
export function hasChanges(style: StyleOverrides, row: StyleRow): boolean {
  const prefix = `${rowId(row)}.`;
  return Object.keys(style).some((key) => key.startsWith(prefix));
}

/** `style` without any choice about `row`. */
export function cleared(style: StyleOverrides, row: StyleRow): StyleOverrides {
  const prefix = `${rowId(row)}.`;
  return Object.fromEntries(Object.entries(style).filter(([key]) => !key.startsWith(prefix)));
}

/** An `RRGGBBAA` colour as eight hex digits. */
export function hex(rgba: number): string {
  return (rgba >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

/** The overrides that still belong to one of `rows`; the rest are left over from an edited script. */
export function pruned(style: StyleOverrides, rows: readonly StyleRow[]): StyleOverrides {
  const prefixes = rows.map((row) => `${rowId(row)}.`);
  return Object.fromEntries(
    Object.entries(style).filter(([key]) => prefixes.some((prefix) => key.startsWith(prefix))),
  );
}

/** A candle's body, wick or border, whose colour the chart may leave unsaid. */
function isCandlePart(kind: StyleKind): boolean {
  return kind === 'candle' || kind === 'candlewick' || kind === 'candleborder';
}

/** Whether any row's colour is computed by the script, so the footnote is worth showing. */
export function hasPerBarRows(rows: readonly StyleRow[]): boolean {
  return rows.some((row) => row.defaultColor === null && !isCandlePart(row.kind));
}
