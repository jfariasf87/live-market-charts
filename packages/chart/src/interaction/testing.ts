// Ported from DegenView src/ui/chart/card/navigation_tests.rs (`Rig`) (GPL-3.0-only).
// Test support for the interaction: a chart on DegenView's test window with a clock and timers the
// test moves, pointer helpers that act as a hand does (`press`, `drag_to`, `release`), a drawing
// layer that claims what a test tells it to, and the events the chart sent. Only tests import this
// file.
import type { DrawingCommandBatch, DrawingId } from '@md/protocol/drawing';
import {
  type ChartEventName,
  type ChartEvents,
  type ChartKeyEvent,
  type ChartPointerEvent,
  type DrawingPort,
  type DrawingResponse,
  type FrameState,
  type PointerButton,
  type PointerKind,
  type PointerPhase,
  RecordingContext,
  ZOOM_IN,
} from '../api/index.ts';
import type { ChartEngine } from '../engine/engine.ts';
import { series, testEngine } from '../engine/testing.ts';
import { ClickCounter } from './dom.ts';
import { Interaction } from './gestures.ts';

/** A point on the chart host. */
export type Point = { readonly x: number; readonly y: number };

/** `point` moved by `(dx, dy)`. */
export function plus(point: Point, dx: number, dy: number): Point {
  return { x: point.x + dx, y: point.y + dy };
}

/** DegenView's `close`: equal within a thousandth of the larger. */
export function close(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-3 * Math.max(Math.abs(a), Math.abs(b), 1);
}

/**
 * A drawing layer that claims the presses a test asks it to: those `claims` names a drawing for,
 * and every press while a drawing tool is armed. A claimed drag that moved commits one command.
 */
export class FakePort implements DrawingPort {
  readonly layers = [];
  readonly events: ChartPointerEvent[] = [];
  readonly keys: ChartKeyEvent[] = [];
  abandoned = 0;
  /** The drawing a press at a point takes; `null` leaves it to the chart. */
  claims: (event: ChartPointerEvent, frame: FrameState) => DrawingId | null = () => null;
  /** The drawing a context menu finds at a point (a locked one is found, not claimed). */
  finds: (event: ChartPointerEvent, frame: FrameState) => DrawingId | null = (event, frame) =>
    this.claims(event, frame);
  /** Keys it spends. */
  spends: (event: ChartKeyEvent) => boolean = () => false;
  #gesture: { id: DrawingId | null; moved: boolean } | null = null;

  /** It holds a gesture it claimed. */
  get busy(): boolean {
    return this.#gesture !== null;
  }

  pointer(event: ChartPointerEvent, frame: FrameState): DrawingResponse {
    this.events.push(event);
    const { armed, selected } = frame.drawings;
    const idle: DrawingResponse = {
      claimed: false,
      repaint: false,
      selection: selected,
      hovered: null,
      cursor: null,
      toolFinished: false,
    };
    const tool = armed !== null && armed !== ZOOM_IN;
    if (event.phase === 'down' && event.button === 'primary') {
      const id = tool ? null : this.claims(event, frame);
      if (!tool && id === null) return idle;
      this.#gesture = { id, moved: false };
      return { ...idle, claimed: true, selection: id === null ? selected : [id], hovered: id };
    }
    const gesture = this.#gesture;
    if (gesture === null) return { ...idle, hovered: this.claims(event, frame) };
    switch (event.phase) {
      case 'move':
        gesture.moved = true;
        return { ...idle, claimed: true, repaint: true, hovered: gesture.id };
      case 'up': {
        this.#gesture = null;
        const id = gesture.id ?? ('drawn' as DrawingId);
        const commands = [
          { kind: 'lock', id, locked: true, previous: false },
        ] as unknown as DrawingCommandBatch;
        return {
          ...idle,
          claimed: true,
          repaint: true,
          toolFinished: tool,
          ...(gesture.moved || tool ? { commands } : {}),
        };
      }
      case 'cancel':
        this.#gesture = null;
        return { ...idle, claimed: true, repaint: true };
      default:
        return idle;
    }
  }

  key(event: ChartKeyEvent, frame: FrameState): DrawingResponse {
    this.keys.push(event);
    return {
      claimed: this.spends(event),
      repaint: false,
      selection: frame.drawings.selected,
      hovered: null,
      cursor: null,
      toolFinished: false,
    };
  }

  hitTest(event: ChartPointerEvent, frame: FrameState): DrawingId | null {
    return this.finds(event, frame);
  }

  abandon(): void {
    this.abandoned += 1;
    this.#gesture = null;
  }
}

/** What a rig is made with. */
export interface RigOptions {
  readonly bars?: Float64Array;
  /** The drawing layer: a `FakePort`, or the drawing framework's own in its tests. */
  readonly port?: DrawingPort;
  /** A chart only looked at (`InteractionOptions.look`). */
  readonly look?: boolean;
}

interface Pending {
  readonly at: number;
  readonly callback: () => void;
  cancelled: boolean;
}

/** One event as a test sends it. */
interface Send {
  readonly kind?: PointerKind;
  readonly id?: number;
  readonly button?: PointerButton | null;
  readonly pressed?: boolean;
  readonly isPrimary?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  /** The command key (⌘ or Ctrl): it inverts the magnet. */
  readonly modKey?: boolean;
}

/**
 * A chart that takes pointer events (`Rig`): 400 hourly bars on DegenView's 760 × 520 window, a
 * clock that moves 16 ms with each event as frames do, and the canvases painted after each one, so
 * the buttons are where they are drawn.
 */
export class Rig {
  readonly engine: ChartEngine;
  readonly interaction: Interaction;
  readonly port: DrawingPort | undefined;
  /** Every event the chart sent, in order. */
  readonly sent: { name: ChartEventName; event: unknown }[] = [];
  now = 0;
  readonly #timers: Pending[] = [];
  readonly #clicks = new ClickCounter();
  readonly #counts = new Map<number, number>();

  constructor(options: RigOptions = {}) {
    this.port = options.port;
    this.engine = testEngine({
      now: () => this.now,
      ...(options.port === undefined ? {} : { drawings: options.port }),
    });
    this.interaction = new Interaction(this.engine, {
      ...(options.look === true ? { look: true } : {}),
      now: () => this.now,
      timer: (ms, callback) => {
        const pending: Pending = { at: this.now + ms, callback, cancelled: false };
        this.#timers.push(pending);
        return () => {
          pending.cancelled = true;
        };
      },
    });
    const names: ChartEventName[] = [
      'viewportChanged',
      'crosshairMoved',
      'drawingCommands',
      'contextMenu',
      'toolFinished',
      'drawingHovered',
      'drawingsSelected',
      'paneAction',
      'textEditRequested',
      'drawingPropertiesRequested',
    ];
    for (const name of names) {
      this.engine.on(name, (event) => {
        this.sent.push({ name, event });
      });
    }
    this.engine.setBars(options.bars ?? series(400));
    this.paint();
  }

  /** The events of one kind the chart sent. */
  events<Name extends ChartEventName>(name: Name): ChartEvents[Name][] {
    return this.sent
      .filter((entry) => entry.name === name)
      .map((entry) => entry.event as ChartEvents[Name]);
  }

  frame(): FrameState {
    return this.engine.frame();
  }

  /** Paints whatever waits, as an animation frame does. */
  paint(): { scene: RecordingContext; overlay: RecordingContext } {
    const contexts = { scene: new RecordingContext(), overlay: new RecordingContext() };
    this.engine.paint(contexts);
    return contexts;
  }

  /** Lets `ms` pass: due timers fire in order, then a frame is painted. */
  advance(ms: number): void {
    const until = this.now + ms;
    for (;;) {
      const due = this.#timers
        .filter((timer) => !timer.cancelled && timer.at <= until)
        .sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      due.cancelled = true;
      this.now = Math.max(this.now, due.at);
      due.callback();
      // A frame follows what the timer changed, as the animation frame it asks for does.
      this.paint();
    }
    this.now = until;
    this.paint();
  }

  /** One pointer event at `at`, a frame after the last. */
  send(phase: PointerPhase, at: Point, options: Send = {}): void {
    this.advance(16);
    const kind = options.kind ?? 'mouse';
    const id = options.id ?? (kind === 'mouse' ? 1 : 10);
    const button =
      options.button === undefined
        ? phase === 'down' || phase === 'up'
          ? 'primary'
          : null
        : options.button;
    let clickCount = 0;
    if (phase === 'down' && button === 'primary') {
      clickCount = this.#clicks.press(kind, at.x, at.y, this.now);
      this.#counts.set(id, clickCount);
    } else if (phase === 'up' && button === 'primary') {
      clickCount = this.#counts.get(id) ?? 1;
    }
    const pressed =
      options.pressed ??
      (phase === 'down' ? button === 'primary' : phase === 'move' ? this.#counts.has(id) : false);
    if (phase === 'up' || phase === 'cancel') this.#counts.delete(id);
    this.interaction.pointer({
      phase,
      x: at.x,
      y: at.y,
      pointerId: id,
      pointerType: kind,
      isPrimary: options.isPrimary ?? true,
      coarse: kind === 'touch',
      button,
      pressed,
      shiftKey: options.shiftKey ?? false,
      altKey: options.altKey ?? false,
      ctrlKey: options.modKey ?? false,
      metaKey: false,
      modKey: options.modKey ?? false,
      clickCount,
      time: this.now,
    });
    this.paint();
  }

  /** Moves the pointer to `at`, then presses (`press`). */
  press(at: Point, options: Send = {}): void {
    if ((options.kind ?? 'mouse') !== 'touch') this.send('move', at, { ...options, button: null });
    this.send('down', at, options);
  }

  /** Moves the held pointer to `to` over six frames, as a hand does (`drag_to`). */
  dragTo(from: Point, to: Point, options: Send = {}): void {
    for (let step = 1; step <= 6; step += 1) {
      const t = step / 6;
      this.send(
        'move',
        { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t },
        {
          ...options,
          button: null,
        },
      );
    }
  }

  release(at: Point, options: Send = {}): void {
    this.send('up', at, options);
  }

  /** Press, move and release (`drag`). */
  drag(from: Point, dx: number, dy: number, options: Send = {}): void {
    const to = plus(from, dx, dy);
    this.press(from, options);
    this.dragTo(from, to, options);
    this.release(to, options);
  }

  /** A wheel event at `at`, in pixels. */
  wheel(at: Point, deltaX: number, deltaY: number, zoom = false): void {
    this.advance(16);
    this.interaction.wheel({ x: at.x, y: at.y, deltaX, deltaY, zoom });
    this.paint();
  }

  /** A key the app hands the chart; returns whether it was spent. */
  key(key: string): boolean {
    const spent = this.engine.key({
      key,
      code: key,
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
    });
    this.paint();
    return spent;
  }

  /** DegenView's `in_plot`: 300 across and 180 down the chart. */
  inPlot(): Point {
    return { x: 300, y: 180 };
  }

  onPriceAxis(): Point {
    return { x: this.frame().size.cssWidth - 20, y: 180 };
  }

  onTimeAxis(): Point {
    const { timeAxis } = this.frame();
    return { x: 300, y: timeAxis.y + timeAxis.height - 6 };
  }

  offset(): number {
    return this.engine.viewport.horizontal.rightOffset;
  }

  visible(): number {
    return this.engine.viewport.horizontal.visible;
  }

  slotWidth(): number {
    return this.frame().window.slotWidth;
  }

  /** The price range the axis shows. */
  range(): [number, number] {
    const scale = this.frame().scale;
    if (scale === null) throw new Error('the chart shows no prices');
    return [scale.minimum, scale.maximum];
  }

  /** The (fractional) bar index drawn at `x` (`bar_at`). */
  barAt(x: number): number {
    const { plot, window } = this.frame();
    return (x - plot.x) / window.slotWidth - 0.5 - window.lead + window.start;
  }

  /** The x a bar is drawn at (`x_of`). */
  xOf(index: number): number {
    return this.frame().projection.x(index);
  }

  /** The cursor the host shows. */
  cursor(): string {
    return this.interaction.cursor();
  }
}
