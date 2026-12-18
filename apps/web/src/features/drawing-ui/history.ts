// Ported from DegenView src/workspace/undo.rs (`UndoHistory`, `RESTYLE_WINDOW`,
// `restyled_drawing`, `restyle_merges`) (GPL-3.0-only).
// Undo and redo. A history is a stack of steps in the order they happened: here the drawings of
// every market the page shows. A step carries what applies it and what takes it back, so the
// history never looks at a chart. A burst of restyles of one drawing (a colour dragged) is one
// step. The layout keeps its own stack (`layout/history.ts`), and an `UndoTimeline` puts the two in
// one order, as DegenView's one history is: the page's Undo takes the newest change of all.
import { invertCommand } from '@md/core/drawing/model';
import type { DrawingCommand, DrawingCommandBatch, DrawingId } from '@md/protocol/drawing';

/** How long (ms) after a restyle another of the same drawing is the same edit (`RESTYLE_WINDOW`). */
export const RESTYLE_WINDOW = 800;

/**
 * One step of a market's drawings: the batch that was applied and the batch that takes it back,
 * from what the store answered (`applyBatch`'s inverse), so undoing restores exactly.
 */
export interface DrawingStep {
  readonly kind: 'drawings';
  /** The market's key (`marketKey`). */
  readonly market: string;
  readonly forward: DrawingCommandBatch;
  readonly inverse: DrawingCommandBatch;
}

/** What a step may continue: the run it belongs to (a drawing restyled again) and when. */
export interface StepRun {
  readonly key: string;
  readonly at: number;
}

/** The drawing a batch restyles, when that is all it does (`restyled_drawing`). */
export function restyledDrawing(batch: readonly DrawingCommand[]): DrawingId | null {
  const [only] = batch;
  return batch.length === 1 && only?.kind === 'restyle' ? only.id : null;
}

/**
 * Whether a restyle in run `next` continues `last` (`restyle_merges`): the same drawing, of the
 * same market, within the window.
 */
export function continuesRun(last: StepRun | null, next: StepRun): boolean {
  return last !== null && last.key === next.key && next.at - last.at <= RESTYLE_WINDOW;
}

/**
 * Two restyles of one drawing as one step: from the first's previous style to the second's style.
 * Taken back, it restores the style before the burst.
 */
export function mergedRestyle(first: DrawingStep, next: DrawingStep): DrawingStep {
  const [before] = first.forward;
  const [after] = next.forward;
  if (before?.kind !== 'restyle' || after?.kind !== 'restyle') return next;
  const forward: DrawingCommand = { ...after, previous: before.previous };
  return { ...next, forward: [forward], inverse: [invertCommand(forward)] };
}

/** A history a timeline orders with the others: what it does when they move. */
export interface TimelineMember {
  /** Another history took a step: this one's redo line ends, as its own step would end it. */
  endRedoLine(): void;
  /** Another layout opened: every step goes. */
  clear(): void;
}

/**
 * The one order of a page's histories, its layout's changes and its drawings': every step is
 * stamped when it is taken, so the page's Undo takes the newest of them all and Redo the one last
 * undone, as DegenView's one history does. A step taken in one history ends every redo line.
 */
export class UndoTimeline {
  #last = 0;
  #version = 0;
  readonly #members = new Set<TimelineMember>();
  readonly #listeners = new Set<() => void>();

  /** A new step's place: after every step taken before it, in any history. */
  stamp(): number {
    this.#last += 1;
    return this.#last;
  }

  /** Whether `stamp` is the newest step taken: no history took one since. */
  isLatest(stamp: number): boolean {
    return stamp === this.#last;
  }

  /** Orders `member`'s steps with the others' until the function returned is called. */
  join(member: TimelineMember): () => void {
    this.#members.add(member);
    return () => {
      this.#members.delete(member);
    };
  }

  /** `member` took a step: every other history's redo line ends. */
  took(member: TimelineMember): void {
    for (const other of this.#members) {
      if (other !== member) other.endRedoLine();
    }
    this.changed();
  }

  /** Every history forgets its steps: another layout opened. */
  clear(): void {
    for (const member of this.#members) member.clear();
    this.changed();
  }

  /** A history moved: whatever shows Undo and Redo reads them again. */
  changed(): void {
    this.#version += 1;
    for (const listener of this.#listeners) listener();
  }

  /** Counts the changes, for `useSyncExternalStore`. */
  get version(): number {
    return this.#version;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
}

/** A step and its place in the timeline. */
interface Stamped<Step> {
  readonly step: Step;
  readonly stamp: number;
}

/**
 * The stacks. `record` takes a new step and ends the redo line; `undo` and `redo` hand back the
 * step that moved, for the caller to apply (`inverse` for an undo, `forward` for a redo). Its steps
 * are stamped by `timeline`, which orders them with the page's other history.
 */
export class UndoHistory<Step extends { readonly kind: string } = DrawingStep>
  implements TimelineMember
{
  #undo: Stamped<Step>[] = [];
  #redo: Stamped<Step>[] = [];
  #run: StepRun | null = null;
  readonly #timeline: UndoTimeline;

  constructor(timeline = new UndoTimeline()) {
    this.#timeline = timeline;
  }

  /** Orders this history's steps with the timeline's others until the function returned is called. */
  join(): () => void {
    return this.#timeline.join(this);
  }

  /**
   * Takes `step`. With `run`, a step that continues the last run (`continuesRun`) is folded into
   * the newest step by `merge` instead of stacking; any other step ends the run, another history's
   * too (`endRedoLine`).
   */
  record(step: Step, run?: StepRun, merge?: (last: Step, next: Step) => Step): void {
    const last = this.#undo.at(-1);
    const folds =
      run !== undefined &&
      merge !== undefined &&
      last !== undefined &&
      continuesRun(this.#run, run);
    const stamp = this.#timeline.stamp();
    if (folds) {
      this.#undo[this.#undo.length - 1] = { step: merge(last.step, step), stamp };
    } else {
      this.#undo.push({ step, stamp });
    }
    this.#redo = [];
    this.#run = run ?? null;
    this.#timeline.took(this);
  }

  /** Something happened that is no step but ends a run of restyles. */
  endRun(): void {
    this.#run = null;
  }

  /** Another history took a step: no redo here, and no restyle continues across it. */
  endRedoLine(): void {
    this.#redo = [];
    this.#run = null;
  }

  clear(): void {
    this.#undo = [];
    this.#redo = [];
    this.#run = null;
  }

  get canUndo(): boolean {
    return this.#undo.length > 0;
  }

  get canRedo(): boolean {
    return this.#redo.length > 0;
  }

  /** How many steps Undo can take. */
  get steps(): number {
    return this.#undo.length;
  }

  /** The step Undo would take back; `null` with none. */
  get nextUndo(): Step | null {
    return this.#undo.at(-1)?.step ?? null;
  }

  /** The step Redo would put again; `null` with none. */
  get nextRedo(): Step | null {
    return this.#redo.at(-1)?.step ?? null;
  }

  /** When the step Undo would take back was taken (`UndoTimeline.stamp`); `null` with none. */
  get undoStamp(): number | null {
    return this.#undo.at(-1)?.stamp ?? null;
  }

  /** When the step Redo would put again was first taken; `null` with none. */
  get redoStamp(): number | null {
    return this.#redo.at(-1)?.stamp ?? null;
  }

  /** The newest step `accepts`, off the undo stack and onto the redo stack; `null` with none. */
  undo(accepts: (step: Step) => boolean = () => true): Step | null {
    return this.#move(this.#undo, this.#redo, accepts);
  }

  /** The newest undone step `accepts`, back onto the undo stack; `null` with none. */
  redo(accepts: (step: Step) => boolean = () => true): Step | null {
    return this.#move(this.#redo, this.#undo, accepts);
  }

  /** Drops the steps, undoable or redoable, that `gone` matches. */
  forget(gone: (step: Step) => boolean): void {
    this.#undo = this.#undo.filter((entry) => !gone(entry.step));
    this.#redo = this.#redo.filter((entry) => !gone(entry.step));
    this.#run = null;
    this.#timeline.changed();
  }

  #move(from: Stamped<Step>[], to: Stamped<Step>[], accepts: (step: Step) => boolean): Step | null {
    this.#run = null;
    const entry = from.at(-1);
    if (entry === undefined || !accepts(entry.step)) return null;
    from.pop();
    to.push(entry);
    this.#timeline.changed();
    return entry.step;
  }
}
