// Ported from DegenView src/model/drawings/mod.rs (`DrawingCommand`, `apply_commands`, GPL-3.0-only).
// Applies `@md/protocol/drawing` commands and command batches to a market's `StoredDrawing[]`,
// computing the exact inverse for undo while never moving, editing or dropping unreadable rows.
import {
  type Drawing,
  type DrawingCommand,
  type DrawingCommandBatch,
  isReadableDrawing,
  type StoredDrawing,
} from '@md/protocol/drawing';
import { toolAnchorRule } from '../style/index.ts';
import { normalizeVisibility } from '../visibility/index.ts';
import { anchorsEqual, capDrawingText, findDrawingIndexById, hasDrawingId } from './list.ts';

/** Any `DrawingCommand` whose undo is itself a single `DrawingCommand` (every kind except `delete_all`). */
export type SingleInverseCommand = Exclude<DrawingCommand, { kind: 'delete_all' }>;

/**
 * The inverse produced by `applyCommand`.
 * - Every single-drawing command inverts to a single `DrawingCommand`.
 * - `delete_all` removes several drawings and no one command puts them back, so it inverts to a
 *   `DrawingCommandBatch` of `create`s, bottom first: applied in order, each lands at its old
 *   place because every row below it is already back.
 */
export type CommandInverse<C extends DrawingCommand = DrawingCommand> = C extends {
  kind: 'delete_all';
}
  ? DrawingCommandBatch
  : DrawingCommand;

/** Outcome of applying one `DrawingCommand` to a drawing list. */
export type ApplyCommandResult<C extends DrawingCommand = DrawingCommand> = {
  readonly drawings: StoredDrawing[];
  readonly inverse: CommandInverse<C>;
  readonly changed: boolean;
};

/** Outcome of applying a `DrawingCommandBatch` to a drawing list. */
export type ApplyBatchResult = {
  readonly drawings: StoredDrawing[];
  readonly inverse: DrawingCommandBatch;
  readonly changed: boolean;
};

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

/** Structural equality for plain JSON-like values (styles, visibilities, unknown fields). */
function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const objA = a as Record<string, unknown>;
    const objB = b as Record<string, unknown>;
    const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
    const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.hasOwn(objB, key) || !deepEqual(objA[key], objB[key])) return false;
    }
    return true;
  }
  return false;
}

function anchorListsEqual(
  a: readonly Drawing['anchors'][number][],
  b: readonly Drawing['anchors'][number][],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (!x || !y || !anchorsEqual(x, y) || !deepEqual(x, y)) return false;
  }
  return true;
}

function replaceAt(
  drawings: readonly StoredDrawing[],
  index: number,
  updated: StoredDrawing,
): StoredDrawing[] {
  return [...drawings.slice(0, index), updated, ...drawings.slice(index + 1)];
}

/**
 * Pure syntactic inversion of `command` from what it carries alone (without inspecting a list).
 * Mirrors `packages/protocol/src/drawing/command.test.ts`.
 */
export function invertCommand(command: SingleInverseCommand): DrawingCommand;
export function invertCommand(command: DrawingCommand): DrawingCommand | DrawingCommandBatch;
export function invertCommand(command: DrawingCommand): DrawingCommand | DrawingCommandBatch {
  switch (command.kind) {
    case 'create':
    case 'duplicate':
      return { kind: 'delete', drawing: command.drawing, index: command.index };
    case 'delete':
      return { kind: 'create', drawing: command.drawing, index: command.index };
    case 'delete_all':
      return command.removed.map(({ drawing, index }) => ({ kind: 'create', drawing, index }));
    case 'set_anchors':
      return { ...command, anchors: command.previous, previous: command.anchors };
    case 'restyle':
      return { ...command, style: command.previous, previous: command.style };
    case 'retext':
      return { ...command, text: command.previous, previous: command.text };
    case 'lock':
      return { ...command, locked: command.previous, previous: command.locked };
    case 'hide':
      return { ...command, hidden: command.previous, previous: command.hidden };
    case 'set_visibility':
      return { ...command, visibility: command.previous, previous: command.visibility };
    case 'reorder':
      return { ...command, from: command.to, to: command.from };
  }
}

/**
 * Applies one `DrawingCommand` to `drawings` and returns the new list, the exact inverse for undo,
 * and whether the list changed.
 *
 * Guarantees:
 * - Pure: never mutates `drawings` or any row inside it.
 * - Unreadable rows are never edited, moved, replaced or dropped; indices count every row.
 * - Applying the returned `inverse` (via `applyCommand` or `applyBatch`) to the returned
 *   `drawings` always reproduces the original list.
 */
export function applyCommand<C extends SingleInverseCommand>(
  drawings: readonly StoredDrawing[],
  command: C,
): ApplyCommandResult<C>;
export function applyCommand(
  drawings: readonly StoredDrawing[],
  command: Extract<DrawingCommand, { kind: 'delete_all' }>,
): ApplyCommandResult<Extract<DrawingCommand, { kind: 'delete_all' }>>;
export function applyCommand(
  drawings: readonly StoredDrawing[],
  command: DrawingCommand,
): ApplyCommandResult<DrawingCommand>;
export function applyCommand(
  drawings: readonly StoredDrawing[],
  command: DrawingCommand,
): ApplyCommandResult<DrawingCommand> {
  switch (command.kind) {
    case 'create':
    case 'duplicate': {
      if (!isReadableDrawing(command.drawing) || hasDrawingId(drawings, command.drawing.id)) {
        // Returning the same create command as inverse is a safe no-op when replayed.
        return {
          drawings: [...drawings],
          inverse: { kind: 'create', drawing: command.drawing, index: command.index },
          changed: false,
        };
      }
      const insertAt = clampInt(command.index, 0, drawings.length);
      const next = [...drawings.slice(0, insertAt), command.drawing, ...drawings.slice(insertAt)];
      return {
        drawings: next,
        inverse: { kind: 'delete', drawing: command.drawing, index: insertAt },
        changed: true,
      };
    }

    case 'set_anchors': {
      const index = findDrawingIndexById(drawings, command.id);
      if (index === -1) {
        return {
          drawings: [...drawings],
          inverse: {
            kind: 'set_anchors',
            id: command.id,
            anchors: command.previous,
            previous: command.anchors,
          },
          changed: false,
        };
      }
      const current = drawings[index] as Drawing;
      const rule = toolAnchorRule(current.tool);
      const count = command.anchors.length;
      // A command a step behind (or for another drawing) can carry a count this tool cannot
      // hold. Applying it would write a row the protocol refuses, and then the whole market's set
      // would no longer read back, so it is no edit.
      if (
        count < rule.min ||
        count > rule.max ||
        anchorListsEqual(current.anchors, command.anchors)
      ) {
        return {
          drawings: [...drawings],
          inverse: {
            kind: 'set_anchors',
            id: command.id,
            anchors: current.anchors,
            previous: current.anchors,
          },
          changed: false,
        };
      }
      const nextAnchors = command.anchors.map((anchor) => ({ ...anchor }));
      const updated: Drawing = { ...current, anchors: nextAnchors };
      return {
        drawings: replaceAt(drawings, index, updated),
        inverse: {
          kind: 'set_anchors',
          id: command.id,
          anchors: current.anchors,
          previous: nextAnchors,
        },
        changed: true,
      };
    }

    case 'restyle': {
      const index = findDrawingIndexById(drawings, command.id);
      if (index === -1) {
        return {
          drawings: [...drawings],
          inverse: {
            kind: 'restyle',
            id: command.id,
            style: command.previous,
            previous: command.style,
          },
          changed: false,
        };
      }
      const current = drawings[index] as Drawing;
      const currentStyle = current.style ?? {};
      if (deepEqual(currentStyle, command.style)) {
        return {
          drawings: [...drawings],
          inverse: {
            kind: 'restyle',
            id: command.id,
            style: currentStyle,
            previous: currentStyle,
          },
          changed: false,
        };
      }
      let updated: Drawing;
      if (Object.keys(command.style).length === 0) {
        const { style: _removed, ...rest } = current;
        updated = rest as Drawing;
      } else {
        updated = { ...current, style: command.style };
      }
      return {
        drawings: replaceAt(drawings, index, updated),
        inverse: {
          kind: 'restyle',
          id: command.id,
          style: currentStyle,
          previous: command.style,
        },
        changed: true,
      };
    }

    case 'retext': {
      const index = findDrawingIndexById(drawings, command.id);
      if (index === -1) {
        return {
          drawings: [...drawings],
          inverse: {
            kind: 'retext',
            id: command.id,
            text: command.previous,
            previous: command.text,
          },
          changed: false,
        };
      }
      const current = drawings[index] as Drawing;
      const currentText = current.text ?? '';
      const nextText = capDrawingText(current.tool, command.text);
      if (currentText === nextText) {
        return {
          drawings: [...drawings],
          inverse: {
            kind: 'retext',
            id: command.id,
            text: currentText,
            previous: currentText,
          },
          changed: false,
        };
      }
      let updated: Drawing;
      if (nextText === '') {
        const { text: _removed, ...rest } = current;
        updated = rest as Drawing;
      } else {
        updated = { ...current, text: nextText };
      }
      return {
        drawings: replaceAt(drawings, index, updated),
        inverse: {
          kind: 'retext',
          id: command.id,
          text: currentText,
          previous: nextText,
        },
        changed: true,
      };
    }

    case 'lock': {
      const index = findDrawingIndexById(drawings, command.id);
      if (index === -1) {
        return {
          drawings: [...drawings],
          inverse: {
            kind: 'lock',
            id: command.id,
            locked: command.previous,
            previous: command.locked,
          },
          changed: false,
        };
      }
      const current = drawings[index] as Drawing;
      const currentLocked = current.locked ?? false;
      if (currentLocked === command.locked) {
        return {
          drawings: [...drawings],
          inverse: {
            kind: 'lock',
            id: command.id,
            locked: currentLocked,
            previous: currentLocked,
          },
          changed: false,
        };
      }
      let updated: Drawing;
      if (!command.locked) {
        const { locked: _removed, ...rest } = current;
        updated = rest as Drawing;
      } else {
        updated = { ...current, locked: true };
      }
      return {
        drawings: replaceAt(drawings, index, updated),
        inverse: {
          kind: 'lock',
          id: command.id,
          locked: currentLocked,
          previous: command.locked,
        },
        changed: true,
      };
    }

    case 'hide': {
      const index = findDrawingIndexById(drawings, command.id);
      if (index === -1) {
        return {
          drawings: [...drawings],
          inverse: {
            kind: 'hide',
            id: command.id,
            hidden: command.previous,
            previous: command.hidden,
          },
          changed: false,
        };
      }
      const current = drawings[index] as Drawing;
      const currentHidden = current.hidden ?? false;
      if (currentHidden === command.hidden) {
        return {
          drawings: [...drawings],
          inverse: {
            kind: 'hide',
            id: command.id,
            hidden: currentHidden,
            previous: currentHidden,
          },
          changed: false,
        };
      }
      let updated: Drawing;
      if (!command.hidden) {
        const { hidden: _removed, ...rest } = current;
        updated = rest as Drawing;
      } else {
        updated = { ...current, hidden: true };
      }
      return {
        drawings: replaceAt(drawings, index, updated),
        inverse: {
          kind: 'hide',
          id: command.id,
          hidden: currentHidden,
          previous: command.hidden,
        },
        changed: true,
      };
    }

    case 'set_visibility': {
      const index = findDrawingIndexById(drawings, command.id);
      if (index === -1) {
        return {
          drawings: [...drawings],
          inverse: {
            kind: 'set_visibility',
            id: command.id,
            visibility: command.previous,
            previous: command.visibility,
          },
          changed: false,
        };
      }
      const current = drawings[index] as Drawing;
      const currentVis = current.visibility ?? {};
      const nextVis = normalizeVisibility(command.visibility);
      // Compared in canonical form: `{ hours: true }` and `{}` are the same timeframes, so
      // rewriting one as the other is no edit.
      if (deepEqual(normalizeVisibility(currentVis), nextVis)) {
        return {
          drawings: [...drawings],
          inverse: {
            kind: 'set_visibility',
            id: command.id,
            visibility: currentVis,
            previous: currentVis,
          },
          changed: false,
        };
      }
      let updated: Drawing;
      if (Object.keys(nextVis).length === 0) {
        const { visibility: _removed, ...rest } = current;
        updated = rest as Drawing;
      } else {
        updated = { ...current, visibility: nextVis };
      }
      return {
        drawings: replaceAt(drawings, index, updated),
        inverse: {
          kind: 'set_visibility',
          id: command.id,
          visibility: currentVis,
          previous: nextVis,
        },
        changed: true,
      };
    }

    case 'reorder': {
      const actualFrom = findDrawingIndexById(drawings, command.id);
      if (actualFrom === -1) {
        return {
          drawings: [...drawings],
          inverse: { kind: 'reorder', id: command.id, from: command.from, to: command.from },
          changed: false,
        };
      }
      const actualTo = clampInt(command.to, 0, drawings.length - 1);
      if (actualTo === actualFrom) {
        return {
          drawings: [...drawings],
          inverse: { kind: 'reorder', id: command.id, from: actualFrom, to: actualFrom },
          changed: false,
        };
      }
      const next = [...drawings];
      const [moved] = next.splice(actualFrom, 1);
      if (!moved) {
        return {
          drawings: [...drawings],
          inverse: { kind: 'reorder', id: command.id, from: actualFrom, to: actualFrom },
          changed: false,
        };
      }
      next.splice(actualTo, 0, moved);
      return {
        drawings: next,
        inverse: { kind: 'reorder', id: command.id, from: actualTo, to: actualFrom },
        changed: true,
      };
    }

    case 'delete': {
      const actualIndex = findDrawingIndexById(drawings, command.drawing.id);
      if (actualIndex === -1) {
        return {
          drawings: [...drawings],
          inverse: { kind: 'delete', drawing: command.drawing, index: command.index },
          changed: false,
        };
      }
      const removed = drawings[actualIndex] as Drawing;
      const next = [...drawings.slice(0, actualIndex), ...drawings.slice(actualIndex + 1)];
      return {
        drawings: next,
        inverse: { kind: 'create', drawing: removed, index: actualIndex },
        changed: true,
      };
    }

    case 'delete_all': {
      const kept: StoredDrawing[] = [];
      const removed: Array<{ drawing: Drawing; index: number }> = [];
      for (let i = 0; i < drawings.length; i += 1) {
        const row = drawings[i];
        if (!row) continue;
        if (isReadableDrawing(row)) {
          removed.push({ drawing: row, index: i });
        } else {
          kept.push(row);
        }
      }
      if (removed.length === 0) {
        // Like every other no-op, its inverse is a command that is a no-op here too, so the
        // inverse is always a valid (non-empty) `DrawingCommandBatch`.
        return { drawings: [...drawings], inverse: [command], changed: false };
      }
      const inverse: DrawingCommandBatch = removed.map(({ drawing, index }) => ({
        kind: 'create',
        drawing,
        index,
      }));
      return {
        drawings: kept,
        inverse,
        changed: true,
      };
    }
  }
}

/**
 * Applies a batch of commands in order and returns the resulting list, the inverse batch and
 * whether any command changed the list.
 *
 * The inverse holds the inverses of the commands that changed something, last first, so undoing
 * replays each edit in reverse (a `delete_all`'s creates stay bottom first). A no-op's inverse is
 * left out: replayed later, after another action changed that drawing, it would revert that
 * action. When nothing changed, the inverse is the no-ops' own inverses, which change nothing
 * either, so `inverse` is a valid `DrawingCommandBatch` for every non-empty batch.
 */
export function applyBatch(
  drawings: readonly StoredDrawing[],
  batch: DrawingCommandBatch,
): ApplyBatchResult {
  let current: StoredDrawing[] = [...drawings];
  const changedInverses: DrawingCommand[][] = [];
  const noOpInverses: DrawingCommand[][] = [];

  for (const command of batch) {
    const step = applyCommand(current, command);
    const inverse = Array.isArray(step.inverse) ? step.inverse : [step.inverse];
    if (step.changed) {
      current = step.drawings;
      changedInverses.push(inverse);
    } else {
      noOpInverses.push(inverse);
    }
  }

  const changed = changedInverses.length > 0;
  const inverse = (changed ? changedInverses : noOpInverses).reverse().flat();
  return { drawings: current, inverse, changed };
}
