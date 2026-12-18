// Ported from DegenView src/ui/chart/card/overlay_tests.rs (GPL-3.0-only).
// Compared markets on a chart drawn headlessly: where the lines go, what the tags say, and that a
// hidden overlay, the chart's own market or a price-based chart type shows nothing it should not.
// The crosshair's rows (`the_crosshair_names_every_overlay_…`, `many_overlays_draw_…`,
// `the_readout_has_the_same_padding_…`, `the_card_with_one_market_…`,
// `the_crosshair_names_a_market_with_nothing_in_view_…`) are ported in crosshair.test.ts (K-04).
//
// Not ported: the card's hover controls and its frozen crosshair
// (`a_pointer_on_the_card_keeps_it_up_and_steady`, `a_pointer_just_outside_the_card_…`,
// `a_pointer_on_a_rows_buttons_…`, `a_button_has_its_own_tooltip_…`,
// `a_frozen_crosshair_keeps_the_ohlc_box_and_the_card_…`): the card here is painted on the canvas
// with no eye, settings or remove buttons, so there is no pointer on it to keep it up; the rows'
// controls are the app's. `overlay_cost` is an ignored measurement, not a check. The second half
// of `the_card_is_only_there_…` (no controls until a row is hovered) goes with the controls.
import { applyOverlayCommand, setOverlayScale, setOverlayVisible } from '@md/core/chart/overlay';
import { describe, expect, it } from 'vitest';
import { attachCrosshair } from '../crosshair/index.ts';
import { gather, paintAll, SIZE, series } from '../engine/testing.ts';
import { Rig } from '../interaction/testing.ts';
import { attachOverlays } from './index.ts';
import { BTC, compareList, FIRST, harness, market, polylines, scene, span } from './testing.ts';

/** The texts in the price axis column, top to bottom (`axis_texts`). */
function axisTexts(engine: Parameters<typeof scene>[0]): string[] {
  return gather(scene(engine))
    .texts.filter((text) => text.x > SIZE.cssWidth - 90)
    .sort((a, b) => a.y - b.y)
    .map((text) => text.text);
}

describe('compared markets on the chart (overlay_tests.rs)', () => {
  it('an_overlay_is_one_line_on_the_charts_bars', () => {
    const chart = harness([['ETHUSDT', market(300, (n) => 4_000 + n)]]);
    const runs = polylines(scene(chart), FIRST);
    expect(runs.length).toBe(1);
    const [line = []] = runs;
    expect(line.length).toBeGreaterThan(50);
    expect(
      line.every((point, index) => index === 0 || point[0] > (line[index - 1]?.[0] ?? 0)),
    ).toBe(true);
    expect(line.every(([x, y]) => x <= SIZE.cssWidth && y >= 0 && y <= SIZE.cssHeight)).toBe(true);
  });

  it('a_bar_without_a_candle_breaks_the_line_and_is_not_bridged', () => {
    const candles = market(
      300,
      (n) => 4_000 + n,
      (n) => !(n >= 285 && n < 290),
    );
    const runs = polylines(scene(harness([['ETHUSDT', candles]])), FIRST);
    expect(runs.length, 'one gap, two runs').toBe(2);
    const [first = [], second = []] = runs;
    const gap = (second[0]?.[0] ?? 0) - (first.at(-1)?.[0] ?? 0);
    const step = (first[1]?.[0] ?? 0) - (first[0]?.[0] ?? 0);
    expect(gap, 'the gap spans the missing bars').toBeGreaterThan(step * 5);
  });

  it('a_hidden_overlay_draws_nothing_and_a_removed_one_neither', () => {
    const chart = harness([['ETHUSDT', market(300, (n) => 10 + n)]]);
    const list = compareList(['ETHUSDT']);
    const id = list[0]?.id ?? '';
    chart.setOverlayList(setOverlayVisible(list, id, false).overlays);
    expect(polylines(scene(chart), FIRST)).toEqual([]);
    chart.setOverlayList([]);
    expect(polylines(scene(chart), FIRST)).toEqual([]);
  });

  it('an_overlay_far_from_the_charts_price_is_still_on_the_plot_on_the_main_scale', () => {
    // BTC-like chart (~100..250 here), an overlay at 0.2: rebased, it starts where the chart does.
    const chart = harness([['DOGEUSDT', market(300, (n) => 0.2 + n * 0.0005)]]);
    const [line = []] = polylines(scene(chart), FIRST);
    const { top, bottom } = span(line);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(bottom).toBeLessThanOrEqual(SIZE.cssHeight);
    expect(line.length).toBeGreaterThan(50);
  });

  it('on_an_own_scale_the_line_fills_the_plot_whatever_its_magnitude', () => {
    const chart = harness([['DOGEUSDT', market(300, (n) => 0.2 + n * 0.0005)]]);
    const list = compareList(['DOGEUSDT']);
    const result = setOverlayScale(list, list[0]?.id ?? '', { kind: 'own' });
    expect(result.changed).toBe(true);
    chart.setOverlayList(result.overlays);
    const [line = []] = polylines(scene(chart), FIRST);
    const { top, bottom } = span(line);
    expect(bottom - top).toBeGreaterThan(SIZE.cssHeight * 0.5);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(bottom).toBeLessThanOrEqual(SIZE.cssHeight);
  });

  it('a_rebased_overlay_reads_as_its_own_percent_change_on_the_percent_axis', () => {
    // The overlay doubles over the view: its tag reads +100% whatever the chart's price is.
    const chart = harness([['ETHUSDT', market(300, (n) => (n === 299 ? 20 : 10))]]);
    chart.setScaleMode('percent');
    const texts = axisTexts(chart);
    expect(
      texts.some((text) => text.includes('+100')),
      texts.join(' '),
    ).toBe(true);
  });

  it('nothing_after_the_replay_cursor_reaches_the_lines_the_range_or_the_tags', () => {
    const future = market(300, (n) => (n >= 150 ? 5e6 : 50 + n * 0.01));
    const chart = harness([['ETHUSDT', future]], { candles: series(150) });
    const [line = []] = polylines(scene(chart), FIRST);
    const { top, bottom } = span(line);
    // Were the 5e6 candles read, the range would explode and the line would be a flat sliver.
    expect(bottom - top).toBeGreaterThan(5);
    const texts = axisTexts(chart);
    expect(texts.every((text) => !text.includes('5000000') && !text.includes('5,000,000'))).toBe(
      true,
    );
  });

  it('price_based_chart_types_have_no_shared_time_axis_and_show_no_overlay', () => {
    const chart = harness([['ETHUSDT', market(300, (n) => 10 + n)]]);
    chart.setChartType('renko');
    expect(polylines(scene(chart), FIRST)).toEqual([]);
    expect(chart.overlayLegend().map((entry) => entry.state)).toEqual(['unsupported']);
  });

  it('the_overlay_of_the_charts_own_market_is_kept_but_not_drawn', () => {
    const chart = harness([['ETHUSDT', market(300, (n) => 10 + n)]]);
    const list = compareList(['ETHUSDT']);
    chart.setMarket({ market: { source: 'binance', symbol: 'ETHUSDT' }, timeframe: '1h' });
    chart.setBars(series(300));
    chart.overlayBars(list[0]?.id ?? '').setBars(market(300, (n) => 10 + n));
    expect(polylines(scene(chart), FIRST)).toEqual([]);
    expect(chart.overlayLegend().map((entry) => entry.state)).toEqual(['blocked']);
  });

  it('the_source_and_scale_are_per_overlay', () => {
    const chart = harness([
      ['ETHUSDT', market(300, (n) => 4_000 + n)],
      ['SOLUSDT', market(300, (n) => 150 + n)],
    ]);
    const list = compareList(['ETHUSDT', 'SOLUSDT']);
    const [a = '', b = ''] = list.map((overlay) => overlay.id);
    let edited = setOverlayScale(list, b, { kind: 'own' }).overlays;
    edited = applyOverlayCommand(edited, { kind: 'set_source', id: a, source: 'high' }).overlays;
    expect(edited[1]?.scale).toEqual({ kind: 'own', group: b });
    chart.setOverlayList(edited);
    expect(polylines(scene(chart), FIRST).length).toBe(1);
  });

  it('the_axis_is_wide_enough_for_an_overlays_last_value_tag', () => {
    // On the Regular axis a compared market's tag reads its own price, which can be far wider than
    // the chart's: the axis has to make room, or the text runs into the plot.
    const plain = harness([]);
    const wide = harness([['BIGUSDT', market(300, (n) => 1_234_567.891 + n)]]);
    expect(wide.frame().scale?.mode).toBe('regular');
    const right = (engine: typeof plain): number =>
      engine.frame().plot.x + engine.frame().plot.width;
    expect(right(wide), 'the plot narrowed to fit the tag').toBeLessThan(right(plain) - 8);
    // And the tag itself sits inside the chart.
    const tag = gather(scene(wide)).texts.find((text) => text.text.startsWith('1,23'));
    expect(tag, "the overlay's tag").toBeDefined();
    expect(tag?.x ?? SIZE.cssWidth).toBeLessThan(SIZE.cssWidth - 20);
  });

  it('the_card_is_only_there_while_the_crosshair_is_and_has_no_controls_until_a_row_is_hovered', () => {
    const rig = new Rig({ bars: series(300) });
    rig.engine.setMarket({ market: BTC, timeframe: '1h' });
    rig.engine.setBars(series(300));
    attachOverlays(rig.engine);
    attachCrosshair(rig.engine, rig.interaction, { now: () => rig.now });
    const list = compareList(['ETHUSDT']);
    rig.engine.setOverlayList(list);
    rig.engine.overlayBars(list[0]?.id ?? '').setBars(market(300, (n) => 4_000 + n));
    const named = (): boolean =>
      gather(paintAll(rig.engine).overlay.displayList()).texts.some(
        (text) => text.text === 'ETHUSDT',
      );
    expect(named(), 'no crosshair, no card').toBe(false);
    const { plot } = rig.frame();
    rig.send('move', { x: plot.x + plot.width * 0.5, y: plot.y + plot.height / 2 });
    expect(named()).toBe(true);
  });
});
