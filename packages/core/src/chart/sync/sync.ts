// Ported from DegenView src/model/chart/sync/mod.rs (GPL-3.0-only).
// Linked charts: how one chart's horizontal navigation carries over to the others of its layout.
//
// Nothing here keeps a viewport. A chart's `HorizontalViewport` stays the one description of what
// it shows; this module only *translates* it. The leader's change is described in market time
// (`HorizontalChange`), and each follower turns that time back into its own bars (`follow`). A bar
// index means nothing across symbols, timeframes or sessions, so time is the one coordinate the
// charts share.
import type { Candle } from '@md/protocol/base';
import { type ChartId, DEFAULT_TIME_SYNC, type TimeSync } from '@md/protocol/layout';
import { clamp, roundHalfAway } from '../canvas/numbers.ts';
import {
  clampHorizontal,
  followsLatest,
  type HorizontalViewport,
  offsetLimits,
  setVisible,
} from '../viewport/index.ts';

// MARK: Settings

/** Every chart navigates alone (`ChartSyncSettings::UNLINKED`). */
export const UNLINKED_TIME_SYNC: TimeSync = Object.freeze({
  horizontalPosition: false,
  horizontalZoom: false,
});

/** Whether anything is linked (`ChartSyncSettings::is_linked`). */
export function isLinked(settings: TimeSync): boolean {
  return settings.horizontalPosition || settings.horizontalZoom;
}

/**
 * Decodes a `TimeSync` object leniently with `DEFAULT_TIME_SYNC` for absent fields (matching
 * DegenView's `#[serde(default)]` on `ChartSyncSettings`). Accepts both our protocol camelCase
 * keys and DegenView's legacy snake_case keys. Our own layouts validate strictly with
 * `@md/protocol/layout`'s `TimeSync`.
 */
export function decodeTimeSync(raw: unknown): TimeSync {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ...DEFAULT_TIME_SYNC };
  }
  const record = raw as Record<string, unknown>;
  const pos = record.horizontalPosition ?? record.horizontal_position;
  const zoom = record.horizontalZoom ?? record.horizontal_zoom;
  return {
    horizontalPosition: typeof pos === 'boolean' ? pos : DEFAULT_TIME_SYNC.horizontalPosition,
    horizontalZoom: typeof zoom === 'boolean' ? zoom : DEFAULT_TIME_SYNC.horizontalZoom,
  };
}

// MARK: Time

/** A span of market time, in milliseconds since the epoch (`TimeRange`). */
export interface TimeRange {
  readonly left: number;
  readonly right: number;
}

/**
 * A chart's bars as a time scale (`TimeAxis`).
 *
 * Slot edges count from the oldest bar: edge `i` is where bar `i` begins, edge `length` where the
 * newest ends. Between two edges time is interpolated, so a weekend inside a stock chart is one
 * slot wide and the map stays continuous and strictly increasing. Beyond either end it continues
 * at the length of the first or last bar, which is what empty space on a chart means: no bars are
 * invented, only a position in time.
 *
 * A bar lasts from its open to its close. Providers whose bars are points (a prediction market's
 * price, a raw pool trade) close the instant they open; such a bar lasts as long as the spacing to
 * its neighbour, so empty space past either end is not a millisecond per slot.
 */
export class TimeAxis {
  readonly #bars: readonly Candle[];

  constructor(bars: readonly Candle[]) {
    this.#bars = bars;
  }

  get length(): number {
    return this.#bars.length;
  }

  /** Time of slot edge `index`, `0..=length`. */
  #edge(index: number): number {
    const bar = this.#bars[index];
    if (bar !== undefined) {
      return bar.openTime;
    }
    const lastIndex = this.#bars.length - 1;
    const last = this.#bars[lastIndex];
    return last === undefined ? 0 : last.openTime + this.span(lastIndex);
  }

  /**
   * How long bar `index` lasts, never less than a millisecond: its own open-to-close, or for a bar
   * that closes as it opens, the spacing to the next bar's open (the last bar takes the spacing
   * before it, a lone bar a millisecond).
   */
  span(index: number): number {
    const bar = this.#bars[index];
    if (bar === undefined) {
      return 1;
    }
    const own = bar.closeTime - bar.openTime + 1;
    if (own > 1) {
      return own;
    }
    const next = this.#bars[index + 1];
    const before = index > 0 ? this.#bars[index - 1] : undefined;
    let spacing = 1;
    if (next !== undefined) {
      spacing = next.openTime - bar.openTime;
    } else if (before !== undefined) {
      spacing = bar.openTime - before.openTime;
    }
    return Math.max(spacing, 1);
  }

  /**
   * The timestamp (ms) at slot position `x`, `null` for an empty chart or a number no chart can
   * place (`TimeAxis::time_at`).
   */
  timeAt(x: number): number | null {
    const len = this.#bars.length;
    if (len === 0 || !Number.isFinite(x)) {
      return null;
    }
    if (x <= 0) {
      return this.#edge(0) + x * this.span(0);
    }
    if (x >= len) {
      return this.#edge(len) + (x - len) * this.span(len - 1);
    }
    const index = Math.floor(x);
    const from = this.#edge(index);
    const to = this.#edge(index + 1);
    return from + (to - from) * (x - index);
  }

  /** The slot position of timestamp `time` (ms): the inverse of `timeAt` (`TimeAxis::x_at`). */
  xAt(time: number): number | null {
    const len = this.#bars.length;
    if (len === 0 || !Number.isFinite(time)) {
      return null;
    }
    const start = this.#edge(0);
    const end = this.#edge(len);
    if (time <= start) {
      return (time - start) / this.span(0);
    }
    if (time >= end) {
      return len + (time - end) / this.span(len - 1);
    }
    // The bar that has begun by `time`; at least the first, as `time > start`.
    let lo = 0;
    let hi = len;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const bar = this.#bars[mid];
      if (bar !== undefined && bar.openTime <= time) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    const index = Math.max(lo - 1, 0);
    const from = this.#edge(index);
    const to = this.#edge(index + 1);
    return to > from ? index + (time - from) / (to - from) : index;
  }

  /** The time range a viewport shows, `null` for an empty chart (`TimeAxis::range_of`). */
  rangeOf(view: HorizontalViewport): TimeRange | null {
    const rightEdge = this.#bars.length - view.rightOffset;
    const left = this.timeAt(rightEdge - view.visible);
    const right = this.timeAt(rightEdge);
    if (left === null || right === null) {
      return null;
    }
    return { left, right };
  }
}

// MARK: Change

/** How the bar count changed (`Zoom`). */
export interface Zoom {
  /** Bars across the plot before the change. */
  readonly from: number;
  /** And after it. */
  readonly to: number;
}

/**
 * What one frame of the user's navigation did to a chart's horizontal viewport, in terms any other
 * chart can use (`HorizontalChange`).
 */
export interface HorizontalChange {
  /** The time range the chart shows now. */
  readonly range: TimeRange;
  /** The chart holds its newest bar: the other charts go to theirs. */
  readonly latest: boolean;
  /** The right edge moved. */
  readonly moved: boolean;
  /** The bar count changed. */
  readonly zoom: Zoom | null;
}

/**
 * What turned `before` into `after` on a chart with these bars, or `null` when nothing the charts
 * share changed (`HorizontalChange::between`). The vertical viewport is not an input, so it cannot
 * be described.
 */
export function horizontalChangeBetween(
  before: HorizontalViewport,
  after: HorizontalViewport,
  axis: TimeAxis,
): HorizontalChange | null {
  const moved = Math.abs(after.rightOffset - before.rightOffset) > 1e-9;
  const zoom: Zoom | null =
    after.visible !== before.visible ? { from: before.visible, to: after.visible } : null;
  if (!moved && zoom === null) {
    return null;
  }
  const range = axis.rangeOf(after);
  if (range === null) {
    return null;
  }
  return {
    range,
    latest: followsLatest(after),
    moved,
    zoom,
  };
}

/**
 * How a follower scales its bar count for a leader's zoom: the burst's total factor applied to the
 * count the follower had when the burst began, so rounding never accumulates (`ZoomFollow`).
 */
export interface ZoomFollow {
  readonly factor: number;
  readonly startVisible: number;
}

/** A follower's viewport after a change, and whether it got all the way there (`Followed`). */
export interface Followed {
  readonly viewport: HorizontalViewport;
  /**
   * False when the chart's history ends before the leader's time: it stays at its oldest bars and
   * may try again once older ones load.
   */
  readonly reached: boolean;
}

/**
 * Where a follower goes for `change`, given its own bars and what is linked (`follow`).
 *
 * Only the horizontal viewport is read or written, so a chart's price scale cannot be affected.
 */
export function follow(
  settings: TimeSync,
  change: HorizontalChange,
  zoom: ZoomFollow | null,
  axis: TimeAxis,
  current: HorizontalViewport,
): Followed {
  const total = axis.length;
  let next: HorizontalViewport = { visible: current.visible, rightOffset: current.rightOffset };
  const unchanged: Followed = { viewport: next, reached: true };
  if (total === 0) {
    return unchanged;
  }
  const zooms = settings.horizontalZoom && change.zoom !== null;
  const moves = settings.horizontalPosition && change.moved;
  // Where the leader's right edge lies on this chart, and where this chart puts its own: the
  // newest bar when the leader holds its newest, which a lagging feed would otherwise miss by one.
  const edge = axis.xAt(change.range.right);
  const right = change.latest ? total : edge;

  let wantedOffset: number | null = null;
  let reached = true;
  if (zooms && settings.horizontalPosition) {
    // Both linked: the follower shows the leader's time range, counted in this chart's bars.
    const left = axis.xAt(change.range.left);
    if (edge === null || right === null || left === null) {
      return unchanged;
    }
    // A leader holding its newest bar shows no space past it, so a chart whose data ended earlier
    // does not count the time between its newest bar and the leader's as bars.
    const effectiveEdge = change.latest ? Math.min(edge, total) : edge;
    const span = effectiveEdge - left;
    if (span > 0) {
      const wanted = Math.max(roundHalfAway(span), 1);
      next = setVisible(next, wanted, total);
      // A chart with less history cannot show all of it yet; older bars may still load.
      reached = next.visible >= wanted;
      wantedOffset = total - right;
    }
  } else if (zooms && zoom !== null) {
    // Only zoom linked: the same factor about the follower's own right edge.
    const wanted = roundHalfAway(zoom.startVisible * zoom.factor);
    if (Number.isFinite(wanted) && wanted >= 1) {
      next = setVisible(next, wanted, total);
    }
  }
  if (moves && wantedOffset === null && right !== null) {
    wantedOffset = total - right;
  }

  if (wantedOffset !== null && Number.isFinite(wantedOffset)) {
    const [low, high] = offsetLimits(next, total);
    // Only the older end is worth another try: older bars may still load. Space past the newest
    // bar is bounded for every chart alike.
    reached = reached && wantedOffset <= high + 1e-6;
    next = { visible: next.visible, rightOffset: clamp(wantedOffset, low, high) };
  }
  next = clampHorizontal(next, total);
  return { viewport: next, reached };
}

// MARK: Coordination

/** One change published by the chart the user is navigating (`SyncEvent`). */
export interface SyncEvent<Id = ChartId> {
  /** The leader: it never applies its own event. */
  readonly origin: Id;
  /** Grows with every event, so a chart applies each at most once. */
  readonly sequence: number;
  readonly change: HorizontalChange;
}

/** The result of delivering pending sync events to a follower (`SyncHub::deliver`). */
export interface Delivery {
  readonly viewport: HorizontalViewport;
  readonly changed: boolean;
}

interface ZoomBase<Id> {
  readonly origin: Id;
  readonly leaderStart: number;
  readonly followers: Map<Id, number>;
}

/**
 * Carries a layout's navigation events from the chart being navigated to the others (`SyncHub`).
 *
 * A layout owns one; it holds no viewport. Only the newest event is kept: a position is a time,
 * and a zoom is measured from the burst's start, so skipping an event loses nothing. A follower's
 * own change is never published, which is what keeps the charts from echoing each other.
 */
export class SyncHub<Id = ChartId> {
  #sequence = 0;
  #event: SyncEvent<Id> | null = null;
  /** The newest event each chart has applied (or published). */
  readonly #seen = new Map<Id, number>();
  #zoom: ZoomBase<Id> | null = null;
  #zoomedThisFrame = false;
  /** Followers whose history ended before the leader's time, and where the leader stands. */
  readonly #behind = new Set<Id>();
  #target: HorizontalChange | null = null;

  /** The chart `origin` was navigated by the user (`SyncHub::publish`). */
  publish(origin: Id, change: HorizontalChange): void {
    this.#sequence += 1;
    this.#seen.set(origin, this.#sequence);
    this.#behind.delete(origin);
    this.#event = { origin, sequence: this.#sequence, change };
    this.#target = change;
    if (change.zoom !== null) {
      this.#zoomedThisFrame = true;
      if (this.#zoom === null || this.#zoom.origin !== origin) {
        this.#zoom = {
          origin,
          leaderStart: change.zoom.from,
          followers: new Map(),
        };
      }
    } else {
      this.#zoom = null;
    }
  }

  /** The newest event (`SyncHub::latest_event`). */
  latestEvent(): SyncEvent<Id> | null {
    return this.#event;
  }

  /**
   * Brings chart `id`, which holds `axis`' bars and shows `view`, up to date. Returns the new
   * viewport and whether it changed (`SyncHub::deliver`).
   */
  deliver(id: Id, settings: TimeSync, axis: TimeAxis, view: HorizontalViewport): Delivery {
    // A chart still loading hears nothing: the event stays unseen, so it applies once bars arrive,
    // unless a newer one supersedes it.
    if (!isLinked(settings) || axis.length === 0) {
      return { viewport: view, changed: false };
    }
    const fresh =
      this.#event !== null &&
      this.#event.origin !== id &&
      this.#seen.get(id) !== this.#event.sequence
        ? this.#event
        : null;
    let change: HorizontalChange;
    if (fresh !== null) {
      this.#seen.set(id, fresh.sequence);
      change = fresh.change;
    } else if (this.#behind.has(id) && this.#target !== null) {
      // Still short of the leader's time: older bars may have arrived.
      change = this.#target;
    } else {
      return { viewport: view, changed: false };
    }
    const zoom = this.#zoomFor(id, change, view);
    const followed = follow(settings, change, zoom, axis, view);
    this.#behind.delete(id);
    if (!followed.reached) {
      this.#behind.add(id);
    }
    const changed =
      followed.viewport.visible !== view.visible ||
      followed.viewport.rightOffset !== view.rightOffset;
    return { viewport: followed.viewport, changed };
  }

  #zoomFor(id: Id, change: HorizontalChange, view: HorizontalViewport): ZoomFollow | null {
    if (change.zoom === null || this.#zoom === null) {
      return null;
    }
    let startVisible = this.#zoom.followers.get(id);
    if (startVisible === undefined) {
      startVisible = view.visible;
      this.#zoom.followers.set(id, startVisible);
    }
    if (this.#zoom.leaderStart <= 0) {
      return null;
    }
    return {
      factor: change.zoom.to / this.#zoom.leaderStart,
      startVisible,
    };
  }

  /**
   * Call once after every chart has been drawn: a burst of zooming ends with the first frame that
   * did not zoom (`SyncHub::end_frame`).
   */
  endFrame(): void {
    if (!this.#zoomedThisFrame) {
      this.#zoom = null;
    }
    this.#zoomedThisFrame = false;
  }

  /** The linked settings changed: whatever was under way is over, and nothing jumps (`reset`). */
  reset(): void {
    this.#sequence = 0;
    this.#event = null;
    this.#seen.clear();
    this.#zoom = null;
    this.#zoomedThisFrame = false;
    this.#behind.clear();
    this.#target = null;
  }

  /** A chart left the layout (`SyncHub::forget`). */
  forget(id: Id): void {
    this.#seen.delete(id);
    this.#behind.delete(id);
    this.#zoom?.followers.delete(id);
    if (this.#event !== null && this.#event.origin === id) {
      this.#event = null;
    }
  }
}
