// Ported from DegenView src/ui/drawing/layer/forecast_tests.rs (GPL-3.0-only).
// The Long position, Short position and Date and price range tools projected onto the
// hand-checkable plot of the line tests: 100 px per bar (bar `i` is centred on x = 50 + 100 i),
// prices 80 to 120 down a 400 px plot (y = (120 - price) x 10), twelve bars of volume 1 each. Every
// expected number below is worked by hand from that. The model's own tests (src/model/forecast/
// {position,measure}.rs) are core's, in `@md/core/drawing/geometry`; the tests of the tools it
// does not draw (the forecast, bars pattern, ghost feed, sector, the other measurers, the VWAP and
// the volume profiles) are theirs.
import {
  BAR_OFFSET,
  createProjection,
  fixedAdvanceMetrics,
  type Point,
  priceMap,
  RecordingContext,
  type Rect,
  timeIndex,
} from '@md/chart/api';
import { gather, PALETTE } from '@md/chart/testing';
import { dashPattern, opaque, packedCss, resolveFrameTheme, withOpacity } from '@md/chart/theme';
import { resolveCanvas } from '@md/core/chart/canvas';
import { formatPrice, PRICE_FORMAT_AUTO } from '@md/core/chart/format';
import { pointDistance } from '@md/core/drawing/geometry';
import { buildDrawing } from '@md/core/drawing/model';
import { defaultStyle, resolveDrawingStyle } from '@md/core/drawing/style';
import { timestamp } from '@md/core/format';
import { BAR_STRIDE } from '@md/protocol/base';
import type { Anchor, Drawing, DrawingStyle } from '@md/protocol/drawing';
import type { PriceScaleMode } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import { barAccess, type PaintState, type ToolContext } from '../../api/index.ts';
import { HALO_ALPHA, HALO_EXTRA_WIDTH, strokeLook } from '../../framework/index.ts';
import {
  DATE_AND_PRICE_RANGE,
  LONG_POSITION,
  type MeasureGeometry,
  type PositionGeometry,
  SHORT_POSITION,
  sizedPosition,
} from './index.ts';
import { fills, roundRects, shown, shownPoint, words } from './testing.ts';

// MARK: DegenView line_tests / forecast_tests projection rig
// 100 px per bar (bar `i` is centred on x = 50 + 100 i), and prices 80 to 120 down a 400 px plot
// (y = (120 - price) x 10).

const PLOT: Rect = { x: 0, y: 0, width: 1000, height: 400 };
const MINUTE = 60_000;
const TEST_THEME = resolveFrameTheme({
  palette: PALETTE,
  canvas: resolveCanvas(undefined),
  up: 0x089981ff,
  down: 0xf23645ff,
});

function bars(closes: readonly number[]): Float64Array {
  const block = new Float64Array(closes.length * BAR_STRIDE);
  closes.forEach((close, index) => {
    block.set(
      [index * MINUTE, index * MINUTE + 59_999, close, close + 1, close - 1, close, 1],
      index * BAR_STRIDE,
    );
  });
  return block;
}

/** `data` with `field` of bar `index` set to `value`. */
function withBar(
  data: Float64Array,
  index: number,
  field: 'high' | 'low' | 'volume',
  value: number,
): Float64Array {
  const copy = data.slice();
  copy[index * BAR_STRIDE + BAR_OFFSET[field]] = value;
  return copy;
}

function flat(): Float64Array {
  return bars(Array.from({ length: 12 }, () => 100));
}

function testContext(data: Float64Array, mode: PriceScaleMode = 'regular'): ToolContext {
  return {
    projection: createProjection({
      plot: PLOT,
      window: {
        start: 0,
        end: data.length / BAR_STRIDE,
        lead: 0,
        slots: 10,
        reserved: 0,
        slotWidth: 100,
      },
      times: timeIndex(data),
      main: priceMap({ mode, minimum: 80, maximum: 120, top: 0, height: 400, low: 80 }),
      panes: [],
    }),
    plot: PLOT,
    bars: barAccess(data),
    magnet: 'off',
    coarse: false,
    format: {
      price: (price) => formatPrice(PRICE_FORMAT_AUTO, price),
      tag: (price) => formatPrice(PRICE_FORMAT_AUTO, price),
      time: (timeMs) => timestamp(timeMs),
    },
    theme: TEST_THEME,
    measure: fixedAdvanceMetrics,
  };
}

/** An anchor at bar `bar` and `price`: x = 50 + 100 * bar, y = (120 - price) * 10. */
function at(bar: number, price: number): Anchor {
  return { time: bar * MINUTE, price };
}

function near(a: Point, b: Point): boolean {
  return pointDistance(a, b) < 0.05;
}

function close(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.05;
}

function rectNear(a: Rect, b: Rect): boolean {
  return close(a.x, b.x) && close(a.y, b.y) && close(a.width, b.width) && close(a.height, b.height);
}

type PositionTool = 'long_position' | 'short_position';

function drawnWith(
  tool: PositionTool | 'date_and_price_range',
  anchors: readonly Anchor[],
  style: DrawingStyle,
): Drawing {
  const drawing = buildDrawing(tool, 'd1', anchors, style);
  if (drawing === undefined) throw new Error(`expected drawing for ${tool}`);
  return drawing;
}

function positionOn(
  tool: PositionTool,
  anchors: readonly Anchor[],
  style: DrawingStyle,
  data: Float64Array,
  mode: PriceScaleMode = 'regular',
): PositionGeometry {
  const spec = tool === 'long_position' ? LONG_POSITION : SHORT_POSITION;
  const geometry = spec.geometry(drawnWith(tool, anchors, style), testContext(data, mode));
  if (geometry === null) throw new Error(`expected geometry for ${tool}`);
  return geometry;
}

function built(tool: PositionTool, anchors: readonly Anchor[]): PositionGeometry {
  return positionOn(tool, anchors, defaultStyle(tool), flat());
}

function rangeOn(
  anchors: readonly Anchor[],
  style: DrawingStyle,
  data: Float64Array,
  mode: PriceScaleMode = 'regular',
): MeasureGeometry {
  const drawing = drawnWith('date_and_price_range', anchors, style);
  const geometry = DATE_AND_PRICE_RANGE.geometry(drawing, testContext(data, mode));
  if (geometry === null) throw new Error('expected geometry for the range');
  return geometry;
}

function texts(screen: { readonly labels: readonly { readonly text: string }[] }): string[] {
  return screen.labels.map((label) => label.text);
}

function long(): [Anchor, Anchor, Anchor] {
  return [at(2, 100), at(5, 110), at(5, 95)];
}

const IDLE: PaintState = { selected: false, hovered: false, preview: false };
const SELECTED: PaintState = { selected: true, hovered: false, preview: false };
const HOVERED: PaintState = { selected: false, hovered: true, preview: false };

function positionOptions(tool: PositionTool) {
  return resolveDrawingStyle(defaultStyle(tool)).position;
}

// MARK: Positions

describe('positions (DegenView ui/drawing/layer/forecast_tests.rs)', () => {
  it('a_long_position_is_a_profit_zone_over_a_stop_zone_between_three_levels', () => {
    const screen = built('long_position', long());
    // The entry (250, 200), the target (550, 100) and the stop (550, 250).
    expect(screen.boxes).toHaveLength(2);
    const options = positionOptions('long_position');
    expect(
      rectNear(screen.boxes[0]?.rect as Rect, { x: 250, y: 100, width: 300, height: 100 }),
    ).toBe(true);
    expect(screen.boxes[0]?.color).toBe(packedCss(options.profit));
    expect(
      rectNear(screen.boxes[1]?.rect as Rect, { x: 250, y: 200, width: 300, height: 50 }),
    ).toBe(true);
    expect(screen.boxes[1]?.color).toBe(packedCss(options.stop));
    // The three levels run across the zones.
    const ys = screen.lines.map((line) => line[0].y);
    expect(ys.map(shown)).toEqual([200, 100, 250]);
    expect(screen.lines.every((line) => close(line[0].x, 250) && close(line[1].x, 550))).toBe(true);
    // A handle on each anchor.
    expect(near(screen.handles[0] as Point, { x: 250, y: 200 })).toBe(true);
    expect(near(screen.handles[1] as Point, { x: 550, y: 100 })).toBe(true);
    expect(near(screen.handles[2] as Point, { x: 550, y: 250 })).toBe(true);
    expect(screen.handles.map((handle) => handle.part)).toEqual([
      { kind: 'anchor', index: 0 },
      { kind: 'anchor', index: 1 },
      { kind: 'anchor', index: 2 },
    ]);
  });

  it('a_short_position_has_its_profit_below_the_entry', () => {
    const screen = built('short_position', [at(2, 100), at(5, 90), at(5, 105)]);
    // The target is the lower level (y = 300), the stop the upper (y = 150).
    expect(
      rectNear(screen.boxes[0]?.rect as Rect, { x: 250, y: 200, width: 300, height: 100 }),
    ).toBe(true);
    expect(
      rectNear(screen.boxes[1]?.rect as Rect, { x: 250, y: 150, width: 300, height: 50 }),
    ).toBe(true);
    expect(screen.labels[1]?.text.startsWith('Stop: 5.00'), screen.labels[1]?.text).toBe(true);
    expect(
      screen.labels.at(-1)?.text.startsWith('Short (hypothetical)'),
      texts(screen).join('|'),
    ).toBe(true);
  });

  it('the_stats_say_what_the_formulas_say', () => {
    const screen = built('long_position', long());
    // Entry 100, stop 95, target 110; account 1,000 risking 25 % = 250: a risk quantity of 50
    // and a leverage quantity of 10, so 10 lots: 100 to win, 50 to lose.
    expect(texts(screen)).toEqual([
      'Target: 10.00 (10.00%) 1,000, Amount: 1,100',
      'Stop: 5.00 (5.00%) 500, Amount: 950.00',
      'Long (hypothetical)\nOpen P&L: 0.00, Qty: 10\nRisk/Reward Ratio: 2.00',
    ]);
  });

  it('the_tags_sit_beyond_the_levels_and_the_stats_wait_for_a_selection', () => {
    const screen = built('long_position', long());
    // Target above, stop below, the middle on the entry line; each at the middle of the width.
    const [target, stop, middle] = screen.labels;
    expect(near(target?.at as Point, { x: 400, y: 100 })).toBe(true);
    expect(target?.push).toBe(-1);
    expect(near(stop?.at as Point, { x: 400, y: 250 })).toBe(true);
    expect(stop?.push).toBe(1);
    expect(near(middle?.at as Point, { x: 400, y: 200 })).toBe(true);
    // Unselected, a position shows its zones and levels and no stats...
    expect(screen.labels.every((label) => label.onSelect)).toBe(true);
    // ...unless it is set to always show them.
    const style = structuredClone(defaultStyle('long_position'));
    style.position.alwaysStats = true;
    const always = positionOn('long_position', long(), style, flat());
    expect(always.labels.every((label) => !label.onSelect)).toBe(true);
  });

  it('a_compact_position_says_less', () => {
    const style = structuredClone(defaultStyle('long_position'));
    style.position.compact = true;
    const screen = positionOn('long_position', long(), style, flat());
    expect(texts(screen)).toEqual([
      '10.00 (10.00%)',
      '5.00 (5.00%)',
      'Long (hypothetical)\nOpen P&L: 0.00',
    ]);
  });

  it('the_axis_carries_the_three_prices_in_their_own_colours', () => {
    const screen = built('long_position', long());
    const options = positionOptions('long_position');
    const ctx = testContext(flat());
    const tags = screen.tags.map((tag) => ({ ...tag, y: ctx.projection.y(tag.value) }));
    expect(tags).toHaveLength(3);
    expect(tags.every((tag) => tag.axis === 'price')).toBe(true);
    expect([tags[0]?.y, tags[0]?.value]).toEqual([200, 100]);
    expect([tags[1]?.y, tags[1]?.value]).toEqual([100, 110]);
    expect(tags[1]?.color).toBe(opaque(packedCss(options.profit)));
    expect([tags[2]?.y, tags[2]?.value]).toEqual([250, 95]);
    expect(tags[2]?.color).toBe(opaque(packedCss(options.stop)));
    // The entry's own is the drawing's line colour.
    expect(tags[0]?.color).toBe(
      packedCss(resolveDrawingStyle(defaultStyle('long_position')).stroke.color),
    );
    // Off with the setting.
    const style = structuredClone(defaultStyle('long_position'));
    style.priceLabels = false;
    expect(positionOn('long_position', long(), style, flat()).tags).toEqual([]);
  });

  it('a_position_says_how_it_ended_once_the_bars_have_reached_a_level', () => {
    const options = positionOptions('long_position');
    const style = defaultStyle('long_position');
    // A bar after the entry reaches the target (110): closed in profit, in the success colour.
    let screen = positionOn('long_position', long(), style, withBar(flat(), 3, 'high', 111));
    let middle = screen.labels[2];
    expect(middle?.text.includes('Closed P&L: +100.00'), middle?.text).toBe(true);
    expect(middle?.fill).toBe(packedCss(options.success));
    // Or the stop (95): closed at a loss, in the failure colour.
    screen = positionOn('long_position', long(), style, withBar(flat(), 4, 'low', 94));
    middle = screen.labels[2];
    expect(middle?.text.includes('Closed P&L: -50.00'), middle?.text).toBe(true);
    expect(middle?.fill).toBe(packedCss(options.failure));
    // The entry bar itself is not examined, nor a bar that is not there yet.
    let data = withBar(withBar(flat(), 2, 'high', 111), 8, 'high', 111);
    data = data.slice(0, 3 * BAR_STRIDE);
    const ignored = positionOn('long_position', long(), style, data);
    expect(ignored.labels[2]?.text.includes('Open P&L'), ignored.labels[2]?.text).toBe(true);
    expect(ignored.labels[2]?.fill).toBe(packedCss(options.label));
  });

  it('says its quantity to the places its settings keep, without trailing zeros', () => {
    const qty = (leverage: number, places: number): string | undefined => {
      const style = structuredClone(defaultStyle('long_position'));
      style.position.leverage = leverage;
      style.position.qtyPrecision = places;
      return texts(positionOn('long_position', long(), style, flat()))[2]?.split('\n')[1];
    };
    // A leverage of a quarter caps the 10 lots at 2.5; 0.123 caps them at 1.23.
    expect(qty(0.25, 2)).toBe('Open P&L: 0.00, Qty: 2.5');
    expect(qty(0.25, 0)).toBe('Open P&L: 0.00, Qty: 3');
    expect(qty(0.123, 1)).toBe('Open P&L: 0.00, Qty: 1.2');
    expect(qty(0.123, 3)).toBe('Open P&L: 0.00, Qty: 1.23');
  });

  it('puts on the axis only the levels that are on the plot', () => {
    // The target at 130 is far above the plot (y = -100), the stop at 70 far below it (y = 500).
    const high = built('long_position', [at(2, 100), at(5, 130), at(5, 95)]);
    expect(high.tags.map((tag) => tag.value)).toEqual([100, 95]);
    const low = built('long_position', [at(2, 100), at(5, 110), at(5, 70)]);
    expect(low.tags.map((tag) => tag.value)).toEqual([100, 110]);
  });

  it('a_position_with_its_stop_on_the_wrong_side_has_no_size_to_state', () => {
    // A long whose stop is above its entry: no risk to size, so no quantity or reward over risk.
    const screen = built('long_position', [at(2, 100), at(5, 110), at(5, 105)]);
    const middle = screen.labels[2]?.text ?? '';
    expect(middle.includes('P&L: —'), middle).toBe(true);
    expect(middle.includes('Risk/Reward Ratio: —'), middle).toBe(true);
    expect(middle.includes('Qty: —'), middle).toBe(true);
    expect(screen.labels.some((label) => label.text.includes('NaN'))).toBe(false);
  });

  it('a_position_is_picked_by_its_zones', () => {
    const screen = built('long_position', long());
    // Inside the profit zone, nothing painted but the fill colour: still the drawing.
    const hit = (point: Point): boolean => LONG_POSITION.hitTest(screen, point, 4);
    expect(hit({ x: 400, y: 150 })).toBe(true);
    expect(hit({ x: 400, y: 230 })).toBe(true);
    expect(hit({ x: 100, y: 150 })).toBe(false);
    expect(hit({ x: 400, y: 300 })).toBe(false);
  });

  it('the_stop_stays_under_the_target_and_the_position_can_run_either_way', () => {
    // Drawn right to left (the target before the entry in time) it is the same box.
    const screen = built('long_position', [at(5, 100), at(2, 110), at(2, 95)]);
    expect(
      rectNear(screen.boxes[0]?.rect as Rect, { x: 250, y: 100, width: 300, height: 100 }),
    ).toBe(true);
  });

  it('a_new_position_is_sized_from_the_view', () => {
    const ctx = testContext(flat());
    // A click at (250, 200): the target a tenth of the plot above, the stop half that below, the
    // right edge a fifth of its width on: x = 450 (bar 4), y = 160 (104) and 220 (98).
    const sized = sizedPosition('long', at(2, 100), ctx);
    expect(sized?.[0]).toEqual(at(2, 100));
    expect(sized?.[1].time).toBe(4 * MINUTE);
    expect(sized?.[2].time).toBe(4 * MINUTE);
    expect(Math.abs((sized?.[1].price ?? 0) - 104)).toBeLessThan(1e-6);
    expect(Math.abs((sized?.[2].price ?? 0) - 98)).toBeLessThan(1e-6);
    // A short is the other way up.
    const short = sizedPosition('short', at(2, 100), ctx);
    expect(Math.abs((short?.[1].price ?? 0) - 96)).toBeLessThan(1e-6);
    expect(Math.abs((short?.[2].price ?? 0) - 102)).toBeLessThan(1e-6);
    // And it makes a drawing.
    expect(
      sized === null ? undefined : buildDrawing('long_position', '1', sized, {}),
    ).toBeDefined();
    // The rows size it the same way, from the first of the points placed.
    expect(LONG_POSITION.anchorsFor?.([at(2, 100)], ctx)).toEqual(sized);
    expect(SHORT_POSITION.anchorsFor?.([at(2, 100)], ctx)).toEqual(short);
    expect(LONG_POSITION.anchorsFor?.([], ctx)).toBeNull();
  });

  it('sizes a new position at least 60 px wide, however narrow the plot', () => {
    const ctx = { ...testContext(flat()), plot: { x: 0, y: 0, width: 200, height: 400 } };
    // A fifth of 200 px is 40: the width is 60, so the right edge is at x = 310, bar 2.6.
    const sized = sizedPosition('long', at(2, 100), ctx);
    expect(sized?.[1].time).toBeCloseTo(2.6 * MINUTE, -1);
    expect(sized?.[2].time).toBe(sized?.[1].time);
    // And the heights are a tenth and a twentieth of the 400 px plot.
    expect(Math.abs((sized?.[1].price ?? 0) - 104)).toBeLessThan(1e-6);
    expect(Math.abs((sized?.[2].price ?? 0) - 98)).toBeLessThan(1e-6);
  });

  it('a_position_works_on_a_logarithmic_scale_too', () => {
    // The numbers come from the prices; only where the levels sit moves.
    const linear = built('long_position', long());
    const log = positionOn(
      'long_position',
      long(),
      defaultStyle('long_position'),
      flat(),
      'logarithmic',
    );
    expect(texts(linear)).toEqual(texts(log));
    expect(rectNear(linear.boxes[0]?.rect as Rect, log.boxes[0]?.rect as Rect)).toBe(false);
  });
});

// MARK: Date and price range

describe('the date and price range (DegenView ui/drawing/layer/forecast_tests.rs)', () => {
  it('a_date_and_price_range_says_both', () => {
    const screen = rangeOn([at(2, 100), at(6, 108)], defaultStyle('date_and_price_range'), flat());
    expect(texts(screen)).toEqual(['+8.00 (+8.00%) +800\n5 bars, 4m\nVolume: 5']);
    expect(screen.lines, 'an arrow each way').toHaveLength(2);
    // The box is the one the anchors span, and the arrows meet its sides: from (250, 200) to
    // (650, 120), the price one down the middle and the time one across its height.
    expect(rectNear(screen.rect, { x: 250, y: 120, width: 400, height: 80 })).toBe(true);
    expect(near(screen.lines[0]?.[0] as Point, { x: 450, y: 200 })).toBe(true);
    expect(near(screen.lines[1]?.[0] as Point, { x: 250, y: 160 })).toBe(true);
    expect(screen.solids).toHaveLength(2);
  });

  it('the_measurers_print_only_what_they_are_set_to_and_never_a_volume_that_is_not_there', () => {
    const style = structuredClone(defaultStyle('date_and_price_range'));
    style.measure.percent = false;
    style.measure.ticks = false;
    style.measure.bars = false;
    style.measure.volume = false;
    const screen = rangeOn([at(2, 100), at(6, 108)], style, flat());
    expect(texts(screen)).toEqual(['+8.00\n4m']);
    // A market with no volume has none to report.
    let silent = flat();
    for (let index = 0; index < 12; index += 1) silent = withBar(silent, index, 'volume', 0);
    const quiet = rangeOn([at(2, 100), at(6, 108)], defaultStyle('date_and_price_range'), silent);
    expect(texts(quiet)).toEqual(['+8.00 (+8.00%) +800\n5 bars, 4m']);
    // Nothing on at all: no label.
    const none = structuredClone(defaultStyle('date_and_price_range'));
    none.measure.price = false;
    none.measure.percent = false;
    none.measure.ticks = false;
    none.measure.bars = false;
    none.measure.time = false;
    none.measure.volume = false;
    expect(rangeOn([at(2, 100), at(5, 112)], none, flat()).labels).toEqual([]);
  });

  it('a_measurement_is_the_same_on_every_price_scale', () => {
    const style = defaultStyle('date_and_price_range');
    const linear = rangeOn([at(2, 100), at(5, 112)], style, flat());
    const log = rangeOn([at(2, 100), at(5, 112)], style, flat(), 'logarithmic');
    expect(texts(linear)).toEqual(texts(log));
    expect(close(linear.rect.height, log.rect.height)).toBe(false);
  });
});

// MARK: What a position paints

describe('position painting as draw.rs paints it', () => {
  function paintedPosition(
    tool: PositionTool,
    anchors: readonly Anchor[],
    state: PaintState,
    style: DrawingStyle = defaultStyle(tool),
    data = flat(),
  ): RecordingContext {
    const ctx = testContext(data);
    const drawing = drawnWith(tool, anchors, style);
    const spec = tool === 'long_position' ? LONG_POSITION : SHORT_POSITION;
    const geometry = spec.geometry(drawing, ctx);
    if (geometry === null) throw new Error('a shape');
    const rec = new RecordingContext();
    spec.paint(rec, geometry, drawing, state, ctx);
    expect(rec.saveDepth(), 'the context is left as it was').toBe(0);
    return rec;
  }

  it('fills the profit zone, then the loss zone, in their colours', () => {
    const options = positionOptions('long_position');
    const filled = fills(paintedPosition('long_position', long(), IDLE));
    const rect = (x: number, y: number, width: number, height: number): Point[] => [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ];
    expect(filled.map((fill) => fill.color)).toEqual([
      packedCss(options.profit),
      packedCss(options.stop),
    ]);
    expect(filled[0]?.points.map(shownPoint)).toEqual(rect(250, 100, 300, 100));
    expect(filled[1]?.points.map(shownPoint)).toEqual(rect(250, 200, 300, 50));
  });

  it('strokes the three levels in the line colour, width and pattern', () => {
    const base = defaultStyle('long_position');
    const style: DrawingStyle = { ...base, stroke: { ...base.stroke, dash: 'dashed', width: 3 } };
    const look = strokeLook(style);
    const { segments } = gather(
      paintedPosition('long_position', long(), IDLE, style).displayList(),
    );
    expect(segments.map((segment) => [segment.from, segment.to])).toEqual([
      [
        [250, 200],
        [550, 200],
      ],
      [
        [250, 100],
        [550, 100],
      ],
      [
        [250, 250],
        [550, 250],
      ],
    ]);
    for (const segment of segments) {
      expect(segment.color).toBe(look.color);
      expect(segment.width).toBe(3);
      expect(segment.dash).toEqual([...(dashPattern('dashed', 3) ?? [])]);
    }
  });

  it('wears a solid halo 5 px wider than its levels, in their colour, while hovered or selected', () => {
    const look = strokeLook(defaultStyle('long_position'));
    for (const state of [HOVERED, SELECTED]) {
      const { segments } = gather(paintedPosition('long_position', long(), state).displayList());
      expect(segments.map((segment) => [segment.width, segment.color, segment.dash])).toEqual([
        ...[0, 1, 2].map(() => [
          look.width + HALO_EXTRA_WIDTH,
          withOpacity(look.color, HALO_ALPHA),
          [],
        ]),
        ...[0, 1, 2].map(() => [
          look.width,
          look.color,
          [...(dashPattern(look.dash, look.width) ?? [])],
        ]),
      ]);
    }
    const idle = gather(paintedPosition('long_position', long(), IDLE).displayList()).segments;
    expect(idle).toHaveLength(3);
  });

  it('shows its stats only while it is selected, or always when it is set to', () => {
    const idle = words(paintedPosition('long_position', long(), IDLE));
    expect(idle).toEqual([]);
    expect(words(paintedPosition('long_position', long(), HOVERED))).toEqual([]);
    const selected = words(paintedPosition('long_position', long(), SELECTED));
    // One line per line of each tag: the target's, the stop's, then the middle's three.
    expect(selected.map((text) => text.text)).toEqual([
      'Target: 10.00 (10.00%) 1,000, Amount: 1,100',
      'Stop: 5.00 (5.00%) 500, Amount: 950.00',
      'Long (hypothetical)',
      'Open P&L: 0.00, Qty: 10',
      'Risk/Reward Ratio: 2.00',
    ]);
    const style = structuredClone(defaultStyle('long_position'));
    style.position.alwaysStats = true;
    expect(words(paintedPosition('long_position', long(), IDLE, style)).length).toBe(5);
  });

  it('writes its stats in its text colour and size, on plates of the label colour', () => {
    const options = positionOptions('long_position');
    const rec = paintedPosition('long_position', long(), SELECTED);
    const painted = words(rec);
    expect(painted.every((text) => text.color === '#ffffff')).toBe(true);
    expect(painted.every((text) => text.font === '12px Inter')).toBe(true);
    expect(painted.every((text) => text.align === 'center')).toBe(true);
    // The plates are filled before their words, in the label colour.
    const plates = fills(rec);
    expect(plates.filter((fill) => fill.color === packedCss(options.label))).toHaveLength(3);
    expect(roundRects(rec)).toHaveLength(3);
    // With corners 4 px round.
    const radii = rec
      .displayList()
      .flatMap((entry) => (entry.op === 'roundRect' ? [entry.args[4]] : []));
    expect(radii).toEqual([4, 4, 4]);
  });

  it('sets each plate by its anchor, its side and its gap, and moves a plate off one it meets', () => {
    const rec = paintedPosition('long_position', long(), SELECTED);
    const [target, stop, middle] = roundRects(rec);
    // 12 px type is 7.2 px a letter and 15 px a line, on 6 px and 2.5 px of padding.
    const plate = (text: string, lines: number) => ({
      width: Math.max(...text.split('\n').map((line) => [...line].length)) * 7.2 + 2 * 6,
      height: lines * 15 + 2 * 2.5,
    });
    const aboveTarget = plate('Target: 10.00 (10.00%) 1,000, Amount: 1,100', 1);
    expect(target?.width).toBeCloseTo(aboveTarget.width, 6);
    expect(target?.height).toBe(aboveTarget.height);
    // Beside the point, off along its push by the gap and half its height.
    expect(shown((target?.y ?? 0) + (target?.height ?? 0) / 2)).toBe(
      100 - (7 + aboveTarget.height / 2),
    );
    expect(shown((target?.x ?? 0) + (target?.width ?? 0) / 2)).toBe(400);
    const belowStop = plate('Stop: 5.00 (5.00%) 500, Amount: 950.00', 1);
    expect(shown((stop?.y ?? 0) + (stop?.height ?? 0) / 2)).toBe(250 + (7 + belowStop.height / 2));
    // On the entry line, centred on it.
    const on = plate('Long (hypothetical)\nOpen P&L: 0.00, Qty: 10\nRisk/Reward Ratio: 2.00', 3);
    expect(middle?.height).toBe(on.height);
    expect(shown((middle?.y ?? 0) + (middle?.height ?? 0) / 2)).toBe(200);
  });

  it('gives way to a plate already placed, a step of its height and 2 px up at a time', () => {
    // Levels 2 px apart: the target's plate sits on the middle one, which steps up until clear.
    const rec = paintedPosition('long_position', [at(2, 100), at(5, 100.2), at(5, 99.8)], SELECTED);
    const [target, , middle] = roundRects(rec);
    const step = (middle?.height ?? 0) + 2;
    // Unmoved, the middle plate would be centred on 200 and cover the target's at 198 - 17 - 10.
    const centreY = (middle?.y ?? 0) + (middle?.height ?? 0) / 2;
    const moved = Math.round((200 - centreY) / step);
    expect(moved).toBeGreaterThan(0);
    expect(shown(centreY)).toBe(shown(200 - moved * step));
    // And it is clear of the plate it gave way to.
    const clear =
      (middle?.y ?? 0) + (middle?.height ?? 0) < (target?.y ?? 0) ||
      (target?.y ?? 0) + (target?.height ?? 0) < (middle?.y ?? 0);
    expect(clear).toBe(true);
  });

  it('paints the plate of a closed trade in the success or failure colour, with white ink', () => {
    const options = positionOptions('long_position');
    const won = paintedPosition(
      'long_position',
      long(),
      SELECTED,
      defaultStyle('long_position'),
      withBar(flat(), 3, 'high', 111),
    );
    expect(fills(won).map((fill) => fill.color)).toContain(packedCss(options.success));
    const lost = paintedPosition(
      'long_position',
      long(),
      SELECTED,
      defaultStyle('long_position'),
      withBar(flat(), 4, 'low', 94),
    );
    expect(fills(lost).map((fill) => fill.color)).toContain(packedCss(options.failure));
    expect(fills(lost).map((fill) => fill.color)).not.toContain(packedCss(options.success));
  });
});

// MARK: What the date and price range paints

describe('date and price range painting as draw.rs paints it', () => {
  function paintedRange(
    anchors: readonly Anchor[],
    state: PaintState,
    style: DrawingStyle = defaultStyle('date_and_price_range'),
    text?: string,
  ): { rec: RecordingContext; geometry: MeasureGeometry; drawing: Drawing } {
    const ctx = testContext(flat());
    const made = drawnWith('date_and_price_range', anchors, style);
    const drawing = text === undefined ? made : { ...made, text };
    const geometry = DATE_AND_PRICE_RANGE.geometry(drawing, ctx);
    if (geometry === null) throw new Error('a shape');
    const rec = new RecordingContext();
    DATE_AND_PRICE_RANGE.paint(rec, geometry, drawing, state, ctx);
    expect(rec.saveDepth(), 'the context is left as it was').toBe(0);
    return { rec, geometry, drawing };
  }

  const ANCHORS = [at(2, 100), at(6, 108)] as const;

  it('fills the box in the fill colour first, and its heads solid in the line colour', () => {
    const { rec, geometry } = paintedRange(ANCHORS, IDLE);
    const style = resolveDrawingStyle(defaultStyle('date_and_price_range'));
    const filled = fills(rec);
    expect(filled[0]).toEqual({
      color: packedCss(style.fill.color),
      points: geometry.outline.map(shownPoint),
    });
    // Then the two heads, then the plate of the label.
    expect(filled.slice(1).map((fill) => fill.color)).toEqual([
      packedCss(style.stroke.color),
      packedCss(style.stroke.color),
      packedCss(style.measure.label),
    ]);
  });

  it('paints no fill when the style has none', () => {
    const style = structuredClone(defaultStyle('date_and_price_range'));
    style.fill.enabled = false;
    const { rec } = paintedRange(ANCHORS, IDLE, style);
    // The heads and the plate, and the box's wash is gone.
    expect(fills(rec).map((fill) => fill.color)).toEqual([
      packedCss(style.stroke.color),
      packedCss(style.stroke.color),
      packedCss(style.measure.label),
    ]);
  });

  it('strokes the arrows, the box and the heads, with a halo behind them while emphasized', () => {
    const look = strokeLook(defaultStyle('date_and_price_range'));
    const idle = gather(paintedRange(ANCHORS, IDLE).rec.displayList()).segments;
    expect(idle.every((segment) => segment.color === look.color)).toBe(true);
    // Two shafts and the box's four sides (the closing one is `closePath`) in the line's width,
    // and each head's edges ringed at a hairline.
    expect(idle.filter((segment) => segment.width === look.width)).toHaveLength(2 + 3);
    expect(idle.filter((segment) => segment.width === 1)).toHaveLength(2 * 2);
    for (const state of [HOVERED, SELECTED]) {
      const halo = gather(paintedRange(ANCHORS, state).rec.displayList()).segments.filter(
        (segment) => segment.color === withOpacity(look.color, HALO_ALPHA),
      );
      // The shafts and the box at 5 px wider, the heads at 4 px.
      expect(
        halo.filter((segment) => segment.width === look.width + HALO_EXTRA_WIDTH),
      ).toHaveLength(2 + 3);
      expect(halo.filter((segment) => segment.width === 4).length).toBeGreaterThan(0);
    }
    const none = gather(paintedRange(ANCHORS, IDLE).rec.displayList()).segments.filter(
      (segment) => segment.color === withOpacity(look.color, HALO_ALPHA),
    );
    expect(none).toEqual([]);
  });

  it('puts its label on a plate of the label colour, in white ink, always', () => {
    const style = resolveDrawingStyle(defaultStyle('date_and_price_range'));
    const { rec } = paintedRange(ANCHORS, IDLE);
    const painted = words(rec);
    expect(painted.map((text) => text.text)).toEqual([
      '+8.00 (+8.00%) +800',
      '5 bars, 4m',
      'Volume: 5',
    ]);
    expect(painted.every((text) => text.color === '#ffffff')).toBe(true);
    expect(fills(rec).map((fill) => fill.color)).toContain(packedCss(style.measure.label));
    expect(roundRects(rec)).toHaveLength(1);
  });

  it('hangs its label above a box the price rose over, and below one it fell over', () => {
    const rose = paintedRange([at(2, 100), at(6, 108)], IDLE).rec;
    const fell = paintedRange([at(2, 108), at(6, 100)], IDLE).rec;
    const [above] = roundRects(rose);
    const [below] = roundRects(fell);
    // Rose: the box spans y 120 to 200 and the plate hangs off the top, 7 px and half itself clear.
    expect((above?.y ?? 0) + (above?.height ?? 0) / 2).toBeCloseTo(
      120 - (7 + (above?.height ?? 0) / 2),
      6,
    );
    expect((below?.y ?? 0) + (below?.height ?? 0) / 2).toBeCloseTo(
      200 + (7 + (below?.height ?? 0) / 2),
      6,
    );
    expect((above?.x ?? 0) + (above?.width ?? 0) / 2).toBeCloseTo(450, 6);
  });

  it('writes a note of its own above the middle of the box, and nothing when it hides its text', () => {
    const { rec } = paintedRange(ANCHORS, IDLE, defaultStyle('date_and_price_range'), 'breakout');
    const note = words(rec).find((text) => text.text === 'breakout');
    expect(note).toBeDefined();
    // Above the top edge (y = 120) by 6 px and the note's own height.
    expect(note?.y ?? 0).toBeLessThan(120 - 6);
    expect(note?.color).toBe(
      packedCss(resolveDrawingStyle(defaultStyle('date_and_price_range')).text.color),
    );
    const hidden = structuredClone(defaultStyle('date_and_price_range'));
    hidden.hideText = true;
    const quiet = paintedRange(ANCHORS, IDLE, hidden, 'breakout').rec;
    expect(words(quiet).some((text) => text.text === 'breakout')).toBe(false);
  });
});

// MARK: What the shapes are

describe('the shapes of the tools', () => {
  it('a position bounds its levels, handles and plates by half the line and 260 px', () => {
    const screen = built('long_position', long());
    // The levels, handles and plate anchors span x 250 to 550 and y 100 to 250: 1 px lines.
    expect(rectNear(screen.bounds, { x: -10.5, y: -160.5, width: 821, height: 671 })).toBe(true);
    expect(LONG_POSITION.bounds(screen)).toBe(screen.bounds);
    const style = structuredClone(defaultStyle('long_position'));
    style.stroke.width = 3;
    const wide = positionOn('long_position', long(), style, flat());
    expect(rectNear(wide.bounds, { x: -11.5, y: -161.5, width: 823, height: 673 })).toBe(true);
  });

  it('a position as narrow as a pixel has no zones, yet its levels are still picked', () => {
    const screen = built('long_position', [at(2, 100), at(2, 110), at(2, 95)]);
    expect(screen.boxes).toEqual([]);
    expect(screen.lines).toHaveLength(3);
    // The target's level is a point: a press beside it hits, one well off it does not.
    expect(LONG_POSITION.hitTest(screen, { x: 253, y: 100 }, 7)).toBe(true);
    expect(LONG_POSITION.hitTest(screen, { x: 300, y: 100 }, 7)).toBe(false);
    expect(LONG_POSITION.hitTest(screen, { x: 250, y: 160 }, 7)).toBe(false);
  });

  it('a position out of the numbers has no shape', () => {
    const ctx = testContext(flat());
    const lost: Drawing = {
      id: 'd',
      tool: 'long_position',
      anchors: [at(2, 100), at(5, 110), { time: 5 * MINUTE, price: Number.NaN }],
    };
    expect(LONG_POSITION.geometry(lost, ctx)).toBeNull();
    expect(LONG_POSITION.geometry({ ...lost, anchors: [at(2, 100)] }, ctx)).toBeNull();
    expect(
      DATE_AND_PRICE_RANGE.geometry(
        { ...lost, tool: 'date_and_price_range', anchors: [at(2, 100)] },
        ctx,
      ),
    ).toBeNull();
    expect(
      DATE_AND_PRICE_RANGE.geometry(
        {
          ...lost,
          tool: 'date_and_price_range',
          anchors: [at(2, 100), { time: 0, price: Number.NaN }],
        },
        ctx,
      ),
    ).toBeNull();
  });

  it('a range is its box, an arrow down the middle and one along its height, with two handles', () => {
    const screen = rangeOn([at(2, 100), at(6, 108)], defaultStyle('date_and_price_range'), flat());
    expect(screen.outline.map(shownPoint)).toEqual([
      { x: 250, y: 120 },
      { x: 650, y: 120 },
      { x: 650, y: 200 },
      { x: 250, y: 200 },
    ]);
    // The price arrow runs from the first price to the second at the middle of the width; the
    // time arrow from the first time to the second at the middle of the height.
    const [price, time] = screen.lines;
    expect(near(price?.[0] as Point, { x: 450, y: 200 })).toBe(true);
    expect(close(price?.[1]?.x ?? 0, 450)).toBe(true);
    expect(price?.[1]?.y ?? 0).toBeGreaterThan(120);
    expect(price?.[1]?.y ?? 0).toBeLessThan(200);
    expect(near(time?.[0] as Point, { x: 250, y: 160 })).toBe(true);
    expect(time?.[1]?.x ?? 0).toBeLessThan(650);
    expect(close(time?.[1]?.y ?? 0, 160)).toBe(true);
    expect(screen.handles.map((handle) => [handle.part, handle.control])).toEqual([
      [{ kind: 'anchor', index: 0 }, false],
      [{ kind: 'anchor', index: 1 }, false],
    ]);
    expect(near(screen.handles[0] as Point, { x: 250, y: 200 })).toBe(true);
    expect(near(screen.handles[1] as Point, { x: 650, y: 120 })).toBe(true);
    expect(near(screen.note, { x: 450, y: 120 })).toBe(true);
    expect(screen.fillEnabled).toBe(true);
  });

  it('a range draws an arrow only for a move of more than a pixel', () => {
    const style = defaultStyle('date_and_price_range');
    expect(rangeOn([at(2, 100), at(2, 108)], style, flat()).lines).toHaveLength(1);
    expect(rangeOn([at(2, 100), at(6, 100)], style, flat()).lines).toHaveLength(1);
    // Both a pixel or less: a box of nothing, and no arrow, yet it is still a shape.
    const dot = rangeOn([at(2, 100), { time: 2 * MINUTE + 50, price: 100.05 }], style, flat());
    expect(dot.lines).toEqual([]);
    expect(dot.solids).toEqual([]);
  });

  it('a range hangs its label on the side the price went', () => {
    const style = defaultStyle('date_and_price_range');
    const rose = rangeOn([at(2, 100), at(6, 108)], style, flat());
    expect(near(rose.labels[0]?.at as Point, { x: 450, y: 120 })).toBe(true);
    expect([rose.labels[0]?.push, rose.labels[0]?.place]).toEqual([-1, 'beside']);
    const fell = rangeOn([at(2, 108), at(6, 100)], style, flat());
    expect(near(fell.labels[0]?.at as Point, { x: 450, y: 200 })).toBe(true);
    expect(fell.labels[0]?.push).toBe(1);
    expect(texts(fell)).toEqual(['-8.00 (-7.41%) -800\n5 bars, 4m\nVolume: 5']);
    // A flat move counts as up.
    const level = rangeOn([at(2, 100), at(6, 100)], style, flat());
    expect(level.labels[0]?.push).toBe(-1);
  });

  it('a range is picked anywhere in its box, and on the head of an arrow beside it', () => {
    const screen = rangeOn([at(2, 100), at(6, 108)], defaultStyle('date_and_price_range'), flat());
    const hit = (point: Point, tolerance = 4): boolean =>
      DATE_AND_PRICE_RANGE.hitTest(screen, point, tolerance);
    expect(hit({ x: 300, y: 150 })).toBe(true);
    expect(hit({ x: 646, y: 124 })).toBe(true);
    expect(hit({ x: 240, y: 150 })).toBe(false);
    expect(hit({ x: 300, y: 215 })).toBe(false);
    // A box narrower than its arrowhead is wide: the head still reaches out of it.
    const narrow = rangeOn(
      [at(2, 100), { time: 2 * MINUTE + 600, price: 108 }],
      defaultStyle('date_and_price_range'),
      flat(),
    );
    const head = narrow.solids[0] as readonly Point[];
    const outside = head.find((corner) => corner.x < narrow.rect.x - 1);
    expect(outside).toBeDefined();
    if (outside === undefined) throw new Error('a corner');
    expect(DATE_AND_PRICE_RANGE.hitTest(narrow, { x: outside.x + 1, y: outside.y }, 0)).toBe(true);
  });

  it('a range bounds its box, arrows and label by half the stroke and 260 px', () => {
    const screen = rangeOn([at(2, 100), at(6, 108)], defaultStyle('date_and_price_range'), flat());
    // The box, the handles and the label's anchor span x 250 to 650, y 120 to 200; 2 px lines.
    expect(rectNear(screen.bounds, { x: -11, y: -141, width: 922, height: 602 })).toBe(true);
    expect(DATE_AND_PRICE_RANGE.bounds(screen)).toBe(screen.bounds);
  });
});

// MARK: The range's numbers

describe('what the range prints', () => {
  const read = (
    a: Anchor,
    b: Anchor,
    change: (style: DrawingStyle) => void = () => {},
  ): string[] => {
    const style = structuredClone(defaultStyle('date_and_price_range'));
    change(style);
    return texts(rangeOn([a, b], style, flat()));
  };
  const only =
    (field: 'price' | 'percent' | 'ticks' | 'bars' | 'time' | 'volume') =>
    (style: DrawingStyle) => {
      const measure = style.measure;
      if (measure === undefined) throw new Error('measure options');
      for (const key of ['price', 'percent', 'ticks', 'bars', 'time', 'volume'] as const) {
        measure[key] = key === field;
      }
    };

  it('reads each statistic alone, as its setting asks', () => {
    const from = at(2, 100);
    const to = at(6, 108);
    expect(read(from, to, only('price'))).toEqual(['+8.00']);
    expect(read(from, to, only('percent'))).toEqual(['(+8.00%)']);
    expect(read(from, to, only('ticks'))).toEqual(['+800']);
    expect(read(from, to, only('bars'))).toEqual(['5 bars']);
    expect(read(from, to, only('time'))).toEqual(['4m']);
    expect(read(from, to, only('volume'))).toEqual(['Volume: 5']);
  });

  it('writes a fall with a minus on the change, the percent and the steps', () => {
    expect(read(at(2, 100), at(6, 90))).toEqual(['-10.00 (-10.00%) -1,000\n5 bars, 4m\nVolume: 5']);
  });

  it('counts one bar as a bar, and says no time for under a minute', () => {
    const one = read(at(2, 100), at(2, 108), only('bars'));
    expect(one).toEqual(['1 bar']);
    expect(read(at(2, 100), { time: 2 * MINUTE + 20_000, price: 108 }, only('time'))).toEqual([]);
    expect(read(at(2, 100), { time: 2 * MINUTE + 20_000, price: 108 }, only('bars'))).toEqual([
      '1 bar',
    ]);
  });

  it('sums the volume of the bars the anchors fall on, both included', () => {
    const style = defaultStyle('date_and_price_range');
    let data = flat();
    data = withBar(withBar(withBar(data, 2, 'volume', 10), 3, 'volume', 20), 6, 'volume', 1_500);
    // 10 + 20 + 1 + 1 + 1,500, in the watchlist's compact figure.
    expect(texts(rangeOn([at(2, 100), at(6, 108)], style, data))).toEqual([
      '+8.00 (+8.00%) +800\n5 bars, 4m\nVolume: 1.53K',
    ]);
    // The bars before the first and after the last are not counted.
    expect(texts(rangeOn([at(3, 100), at(4, 108)], style, data))).toEqual([
      '+8.00 (+8.00%) +800\n2 bars, 1m\nVolume: 21',
    ]);
  });

  it('counts the steps of the last place the chart prints: a hundredth at 100.00', () => {
    // A price from 1 up is two places, however large: a cent a step.
    const style = defaultStyle('date_and_price_range');
    const ticks = (price: number, to: number) =>
      texts(rangeOn([at(2, price), at(6, to)], style, flat()))[0]?.split('\n')[0];
    expect(ticks(100, 101)).toBe('+1.00 (+1.00%) +100');
    expect(ticks(1_000, 1_005)).toBe('+5.00 (+0.50%) +500');
  });

  it('is not a percentage of nothing: no percent from a price of zero', () => {
    expect(read(at(2, 0), at(6, 5), only('percent'))).toEqual([]);
  });
});
