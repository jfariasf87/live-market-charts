import { describe, expect, it } from 'vitest';
import { DrawingCommand, DrawingCommandBatch } from './command.ts';
import type { Drawing } from './drawing.ts';

const roundTrip = <T>(value: T): unknown => JSON.parse(JSON.stringify(value));

const T0 = 1_700_000_000_000;
const line = {
  id: 'line-1',
  tool: 'trend_line',
  anchors: [
    { time: T0, price: 64_000 },
    { time: T0 + 3_600_000, price: 65_000 },
  ],
  style: { stroke: { color: 0x0a84ffff, width: 1.5 } },
  text: 'support',
} satisfies Drawing;
const box = {
  id: 'box-1',
  tool: 'rectangle',
  anchors: [
    { time: T0, price: 63_000 },
    { time: T0 + 7_200_000, price: 64_500 },
  ],
  style: { fill: { enabled: true } },
} satisfies Drawing;

/** One command of every kind, as the controller emits them. */
const COMMANDS = {
  create: { kind: 'create', drawing: line, index: 2 },
  duplicate: {
    kind: 'duplicate',
    source: line.id,
    drawing: {
      ...line,
      id: 'line-2',
      anchors: line.anchors.map((anchor) => ({ ...anchor, price: anchor.price + 500 })),
    },
    index: 3,
  },
  set_anchors: {
    kind: 'set_anchors',
    id: line.id,
    anchors: [
      { time: T0 + 3_600_000, price: 64_200 },
      { time: T0 + 7_200_000, price: 65_200 },
    ],
    previous: line.anchors,
  },
  restyle: {
    kind: 'restyle',
    id: line.id,
    style: { stroke: { color: 0xff9800ff, width: 1.5, dash: 'dashed' }, extendRight: true },
    previous: line.style,
  },
  retext: { kind: 'retext', id: line.id, text: '', previous: line.text },
  lock: { kind: 'lock', id: box.id, locked: true, previous: false },
  hide: { kind: 'hide', id: box.id, hidden: true, previous: false },
  set_visibility: {
    kind: 'set_visibility',
    id: box.id,
    visibility: { minutes: false, hours: false },
    previous: {},
  },
  reorder: { kind: 'reorder', id: box.id, from: 0, to: 1 },
  delete: { kind: 'delete', drawing: box, index: 0 },
  // Index 1 held a row a newer version wrote; it stays.
  delete_all: {
    kind: 'delete_all',
    removed: [
      { drawing: box, index: 0 },
      { drawing: line, index: 2 },
    ],
  },
} satisfies { [Kind in DrawingCommand['kind']]: Extract<DrawingCommand, { kind: Kind }> };

describe('drawing commands', () => {
  it('round-trip one command of every kind', () => {
    const kinds = DrawingCommand.options.map((option) => option.shape.kind.value);
    expect(Object.keys(COMMANDS).sort()).toEqual([...kinds].sort());
    for (const command of Object.values(COMMANDS)) {
      expect(DrawingCommand.parse(roundTrip(command)), command.kind).toEqual(command);
    }
  });

  it('carry what each replaces, so every one can be undone', () => {
    // The commands that undo `command`, from what it carries alone.
    const undo = (command: DrawingCommand): DrawingCommand[] => {
      switch (command.kind) {
        case 'create':
        case 'duplicate':
          return [{ kind: 'delete', drawing: command.drawing, index: command.index }];
        case 'delete':
          return [{ kind: 'create', drawing: command.drawing, index: command.index }];
        case 'delete_all':
          return command.removed.map(({ drawing, index }) => ({ kind: 'create', drawing, index }));
        case 'set_anchors':
          return [{ ...command, anchors: command.previous, previous: command.anchors }];
        case 'restyle':
          return [{ ...command, style: command.previous, previous: command.style }];
        case 'retext':
          return [{ ...command, text: command.previous, previous: command.text }];
        case 'lock':
          return [{ ...command, locked: command.previous, previous: command.locked }];
        case 'hide':
          return [{ ...command, hidden: command.previous, previous: command.hidden }];
        case 'set_visibility':
          return [{ ...command, visibility: command.previous, previous: command.visibility }];
        case 'reorder':
          return [{ ...command, from: command.to, to: command.from }];
      }
    };
    for (const command of Object.values(COMMANDS)) {
      expect(DrawingCommandBatch.safeParse(undo(command)).success, command.kind).toBe(true);
    }
    expect(undo(COMMANDS.delete_all).map((command) => command.kind)).toEqual(['create', 'create']);
  });

  it('apply a selection’s edits as one batch', () => {
    const batch = [
      { kind: 'lock', id: line.id, locked: true, previous: false },
      { kind: 'lock', id: box.id, locked: true, previous: false },
    ];
    expect(DrawingCommandBatch.parse(roundTrip(batch))).toEqual(batch);
    expect(DrawingCommandBatch.safeParse([]).success).toBe(false);
  });

  it('refuse a malformed command', () => {
    for (const command of [
      { kind: 'move', id: line.id, anchors: [], previous: [] },
      { ...COMMANDS.create, index: -1 },
      { ...COMMANDS.reorder, to: 1.5 },
      { ...COMMANDS.create, drawing: { ...line, anchors: line.anchors.slice(0, 1) } },
      { ...COMMANDS.lock, previous: undefined },
      { ...COMMANDS.retext, text: 'x'.repeat(2_001) },
      {
        ...COMMANDS.set_visibility,
        visibility: {
          years: false,
          quarters: false,
          months: false,
          weeks: false,
          days: false,
          hours: false,
          minutes: false,
        },
      },
      { ...COMMANDS.delete_all, removed: [] },
      {
        ...COMMANDS.delete_all,
        removed: [
          { drawing: box, index: 0 },
          { drawing: box, index: 1 },
        ],
      },
      {
        ...COMMANDS.delete_all,
        removed: [
          { drawing: line, index: 2 },
          { drawing: box, index: 0 },
        ],
      },
      { ...COMMANDS.delete, drawing: { id: 'future', tool: 'wolfe_wave', anchors: [] } },
      { ...COMMANDS.restyle, style: { stroke: { width: 0 } } },
    ]) {
      expect(DrawingCommand.safeParse(command).success, JSON.stringify(command)).toBe(false);
    }
  });

  it('keep a drawing’s unknown fields in what it carries', () => {
    const newer = { ...box, shadow: { blur: 4 } };
    const command = { kind: 'delete', drawing: newer, index: 0 };
    expect(roundTrip(DrawingCommand.parse(command))).toEqual(command);
  });
});
