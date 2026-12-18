// Session-only undo/redo stack for layout and chart configuration changes. Drawings keep their own
// stack (`drawing-ui/history.ts`); the page's `UndoTimeline` stamps the steps of both, so its Undo
// takes the newest change of all and a step in either ends the redo line of both.
import type { ChartId, LayoutContent } from '@md/protocol/layout';
import { type TimelineMember, UndoTimeline } from '../drawing-ui/history.ts';
import { sameLayoutContent } from './grid.ts';

/** Maximum number of layout undo steps kept in memory. */
export const MAX_LAYOUT_UNDO_STEPS = 100;

/** One reversible layout edit. */
export interface LayoutUndoStep {
  readonly before: LayoutContent;
  readonly after: LayoutContent;
  readonly activeBefore: ChartId;
  readonly activeAfter: ChartId;
  readonly label: string;
  /**
   * Steps with the same key in a row are one step: the changes of one opening of the chart's
   * settings, so a colour dragged through its shades is undone at once.
   */
  readonly burst?: string;
}

/** A step and its place in the page's timeline. */
interface Stamped {
  readonly step: LayoutUndoStep;
  readonly stamp: number;
}

/** Undo and redo stacks for the active layout, stamped by the page's `timeline`. */
export class LayoutUndoStack implements TimelineMember {
  #undo: Stamped[] = [];
  #redo: Stamped[] = [];
  readonly #limit: number;
  readonly #timeline: UndoTimeline;

  constructor(limit = MAX_LAYOUT_UNDO_STEPS, timeline = new UndoTimeline()) {
    this.#limit = Math.max(1, limit);
    this.#timeline = timeline;
  }

  /**
   * Records `step` if it actually changed the layout content, clearing the redo stack. A step of
   * the newest step's `burst` joins it (unless a drawing changed since), and a burst that ends
   * where it began is no step at all.
   */
  record(step: LayoutUndoStep): boolean {
    const last = this.#undo.at(-1);
    const joins =
      last !== undefined &&
      step.burst !== undefined &&
      last.step.burst === step.burst &&
      this.#redo.length === 0 &&
      this.#timeline.isLatest(last.stamp);
    const whole = joins
      ? { ...step, before: last.step.before, activeBefore: last.step.activeBefore }
      : step;
    if (joins) this.#undo.pop();
    if (sameLayoutContent(whole.before, whole.after)) {
      if (joins) this.#timeline.changed();
      return false;
    }
    this.#undo.push({ step: whole, stamp: this.#timeline.stamp() });
    if (this.#undo.length > this.#limit) {
      this.#undo.shift();
    }
    this.#redo = [];
    this.#timeline.took(this);
    return true;
  }

  /** Pops the newest undoable step and pushes it to redo; returns `null` when empty. */
  undo(): LayoutUndoStep | null {
    const entry = this.#undo.pop();
    if (entry === undefined) return null;
    this.#redo.push(entry);
    this.#timeline.changed();
    return entry.step;
  }

  /** Pops the newest undone step and pushes it back to undo; returns `null` when empty. */
  redo(): LayoutUndoStep | null {
    const entry = this.#redo.pop();
    if (entry === undefined) return null;
    this.#undo.push(entry);
    this.#timeline.changed();
    return entry.step;
  }

  /** A drawing changed: what was undone here can no longer be put again. */
  endRedoLine(): void {
    this.#redo = [];
  }

  /** Clears both stacks (when switching, creating, duplicating, or deleting layouts). */
  clear(): void {
    this.#undo = [];
    this.#redo = [];
  }

  get canUndo(): boolean {
    return this.#undo.length > 0;
  }

  get canRedo(): boolean {
    return this.#redo.length > 0;
  }

  get undoCount(): number {
    return this.#undo.length;
  }

  get redoCount(): number {
    return this.#redo.length;
  }

  get nextUndoLabel(): string | null {
    return this.#undo.at(-1)?.step.label ?? null;
  }

  get nextRedoLabel(): string | null {
    return this.#redo.at(-1)?.step.label ?? null;
  }

  /** When the step Undo would take back was taken (`UndoTimeline.stamp`); `null` with none. */
  get undoStamp(): number | null {
    return this.#undo.at(-1)?.stamp ?? null;
  }

  /** When the step Redo would put again was first taken; `null` with none. */
  get redoStamp(): number | null {
    return this.#redo.at(-1)?.stamp ?? null;
  }
}
