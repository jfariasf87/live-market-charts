// Ported from DegenView src/ui/chart/card/sync.rs (`takes_part_in_sync`, `follow_sync`,
// `end_sync_frame`, `publish_sync`) and the turn the workspace gives each chart of a layout
// (`ChartWorkspace::render_grid`: hear the others, draw, tell them; `SyncHub::end_frame` after
// the last) (GPL-3.0-only).
// The charts of one layout, linked: a pan or a zoom on one carries over to the others by time
// (chart-sync.md), and the crosshair is shown on every chart at the instant the pointer is at. The
// maths is core's (`@md/core/chart/sync`); this is the coordination between live charts, driven by
// their events instead of a frame loop: a user's move publishes at once and every other chart
// follows in the same turn, so no chart trails another.
import { horizontalChangeBetween, isLinked, SyncHub, TimeAxis } from '@md/core/chart/sync';
import type { HorizontalViewport } from '@md/core/chart/viewport';
import { DEFAULT_LAYOUT_LINKING, DEFAULT_TIME_SYNC, type TimeSync } from '@md/protocol/layout';
import {
  barList,
  type ChartHandle,
  type CrosshairMovedEvent,
  type LinkState,
  timeIndex,
  type ViewportChangedEvent,
} from '../api/index.ts';

/** What of a chart its links use: its events, its time axis, and the moves it takes. */
export type LinkedChart = Pick<
  ChartHandle,
  'on' | 'linkState' | 'followLink' | 'showLinkedCrosshair'
>;

/** What a layout's links are made with. */
export interface ChartLinksOptions {
  /** Which part of the navigation carries over; absent is `DEFAULT_TIME_SYNC` (both). */
  readonly timeSync?: TimeSync;
  /** Whether the crosshair is shared; absent is the layout default (on). */
  readonly crosshair?: boolean;
  /**
   * Calls `callback` on the next animation frame (default `requestAnimationFrame`): a burst of
   * zooming ends with the first frame in which nobody zoomed (`SyncHub::end_frame`).
   */
  readonly requestFrame?: (callback: () => void) => void;
  /** The hub the layout's events go through; one of its own by default. */
  readonly hub?: SyncHub<string>;
}

interface Member {
  readonly chart: LinkedChart;
  /** The view it showed after its last change, which the next user move is measured from. */
  last: HorizontalViewport | null;
  readonly stop: () => void;
}

function nextFrame(callback: () => void): void {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => callback());
  else setTimeout(callback, 16);
}

function axisOf(state: LinkState): TimeAxis {
  return new TimeAxis(barList(state.bars));
}

/**
 * The links between the charts of one layout (DegenView's `ChartWorkspace` with its `SyncHub`;
 * nothing is global, so another layout, tab or window is never touched). The app adds each chart
 * with an id unique in the layout, sets what is linked as the layout's settings change, and removes
 * a chart when it leaves or is destroyed.
 *
 * - Only a user's move leads (`viewportChanged` with cause `user`): live bars, the app's own
 *   `setViewport` and a follower's move never do, so the charts never echo each other.
 * - A follower is matched by time on its own bars, whatever its timeframe, width or history;
 *   one whose history ends before the leader's time goes as far as it can and moves on when
 *   older bars arrive (`barsChanged`).
 * - A price-based chart (`linkState()` is `null`) neither leads nor follows, nor shows another
 *   chart's crosshair.
 */
export class ChartLinks {
  readonly #members = new Map<string, Member>();
  readonly #hub: SyncHub<string>;
  readonly #requestFrame: (callback: () => void) => void;
  #timeSync: TimeSync;
  #crosshair: boolean;
  /** A frame is asked for, to end a zoom burst. */
  #frameAsked = false;
  /** Someone zoomed since the last frame. */
  #zoomed = false;
  /** The chart the pointer's crosshair is on. */
  #pointerOn: string | null = null;

  constructor(options: ChartLinksOptions = {}) {
    this.#timeSync = options.timeSync ?? DEFAULT_TIME_SYNC;
    this.#crosshair = options.crosshair ?? DEFAULT_LAYOUT_LINKING.crosshair;
    this.#requestFrame = options.requestFrame ?? nextFrame;
    this.#hub = options.hub ?? new SyncHub<string>();
  }

  /**
   * Links `chart` under `id`, unique in the layout; adding an id again replaces its chart. A chart
   * that joins follows the newest navigation the others made, once it has bars. Returns what
   * removes it.
   */
  add(id: string, chart: LinkedChart): () => void {
    this.remove(id);
    const stops = [
      chart.on('viewportChanged', (event) => this.#viewportChanged(id, event)),
      chart.on('barsChanged', () => this.#barsChanged(id)),
      chart.on('crosshairMoved', (event) => this.#crosshairMoved(id, event)),
    ];
    const member: Member = {
      chart,
      last: chart.linkState()?.horizontal ?? null,
      stop: () => {
        for (const stop of stops) stop();
      },
    };
    this.#members.set(id, member);
    this.#deliver(id);
    return () => {
      if (this.#members.get(id) === member) this.remove(id);
    };
  }

  /** Unlinks the chart `id` (it left the layout, or went): its linked crosshair goes too. */
  remove(id: string): void {
    const member = this.#members.get(id);
    if (member === undefined) return;
    member.stop();
    this.#members.delete(id);
    this.#hub.forget(id);
    member.chart.showLinkedCrosshair(null);
    if (this.#pointerOn === id) this.#showCrosshair(id, null);
  }

  /**
   * What carries over from now on. Turning a switch on moves nothing until the next navigation,
   * and turning one off leaves every chart where it is; what was under way is forgotten.
   */
  setTimeSync(settings: TimeSync): void {
    if (
      settings.horizontalPosition === this.#timeSync.horizontalPosition &&
      settings.horizontalZoom === this.#timeSync.horizontalZoom
    ) {
      return;
    }
    this.#timeSync = settings;
    this.#hub.reset();
  }

  /** Whether the crosshair is shared; off takes every other chart's column away. */
  setCrosshair(linked: boolean): void {
    if (linked === this.#crosshair) return;
    this.#crosshair = linked;
    if (!linked) {
      for (const member of this.#members.values()) member.chart.showLinkedCrosshair(null);
    }
  }

  /** Unlinks every chart. */
  dispose(): void {
    for (const id of [...this.#members.keys()]) this.remove(id);
  }

  // MARK: Navigation

  #viewportChanged(id: string, event: ViewportChangedEvent): void {
    const member = this.#members.get(id);
    if (member === undefined) return;
    const state = member.chart.linkState();
    const before = member.last;
    member.last = state?.horizontal ?? null;
    // Only the user's navigation leads; anything else just moves the baseline.
    if (event.cause !== 'user' || state === null || before === null) return;
    if (!isLinked(this.#timeSync)) return;
    const change = horizontalChangeBetween(before, state.horizontal, axisOf(state));
    if (change === null) return;
    this.#hub.publish(id, change);
    if (change.zoom !== null) {
      this.#zoomed = true;
      this.#askFrame();
    }
    for (const other of this.#members.keys()) {
      if (other !== id) this.#deliver(other);
    }
  }

  /** New or older bars: a chart that was loading, or short of the leader's time, may follow now. */
  #barsChanged(id: string): void {
    const member = this.#members.get(id);
    if (member === undefined) return;
    member.last = member.chart.linkState()?.horizontal ?? null;
    this.#deliver(id);
  }

  /** Brings `id` to where the newest navigation put the others, unless a hand is moving it. */
  #deliver(id: string): void {
    const member = this.#members.get(id);
    const state = member?.chart.linkState() ?? null;
    if (member === undefined || state === null || state.navigating) return;
    const delivery = this.#hub.deliver(id, this.#timeSync, axisOf(state), state.horizontal);
    if (delivery.changed) member.chart.followLink(delivery.viewport);
  }

  #askFrame(): void {
    if (this.#frameAsked) return;
    this.#frameAsked = true;
    this.#requestFrame(() => {
      this.#frameAsked = false;
      const zoomed = this.#zoomed;
      this.#zoomed = false;
      this.#hub.endFrame();
      // The burst lives on while frames keep zooming; the next one without a zoom ends it.
      if (zoomed) this.#askFrame();
    });
  }

  // MARK: The crosshair

  #crosshairMoved(id: string, event: CrosshairMovedEvent): void {
    if (event.position === null) {
      // The pointer left this chart; it may already be on another one.
      if (this.#pointerOn === id) {
        this.#pointerOn = null;
        this.#showCrosshair(id, null);
      }
      return;
    }
    this.#pointerOn = id;
    const state = this.#members.get(id)?.chart.linkState() ?? null;
    this.#showCrosshair(id, state === null ? null : instantAt(state, event.position.time));
  }

  /**
   * Every chart but `from` shows its column at `instant`, wherever that is on its own bars; `from`
   * shows none of another's, so none is left behind when the pointer leaves it.
   */
  #showCrosshair(from: string, instant: number | null): void {
    if (!this.#crosshair) return;
    for (const [id, member] of this.#members) {
      const state = id === from ? null : member.chart.linkState();
      member.chart.showLinkedCrosshair(
        instant === null || state === null ? null : columnTime(state, instant),
      );
    }
  }
}

/**
 * The instant a chart's crosshair points at (`TimeAxis::time_at` at its slot position). The chart
 * reports the time of the bar index under the pointer, a bar centred on its index, which is half a
 * slot short of the slot position the time axis measures from.
 */
export function instantAt(state: LinkState, time: number): number | null {
  const index = timeIndex(state.bars).indexOf(time);
  return axisOf(state).timeAt(index + 0.5);
}

/**
 * The time `showLinkedCrosshair` takes for the column at `instant` on a chart (`TimeAxis::x_at`):
 * the inverse of `instantAt`, on that chart's own bars.
 */
export function columnTime(state: LinkState, instant: number): number | null {
  const slot = axisOf(state).xAt(instant);
  return slot === null ? null : timeIndex(state.bars).timeAt(slot - 0.5);
}
