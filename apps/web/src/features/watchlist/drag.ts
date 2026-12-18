// Ported from DegenView src/ui/watchlist/sidebar/content.rs (the drag and its insertion line)
// (GPL-3.0-only).
// Reordering rows by pointer. A mouse drags a row once it has moved a few pixels, so a click still
// charts it; a finger drags from the row's grip at once (the grip takes no scrolling, the rest of
// the row scrolls the list). While a drag is on, a line marks the boundary nearest the pointer;
// letting go there moves the row, Escape or a cancelled touch puts it back.
import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from 'react';
import { insertionIndex } from './model.ts';

/** How far a mouse moves before a press becomes a drag, in CSS pixels. */
export const DRAG_THRESHOLD = 4;

/** A drag on: the row taken, the boundary it would land at, and where that line is drawn. */
export interface DragState {
  readonly from: number;
  readonly destination: number;
  /** The line's offset from the top of the list, in CSS pixels. */
  readonly line: number;
}

export interface RowDrag {
  readonly state: DragState | null;
  /** A row's pointerdown; `grip` when it is on the row's grip. */
  readonly start: (event: ReactPointerEvent, index: number, grip: boolean) => void;
  /** Whether a click is the end of a drag, which charts nothing. */
  readonly endedDrag: () => boolean;
}

/** The selector of every drawn row in the list, in order. */
export const ROW_SELECTOR = '[data-watchlist-row]';

/** Drags the rows of `list`; `onDrop(from, destination)` when one is let go. */
export function useRowDrag(
  list: RefObject<HTMLElement | null>,
  onDrop: (from: number, destination: number) => void,
): RowDrag {
  const [state, setState] = useState<DragState | null>(null);
  const drop = useRef(onDrop);
  const stop = useRef<(() => void) | null>(null);
  const justDropped = useRef(false);

  useEffect(() => {
    drop.current = onDrop;
  }, [onDrop]);
  useEffect(() => () => stop.current?.(), []);

  const place = (index: number, pointerY: number): DragState => {
    const host = list.current;
    const rects = [...(host?.querySelectorAll(ROW_SELECTOR) ?? [])].map((row) =>
      row.getBoundingClientRect(),
    );
    const destination = insertionIndex(rects, pointerY);
    const top = host?.getBoundingClientRect().top ?? 0;
    const edge = rects[destination]?.top ?? rects.at(-1)?.bottom ?? top;
    return { from: index, destination, line: edge - top };
  };

  const start = (event: ReactPointerEvent, index: number, grip: boolean) => {
    if (event.button !== 0 || stop.current !== null) return;
    const touch = event.pointerType !== 'mouse';
    // A finger on the row scrolls the list; only the grip drags.
    if (touch && !grip) return;
    const origin = { x: event.clientX, y: event.clientY };
    let current: DragState | null = null;
    if (touch) {
      event.preventDefault();
      current = place(index, event.clientY);
      setState(current);
    }
    const move = (moved: PointerEvent) => {
      if (
        current === null &&
        Math.hypot(moved.clientX - origin.x, moved.clientY - origin.y) < DRAG_THRESHOLD
      ) {
        return;
      }
      current = place(index, moved.clientY);
      setState(current);
    };
    const finish = (dropped: boolean) => {
      stop.current?.();
      if (dropped && current !== null) {
        // The click that follows the release is the drag's end, not a pick.
        justDropped.current = true;
        setTimeout(() => {
          justDropped.current = false;
        }, 0);
        drop.current(current.from, current.destination);
      }
      setState(null);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const key = (pressed: KeyboardEvent) => {
      if (pressed.key === 'Escape') finish(false);
    };
    globalThis.addEventListener('pointermove', move);
    globalThis.addEventListener('pointerup', up);
    globalThis.addEventListener('pointercancel', cancel);
    globalThis.addEventListener('keydown', key);
    stop.current = () => {
      globalThis.removeEventListener('pointermove', move);
      globalThis.removeEventListener('pointerup', up);
      globalThis.removeEventListener('pointercancel', cancel);
      globalThis.removeEventListener('keydown', key);
      stop.current = null;
    };
  };

  return { state, start, endedDrag: () => justDropped.current };
}
