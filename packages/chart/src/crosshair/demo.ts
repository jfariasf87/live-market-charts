// Ported from DegenView src/model/cursor/demo.rs (GPL-3.0-only).
// The marks the Demonstration cursor leaves while someone explains a chart: dots and freehand
// strokes that stay a moment and then fade away.
//
// The marks are pinned to time and price like a drawing, so a wheel zoom during the fade keeps
// them on the bars they point at, but they are not drawings: never stored, synced, templated or
// put in a snapshot, and a chart that changes market drops them.
//
// Time is the caller's clock in milliseconds, so the fade does not depend on the frame rate.
import type { Anchor } from '@md/protocol/drawing';

/** How long a finished mark stays fully visible, in milliseconds (`HOLD_SECS = 2.0`). */
export const HOLD_MS = 2_000;
/** How long it then takes to fade out, in milliseconds (`FADE_SECS = 1.0`). */
export const FADE_MS = 1_000;
/** Most marks kept at once; the oldest go first (`MAX_MARKS`). */
export const MAX_MARKS = 48;
/** Most points in one stroke; the stroke stops growing there (`MAX_POINTS`). */
export const MAX_POINTS = 4_096;

export type MarkShape =
  | { readonly kind: 'dot'; readonly at: Anchor }
  | { readonly kind: 'stroke'; readonly points: Anchor[] };

export interface Mark {
  readonly shape: MarkShape;
  /** When the mark was finished (ms); `null` while a stroke is still being drawn. */
  ended: number | null;
}

function sameAnchor(a: Anchor | undefined, b: Anchor): boolean {
  return a !== undefined && a.time === b.time && a.price === b.price;
}

export class Marks {
  readonly #marks: Mark[] = [];

  isEmpty(): boolean {
    return this.#marks.length === 0;
  }

  marks(): readonly Mark[] {
    return this.#marks;
  }

  /** A stroke is being drawn: the press that began it is still down (`Marks::is_drawing`). */
  isDrawing(): boolean {
    const last = this.#marks.at(-1);
    return last !== undefined && last.ended === null;
  }

  /** Puts a dot, finished at once (`Marks::dot`). */
  dot(at: Anchor, now: number): void {
    this.#push({
      shape: { kind: 'dot', at },
      ended: now,
    });
  }

  /** Starts a stroke at `at`. A stroke left open is finished first (`Marks::begin`). */
  begin(at: Anchor, now: number): void {
    this.end(now);
    this.#push({
      shape: { kind: 'stroke', points: [at] },
      ended: null,
    });
  }

  /** Adds a point to the stroke being drawn (`Marks::extend`). */
  extend(at: Anchor): void {
    const last = this.#marks.at(-1);
    if (
      last !== undefined &&
      last.ended === null &&
      last.shape.kind === 'stroke' &&
      last.shape.points.length < MAX_POINTS &&
      !sameAnchor(last.shape.points.at(-1), at)
    ) {
      last.shape.points.push(at);
    }
  }

  /** Finishes the stroke being drawn: its fade starts now (`Marks::end`). */
  end(now: number): void {
    const last = this.#marks.at(-1);
    if (last !== undefined && last.ended === null) {
      last.ended = now;
    }
  }

  clear(): void {
    this.#marks.length = 0;
  }

  /** Drops the marks that have faded away (`Marks::prune`). */
  prune(now: number): void {
    let write = 0;
    for (const mark of this.#marks) {
      if (mark.ended === null || now - mark.ended < HOLD_MS + FADE_MS) {
        this.#marks[write] = mark;
        write += 1;
      }
    }
    this.#marks.length = write;
  }

  /** How opaque `mark` is at `now`: whole while drawn and held, then fading to nothing (`Marks::alpha`). */
  static alpha(mark: Mark, now: number): number {
    if (mark.ended === null) {
      return 1;
    }
    const faded = (now - mark.ended - HOLD_MS) / FADE_MS;
    return Math.min(Math.max(1 - faded, 0), 1);
  }

  /**
   * Milliseconds until a repaint changes anything, or `null` when nothing is on screen: zero while
   * a stroke is drawn or a mark fades, the rest of the hold while every mark is just waiting
   * (`Marks::next_change`).
   */
  nextChange(now: number): number | null {
    let wait: number | null = null;
    for (const mark of this.#marks) {
      const due = mark.ended === null ? 0 : Math.max(mark.ended + HOLD_MS - now, 0);
      wait = wait === null ? due : Math.min(wait, due);
    }
    return wait;
  }

  #push(mark: Mark): void {
    this.#marks.push(mark);
    if (this.#marks.length > MAX_MARKS) {
      this.#marks.shift();
    }
  }
}
