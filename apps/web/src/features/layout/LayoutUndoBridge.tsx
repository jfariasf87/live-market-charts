// The page's Undo and Redo: the toolbar's buttons (they work by tap) and Ctrl+Z, Ctrl+Shift+Z or
// Ctrl+Y (⌘Z and ⇧⌘Z on a Mac). The layout's changes and the drawings' keep their own stacks, but
// the page's `UndoTimeline` stamps every step, so Undo takes back the newest change of all and
// Redo puts back the one last undone, as DegenView's one history does. A drawing step goes back on
// its own chart: the page shows a chart of its market first (the drawings are its market's).
import { marketKey } from '@md/core/market/instrument';
import { Redo2, Undo2 } from 'lucide-react';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { ToolbarButton } from '../chart/controls.tsx';
import { type DrawingUi, useOptionalDrawingUi } from '../drawing-ui/context.tsx';
import type { DrawingStep } from '../drawing-ui/history.ts';
import { useLayoutSession } from './context.tsx';
import type { LayoutSession } from './session.ts';
import { isPopupTarget, isTypingTarget, layoutUndoLabel, layoutUndoShortcut } from './shortcuts.ts';

/**
 * The drawing step Undo (or Redo) takes next, when it is newer (or, redoing, undone later) than
 * the layout's; `null` when the layout's step comes first or the drawings have none.
 */
function drawingTurn(
  session: LayoutSession,
  drawing: DrawingUi | null,
  undoing: boolean,
): DrawingStep | null {
  const history = drawing?.history;
  if (history === undefined) return null;
  const theirs = undoing ? history.undoStamp : history.redoStamp;
  if (theirs === null) return null;
  const layout = undoing ? session.undoStamp : session.redoStamp;
  // Undo takes the newest step; Redo the one undone last, which is the oldest of those undone.
  if (layout !== null && (undoing ? layout > theirs : layout < theirs)) return null;
  return undoing ? history.nextUndo : history.nextRedo;
}

/** Takes back (`undoing`) or puts again the page's newest change; whether there was one. */
function stepPage(session: LayoutSession, drawing: DrawingUi | null, undoing: boolean): boolean {
  for (;;) {
    const step = drawingTurn(session, drawing, undoing);
    if (step === null || drawing === null) return undoing ? session.undo() : session.redo();
    const { active, activeChartId } = session.getState();
    const charts = active?.charts ?? [];
    const shows = (chart: (typeof charts)[number]) => marketKey(chart.market) === step.market;
    const chart =
      charts.find((each) => each.id === activeChartId && shows(each)) ?? charts.find(shows);
    if (chart === undefined) {
      // No chart shows that market any more: its steps cannot be seen undone, so they go.
      drawing.history.forget((each) => each.market === step.market);
      continue;
    }
    session.setActiveChart(chart.id);
    drawing.stepIn(step.market, undoing);
    return true;
  }
}

/** What the page's Undo and Redo can do now, named for their titles, and doing it. */
function usePageUndo() {
  const m = useMessages();
  const { session, state } = useLayoutSession();
  const drawing = useOptionalDrawingUi();
  // A drawing step moves the timeline without the layout's state changing.
  useSyncExternalStore(session.timeline.subscribe, () => session.timeline.version);
  const history = drawing?.history;
  const label = (undoing: boolean) => {
    if (drawingTurn(session, drawing, undoing) !== null) return m.layout.undo.steps.editDrawings;
    return undoing ? state.nextUndoLabel : state.nextRedoLabel;
  };
  return {
    canUndo: state.canUndo || (history?.canUndo ?? false),
    canRedo: state.canRedo || (history?.canRedo ?? false),
    undoLabel: label(true),
    redoLabel: label(false),
    undo: () => stepPage(session, drawing, true),
    redo: () => stepPage(session, drawing, false),
  };
}

/**
 * The page's undo keys, in the capture phase so they come before `DrawingProvider`'s: kept by the
 * page itself, so they work while the toolbar's buttons sit in its More menu.
 */
export function useUndoKeys(): void {
  const page = usePageUndo();
  const latest = useRef(page);
  latest.current = page;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        isTypingTarget(event.target) ||
        isPopupTarget(event.target)
      ) {
        return;
      }
      const action = layoutUndoShortcut(event);
      if (action === null) return;
      const now = latest.current;
      if (action === 'undo' ? !now.canUndo : !now.canRedo) return;
      event.preventDefault();
      if (action === 'undo') now.undo();
      else now.redo();
    };
    globalThis.addEventListener('keydown', onKey, { capture: true });
    return () => globalThis.removeEventListener('keydown', onKey, { capture: true });
  }, []);
}

/** The toolbar's Undo and Redo buttons. */
export function LayoutUndoControls() {
  const m = useMessages();
  const page = usePageUndo();
  const undoTitle = m.layout.undo.undoTitle(page.undoLabel, layoutUndoLabel('undo'));
  const redoTitle = m.layout.undo.redoTitle(page.redoLabel, layoutUndoLabel('redo'));

  return (
    <div className="flex shrink-0 items-center">
      <ToolbarButton
        aria-label={m.layout.undo.undo}
        title={undoTitle}
        disabled={!page.canUndo}
        onClick={() => page.undo()}
        className="coarse:min-w-11"
      >
        <Undo2 size={16} aria-hidden />
      </ToolbarButton>
      <ToolbarButton
        aria-label={m.layout.undo.redo}
        title={redoTitle}
        disabled={!page.canRedo}
        onClick={() => page.redo()}
        className="coarse:min-w-11"
      >
        <Redo2 size={16} aria-hidden />
      </ToolbarButton>
    </div>
  );
}
