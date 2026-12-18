import {
  type Anchor,
  type Drawing,
  DrawingCommand,
  DrawingCommandBatch,
  type DrawingStyle,
  type DrawingVisibility,
  isReadableDrawing,
  StoredDrawing,
  type UnreadableDrawing,
  VISIBILITY_ROWS,
} from '@md/protocol/drawing';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { applyBatch, applyCommand, invertCommand } from './index.ts';

const T0 = 1_700_000_000_000;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

// Fields a newer version wrote: every edit and every undo must carry them through.
const arbFuture = fc.option(fc.record({ tag: fc.constantFrom('a', 'b'), n: fc.nat(9) }), {
  nil: undefined,
});

const arbAnchor: fc.Arbitrary<Anchor> = fc
  .record({
    time: fc.integer({ min: 0, max: 1_000_000 }).map((n) => T0 + n * 60_000),
    price: fc.double({ min: 1, max: 100_000, noNaN: true, noDefaultInfinity: true }),
    future: arbFuture,
  })
  .map(({ time, price, future }) =>
    future === undefined ? { time, price } : ({ time, price, future } as Anchor),
  );

const arbSparseStyle: fc.Arbitrary<DrawingStyle> = fc.oneof(
  fc.constant({}),
  fc.record({
    stroke: fc.record({
      color: fc.constantFrom(0x2962ffff, 0x0a84ffff, 0xf23645ff, 0x089981ff),
      width: fc.constantFrom(1, 1.5, 2, 4),
    }),
  }),
  fc.record({
    extendRight: fc.constant(true),
    fill: fc.record({ enabled: fc.constant(true), color: fc.constant(0x9c27b033) }),
  }),
  fc
    .record({ glow: fc.nat(4), halo: fc.record({ tag: fc.constantFrom('a', 'b') }) })
    .map(({ glow, halo }) => ({ stroke: { width: 3, glow }, halo }) as DrawingStyle),
);

const arbVisibility: fc.Arbitrary<DrawingVisibility> = fc
  .subarray([...VISIBILITY_ROWS], { minLength: 0, maxLength: VISIBILITY_ROWS.length - 1 })
  .map((hiddenRows) => {
    const out: DrawingVisibility = {};
    for (const row of hiddenRows) {
      out[row] = false;
    }
    return out;
  });

const arbReadableDrawing = (id: string): fc.Arbitrary<Drawing> =>
  fc
    .record({
      a: arbAnchor,
      b: arbAnchor,
      style: arbSparseStyle,
      text: fc.constantFrom('', 'support', 'resistance', 'breakout 📈'),
      locked: fc.boolean(),
      hidden: fc.boolean(),
      visibility: arbVisibility,
      future: arbFuture,
    })
    .map(({ a, b, style, text, locked, hidden, visibility, future }) => {
      const drawing: Drawing = {
        id,
        tool: 'trend_line',
        anchors: [a, b],
      };
      if (future !== undefined) (drawing as Record<string, unknown>).future = future;
      if (Object.keys(style).length > 0) drawing.style = style;
      if (text !== '') drawing.text = text;
      if (locked) drawing.locked = true;
      if (hidden) drawing.hidden = true;
      if (Object.keys(visibility).length > 0) drawing.visibility = visibility;
      return drawing;
    });

const arbUnreadableRow = (id: string): fc.Arbitrary<UnreadableDrawing> =>
  fc.record({
    id: fc.constant(id),
    tool: fc.constantFrom('wolfe_wave', 'future_hologram', 'quantum_channel'),
    since: fc.integer({ min: 3, max: 9 }),
    payload: fc.record({
      tag: fc.constantFrom('a', 'b', 'c'),
      weight: fc.integer({ min: 1, max: 10 }),
    }),
  }) as fc.Arbitrary<UnreadableDrawing>;

const arbStoredList: fc.Arbitrary<StoredDrawing[]> = fc
  .array(fc.boolean(), { minLength: 0, maxLength: 10 })
  .chain((flags) =>
    fc.tuple(
      ...flags.map((readable, i) =>
        readable ? arbReadableDrawing(`r-${i}`) : arbUnreadableRow(`u-${i}`),
      ),
    ),
  ) as fc.Arbitrary<StoredDrawing[]>;

function arbCommandFor(
  list: readonly StoredDrawing[],
  nextId: string,
): fc.Arbitrary<DrawingCommand> {
  const readableIndices = list
    .map((row, index) => (isReadableDrawing(row) ? index : -1))
    .filter((i) => i !== -1);

  const createCmd: fc.Arbitrary<DrawingCommand> = fc
    .tuple(arbReadableDrawing(nextId), fc.integer({ min: 0, max: list.length }))
    .map(([drawing, index]) => ({ kind: 'create', drawing, index }));

  if (readableIndices.length === 0) {
    return createCmd;
  }

  const pickReadable = fc.constantFrom(...readableIndices).map((index) => ({
    index,
    drawing: list[index] as Drawing,
  }));

  const duplicateCmd: fc.Arbitrary<DrawingCommand> = fc
    .tuple(pickReadable, arbReadableDrawing(nextId), fc.integer({ min: 0, max: list.length }))
    .map(([{ drawing: source }, drawing, index]) => ({
      kind: 'duplicate',
      source: source.id,
      drawing,
      index,
    }));

  const setAnchorsCmd: fc.Arbitrary<DrawingCommand> = fc
    .tuple(pickReadable, arbAnchor, arbAnchor)
    .map(([{ drawing }, a, b]) => ({
      kind: 'set_anchors',
      id: drawing.id,
      anchors: [a, b],
      previous: drawing.anchors,
    }));

  const restyleCmd: fc.Arbitrary<DrawingCommand> = fc
    .tuple(pickReadable, arbSparseStyle)
    .map(([{ drawing }, style]) => ({
      kind: 'restyle',
      id: drawing.id,
      style,
      previous: drawing.style ?? {},
    }));

  const retextCmd: fc.Arbitrary<DrawingCommand> = fc
    .tuple(pickReadable, fc.constantFrom('', 'hello', 'updated label'))
    .map(([{ drawing }, text]) => ({
      kind: 'retext',
      id: drawing.id,
      text,
      previous: drawing.text ?? '',
    }));

  const lockCmd: fc.Arbitrary<DrawingCommand> = fc
    .tuple(pickReadable, fc.boolean())
    .map(([{ drawing }, locked]) => ({
      kind: 'lock',
      id: drawing.id,
      locked,
      previous: drawing.locked ?? false,
    }));

  const hideCmd: fc.Arbitrary<DrawingCommand> = fc
    .tuple(pickReadable, fc.boolean())
    .map(([{ drawing }, hidden]) => ({
      kind: 'hide',
      id: drawing.id,
      hidden,
      previous: drawing.hidden ?? false,
    }));

  const visibilityCmd: fc.Arbitrary<DrawingCommand> = fc
    .tuple(pickReadable, arbVisibility)
    .map(([{ drawing }, visibility]) => ({
      kind: 'set_visibility',
      id: drawing.id,
      visibility,
      previous: drawing.visibility ?? {},
    }));

  const reorderCmd: fc.Arbitrary<DrawingCommand> = fc
    .tuple(pickReadable, fc.integer({ min: 0, max: list.length - 1 }))
    .map(([{ drawing, index }, to]) => ({
      kind: 'reorder',
      id: drawing.id,
      from: index,
      to,
    }));

  const deleteCmd: fc.Arbitrary<DrawingCommand> = pickReadable.map(({ drawing, index }) => ({
    kind: 'delete',
    drawing,
    index,
  }));

  const deleteAllCmd: fc.Arbitrary<DrawingCommand> = fc.constant({
    kind: 'delete_all',
    removed: readableIndices.map((index) => ({
      drawing: list[index] as Drawing,
      index,
    })),
  });

  return fc.oneof(
    createCmd,
    duplicateCmd,
    setAnchorsCmd,
    restyleCmd,
    retextCmd,
    lockCmd,
    hideCmd,
    visibilityCmd,
    reorderCmd,
    deleteCmd,
    deleteAllCmd,
  );
}

/**
 * Commands that no longer match the list, as a client a step behind sends them: ids of
 * unreadable rows or of drawings that are gone, places past the end, `previous` values and
 * deleted drawings that are not what the list holds, and anchor counts the tool cannot take.
 */
function arbStaleCommandFor(
  list: readonly StoredDrawing[],
  nextId: string,
): fc.Arbitrary<DrawingCommand> {
  const arbId = fc.constantFrom(...list.map((row) => row.id), 'gone');
  const arbIndex = fc.integer({ min: 0, max: list.length + 2 });
  const arbAnchors = fc.array(arbAnchor, { minLength: 1, maxLength: 3 });
  const arbText = fc.constantFrom('', 'stale', 'x'.repeat(600));
  return fc.oneof(
    fc
      .tuple(arbReadableDrawing(nextId), arbId, arbIndex)
      .chain(([fresh, id, index]) =>
        fc.constantFrom<DrawingCommand>(
          { kind: 'create', drawing: fresh, index },
          { kind: 'create', drawing: { ...fresh, id }, index },
          { kind: 'duplicate', source: id, drawing: { ...fresh, id }, index },
          { kind: 'delete', drawing: { ...fresh, id }, index },
        ),
      ),
    fc.tuple(arbId, arbAnchors, arbAnchors).map(
      ([id, anchors, previous]): DrawingCommand => ({
        kind: 'set_anchors',
        id,
        anchors,
        previous,
      }),
    ),
    fc
      .tuple(arbId, arbSparseStyle, arbSparseStyle)
      .map(([id, style, previous]): DrawingCommand => ({ kind: 'restyle', id, style, previous })),
    fc
      .tuple(arbId, arbText, arbText)
      .map(([id, text, previous]): DrawingCommand => ({ kind: 'retext', id, text, previous })),
    fc
      .tuple(arbId, fc.boolean(), fc.boolean())
      .map(([id, locked, previous]): DrawingCommand => ({ kind: 'lock', id, locked, previous })),
    fc
      .tuple(arbId, fc.boolean(), fc.boolean())
      .map(([id, hidden, previous]): DrawingCommand => ({ kind: 'hide', id, hidden, previous })),
    fc.tuple(arbId, arbVisibility, arbVisibility).map(
      ([id, visibility, previous]): DrawingCommand => ({
        kind: 'set_visibility',
        id,
        visibility,
        previous,
      }),
    ),
    fc
      .tuple(arbId, arbIndex, arbIndex)
      .map(([id, from, to]): DrawingCommand => ({ kind: 'reorder', id, from, to })),
    arbReadableDrawing('gone').map(
      (drawing): DrawingCommand => ({ kind: 'delete_all', removed: [{ drawing, index: 0 }] }),
    ),
  );
}

/** A command that matches the list, or one that is stale. */
function arbAnyCommandFor(
  list: readonly StoredDrawing[],
  nextId: string,
): fc.Arbitrary<DrawingCommand> {
  return fc.oneof(arbCommandFor(list, nextId), arbStaleCommandFor(list, nextId));
}

/** The id of the row a command edits or adds, to tell whether it names an unreadable row. */
function namedId(command: DrawingCommand): string | undefined {
  switch (command.kind) {
    case 'create':
    case 'duplicate':
    case 'delete':
      return command.drawing.id;
    case 'delete_all':
      return undefined;
    default:
      return command.id;
  }
}

/** Every row is one the protocol reads back, and no id is repeated. */
function expectValidSet(drawings: readonly StoredDrawing[]): void {
  for (const row of drawings) {
    expect(StoredDrawing.safeParse(row).success, JSON.stringify(row)).toBe(true);
  }
  expect(new Set(drawings.map((row) => row.id)).size).toBe(drawings.length);
}

function undoOf(list: readonly StoredDrawing[], command: DrawingCommand): StoredDrawing[] {
  const applied = applyCommand(list, command);
  const inv = applied.inverse;
  return Array.isArray(inv)
    ? applyBatch(applied.drawings, inv).drawings
    : applyCommand(applied.drawings, inv).drawings;
}

describe('drawing/model commands, undo property & unreadable preservation', () => {
  it('undo property: apply(apply(list, c).inverse) returns the original list for random commands', () => {
    fc.assert(
      fc.property(
        arbStoredList.chain((list) =>
          arbAnyCommandFor(list, 'fresh-1').map((command) => ({ list, command })),
        ),
        ({ list, command }) => {
          const snapshot = clone(list);
          const applied = applyCommand(list, command);
          // The result is a set the store can write, and the inverse is a command (a batch for
          // `delete_all`) the protocol accepts, so it can be sent and kept as it is.
          expectValidSet(applied.drawings);
          const schema = Array.isArray(applied.inverse) ? DrawingCommandBatch : DrawingCommand;
          expect(schema.safeParse(applied.inverse).success).toBe(true);
          if (!applied.changed) expect(applied.drawings).toEqual(snapshot);
          const restored = undoOf(list, command);
          expect(restored).toEqual(snapshot);
          // Input list is never mutated.
          expect(list).toEqual(snapshot);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('unreadable rows keep their content and order under random commands, and naming one is no edit', () => {
    fc.assert(
      fc.property(
        arbStoredList.chain((list) =>
          arbAnyCommandFor(list, 'fresh-1').map((command) => ({ list, command })),
        ),
        ({ list, command }) => {
          const unreadable = list.filter((row) => !isReadableDrawing(row));
          const applied = applyCommand(list, command);
          expect(applied.drawings.filter((row) => !isReadableDrawing(row))).toEqual(unreadable);
          const id = namedId(command);
          if (id !== undefined && unreadable.some((row) => row.id === id)) {
            expect(applied.changed).toBe(false);
            expect(applied.drawings).toEqual(list);
          }
          // An edit in place moves nothing: every row keeps its index.
          if (!['create', 'duplicate', 'delete', 'delete_all', 'reorder'].includes(command.kind)) {
            expect(applied.drawings.map((row) => row.id)).toEqual(list.map((row) => row.id));
          }
        },
      ),
      { numRuns: 500 },
    );
  });

  it('undo property: applyBatch(applyBatch(list, batch).inverse) restores original list across multi-step batches', () => {
    const arbScenario = arbStoredList.chain((initial) =>
      fc.integer({ min: 1, max: 6 }).chain((steps) => {
        let currentArb: fc.Arbitrary<{ list: StoredDrawing[]; batch: DrawingCommand[] }> =
          fc.constant({ list: initial, batch: [] });
        for (let step = 0; step < steps; step += 1) {
          currentArb = currentArb.chain(({ list, batch }) =>
            arbAnyCommandFor(list, `new-${step}`).map((cmd) => ({
              list: applyCommand(list, cmd).drawings,
              batch: [...batch, cmd],
            })),
          );
        }
        return currentArb.map(({ batch }) => ({ initial, batch }));
      }),
    );

    fc.assert(
      fc.property(arbScenario, ({ initial, batch }) => {
        const snapshot = clone(initial);
        const applied = applyBatch(initial, batch);
        expect(DrawingCommandBatch.safeParse(applied.inverse).success).toBe(true);
        const undone = applyBatch(applied.drawings, applied.inverse);
        expect(undone.drawings).toEqual(snapshot);
        // Redo from undone also reproduces applied.drawings!
        const redone = applyBatch(undone.drawings, undone.inverse);
        expect(redone.drawings).toEqual(applied.drawings);
      }),
      { numRuns: 200 },
    );
  });

  it('unreadable rows keep their content and relative order under every command and are never targeted', () => {
    const r0: Drawing = {
      id: 'r0',
      tool: 'rectangle',
      anchors: [
        { time: T0, price: 10 },
        { time: T0 + 60_000, price: 20 },
      ],
    };
    const u1: UnreadableDrawing = {
      id: 'u1',
      tool: 'wolfe_wave',
      since: 4,
      nested: { x: [1, 2, 3] },
    } as UnreadableDrawing;
    const r2: Drawing = {
      id: 'r2',
      tool: 'horizontal_line',
      anchors: [{ time: T0, price: 15 }],
    };
    const u3: UnreadableDrawing = {
      id: 'u3',
      tool: 'quantum_fork',
      since: 5,
    } as UnreadableDrawing;
    const list: StoredDrawing[] = [r0, u1, r2, u3];

    // Commands targeting unreadable rows directly are strict no-ops: position and content unchanged.
    const targetingUnreadable: DrawingCommand[] = [
      { kind: 'create', drawing: { ...r0, id: 'u1' }, index: 0 },
      { kind: 'duplicate', source: 'r0', drawing: { ...r0, id: 'u3' }, index: 0 },
      { kind: 'set_anchors', id: 'u1', anchors: r0.anchors, previous: r0.anchors },
      { kind: 'restyle', id: 'u1', style: { extendRight: true }, previous: {} },
      { kind: 'retext', id: 'u1', text: 'hijack', previous: '' },
      { kind: 'lock', id: 'u1', locked: true, previous: false },
      { kind: 'hide', id: 'u1', hidden: true, previous: false },
      { kind: 'set_visibility', id: 'u1', visibility: { minutes: false }, previous: {} },
      { kind: 'reorder', id: 'u1', from: 1, to: 0 },
      { kind: 'delete', drawing: { ...r0, id: 'u1' }, index: 1 },
    ];
    for (const cmd of targetingUnreadable) {
      const res = applyCommand(list, cmd);
      expect(res.changed, cmd.kind).toBe(false);
      expect(res.drawings, cmd.kind).toEqual(list);
      expect(res.drawings[1]).toEqual(u1);
      expect(res.drawings[3]).toEqual(u3);
    }

    // In-place edits on readable drawings leave unreadable rows at exact same indices & content.
    const inPlaceEdits: DrawingCommand[] = [
      {
        kind: 'set_anchors',
        id: 'r0',
        anchors: [
          { time: T0 + 1_000, price: 11 },
          { time: T0 + 61_000, price: 21 },
        ],
        previous: r0.anchors,
      },
      { kind: 'restyle', id: 'r0', style: { extendLeft: true }, previous: {} },
      { kind: 'retext', id: 'r0', text: 'zone', previous: '' },
      { kind: 'lock', id: 'r0', locked: true, previous: false },
      { kind: 'hide', id: 'r0', hidden: true, previous: false },
      { kind: 'set_visibility', id: 'r0', visibility: { weeks: false }, previous: {} },
    ];
    for (const cmd of inPlaceEdits) {
      const res = applyCommand(list, cmd);
      expect(res.changed, cmd.kind).toBe(true);
      expect(res.drawings[1]).toEqual(u1);
      expect(res.drawings[3]).toEqual(u3);
      expect(undoOf(list, cmd)).toEqual(list);
    }

    // delete_all removes only readable rows, keeps unreadable rows verbatim, and undo puts every
    // readable row back around the unreadable rows at the exact original indices.
    const delAll = applyCommand(list, {
      kind: 'delete_all',
      removed: [
        { drawing: r0, index: 0 },
        { drawing: r2, index: 2 },
      ],
    });
    expect(delAll.changed).toBe(true);
    expect(delAll.drawings).toEqual([u1, u3]);
    expect(applyBatch(delAll.drawings, delAll.inverse).drawings).toEqual(list);

    // Calling delete_all when only unreadable rows remain is a no-op.
    const delAllEmpty = applyCommand([u1, u3], {
      kind: 'delete_all',
      removed: [{ drawing: r0, index: 0 }],
    });
    expect(delAllEmpty.changed).toBe(false);
    expect(delAllEmpty.drawings).toEqual([u1, u3]);
    // Its inverse is itself: a valid batch that is a no-op on the same rows.
    expect(DrawingCommandBatch.safeParse(delAllEmpty.inverse).success).toBe(true);
    expect(applyBatch(delAllEmpty.drawings, delAllEmpty.inverse).changed).toBe(false);
  });

  it('set_anchors with a count the tool cannot hold is no edit', () => {
    const level: Drawing = { id: 'h', tool: 'horizontal_line', anchors: [{ time: T0, price: 15 }] };
    const res = applyCommand([level], {
      kind: 'set_anchors',
      id: 'h',
      anchors: [
        { time: T0, price: 15 },
        { time: T0 + 60_000, price: 16 },
      ],
      previous: level.anchors,
    });
    expect(res.changed).toBe(false);
    expect(res.drawings).toEqual([level]);
    // A reserved tool takes any count up to the limit, as the protocol's rule says.
    const note: Drawing = { id: 'n', tool: 'note', anchors: [{ time: T0, price: 15 }] };
    const moved = applyCommand([note], {
      kind: 'set_anchors',
      id: 'n',
      anchors: [],
      previous: note.anchors,
    });
    expect(moved.changed).toBe(true);
  });

  it('a set_visibility that only rewrites the same timeframes is no edit', () => {
    const line: Drawing = {
      id: 'l',
      tool: 'trend_line',
      anchors: [
        { time: T0, price: 1 },
        { time: T0 + 60_000, price: 2 },
      ],
      visibility: { hours: true, days: false },
    };
    const res = applyCommand([line], {
      kind: 'set_visibility',
      id: 'l',
      visibility: { days: false },
      previous: { days: false },
    });
    expect(res.changed).toBe(false);
    expect(res.drawings).toEqual([line]);
  });

  it('a batch that changes nothing still inverts to a valid batch that changes nothing', () => {
    const line: Drawing = {
      id: 'l',
      tool: 'trend_line',
      anchors: [
        { time: T0, price: 1 },
        { time: T0 + 60_000, price: 2 },
      ],
    };
    const res = applyBatch(
      [line],
      [
        { kind: 'lock', id: 'l', locked: false, previous: false },
        { kind: 'delete', drawing: { ...line, id: 'gone' }, index: 0 },
      ],
    );
    expect(res.changed).toBe(false);
    expect(DrawingCommandBatch.safeParse(res.inverse).success).toBe(true);
    expect(applyBatch(res.drawings, res.inverse)).toMatchObject({
      changed: false,
      drawings: [line],
    });
  });

  it('invertCommand syntactically inverts every command kind', () => {
    const r0: Drawing = {
      id: 'r0',
      tool: 'horizontal_line',
      anchors: [{ time: T0, price: 100 }],
    };
    expect(invertCommand({ kind: 'create', drawing: r0, index: 2 })).toEqual({
      kind: 'delete',
      drawing: r0,
      index: 2,
    });
    expect(invertCommand({ kind: 'duplicate', source: 's', drawing: r0, index: 2 })).toEqual({
      kind: 'delete',
      drawing: r0,
      index: 2,
    });
    expect(invertCommand({ kind: 'delete', drawing: r0, index: 2 })).toEqual({
      kind: 'create',
      drawing: r0,
      index: 2,
    });
    expect(invertCommand({ kind: 'reorder', id: 'r0', from: 0, to: 3 })).toEqual({
      kind: 'reorder',
      id: 'r0',
      from: 3,
      to: 0,
    });
    expect(
      invertCommand({
        kind: 'delete_all',
        removed: [{ drawing: r0, index: 0 }],
      }),
    ).toEqual([{ kind: 'create', drawing: r0, index: 0 }]);
  });
});
