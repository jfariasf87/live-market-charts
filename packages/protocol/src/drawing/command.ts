// Ported from DegenView src/model/drawings/mod.rs (`DrawingCommand`, GPL-3.0-only) and the
// operations docs/drawing-tools.md describes.
// What the drawing controller asks for and the store applies. The controller never edits a
// drawing itself; every edit is a command, and every command carries what it replaces, so it can
// be undone without looking anything up.
import { z } from 'zod';
import type { Known } from '../layout/known.ts';
import { refuseRepeatedDrawingIds } from './checks.ts';
import { Anchor, Drawing, DrawingId, DrawingVisibility } from './drawing.ts';
import { DrawingStyle } from './style.ts';
import { LONG_TEXT_CHARS, MAX_POINTS } from './tool.ts';

/** A place in a market's set, 0 at the bottom, counting rows a newer version wrote. */
const Index = z.number().int().min(0);

const Anchors = z.array(Anchor).max(MAX_POINTS);
const Text = z.string().refine((text) => [...text].length <= LONG_TEXT_CHARS, {
  message: `A drawing's text is at most ${LONG_TEXT_CHARS} characters.`,
});

/**
 * One edit of a market's drawings, by the id of the drawing it names. Commands carry and name only
 * drawings this version reads: an `UnreadableDrawing` row is never edited, moved or removed.
 *
 * - `create`: inserts `drawing` at `index` (the end of the list for a new one). Undone by a
 *   `delete` of the same drawing and index.
 * - `duplicate`: a `create` of a copy of `source` under a new id, with its own anchors.
 * - `set_anchors`: the drawing moved whole or reshaped (a handle drag, the Coordinates tab):
 *   its anchors after and before.
 * - `restyle`: the whole style after and before (sparse, `{}` is every default), never a patch.
 *   Restyles arriving in a burst (a colour picker dragged) are one undo step.
 * - `retext`: the text after and before; `''` is none.
 * - `lock` and `hide`: the switch after and before.
 * - `set_visibility`: the timeframes it shows on, after and before; `{}` is every one.
 * - `reorder`: moved in the stacking order from one place to another (to the front is the last
 *   place).
 * - `delete`: removes `drawing`, which was at `index`. Undone by a `create` of the same.
 * - `delete_all`: removes every drawing of the market, each listed with its place in the set
 *   before, bottom first, so an undo puts each back there. Rows a newer version wrote stay.
 *
 * A command that changes nothing (a value already set, an id that is gone) is no edit.
 */
export const DrawingCommand = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('create'), drawing: Drawing, index: Index }),
  z.object({
    kind: z.literal('duplicate'),
    source: DrawingId,
    drawing: Drawing,
    index: Index,
  }),
  z.object({
    kind: z.literal('set_anchors'),
    id: DrawingId,
    anchors: Anchors,
    previous: Anchors,
  }),
  z.object({
    kind: z.literal('restyle'),
    id: DrawingId,
    style: DrawingStyle,
    previous: DrawingStyle,
  }),
  z.object({ kind: z.literal('retext'), id: DrawingId, text: Text, previous: Text }),
  z.object({ kind: z.literal('lock'), id: DrawingId, locked: z.boolean(), previous: z.boolean() }),
  z.object({ kind: z.literal('hide'), id: DrawingId, hidden: z.boolean(), previous: z.boolean() }),
  z.object({
    kind: z.literal('set_visibility'),
    id: DrawingId,
    visibility: DrawingVisibility,
    previous: DrawingVisibility,
  }),
  z.object({ kind: z.literal('reorder'), id: DrawingId, from: Index, to: Index }),
  z.object({ kind: z.literal('delete'), drawing: Drawing, index: Index }),
  z
    .object({
      kind: z.literal('delete_all'),
      removed: z.array(z.object({ drawing: Drawing, index: Index })).min(1),
    })
    .superRefine((command, ctx) => {
      refuseRepeatedDrawingIds(
        command.removed.map((entry) => entry.drawing.id),
        ctx,
        (index) => ['removed', index, 'drawing', 'id'],
      );
      command.removed.forEach((entry, position) => {
        const before = command.removed[position - 1];
        if (before !== undefined && entry.index <= before.index) {
          ctx.addIssue({
            code: 'custom',
            path: ['removed', position, 'index'],
            message: 'The removed drawings are listed bottom first, each at its own place.',
          });
        }
      });
    }),
]);
export type DrawingCommand = Known<z.infer<typeof DrawingCommand>>;

/**
 * The commands of one user action, applied in order and undone in reverse: one undo step. A
 * selection moved, locked, hidden, duplicated or deleted together is one batch of one command per
 * drawing.
 */
export const DrawingCommandBatch = z.array(DrawingCommand).min(1);
export type DrawingCommandBatch = Known<z.infer<typeof DrawingCommandBatch>>;
