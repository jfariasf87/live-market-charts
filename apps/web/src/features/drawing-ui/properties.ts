// Ported from DegenView src/ui/drawing/properties/mod.rs (`Tab`, `tabs`, `has_style_page`,
// `has_inputs_page`, `has_fib_levels`, `MAX_LISTED`), src/ui/drawing/properties/coordinates.rs
// (`anchor_label`, `move_anchor`) and src/workspace/drawing/mod.rs (`show_drawing_properties`)
// (GPL-3.0-only).
// What the properties dialog of a drawing offers and keeps. It edits a working copy (shown live on
// the chart); OK turns the copy into one batch, one undo step, and Cancel throws it away. A page
// is offered only when the tool has something on it (`toolCaps`).
import { constrainAnchors, withDrawingText } from '@md/core/drawing/model';
import {
  CAPS,
  type Caps,
  capsHas,
  compactStyle,
  type PitchforkVariant,
  pitchforkVariantOfTool,
  pitchforkVariantTool,
  type ResolvedDrawingStyle,
  resolveDrawingStyle,
  sanitizeStyle,
  toolCaps,
} from '@md/core/drawing/style';
import { normalizeVisibility, withVisibilityRow } from '@md/core/drawing/visibility';
import {
  type Anchor,
  type Drawing,
  type DrawingCommand,
  type DrawingCommandBatch,
  type DrawingToolId,
  isReadableDrawing,
  type StoredDrawing,
  type VisibilityRow,
} from '@md/protocol/drawing';
import { en, type Messages } from '../../i18n/index.ts';

/** The pages of the dialog, in the order they are offered (`Tab`). */
export const PROPERTY_TABS = [
  'style',
  'inputs',
  'levels',
  'text',
  'coordinates',
  'visibility',
] as const;
export type PropertyTab = (typeof PROPERTY_TABS)[number];

export const PROPERTY_TAB_TITLES: Readonly<Record<PropertyTab, string>> =
  en.drawing.properties.tabs;

/** How many anchors the Coordinates page lists; a long path keeps the rest on the chart. */
export const MAX_LISTED = 40;

const STYLE_CAPS = [
  CAPS.COLOR,
  CAPS.WIDTH,
  CAPS.DASH,
  CAPS.FILL,
  CAPS.EXTEND,
  CAPS.MIDDLE_LINE,
  CAPS.ENDS,
  CAPS.STATS,
  CAPS.PRICE_LABELS,
  CAPS.TIME_LABEL,
  CAPS.MIDDLE_POINT,
  CAPS.BOX,
  CAPS.EMOJI,
];
const INPUT_CAPS = [
  CAPS.REGRESSION,
  CAPS.PATTERN,
  CAPS.WAVE,
  CAPS.POSITION,
  CAPS.FORECAST,
  CAPS.BARS,
  CAPS.GHOST,
  CAPS.VWAP,
  CAPS.PROFILE,
  CAPS.MEASURE,
];

/** Whether the Style page has anything for these capabilities (`has_style_page`). */
export function hasStylePage(caps: Caps): boolean {
  return STYLE_CAPS.some((cap) => capsHas(caps, cap));
}

/** Whether the tool has inputs of its own: a position's, a measurer's (`has_inputs_page`). */
export function hasInputsPage(caps: Caps): boolean {
  return INPUT_CAPS.some((cap) => capsHas(caps, cap));
}

/** Whether a Fibonacci tool has a list of levels to edit (`has_fib_levels`). */
export function hasFibLevels(tool: DrawingToolId): boolean {
  return tool === 'fib_retracement' || tool === 'fib_extension';
}

/** The pages `tool` offers, in order (`tabs`); the dialog opens on the first. */
export function propertyTabs(tool: DrawingToolId): PropertyTab[] {
  const caps = toolCaps(tool);
  const tabs: PropertyTab[] = [];
  if (hasStylePage(caps)) tabs.push('style');
  if (hasInputsPage(caps)) tabs.push('inputs');
  if (capsHas(caps, CAPS.LEVELS) || hasFibLevels(tool)) tabs.push('levels');
  if (capsHas(caps, CAPS.TEXT) || capsHas(caps, CAPS.AUTO_TEXT)) tabs.push('text');
  if (tool !== 'brush' && tool !== 'highlighter') tabs.push('coordinates');
  tabs.push('visibility');
  return tabs;
}

/**
 * The drawing a dialog edits: a readable row of the set; `null` for a row a newer version wrote,
 * which has no properties.
 */
export function propertiesOf(row: StoredDrawing | undefined): Drawing | null {
  return row !== undefined && isReadableDrawing(row) ? row : null;
}

export function anchorLabel(tool: DrawingToolId, index: number, messages: Messages = en): string {
  const a = messages.drawing.properties.anchors;
  const pair = [a.point(1), a.point(2)];
  const triple = [a.point(1), a.point(2), a.point(3)];
  const names: Partial<Record<DrawingToolId, readonly string[]>> = {
    rectangle: pair,
    ellipse: pair,
    arrow: pair,
    trend_line: pair,
    ray: pair,
    extended_line: pair,
    fib_retracement: pair,
    fib_extension: [a.startOfMove, a.endOfMove, a.endOfRetracement],
    horizontal_line: [a.priceLevel],
    horizontal_ray: [a.anchor],
    crossline: [a.anchor],
    vertical_line: [a.time],
    parallel_channel: [a.point(1), a.point(2), a.offsetPoint],
    pitchfork: triple,
    schiff_pitchfork: triple,
    modified_schiff_pitchfork: triple,
    inside_pitchfork: triple,
    text: [a.topLeftCorner],
    price_label: [a.anchor],
    long_position: [a.entry, a.target, a.stop],
    short_position: [a.entry, a.target, a.stop],
    date_and_price_range: pair,
  };
  return names[tool]?.[index] ?? a.point(index + 1);
}

/** `draft` with its style edited by `edit` on the resolved style, kept in range and sparse. */
export function withEditedStyle(
  draft: Drawing,
  edit: (style: ResolvedDrawingStyle) => void,
): Drawing {
  const style = resolveDrawingStyle(draft.style);
  edit(style);
  const kept = compactStyle(sanitizeStyle(style));
  if (Object.keys(kept).length === 0) {
    const { style: _gone, ...rest } = draft;
    return rest as Drawing;
  }
  return { ...draft, style: kept };
}

/** `draft` with its text, capped as its tool caps it; a tool without text keeps none. */
export function withEditedText(draft: Drawing, text: string): Drawing {
  const caps = toolCaps(draft.tool);
  if (!capsHas(caps, CAPS.TEXT)) return draft;
  return withDrawingText(draft, text);
}

/** `draft` with anchor `index` at `anchor`, kept to its tool's shape (`move_anchor`). */
export function withMovedAnchor(draft: Drawing, index: number, anchor: Anchor): Drawing {
  if (index < 0 || index >= draft.anchors.length) return draft;
  const anchors = draft.anchors.map((each, at) => (at === index ? anchor : each));
  return { ...draft, anchors: constrainAnchors(draft.tool, anchors, draft.anchors) };
}

/** `draft` shown or hidden on `row`'s timeframes; the last row shown cannot be switched off. */
export function withVisibility(draft: Drawing, row: VisibilityRow, shown: boolean): Drawing {
  const visibility = normalizeVisibility(withVisibilityRow(draft.visibility, row, shown));
  if (Object.keys(visibility).length === 0) {
    const { visibility: _all, ...rest } = draft;
    return rest as Drawing;
  }
  return { ...draft, visibility };
}

/**
 * A pitchfork switched to another construction, its pivots and look kept: the variant is part of
 * the geometry, so nothing is drawn again (`switch_variant`).
 */
export function withPitchforkVariant(draft: Drawing, variant: PitchforkVariant): Drawing {
  if (pitchforkVariantOfTool(draft.tool) === undefined) return draft;
  return { ...draft, tool: pitchforkVariantTool(variant) };
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * What OK keeps: the working copy against the drawing it was made from, as one batch; `null` when
 * nothing changed. A pitchfork switched to another construction is a new tool in the same place.
 */
export function committed(
  list: readonly StoredDrawing[],
  original: Drawing,
  draft: Drawing,
): DrawingCommandBatch | null {
  if (draft.tool !== original.tool) {
    const index = list.findIndex((row) => row.id === original.id);
    if (index < 0) return null;
    return [
      { kind: 'delete', drawing: original, index },
      { kind: 'create', drawing: draft, index },
    ];
  }
  const commands: DrawingCommand[] = [];
  if (!same(draft.anchors, original.anchors)) {
    commands.push({
      kind: 'set_anchors',
      id: original.id,
      anchors: draft.anchors,
      previous: original.anchors,
    });
  }
  if (!same(draft.style ?? {}, original.style ?? {})) {
    commands.push({
      kind: 'restyle',
      id: original.id,
      style: draft.style ?? {},
      previous: original.style ?? {},
    });
  }
  if ((draft.text ?? '') !== (original.text ?? '')) {
    commands.push({
      kind: 'retext',
      id: original.id,
      text: draft.text ?? '',
      previous: original.text ?? '',
    });
  }
  if (!same(draft.visibility ?? {}, original.visibility ?? {})) {
    commands.push({
      kind: 'set_visibility',
      id: original.id,
      visibility: draft.visibility ?? {},
      previous: original.visibility ?? {},
    });
  }
  return commands.length === 0 ? null : (commands as DrawingCommandBatch);
}

/** A time as the Coordinates page writes it: UTC, to the minute, as `datetime-local` reads it. */
export function utcMinuteText(time: number): string {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())}`;
}

/** The UTC time a `datetime-local` text names; `null` when it names none. */
export function parseUtcMinute(text: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(text);
  if (match === null) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const time = Date.UTC(year, month - 1, day, hour, minute);
  return Number.isFinite(time) && time >= 0 ? time : null;
}
