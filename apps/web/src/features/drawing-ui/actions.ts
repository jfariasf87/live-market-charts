// Ported from DegenView src/ui/drawing/layer/menu.rs (`Action`, `run`, `nearest_segment`,
// `vertex_kind`, `is_price_line`), src/ui/drawing/layer/edit.rs (`duplicate`, `DUPLICATE_OFFSET`,
// `with_inserted_vertex`, `without_vertex`) and src/workspace/drawing/mod.rs (`set_all_locked`,
// `drawing_lock_state`, `confirm_drawings_removal`) (GPL-3.0-only).
// What the toolbar, the menu and the rail do to drawings, as commands: each action is one batch,
// one undo step, or nothing when it would change nothing. None of it edits a drawing itself; the
// session applies the batch.
import type { Point } from '@md/chart/api';
import { distanceToSegment } from '@md/core/drawing/geometry';
import { reorderTargetIndex } from '@md/core/drawing/model';
import { toolAnchorRule } from '@md/core/drawing/style';
import type { ToolContext } from '@md/drawings/api';
import { translated } from '@md/drawings/framework';
import {
  type Anchor,
  type Drawing,
  type DrawingCommand,
  type DrawingCommandBatch,
  type DrawingId,
  type DrawingStyle,
  type DrawingToolId,
  isReadableDrawing,
  MAX_POINTS,
  type StoredDrawing,
} from '@md/protocol/drawing';
import { en, type Messages } from '../../i18n/index.ts';

/** How far (px) a duplicate sits from its original on screen (`DUPLICATE_OFFSET`). */
export const DUPLICATE_OFFSET: Point = { x: 16, y: 16 };

/** A step past any stack: Bring to front and Send to back move this far and are clamped. */
const TO_EXTREME = 1_000_000;

/** A copied style and the tool it came from: it pastes onto that tool only. */
export interface StyleClipboard {
  readonly tool: DrawingToolId;
  readonly style: DrawingStyle;
}

/** The ways a selection moves in the stacking order. */
export const STACK_MOVES = ['forward', 'backward', 'to_front', 'to_back'] as const;
export type StackMove = (typeof STACK_MOVES)[number];

/** The batch of `commands`, or `null` when there are none. */
function batchOf(commands: readonly DrawingCommand[]): DrawingCommandBatch | null {
  return commands.length === 0 ? null : (commands as DrawingCommandBatch);
}

/** The readable drawings of `list` named by `ids`, bottom first. */
export function targetsOf(list: readonly StoredDrawing[], ids: readonly DrawingId[]): Drawing[] {
  const wanted = new Set(ids);
  return list.filter((row): row is Drawing => isReadableDrawing(row) && wanted.has(row.id));
}

/**
 * Copies of the targets under new ids, moved by `DUPLICATE_OFFSET` on screen and unlocked,
 * appended above everything (`duplicate`). The copies are what is selected next.
 */
export function duplicateCommands(
  list: readonly StoredDrawing[],
  ids: readonly DrawingId[],
  newId: () => DrawingId,
  ctx: ToolContext,
): { readonly batch: DrawingCommandBatch | null; readonly created: readonly DrawingId[] } {
  const commands: DrawingCommand[] = [];
  const created: DrawingId[] = [];
  for (const drawing of targetsOf(list, ids)) {
    const { locked: _locked, ...rest } = drawing;
    const copy: Drawing = {
      ...rest,
      id: newId(),
      anchors: translated(drawing.anchors, DUPLICATE_OFFSET, ctx),
    };
    commands.push({
      kind: 'duplicate',
      source: drawing.id,
      drawing: copy,
      index: list.length + commands.length,
    });
    created.push(copy.id);
  }
  return { batch: batchOf(commands), created };
}

/** Locks the targets, or unlocks them all when every one is locked (`ToggleLock`). */
export function lockCommands(
  list: readonly StoredDrawing[],
  ids: readonly DrawingId[],
): DrawingCommandBatch | null {
  const targets = targetsOf(list, ids);
  const lock = !targets.every((drawing) => drawing.locked === true);
  return batchOf(
    targets
      .filter((drawing) => (drawing.locked === true) !== lock)
      .map((drawing) => ({ kind: 'lock', id: drawing.id, locked: lock, previous: !lock })),
  );
}

/** Hides the targets (`Hide`): kept, and shown again by the Object tree or an undo. */
export function hideCommands(
  list: readonly StoredDrawing[],
  ids: readonly DrawingId[],
): DrawingCommandBatch | null {
  return batchOf(
    targetsOf(list, ids)
      .filter((drawing) => drawing.hidden !== true)
      .map((drawing) => ({ kind: 'hide', id: drawing.id, hidden: true, previous: false })),
  );
}

/** Deletes of the unlocked targets, topmost first, so each command's index holds when applied. */
export function deleteCommands(
  list: readonly StoredDrawing[],
  ids: readonly DrawingId[],
): DrawingCommandBatch | null {
  const wanted = new Set(ids);
  const commands: DrawingCommand[] = [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const row = list[index];
    if (row !== undefined && isReadableDrawing(row) && wanted.has(row.id) && row.locked !== true) {
      commands.push({ kind: 'delete', drawing: row, index });
    }
  }
  return batchOf(commands);
}

/**
 * Moves the targets in the stacking order. A group keeps its own order among itself: its top
 * member goes first when moving forward by a step or to the back, its bottom one otherwise.
 * Each command is computed on the list the ones before it left.
 */
export function reorderCommands(
  list: readonly StoredDrawing[],
  ids: readonly DrawingId[],
  move: StackMove,
): DrawingCommandBatch | null {
  const step = {
    forward: 1,
    backward: -1,
    to_front: TO_EXTREME,
    to_back: -TO_EXTREME,
  }[move];
  const ordered = targetsOf(list, ids).map((drawing) => drawing.id);
  if (move === 'forward' || move === 'to_back') ordered.reverse();
  let current = [...list];
  const commands: DrawingCommand[] = [];
  for (const id of ordered) {
    const target = reorderTargetIndex(current, id, step);
    if (target === undefined || target.from === target.to) continue;
    commands.push({ kind: 'reorder', id, from: target.from, to: target.to });
    const next = [...current];
    const [moved] = next.splice(target.from, 1);
    if (moved !== undefined) next.splice(target.to, 0, moved);
    current = next;
  }
  return batchOf(commands);
}

/** The one target's style and tool (`CopyStyle`); `null` for more than one, or none. */
export function copiedStyle(
  list: readonly StoredDrawing[],
  ids: readonly DrawingId[],
): StyleClipboard | null {
  const targets = targetsOf(list, ids);
  const [only] = targets;
  return targets.length === 1 && only !== undefined
    ? { tool: only.tool, style: only.style ?? {} }
    : null;
}

/** Whether the clipboard's style may be pasted on every target: all of its tool, one unlocked. */
export function canPasteStyle(
  list: readonly StoredDrawing[],
  ids: readonly DrawingId[],
  clipboard: StyleClipboard | null,
): boolean {
  const targets = targetsOf(list, ids);
  return (
    clipboard !== null &&
    targets.length > 0 &&
    targets.every((drawing) => drawing.tool === clipboard.tool) &&
    targets.some((drawing) => drawing.locked !== true)
  );
}

/** The clipboard's style on the unlocked targets of its tool (`PasteStyle`), one batch. */
export function pasteStyleCommands(
  list: readonly StoredDrawing[],
  ids: readonly DrawingId[],
  clipboard: StyleClipboard,
): DrawingCommandBatch | null {
  return batchOf(
    targetsOf(list, ids)
      .filter((drawing) => drawing.locked !== true && drawing.tool === clipboard.tool)
      .map((drawing) => restyleCommand(drawing, clipboard.style))
      .filter((command): command is DrawingCommand => command !== null),
  );
}

/** A restyle of `drawing` to `style` (sparse), or `null` when it already has it. */
export function restyleCommand(drawing: Drawing, style: DrawingStyle): DrawingCommand | null {
  const previous = drawing.style ?? {};
  if (JSON.stringify(previous) === JSON.stringify(style)) return null;
  return { kind: 'restyle', id: drawing.id, style, previous };
}

/**
 * The vertex limits of a drawing whose vertices the menu adds and removes (`vertex_kind`): the
 * fewest it keeps and how many it has; `null` for a drawing of fixed anchors. In this build only a
 * path has any.
 */
export function vertexKind(
  drawing: Drawing,
): { readonly minimum: number; readonly count: number } | null {
  if (drawing.tool !== 'path') return null;
  return { minimum: toolAnchorRule(drawing.tool).min, count: drawing.anchors.length };
}

/**
 * `drawing` with `at` inserted after vertex `segment` (`with_inserted_vertex`); `null` when it
 * takes no vertices, is full, or has no such segment.
 */
export function withInsertedVertex(drawing: Drawing, segment: number, at: Anchor): Drawing | null {
  const kind = vertexKind(drawing);
  if (kind === null || kind.count >= MAX_POINTS || segment < 0 || segment >= kind.count) {
    return null;
  }
  const anchors = [...drawing.anchors];
  anchors.splice(segment + 1, 0, at);
  return { ...drawing, anchors };
}

/** `drawing` without vertex `index` (`without_vertex`); `null` when it would keep too few. */
export function withoutVertex(drawing: Drawing, index: number): Drawing | null {
  const kind = vertexKind(drawing);
  if (kind === null || kind.count <= kind.minimum || index < 0 || index >= kind.count) return null;
  return { ...drawing, anchors: drawing.anchors.filter((_, at) => at !== index) };
}

/** The anchors of `changed` in place of `drawing`'s, as a command; `null` when there is none. */
export function setAnchorsCommand(
  drawing: Drawing,
  changed: Drawing | null,
): DrawingCommand | null {
  if (changed === null) return null;
  return {
    kind: 'set_anchors',
    id: drawing.id,
    anchors: changed.anchors,
    previous: drawing.anchors,
  };
}

/**
 * The segment of a polyline (or closed loop) nearest `point`, by the vertex it starts at
 * (`nearest_segment`); `null` with no segment.
 */
export function nearestSegment(
  path: readonly Point[],
  closed: boolean,
  point: Point,
): number | null {
  const count = path.length;
  const segments = closed ? count : Math.max(count - 1, 0);
  let best: number | null = null;
  let nearest = Number.POSITIVE_INFINITY;
  for (let index = 0; index < segments; index += 1) {
    const a = path[index];
    const b = path[(index + 1) % count];
    if (a === undefined || b === undefined) continue;
    const away = distanceToSegment(point, a, b);
    if (away < nearest) {
      nearest = away;
      best = index;
    }
  }
  return best;
}

/** Whether a drawing marks one price that does not change with time (`is_price_line`). */
export function isPriceLine(drawing: Drawing): boolean {
  return (
    drawing.tool === 'horizontal_line' ||
    drawing.tool === 'horizontal_ray' ||
    drawing.tool === 'crossline'
  );
}

/**
 * Whether the market has a drawing to lock, and whether every one is locked
 * (`drawing_lock_state`): the rail's lock tile reads it.
 */
export function lockState(list: readonly StoredDrawing[]): {
  readonly any: boolean;
  readonly allLocked: boolean;
} {
  const drawings = list.filter(isReadableDrawing);
  const any = drawings.length > 0;
  return { any, allLocked: any && drawings.every((drawing) => drawing.locked === true) };
}

/** Locks or unlocks every drawing of the market (`set_all_locked`): one step, or none. */
export function lockAllCommands(
  list: readonly StoredDrawing[],
  locked: boolean,
): DrawingCommandBatch | null {
  return batchOf(
    list
      .filter((row): row is Drawing => isReadableDrawing(row) && (row.locked === true) !== locked)
      .map((drawing) => ({ kind: 'lock', id: drawing.id, locked, previous: !locked })),
  );
}

/**
 * Removes every drawing of the market ("Remove all drawings"), each listed with its place so an
 * undo puts it back; rows a newer version wrote stay. `null` when there is none.
 */
export function removeAllCommands(list: readonly StoredDrawing[]): DrawingCommandBatch | null {
  const removed = list.flatMap((row, index) =>
    isReadableDrawing(row) ? [{ drawing: row, index }] : [],
  );
  return removed.length === 0 ? null : [{ kind: 'delete_all', removed }];
}

/** What "Remove all drawings" asks before it removes `count` of them (`confirm_drawings_removal`). */
export function removeAllMessage(count: number, messages: Messages = en): string {
  return messages.drawing.removeAllMessage(count);
}
