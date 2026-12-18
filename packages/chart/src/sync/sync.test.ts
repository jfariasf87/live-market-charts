// Ported from DegenView src/ui/chart/card/sync_tests.rs (GPL-3.0-only).
// Linked navigation through the charts' own pointer input: several charts linked as a layout links
// them, the user dragging, scrolling and zooming one of them. DegenView draws them in one egui
// frame; here each chart is a `Rig` (its engine and its interaction), and the links hear their
// events, so a follower moves in the same turn as its leader.
//
// Not ported: `linked_drag_frame_cost_report` (an ignored measurement, not a check), and
// `zoom_out_is_followed_like_any_navigation_and_does_not_echo` and
// `undoing_a_zoom_moves_the_linked_charts_back_too`: the engine has no zoom out or view undo yet
// (K-03 left both to W-02b), so there is nothing to follow. Zoom In's rectangle, which it has, is
// ported without its zoom-history lines.
import { SyncHub, TimeAxis, type TimeRange, UNLINKED_TIME_SYNC } from '@md/core/chart/sync';
import { type HorizontalViewport, isDefaultVertical } from '@md/core/chart/viewport';
import { BAR_STRIDE } from '@md/protocol/base';
import { DEFAULT_VISIBLE_BARS, type TimeSync } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import { barList, ZOOM_IN } from '../api/index.ts';
import { type Point, plus, Rig } from '../interaction/testing.ts';
import { ChartLinks } from './links.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = 1_700_000_000_000;
const HEIGHT = 520;

const POSITION: TimeSync = { horizontalPosition: true, horizontalZoom: false };
const ZOOM: TimeSync = { horizontalPosition: false, horizontalZoom: true };
const BOTH: TimeSync = { horizontalPosition: true, horizontalZoom: true };

/** egui's wheel points as a browser's pixels: a 40-point line is a 100 px notch. */
const WHEEL_PIXELS_PER_POINT = 100 / 40;

/** DegenView's `series`: `count` bars `step` apart from `start`. */
function series(start: number, step: number, count: number): Float64Array {
  const block = new Float64Array(count * BAR_STRIDE);
  for (let index = 0; index < count; index += 1) {
    const close = 100 + Math.sin(index * 0.3) * 20 + index * 0.1;
    block.set(
      [
        start + index * step,
        start + (index + 1) * step - 1,
        close - 1,
        close + 2,
        close - 3,
        close,
        10,
      ],
      index * BAR_STRIDE,
    );
  }
  return block;
}

/** The bar after `block`'s last, one `step` on. */
function nextBar(block: Float64Array, step: number): Float64Array {
  const last = block[block.length - BAR_STRIDE] ?? 0;
  return series(last + step, step, 1);
}

/** One chart of the layout: its bars and how wide it is drawn. */
interface Member {
  readonly bars: Float64Array;
  readonly width: number;
}

/** Charts side by side, linked as the layout links them (`Linked`). */
class Linked {
  readonly rigs: Rig[];
  readonly hub = new SyncHub<string>();
  readonly links: ChartLinks;
  #frames: (() => void)[] = [];

  constructor(settings: TimeSync, members: readonly Member[]) {
    this.links = new ChartLinks({
      timeSync: settings,
      hub: this.hub,
      requestFrame: (callback) => this.#frames.push(callback),
    });
    this.rigs = members.map((member, index) => {
      const rig = new Rig({ bars: member.bars });
      rig.engine.resize({ cssWidth: member.width, cssHeight: HEIGHT, dpr: 1 });
      rig.paint();
      this.links.add(String(index + 1), rig.engine);
      return rig;
    });
    this.frames(3);
  }

  /** Two charts of the same bars, one wide and one narrow. */
  static pair(settings: TimeSync): Linked {
    const bars = series(T0, HOUR, 800);
    return new Linked(settings, [
      { bars, width: 700 },
      { bars, width: 420 },
    ]);
  }

  /** One animation frame: what the links asked for runs. */
  frame(): void {
    const due = this.#frames;
    this.#frames = [];
    for (const callback of due) callback();
  }

  frames(count: number): void {
    for (let step = 0; step < count; step += 1) this.frame();
  }

  /** One pointer event on chart `chart`, a frame after the last. */
  send(chart: number, phase: 'move' | 'down' | 'up', at: Point): void {
    this.rig(chart).send(phase, at);
    this.frame();
  }

  /** A drag by `(dx, dy)` from `from` over six moves, released at the end (`drag`). */
  drag(chart: number, from: Point, dx: number, dy: number): void {
    this.send(chart, 'move', from);
    this.send(chart, 'down', from);
    for (let step = 1; step <= 6; step += 1) {
      this.send(chart, 'move', plus(from, (dx * step) / 6, (dy * step) / 6));
    }
    this.send(chart, 'up', plus(from, dx, dy));
    this.frame();
  }

  /** A wheel turn of `points` (egui's, up is positive: zooming in) at `at` (`wheel`). */
  wheel(chart: number, at: Point, points: number): void {
    this.send(chart, 'move', at);
    this.rig(chart).wheel(at, 0, -points * WHEEL_PIXELS_PER_POINT);
    this.frames(5);
  }

  rig(chart: number): Rig {
    const rig = this.rigs[chart];
    if (rig === undefined) throw new Error(`no chart ${chart}`);
    return rig;
  }

  inPlot(chart: number): Point {
    return { x: this.rig(chart).frame().size.cssWidth * 0.4, y: 180 };
  }

  onPriceAxis(chart: number): Point {
    return { x: this.rig(chart).frame().size.cssWidth - 20, y: 180 };
  }

  onTimeAxis(chart: number): Point {
    return { x: this.rig(chart).frame().size.cssWidth * 0.4, y: HEIGHT - 6 };
  }

  view(chart: number): HorizontalViewport {
    return this.rig(chart).engine.viewport.horizontal;
  }

  /** Sets a chart's view as the app does, which nothing follows (`set_view`). */
  setView(chart: number, visible: number, rightOffset: number): void {
    const { engine } = this.rig(chart);
    engine.moveViewport({ ...engine.viewport, horizontal: { visible, rightOffset } }, 'api');
  }

  range(chart: number): TimeRange {
    const { engine } = this.rig(chart);
    const range = new TimeAxis(barList(engine.frame().bars)).rangeOf(engine.viewport.horizontal);
    if (range === null) throw new Error('no bars');
    return range;
  }

  slotWidth(chart: number): number {
    return this.rig(chart).frame().window.slotWidth;
  }

  verticalIsDefault(chart: number): boolean {
    return isDefaultVertical(this.rig(chart).engine.viewport.vertical);
  }

  /** A new bar on every chart, as the live feed hands it over. */
  newBar(step = HOUR): void {
    for (const rig of this.rigs) {
      const { candles } = rig.frame();
      rig.engine.spliceBars(candles.length / BAR_STRIDE, nextBar(candles, step));
    }
  }

  sequence(): number | null {
    return this.hub.latestEvent()?.sequence ?? null;
  }
}

function near(a: number, b: number, tolerance: number): boolean {
  return Math.abs(a - b) <= tolerance;
}

const DEFAULT_HORIZONTAL = { visible: DEFAULT_VISIBLE_BARS, rightOffset: 0 };

describe('position (sync_tests.rs)', () => {
  it('dragging_a_chart_moves_the_others_to_the_same_time_and_keeps_their_zoom', () => {
    const linked = Linked.pair(POSITION);
    linked.setView(1, 300, 0);
    const ownZoom = linked.view(1).visible;
    linked.drag(0, linked.inPlot(0), 150, 0);
    expect(linked.view(0).rightOffset, 'the dragged chart moved').toBeGreaterThan(0);
    expect(linked.range(0).right).toBe(linked.range(1).right);
    expect(linked.view(1).visible, 'zoom stays its own').toBe(ownZoom);
    expect(linked.view(0).visible).toBe(DEFAULT_VISIBLE_BARS);
  });

  it('any_chart_can_lead', () => {
    const linked = Linked.pair(POSITION);
    linked.drag(0, linked.inPlot(0), 150, 0);
    const afterFirst = linked.view(0);
    linked.drag(1, linked.inPlot(1), -60, 0);
    expect(linked.view(1).rightOffset).toBeLessThan(afterFirst.rightOffset);
    expect(linked.range(0).right).toBe(linked.range(1).right);
    expect(linked.view(0), 'the first chart followed the second').not.toEqual(afterFirst);
  });

  it('dragging_right_shows_older_history_everywhere_and_left_newer', () => {
    const linked = Linked.pair(POSITION);
    linked.drag(0, linked.inPlot(0), 200, 0);
    const back = linked.view(1).rightOffset;
    expect(back).toBeGreaterThan(0);
    linked.drag(0, linked.inPlot(0), -80, 0);
    expect(linked.view(1).rightOffset).toBeLessThan(back);
  });

  it('followers_move_while_the_drag_is_under_way_in_the_same_frame', () => {
    const linked = Linked.pair(POSITION);
    const from = linked.inPlot(0);
    linked.send(0, 'move', from);
    linked.send(0, 'down', from);
    let previous = linked.view(1).rightOffset;
    for (let step = 1; step <= 8; step += 1) {
      linked.send(0, 'move', plus(from, 25 * step, 0));
      expect(linked.range(0).right, `step ${step}: the charts disagree`).toBe(
        linked.range(1).right,
      );
      const now = linked.view(1).rightOffset;
      expect(now, 'the follower turned back').toBeGreaterThanOrEqual(previous);
      previous = now;
    }
    expect(previous).toBeGreaterThan(0);
  });

  it('a_chart_drawn_before_the_leader_catches_up_with_the_next_frame', () => {
    // Ours: no chart is drawn before another; the second leading is followed at once too.
    const linked = Linked.pair(POSITION);
    linked.drag(1, linked.inPlot(1), 120, 0);
    expect(linked.range(0).right).toBe(linked.range(1).right);
  });

  it('with_position_off_charts_pan_alone', () => {
    const linked = Linked.pair(ZOOM);
    linked.drag(0, linked.inPlot(0), 150, 0);
    expect(linked.view(0).rightOffset).toBeGreaterThan(0);
    expect(linked.view(1).rightOffset).toBe(0);

    const off = Linked.pair(UNLINKED_TIME_SYNC);
    off.drag(0, off.inPlot(0), 150, 0);
    expect(off.view(1)).toEqual(DEFAULT_HORIZONTAL);
  });

  it('a_dragged_chart_is_not_moved_by_the_others', () => {
    const linked = Linked.pair(POSITION);
    const from = linked.inPlot(1);
    linked.send(1, 'move', from);
    linked.send(1, 'down', from);
    for (let step = 1; step <= 5; step += 1) linked.send(1, 'move', plus(from, 30 * step, 0));
    const held = linked.view(1).rightOffset;
    // Frames with no new input must not send the leader's own state back to it.
    linked.frames(5);
    expect(linked.view(1).rightOffset).toBe(held);
  });
});

describe('zoom (sync_tests.rs)', () => {
  it('zooming_with_the_wheel_zooms_the_others_and_keeps_their_position', () => {
    const linked = Linked.pair(ZOOM);
    linked.setView(1, 200, 25);
    linked.frames(2);
    linked.wheel(0, linked.inPlot(0), 80);
    const leader = linked.view(0).visible;
    expect(leader, 'the wheel zoomed the chart').not.toBe(DEFAULT_VISIBLE_BARS);
    const expected = Math.round((200 * leader) / DEFAULT_VISIBLE_BARS);
    expect(Math.abs(linked.view(1).visible - expected), `${linked.view(1).visible}`).toBeLessThan(
      2,
    );
    expect(linked.view(1).rightOffset, "no jump to the leader's date").toBe(25);
  });

  it('dragging_the_time_axis_zooms_the_others_too', () => {
    const linked = Linked.pair(ZOOM);
    linked.drag(0, linked.onTimeAxis(0), 80, 0);
    expect(linked.view(0).visible).toBeLessThan(DEFAULT_VISIBLE_BARS);
    expect(linked.view(1).visible).toBeLessThan(DEFAULT_VISIBLE_BARS);
    expect(linked.view(1).rightOffset).toBe(0);
  });

  it('zoom_sync_off_leaves_zoom_alone', () => {
    const linked = Linked.pair(POSITION);
    linked.wheel(0, linked.inPlot(0), 80);
    expect(linked.view(0).visible).not.toBe(DEFAULT_VISIBLE_BARS);
    expect(linked.view(1).visible).toBe(DEFAULT_VISIBLE_BARS);
  });
});

describe('both (sync_tests.rs)', () => {
  it('both_linked_the_charts_show_the_same_time_range_whatever_their_width', () => {
    const linked = Linked.pair(BOTH);
    linked.setView(1, 300, 90);
    linked.drag(0, linked.inPlot(0), 100, 0);
    linked.wheel(0, linked.inPlot(0), 100);
    const [a, b] = [linked.range(0), linked.range(1)];
    expect(a.right).toBe(b.right);
    // Equal up to the bar the follower's whole-bar count rounds to.
    expect(near(a.left, b.left, HOUR)).toBe(true);
    expect(linked.view(0).visible).toBe(linked.view(1).visible);
  });

  it('both_linked_equal_charts_have_the_same_perceived_zoom', () => {
    // Same bars and the same width: matching the range must also match how the bars look.
    const bars = series(T0, HOUR, 800);
    const linked = new Linked(BOTH, [
      { bars, width: 560 },
      { bars, width: 560 },
    ]);
    linked.wheel(0, linked.inPlot(0), 120);
    linked.drag(0, linked.inPlot(0), 90, 0);
    linked.frames(2);
    expect(Math.abs(linked.slotWidth(0) - linked.slotWidth(1))).toBeLessThan(0.01);
  });

  it('both_linked_a_narrower_chart_shows_the_same_bars_thinner', () => {
    const linked = Linked.pair(BOTH);
    linked.wheel(0, linked.inPlot(0), 100);
    linked.frames(2);
    const ratio = linked.slotWidth(1) / linked.slotWidth(0);
    expect(Math.abs(ratio - 420 / 700), `bar widths follow the plots: ${ratio}`).toBeLessThan(0.08);
  });

  it('charts_of_different_timeframes_show_the_same_calendar_period', () => {
    const linked = new Linked(BOTH, [
      { bars: series(T0, HOUR, 400), width: 700 },
      { bars: series(T0, 15 * MINUTE, 1600), width: 420 },
    ]);
    linked.drag(0, linked.inPlot(0), 120, 0);
    linked.wheel(0, linked.inPlot(0), 60);
    const [a, b] = [linked.range(0), linked.range(1)];
    expect(a.right).toBe(b.right);
    expect(near(a.left, b.left, 15 * MINUTE)).toBe(true);
    expect(
      linked.view(1).visible,
      'four times the bars for a quarter of the interval',
    ).toBeGreaterThan(linked.view(0).visible * 3);
  });
});

describe('vertical (sync_tests.rs)', () => {
  it('vertical_dragging_stays_on_its_own_chart', () => {
    const linked = Linked.pair(BOTH);
    linked.drag(0, linked.inPlot(0), 0, 80);
    expect(linked.verticalIsDefault(0)).toBe(false);
    expect(linked.verticalIsDefault(1)).toBe(true);
    expect(linked.view(1)).toEqual(DEFAULT_HORIZONTAL);
  });

  it('a_diagonal_drag_carries_only_its_horizontal_part', () => {
    const linked = Linked.pair(BOTH);
    linked.drag(0, linked.inPlot(0), 120, 70);
    expect(linked.view(1).rightOffset, 'the horizontal part followed').toBeGreaterThan(0);
    expect(linked.verticalIsDefault(0)).toBe(false);
    expect(linked.verticalIsDefault(1), 'the vertical part did not').toBe(true);
  });

  it('the_price_axis_never_links', () => {
    const linked = Linked.pair(BOTH);
    linked.drag(1, linked.onPriceAxis(1), 0, -80);
    expect(linked.rig(1).engine.viewport.vertical.zoom).toBeGreaterThan(1);
    expect(linked.verticalIsDefault(0)).toBe(true);
    expect(linked.view(0)).toEqual(DEFAULT_HORIZONTAL);
    expect(linked.view(1)).toEqual(DEFAULT_HORIZONTAL);
  });
});

describe('loops, live data and eligibility (sync_tests.rs)', () => {
  it('followers_do_not_echo_and_the_sequence_stops_with_the_user', () => {
    const linked = Linked.pair(BOTH);
    linked.drag(0, linked.inPlot(0), 150, 0);
    const settled = linked.sequence();
    linked.frames(20);
    expect(linked.sequence(), 'nothing published without input').toBe(settled);
    expect(linked.hub.latestEvent()?.origin).toBe('1');
  });

  it('a_new_bar_is_not_navigation', () => {
    const linked = Linked.pair(BOTH);
    linked.drag(0, linked.inPlot(0), 150, 0);
    const settled = linked.sequence();
    const [a, b] = [linked.view(0), linked.view(1)];
    linked.newBar();
    linked.frames(3);
    expect(linked.sequence()).toBe(settled);
    // The scrolled-back charts keep their bars on screen, as they always did.
    expect(linked.view(0).rightOffset).toBe(a.rightOffset + 1);
    expect(linked.view(1).rightOffset).toBe(b.rightOffset + 1);
  });

  it('a_bar_arriving_in_the_frame_a_follower_follows_does_not_shift_it', () => {
    const linked = Linked.pair(BOTH);
    linked.setView(0, DEFAULT_VISIBLE_BARS, 200);
    linked.setView(1, DEFAULT_VISIBLE_BARS, 200);
    linked.frames(2);
    const from = linked.inPlot(0);
    linked.send(0, 'move', from);
    linked.send(0, 'down', from);
    linked.send(0, 'move', plus(from, 40, 0));
    linked.newBar();
    // The leader's next move and the new bar reach the follower together.
    linked.send(0, 'move', plus(from, 80, 0));
    expect(linked.range(1)).toEqual(linked.range(0));
  });

  it('a_chart_following_the_newest_bar_does_not_drag_the_others', () => {
    const linked = Linked.pair(BOTH);
    linked.setView(1, DEFAULT_VISIBLE_BARS, 40);
    linked.frames(2);
    linked.newBar();
    linked.frames(3);
    expect(linked.hub.latestEvent()).toBeNull();
    expect(linked.view(0).rightOffset).toBe(0);
  });

  it('a_price_based_chart_neither_leads_nor_follows', () => {
    const bars = series(T0, HOUR, 800);
    const linked = new Linked(BOTH, [
      { bars, width: 560 },
      { bars, width: 560 },
    ]);
    linked.rig(1).engine.setChartType('renko');
    expect(linked.rig(1).engine.linkState()).toBeNull();
    expect(linked.rig(0).engine.linkState()).not.toBeNull();

    linked.drag(0, linked.inPlot(0), 150, 0);
    expect(linked.view(0).rightOffset).toBeGreaterThan(0);
    expect(linked.view(1).rightOffset, 'it did not follow').toBe(0);

    const before = linked.sequence();
    linked.drag(1, linked.inPlot(1), -60, 0);
    expect(linked.sequence(), 'and it did not lead').toBe(before);
  });

  it('a_chart_with_less_history_follows_as_far_as_it_can', () => {
    const linked = new Linked(POSITION, [
      { bars: series(T0, HOUR, 2000), width: 700 },
      { bars: series(T0 + 1900 * HOUR, HOUR, 100), width: 420 },
    ]);
    // Far back, before the short chart begins.
    linked.drag(0, linked.inPlot(0), 700, 0);
    linked.drag(0, linked.inPlot(0), 700, 0);
    expect(linked.view(0).rightOffset).toBeGreaterThan(100);
    expect(
      linked.view(1).rightOffset,
      'held at its oldest bars, with a screenful of them still in view',
    ).toBe(80);
    // The leader was not pushed back to where the follower's data ends.
    expect(linked.view(0).rightOffset).toBeGreaterThan(100);
  });
});

describe('Zoom In (sync_tests.rs)', () => {
  it('a_zoom_rectangle_zooms_the_linked_charts_to_the_same_time_range', () => {
    const linked = Linked.pair(BOTH);
    linked.rig(0).engine.armTool(ZOOM_IN);
    linked.drag(0, linked.inPlot(0), 180, 120);
    expect(linked.rig(0).events('toolFinished').length).toBe(1);
    expect(linked.view(0).visible).toBeLessThan(DEFAULT_VISIBLE_BARS);
    const [a, b] = [linked.range(0), linked.range(1)];
    expect(a.right).toBe(b.right);
    expect(near(a.left, b.left, HOUR)).toBe(true);
    // The price range was the rectangle's on the chart it was drawn on, and nowhere else.
    expect(linked.verticalIsDefault(0)).toBe(false);
    expect(linked.verticalIsDefault(1)).toBe(true);
    // The follower never took the tool.
    expect(linked.rig(1).frame().drawings.armed).toBeNull();
  });

  it('a_zoom_rectangle_does_not_touch_unlinked_charts', () => {
    const linked = Linked.pair(UNLINKED_TIME_SYNC);
    linked.rig(0).engine.armTool(ZOOM_IN);
    linked.drag(0, linked.inPlot(0), 180, 120);
    expect(linked.rig(0).events('toolFinished').length).toBe(1);
    expect(linked.view(1)).toEqual(DEFAULT_HORIZONTAL);
    expect(linked.verticalIsDefault(1)).toBe(true);
  });
});

describe('the links themselves', () => {
  it('a burst of zooming scales from where it began; a frame without a zoom ends it', () => {
    const linked = Linked.pair(ZOOM);
    linked.setView(1, 200, 0);
    // Wheel turns in consecutive frames are one burst.
    const at = linked.inPlot(0);
    linked.send(0, 'move', at);
    for (let turn = 0; turn < 4; turn += 1) {
      linked.rig(0).wheel(at, 0, -40);
      linked.frame();
    }
    const leader = linked.view(0).visible;
    expect(Math.abs(linked.view(1).visible - (200 * leader) / DEFAULT_VISIBLE_BARS)).toBeLessThan(
      1,
    );
    linked.frames(3);
    // The app resets the follower; the next burst scales from there, not from the old start.
    linked.setView(1, 300, 0);
    linked.rig(0).wheel(at, 0, -40);
    linked.frame();
    const step = linked.view(0).visible / leader;
    expect(Math.abs(linked.view(1).visible - 300 * step)).toBeLessThan(1);
  });

  it('a chart still loading takes the newest move once its bars arrive', () => {
    const bars = series(T0, HOUR, 800);
    const linked = new Linked(POSITION, [
      { bars, width: 700 },
      { bars: new Float64Array(), width: 420 },
    ]);
    linked.drag(0, linked.inPlot(0), 150, 0);
    expect(linked.view(1)).toEqual(DEFAULT_HORIZONTAL);
    linked.rig(1).engine.setBars(bars);
    expect(linked.range(1).right).toBe(linked.range(0).right);
  });

  it('a chart short of history moves on when older bars arrive', () => {
    const linked = new Linked(POSITION, [
      { bars: series(T0, HOUR, 2000), width: 700 },
      { bars: series(T0 + 1900 * HOUR, HOUR, 100), width: 420 },
    ]);
    linked.drag(0, linked.inPlot(0), 700, 0);
    linked.drag(0, linked.inPlot(0), 700, 0);
    expect(linked.view(1).rightOffset).toBe(80);
    linked.rig(1).engine.prependBars(series(T0, HOUR, 1900));
    expect(linked.range(1).right).toBe(linked.range(0).right);
  });

  it('a chart that joins follows the newest move; one that leaves neither leads nor follows', () => {
    const bars = series(T0, HOUR, 800);
    const linked = new Linked(POSITION, [{ bars, width: 700 }]);
    linked.drag(0, linked.inPlot(0), 150, 0);
    const late = new Rig({ bars });
    linked.links.add('2', late.engine);
    const range = new TimeAxis(barList(late.frame().bars)).rangeOf(late.engine.viewport.horizontal);
    expect(range?.right).toBe(linked.range(0).right);
    linked.links.remove('2');
    const left = late.engine.viewport.horizontal;
    linked.drag(0, linked.inPlot(0), -60, 0);
    expect(late.engine.viewport.horizontal).toEqual(left);
  });

  it('turning a switch moves nothing until the next navigation', () => {
    const linked = Linked.pair(UNLINKED_TIME_SYNC);
    linked.drag(0, linked.inPlot(0), 150, 0);
    linked.links.setTimeSync(POSITION);
    linked.frames(3);
    expect(linked.view(1)).toEqual(DEFAULT_HORIZONTAL);
    linked.drag(0, linked.inPlot(0), 30, 0);
    expect(linked.range(1).right).toBe(linked.range(0).right);
    // Off again: every chart stays where it is.
    const [a, b] = [linked.view(0), linked.view(1)];
    linked.links.setTimeSync(UNLINKED_TIME_SYNC);
    expect([linked.view(0), linked.view(1)]).toEqual([a, b]);
    linked.drag(0, linked.inPlot(0), 30, 0);
    expect(linked.view(1)).toEqual(b);
  });

  it('two charts dragged at once: neither is moved from under its hand', () => {
    const linked = Linked.pair(POSITION);
    const [from0, from1] = [linked.inPlot(0), linked.inPlot(1)];
    linked.send(1, 'move', from1);
    linked.send(1, 'down', from1);
    linked.send(1, 'move', plus(from1, 30, 0));
    const held = linked.view(1);
    linked.drag(0, from0, 150, 0);
    expect(linked.view(1), 'the second chart is still under its own drag').toEqual(held);
  });
});
