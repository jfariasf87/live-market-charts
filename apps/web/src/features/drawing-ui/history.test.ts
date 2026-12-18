// Ported from DegenView src/workspace/undo.rs (tests) (GPL-3.0-only).
// Undo and redo of a market's drawings: one batch one step, a batch that changes nothing none, a
// burst of restyles of one drawing one step, and a new edit ending the redo line.
import type { MarketRef } from '@md/protocol/base';
import type {
  Drawing,
  DrawingCommandBatch,
  DrawingStyle,
  MarketDrawings,
} from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import {
  continuesRun,
  type DrawingStep,
  RESTYLE_WINDOW,
  restyledDrawing,
  UndoHistory,
} from './history.ts';
import { DrawingSession } from './session.ts';

const MARKET: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
const T0 = 1_700_000_000_000;

/** DegenView's `rectangle(id, at)`: a rectangle from `at` (in ms past T0). */
function rectangle(id: string, at: number, style?: DrawingStyle): Drawing {
  return {
    id,
    tool: 'rectangle',
    anchors: [
      { time: T0 + at, price: 100 },
      { time: T0 + at + 3_600_000, price: 110 },
    ],
    ...(style === undefined ? {} : { style }),
  };
}

/** A session over a server that holds `drawings` and takes every write; its clock is `clock`. */
async function sessionWith(drawings: Drawing[], clock = { now: 0 }) {
  const history = new UndoHistory<DrawingStep>();
  const session = new DrawingSession({
    market: MARKET,
    load: async (): Promise<MarketDrawings> => ({ market: MARKET, revision: 1, drawings }),
    save: async (body) => ({ ...body, revision: body.revision + 1 }),
    history,
    now: () => clock.now,
    timer: () => () => {},
  });
  await session.start();
  const ids = () => session.drawings.map((row) => row.id);
  return { session, history, ids };
}

describe('undo.rs', () => {
  it('restyles_of_one_drawing_in_a_burst_are_one_edit', () => {
    const last = { key: 'btc:7', at: 0 };
    expect(continuesRun(last, { key: 'btc:7', at: 300 })).toBe(true);
    expect(continuesRun(last, { key: 'btc:7', at: 2_000 }), 'a pause starts a new edit').toBe(
      false,
    );
    expect(continuesRun(last, { key: 'btc:7', at: RESTYLE_WINDOW })).toBe(true);
    expect(continuesRun(last, { key: 'btc:7', at: RESTYLE_WINDOW + 1 })).toBe(false);
    expect(continuesRun(last, { key: 'btc:8', at: 300 }), 'another drawing').toBe(false);
    expect(continuesRun(last, { key: 'eth:7', at: 300 }), 'another market').toBe(false);
    expect(continuesRun(null, { key: 'btc:7', at: 300 })).toBe(false);
  });

  it('only_a_lone_restyle_command_counts_as_one', () => {
    const restyle = {
      kind: 'restyle',
      id: '3',
      style: { middlePoint: true },
      previous: {},
    } as const;
    expect(restyledDrawing([restyle])).toBe('3');
    expect(restyledDrawing([restyle, restyle])).toBeNull();
    expect(restyledDrawing([{ kind: 'delete', drawing: rectangle('3', 0), index: 0 }])).toBeNull();
    expect(restyledDrawing([])).toBeNull();
  });

  it('one_batch_of_drawing_commands_is_one_undo_step_and_redo_replays_it', async () => {
    const one = rectangle('1', 0);
    const { session, ids } = await sessionWith([one]);
    // Draw, move (two commands at once), delete: three steps.
    const two = rectangle('2', 500);
    session.apply([{ kind: 'create', drawing: two, index: 1 }]);
    session.apply([
      { kind: 'set_anchors', id: '1', anchors: rectangle('1', 900).anchors, previous: one.anchors },
      { kind: 'set_anchors', id: '2', anchors: rectangle('2', 950).anchors, previous: two.anchors },
    ]);
    const moved = session.drawings[0] as Drawing;
    session.apply([{ kind: 'delete', drawing: moved, index: 0 }]);
    expect(ids()).toEqual(['2']);

    session.undo();
    expect(ids()).toEqual(['1', '2']);
    expect(
      (session.drawings[0] as Drawing).anchors[0]?.time,
      'the move came back as one step',
    ).toBe(T0 + 900);
    session.undo();
    expect((session.drawings[0] as Drawing).anchors[0]?.time).toBe(T0);
    session.undo();
    expect(ids()).toEqual(['1']);
    expect(session.undo(), 'nothing earlier to undo').toBe(false);
    expect(ids()).toEqual(['1']);

    for (let step = 0; step < 3; step += 1) session.redo();
    expect(ids()).toEqual(['2']);
    // A new edit clears what could be redone.
    session.undo();
    session.apply([{ kind: 'create', drawing: rectangle('3', 0), index: 2 }]);
    expect(session.redo()).toBe(false);
    expect(ids()).toEqual(['1', '2', '3']);
  });

  it('a_ruler_and_a_batch_that_changes_nothing_leave_no_undo_entry', async () => {
    // The ruler is a measurement here: it makes no command at all (T-01). What is left is a batch
    // that changes nothing: a drawing set to what it already is, a removal of one that is gone.
    const one = rectangle('1', 100);
    const { session, history } = await sessionWith([one]);
    expect(
      session.apply([
        { kind: 'set_anchors', id: '1', anchors: one.anchors, previous: one.anchors },
      ]),
    ).toBe(false);
    expect(session.apply([{ kind: 'delete', drawing: rectangle('404', 0), index: 0 }])).toBe(false);
    expect(history.steps, 'no entries').toBe(0);
    expect(session.drawings).toHaveLength(1);
    expect(session.getState().canUndo).toBe(false);
  });

  it('a_burst_of_restyles_is_one_undo_step', async () => {
    const clock = { now: 0 };
    const { session, history } = await sessionWith([rectangle('1', 100)], clock);
    let style: DrawingStyle = {};
    const restyle = (width: number): DrawingCommandBatch => {
      const next = { stroke: { width } };
      const batch: DrawingCommandBatch = [
        { kind: 'restyle', id: '1', style: next, previous: style },
      ];
      style = next;
      return batch;
    };
    const width = () => (session.drawings[0] as Drawing).style?.stroke?.width;
    // Dragging a colour picker sends one restyle per frame.
    for (const each of [3, 4, 5, 6]) {
      clock.now += 16;
      session.apply(restyle(each));
    }
    expect(history.steps).toBe(1);
    expect(width()).toBe(6);
    session.undo();
    expect(width(), 'back to how it was before the burst').toBeUndefined();
    style = {};
    // After an undo the next restyle starts a new step.
    clock.now += 16;
    session.apply(restyle(8));
    clock.now += 16;
    session.apply(restyle(9));
    expect(history.steps).toBe(1);
    // Another edit in between ends the burst.
    session.apply([{ kind: 'create', drawing: rectangle('2', 300), index: 1 }]);
    clock.now += 16;
    session.apply(restyle(10));
    expect(history.steps).toBe(3);
    // And a pause longer than the window starts a new one.
    clock.now += RESTYLE_WINDOW + 1;
    session.apply(restyle(11));
    expect(history.steps).toBe(4);
    session.undo();
    expect(width()).toBe(10);
  });
});

describe('the history', () => {
  it('takes back only the steps of the market charted, and forgets the others', async () => {
    const { session, history } = await sessionWith([]);
    history.record({
      kind: 'drawings',
      market: 'binance:ETHUSDT',
      forward: [],
      inverse: [],
    } as never);
    expect(session.undo(), 'the newest step is another market’s').toBe(false);
    history.forget((step) => step.market !== session.key);
    expect(history.steps).toBe(0);
  });
});
