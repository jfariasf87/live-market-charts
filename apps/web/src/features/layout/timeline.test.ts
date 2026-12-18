// The page's one order of undo steps: the layout's stack and the drawings' history stamped by one
// `UndoTimeline`, so the newest step of either is known, a step in one ends the redo line of both,
// a run or a burst never folds across the other's step, and another layout clears both.
import type { LayoutContent } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import { type DrawingStep, UndoHistory, UndoTimeline } from '../drawing-ui/history.ts';
import { createDefaultLayoutContent } from './grid.ts';
import { LayoutUndoStack } from './history.ts';
import { updateChartTimeframe, updateChartType } from './linking.ts';

const BTC = 'BINANCE:BTCUSDT';

/** A step locking drawing `id` (what it does matters not here, only where it stands). */
function drawingStep(id: string): DrawingStep {
  return {
    kind: 'drawings',
    market: BTC,
    forward: [{ kind: 'lock', id, locked: true, previous: false }],
    inverse: [{ kind: 'lock', id, locked: false, previous: true }],
  };
}

function layoutStep(before: LayoutContent, after: LayoutContent, label: string, burst?: string) {
  return {
    before,
    after,
    activeBefore: 'c1',
    activeAfter: 'c1',
    label,
    ...(burst === undefined ? {} : { burst }),
  };
}

/** A timeline with a layout stack and a drawing history in it, as a chart page has. */
function page() {
  const timeline = new UndoTimeline();
  const layout = new LayoutUndoStack(100, timeline);
  const drawings = new UndoHistory<DrawingStep>(timeline);
  timeline.join(layout);
  const leave = drawings.join();
  const s0 = createDefaultLayoutContent('c1', {
    market: { source: 'binance', symbol: 'BTCUSDT' },
    timeframe: '1h',
    chartType: 'candles',
  });
  const s1 = updateChartTimeframe(s0, 'c1', '4h');
  const s2 = updateChartType(s1, 'c1', 'line');
  return { timeline, layout, drawings, leave, s0, s1, s2 };
}

describe('one order for the layout and the drawings', () => {
  it('stamps every step in the order taken, whichever history took it', () => {
    const { layout, drawings, s0, s1, s2 } = page();
    layout.record(layoutStep(s0, s1, 'timeframe'));
    drawings.record(drawingStep('a'));
    layout.record(layoutStep(s1, s2, 'type'));
    expect(layout.undoStamp).toBe(3);
    expect(drawings.undoStamp).toBe(2);

    // Undo goes newest first: the type, then the drawing, then the timeframe.
    expect(layout.undo()?.label).toBe('type');
    expect(drawings.undoStamp).toBeGreaterThan(layout.undoStamp ?? 0);
    expect(drawings.undo()).toEqual(drawingStep('a'));
    expect(layout.undoStamp).toBe(1);
    expect(drawings.undoStamp).toBeNull();

    // Redo puts back the one undone last: it has the oldest stamp of those undone.
    expect(drawings.redoStamp).toBe(2);
    expect(layout.redoStamp).toBe(3);
    expect(drawings.nextRedo).toEqual(drawingStep('a'));
    drawings.redo();
    expect(drawings.redoStamp).toBeNull();
    expect(layout.redo()?.label).toBe('type');
    expect(layout.undoStamp).toBe(3);
  });

  it('ends the redo line of both histories on a step in either', () => {
    const { layout, drawings, s0, s1, s2 } = page();
    drawings.record(drawingStep('a'));
    drawings.undo();
    expect(drawings.canRedo).toBe(true);
    layout.record(layoutStep(s0, s1, 'timeframe'));
    expect(drawings.canRedo, 'a layout change after an undo of a drawing').toBe(false);

    layout.undo();
    expect(layout.canRedo).toBe(true);
    drawings.record(drawingStep('b'));
    expect(layout.canRedo, 'a drawing after an undo of a layout change').toBe(false);

    // A change that is no step ends nothing.
    layout.record(layoutStep(s1, s2, 'type'));
    layout.undo();
    layout.record(layoutStep(s0, s0, 'nothing'));
    expect(layout.canRedo).toBe(true);
  });

  it('never folds a burst or a run across the other history’s step', () => {
    const { layout, drawings, s0, s1, s2 } = page();
    layout.record(layoutStep(s0, s1, 'settings', 'open-1'));
    layout.record(layoutStep(s1, s2, 'settings', 'open-1'));
    expect(layout.undoCount, 'one opening of the settings is one step').toBe(1);
    drawings.record(drawingStep('a'));
    layout.record(layoutStep(s2, s0, 'settings', 'open-1'));
    expect(layout.undoCount, 'a drawing came between').toBe(2);

    const run = (at: number) => ({ key: `${BTC}:line`, at });
    drawings.record(drawingStep('c'), run(0), (_last, next) => next);
    drawings.record(drawingStep('d'), run(100), (_last, next) => next);
    expect(drawings.steps, 'a burst of restyles is one step').toBe(2);
    layout.record(layoutStep(s0, s1, 'timeframe'));
    drawings.record(drawingStep('e'), run(200), (_last, next) => next);
    expect(drawings.steps, 'a layout change came between').toBe(3);
  });

  it('clears every history when another layout opens, but not one that left', () => {
    const { timeline, layout, drawings, leave, s0, s1 } = page();
    layout.record(layoutStep(s0, s1, 'timeframe'));
    drawings.record(drawingStep('a'));
    timeline.clear();
    expect(layout.canUndo).toBe(false);
    expect(drawings.canUndo).toBe(false);

    drawings.record(drawingStep('b'));
    leave();
    timeline.clear();
    expect(drawings.canUndo, 'it left the page').toBe(true);
  });

  it('tells its listeners of every move of either history', () => {
    const { timeline, layout, drawings, s0, s1 } = page();
    let heard = 0;
    const stop = timeline.subscribe(() => {
      heard += 1;
    });
    layout.record(layoutStep(s0, s1, 'timeframe'));
    expect(heard).toBe(1);
    layout.undo();
    layout.redo();
    expect(heard).toBe(3);
    drawings.record(drawingStep('a'));
    drawings.undo();
    drawings.redo();
    drawings.forget(() => true);
    expect(heard).toBe(7);
    expect(timeline.version).toBe(7);
    stop();
    layout.undo();
    expect(heard).toBe(7);
  });
});
