// Ported from DegenView src/model/drawings/{mod,market}.rs and the visibility of
// src/model/drawings/style.rs (GPL-3.0-only).
// A drawing is pinned to market coordinates (time and price), never to pixels, so it survives
// zoom, scroll, a resize, a price-scale change and a timeframe switch. Drawings belong to the
// market they were drawn on: every chart of that market shows the same set.
import { z } from 'zod';
import { EpochMs, MarketRef, Revision } from '../base/index.ts';
import type { Known } from '../layout/known.ts';
import { refuseRepeatedDrawingIds } from './checks.ts';
import { DrawingStyle } from './style.ts';
import {
  type AnchorRule,
  DRAWING_TOOL_IDS,
  DrawingToolId,
  LONG_TEXT_CHARS,
  LONG_TEXT_TOOL_IDS,
  MAX_POINTS,
  MAX_TEXT_CHARS,
  RESERVED_ANCHOR_RULE,
  TOOL_IDS,
  V1_ANCHOR_RULES,
  type V1DrawingToolId,
} from './tool.ts';

/** A point of a drawing: a time and a price (`Anchor`). The price is always a real price. */
export const Anchor = z.looseObject({
  time: EpochMs,
  price: z.number(),
});
export type Anchor = Known<z.infer<typeof Anchor>>;

/**
 * The rows of a drawing's visibility, each a group of timeframes, in the order the Visibility page
 * lists them (`VisibilityRow`): `m` timeframes are minutes, `h` hours, `D` days, `W` weeks, 1-2
 * `M` months, 3-6 `M` quarters, and 7-12 `M` and `1Y` years.
 */
export const VISIBILITY_ROWS = [
  'minutes',
  'hours',
  'days',
  'weeks',
  'months',
  'quarters',
  'years',
] as const;
export type VisibilityRow = (typeof VISIBILITY_ROWS)[number];

/**
 * On which timeframes a drawing is shown (DegenView's `Visibility` mask, one switch per row): a
 * row that is absent or `true` shows it, `false` hides it there. Writers store only the `false`
 * rows. At least one row shows it, so a drawing can always be found again. It is a predicate on
 * the view: hiding never changes the drawing.
 */
export const DrawingVisibility = z
  .looseObject({
    minutes: z.boolean().optional(),
    hours: z.boolean().optional(),
    days: z.boolean().optional(),
    weeks: z.boolean().optional(),
    /** 1-2 month timeframes. */
    months: z.boolean().optional(),
    /** 3-6 month timeframes. */
    quarters: z.boolean().optional(),
    /** 7-12 month timeframes and a year. */
    years: z.boolean().optional(),
  })
  .refine((visibility) => VISIBILITY_ROWS.some((row) => visibility[row] !== false), {
    message: 'A drawing shows on at least one row of timeframes.',
  });
export type DrawingVisibility = Known<z.infer<typeof DrawingVisibility>>;

/**
 * A drawing's id, unique within its market's set. The client that creates the drawing picks it (a
 * random id), so a command can name it before any server has seen it.
 */
export const DrawingId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Use 1 to 64 letters, digits, "-" or "_".');
export type DrawingId = z.infer<typeof DrawingId>;

/** The anchors a drawing of `tool` holds. */
function anchorRule(tool: DrawingToolId): AnchorRule {
  return Object.hasOwn(V1_ANCHOR_RULES, tool)
    ? V1_ANCHOR_RULES[tool as V1DrawingToolId]
    : RESERVED_ANCHOR_RULE;
}

/** The most code points of text a drawing of `tool` carries (`Tool::max_text`). */
function textLimit(tool: DrawingToolId): number {
  return (LONG_TEXT_TOOL_IDS as readonly DrawingToolId[]).includes(tool)
    ? LONG_TEXT_CHARS
    : MAX_TEXT_CHARS;
}

/**
 * One drawing (DegenView's `Drawing`, flattened: the tool names the geometry, the anchors are its
 * points in placement order, and a brush's thickness is its stroke width).
 *
 * The stacking order is the drawing's place in its market's list, bottom first.
 *
 * Unknown fields pass through: a drawing written by a newer version keeps the fields this one does
 * not know (here, in its style and in its anchors) when it is parsed, edited by spreading and
 * written back. That is also how the reserved tools' own data (a polyline's `closed`, a table's
 * cells, a picture) is kept.
 */
export const Drawing = z
  .looseObject({
    id: DrawingId,
    /** Any tool but the ruler; a reserved tool's drawing is kept and not drawn by v1. */
    tool: DrawingToolId,
    /** In placement order; how many depends on the tool (`V1_ANCHOR_RULES`). */
    anchors: z.array(Anchor).max(MAX_POINTS),
    /** Only the fields where the drawing differs from `DRAWING_STYLE_DEFAULTS`; absent is none. */
    style: DrawingStyle.optional(),
    /** At most 500 code points (2,000 on a pin, a note or a callout); absent or `''` is none. */
    text: z.string().optional(),
    /** Protected from being moved, reshaped or erased by a gesture. Default `false`. */
    locked: z.boolean().optional(),
    /** Hidden on every timeframe, whatever `visibility` says. Default `false`. */
    hidden: z.boolean().optional(),
    /** The timeframes it shows on; absent is every one. */
    visibility: DrawingVisibility.optional(),
  })
  .superRefine((drawing, ctx) => {
    const rule = anchorRule(drawing.tool);
    const count = drawing.anchors.length;
    if (count < rule.min || count > rule.max) {
      const wanted = rule.min === rule.max ? `${rule.min}` : `${rule.min} to ${rule.max}`;
      ctx.addIssue({
        code: 'custom',
        path: ['anchors'],
        message: `A ${drawing.tool} drawing has ${wanted} anchors, not ${count}.`,
      });
    }
    const limit = textLimit(drawing.tool);
    if (drawing.text !== undefined && [...drawing.text].length > limit) {
      ctx.addIssue({
        code: 'custom',
        path: ['text'],
        message: `A ${drawing.tool} drawing's text is at most ${limit} characters.`,
      });
    }
  });
export type Drawing = Known<z.infer<typeof Drawing>>;

const KNOWN_TOOL_NAMES: ReadonlySet<string> = new Set(TOOL_IDS);
const DRAWING_TOOL_NAMES: ReadonlySet<string> = new Set(DRAWING_TOOL_IDS);

/**
 * A stored row whose tool this version does not know at all (DegenView's `Drawing::Unreadable`):
 * a tool a later version added. It is kept verbatim and in its place in the set, never drawn,
 * picked, edited or counted, and written back unchanged, so opening the market here loses nothing
 * a newer version saved. It still has an id, so a new drawing never takes one. A row that names a
 * known tool is a `Drawing` and must be valid: damage is an error, not an unreadable row.
 */
export const UnreadableDrawing = z.looseObject({
  id: DrawingId,
  tool: z
    .string()
    .min(1)
    .refine((tool) => !KNOWN_TOOL_NAMES.has(tool), {
      message: 'A row naming a known tool is read as a drawing.',
    }),
});
export type UnreadableDrawing = Known<z.infer<typeof UnreadableDrawing>>;

/** One row of a market's set: a drawing, or a row a newer version wrote. */
export const StoredDrawing = z.union([Drawing, UnreadableDrawing]);
export type StoredDrawing = Drawing | UnreadableDrawing;

/**
 * Whether a row of a set is a `Drawing` (a v1 or a reserved tool's) rather than an
 * `UnreadableDrawing`. Renderers, hit tests and commands take only drawings.
 */
export function isReadableDrawing(row: StoredDrawing): row is Drawing {
  return DRAWING_TOOL_NAMES.has(row.tool);
}

/**
 * The drawings of one market (DegenView's `MarketDrawings` set for one market key), stored and
 * served as one document. Every chart of that market, in any layout, shows this set. A market
 * nobody drew on has an empty set at revision 0. Fields this version does not know are kept.
 */
export const MarketDrawings = z
  .looseObject({
    market: MarketRef,
    revision: Revision,
    /**
     * Bottom first: later drawings are drawn over earlier ones. Rows a newer version wrote keep
     * their place, and every place in the set (a command's index) counts them.
     */
    drawings: z.array(StoredDrawing),
  })
  .superRefine((set, ctx) =>
    refuseRepeatedDrawingIds(
      set.drawings.map((row) => row.id),
      ctx,
      (index) => ['drawings', index, 'id'],
    ),
  );
export type MarketDrawings = Known<z.infer<typeof MarketDrawings>>;
