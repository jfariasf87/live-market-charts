// Drawing commands as the drawing controller sends them: every kind, each carrying what it
// replaces, over v1 drawings.
import {
  type Anchor,
  type DrawingCommand,
  type DrawingCommandBatch,
  LONG_TEXT_CHARS,
} from '@md/protocol/drawing';
import * as fc from 'fast-check';
import {
  anchor,
  drawingId,
  drawingStyle,
  drawingText,
  drawingVisibility,
  v1Drawing,
} from './drawing.ts';

/** A place in a market's set. */
const index = fc.integer({ min: 0, max: 1_000 });
const anchors: fc.Arbitrary<Anchor[]> = fc.array(anchor(), { maxLength: 8 });

/**
 * Drawing commands (`DrawingCommand`) of every kind. A `delete_all` lists distinct drawings at
 * rising places. Every one parses with `DrawingCommand` unchanged.
 */
export function drawingCommand(): fc.Arbitrary<DrawingCommand> {
  return fc.oneof(
    fc.record({ kind: fc.constant('create'), drawing: v1Drawing(), index }),
    fc.record({ kind: fc.constant('duplicate'), source: drawingId(), drawing: v1Drawing(), index }),
    fc.record({ kind: fc.constant('set_anchors'), id: drawingId(), anchors, previous: anchors }),
    fc.record({
      kind: fc.constant('restyle'),
      id: drawingId(),
      style: drawingStyle(),
      previous: drawingStyle(),
    }),
    fc.record({
      kind: fc.constant('retext'),
      id: drawingId(),
      text: drawingText(LONG_TEXT_CHARS),
      previous: drawingText(LONG_TEXT_CHARS),
    }),
    fc.record({
      kind: fc.constant('lock'),
      id: drawingId(),
      locked: fc.boolean(),
      previous: fc.boolean(),
    }),
    fc.record({
      kind: fc.constant('hide'),
      id: drawingId(),
      hidden: fc.boolean(),
      previous: fc.boolean(),
    }),
    fc.record({
      kind: fc.constant('set_visibility'),
      id: drawingId(),
      visibility: drawingVisibility(),
      previous: drawingVisibility(),
    }),
    fc.record({ kind: fc.constant('reorder'), id: drawingId(), from: index, to: index }),
    fc.record({ kind: fc.constant('delete'), drawing: v1Drawing(), index }),
    fc
      .uniqueArray(v1Drawing(), { selector: (drawing) => drawing.id, minLength: 1, maxLength: 4 })
      .chain((drawings) =>
        fc
          .uniqueArray(index, { minLength: drawings.length, maxLength: drawings.length })
          .map((places) => {
            const rising = [...places].sort((a, b) => a - b);
            return {
              kind: 'delete_all' as const,
              removed: drawings.map((drawing, at) => ({ drawing, index: rising[at] ?? at })),
            };
          }),
      ),
  );
}

/** One user action's commands (`DrawingCommandBatch`): one to `maxLength` (default 4) of them. */
export function drawingCommandBatch(maxLength = 4): fc.Arbitrary<DrawingCommandBatch> {
  return fc.array(drawingCommand(), { minLength: 1, maxLength });
}
